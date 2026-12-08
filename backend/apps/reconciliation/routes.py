"""Reconcillation tab API - accounts-team module.

Bank statements (YES / Kotak / RBL / ICICI / HSBC) are uploaded in Master Data, credits are matched to the SYSTEM's
invoices (the Outstanding Invoices data, read-only), and accounts / the salesperson act on each credit. The module
writes only to its own ``recon`` schema (see store.py): accepting a receipt records an allocation there and never
changes the system's Invoice, Payment or Customer tables. A consolidated Excel can be downloaded.
"""
from __future__ import annotations

import hashlib
import re
from datetime import date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from io import BytesIO

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import text
from sqlalchemy.orm import Session

from config.settings import settings as app_settings
# Only the login (who is calling) and the database connection come from the shared application.
from apps.legacy_api.common import _require_user, get_db
from apps.reconciliation import banks as bankparse
from apps.reconciliation.parser import parse_statement_rows, name_key, match_customer, extract_company, invoice_refs, dedupe_key
from apps.reconciliation.store import (TABLE, ALLOCATION, table_exists, load_rules, save_rules, audit as _audit,
                                       new_id as _id, one_of as _one, rows_of as _rows, num as _num)

router = APIRouter(tags=['Reconciliation'])
MAX_CANDIDATES = 8
MAX_UPLOAD_BYTES = 120 * 1024 * 1024
STATEMENT_SUFFIXES = (".csv", ".xls", ".xlsx", ".xlsm")
STATUS_FOR_ACTION = {"approve": "APPROVED", "reject": "REJECTED", "reset": "PENDING"}
SALESPERSON_ACTIONS = {"accept": "ACCEPTED", "reject": "REJECTED", "reset": "PENDING"}
PAID_LIMIT = Decimal("0.004")


# ---------------------------------------------------------------------------------------------
# Scope and small helpers
# ---------------------------------------------------------------------------------------------
def _visible_salesman_names(user):
    """Names a SALESMAN login may see (its own name, alias or username). None = unrestricted.
    Taken from the login itself: the Collections Staff / mapping tables are not read."""
    if user.get("role") != "SALESMAN":
        return None
    return sorted({str(user.get(k) or "").strip() for k in ("name", "alias", "username")} - {""})


def _scope(names):
    """SQL limiting receipts to the salesmen this login can see. None means everything."""
    if names is None:
        return "TRUE", {}
    if not names:
        return "FALSE", {}
    return "lower(COALESCE(r.salesman,'')) = ANY(:names)", {"names": [n.lower() for n in names]}


def _assert_scope(user, salesman):
    names = _visible_salesman_names(user)
    if names is not None and not (salesman and salesman.lower() in [n.lower() for n in names]):
        raise HTTPException(403, "This receipt belongs to a salesman outside your scope.")


def _require_accounts(user):
    if user.get("role") == "SALESMAN":
        raise HTTPException(403, "Bank statements and their rules are managed by accounts users or administrators.")


def _business_today() -> date:
    return datetime.now(ZoneInfo(app_settings.business_timezone)).date()


def _candidates(open_invoices: list[dict], refs: list[str], amount: float) -> list[dict]:
    """Possible invoices for one receipt, most reliable reason first."""
    picked, out = [], []
    ref_set = {r.upper() for r in refs}

    def add(inv, reason):
        if inv["invoiceNumber"] in picked or len(out) >= MAX_CANDIDATES:
            return
        picked.append(inv["invoiceNumber"])
        out.append({"invoiceNumber": inv["invoiceNumber"], "dueDate": inv["dueDate"], "outstanding": inv["outstanding"], "reason": reason})

    for inv in open_invoices:
        if inv["invoiceNumber"].upper() in ref_set:
            add(inv, "Invoice number in narration")
    for inv in open_invoices:
        if abs(inv["outstanding"] - amount) <= 1:
            add(inv, "Exact amount")
    covered = sum(c["outstanding"] for c in out)
    for inv in open_invoices:  # oldest due first until the receipt is covered
        if covered >= amount or len(out) >= MAX_CANDIDATES:
            break
        if inv["invoiceNumber"] not in picked:
            add(inv, "Oldest due first")
            covered += out[-1]["outstanding"]
    return out


def _customer_context(db):
    """Customers and their salesman, read (read-only) from the system's Customer / Invoice data."""
    customers = [{"id": r["id"], "name": r["name"], "_key": name_key(r["name"])} for r in _rows(db, 'SELECT id, name FROM public."Customer"')]
    index: dict = {}
    for c in customers:
        index.setdefault(c["_key"], []).append(c)
    salesman_by_customer = {str(r["cid"]): r["salesman"] for r in _rows(db, '''SELECT DISTINCT ON ("customerId") "customerId" AS cid,
            "extraFields"->>'Salesman' AS salesman FROM public."Invoice"
            WHERE "extraFields"->>'Salesman' IS NOT NULL AND "extraFields"->>'Salesman' <> ''
            ORDER BY "customerId", "invoiceDate" DESC NULLS LAST''')}
    return customers, index, salesman_by_customer


# Outstanding of a system invoice, less what has been mapped to it here since the system last updated that invoice
# (once the system's own figure is refreshed it already reflects the payment, so the mapping stops being deducted).
_INVOICE_SQL = f'''SELECT * FROM (
    SELECT i.id, i."customerId" AS cid, i."invoiceNumber" AS number, i."dueDate" AS due, i."isPaid" AS is_paid,
           i."outstandingAmount" - COALESCE((SELECT SUM(a.amount) FROM {ALLOCATION} a JOIN {TABLE} r ON r.id = a."receiptId"
               WHERE a."invoiceId" = i.id AND r.status <> 'REJECTED' AND r.excluded = false AND a."mappedAt" >= i."updatedAt" {{exclude}}), 0) AS outstanding
    FROM public."Invoice" i WHERE {{where}}) t'''


def _effective_outstanding(db, invoice_id, exclude_receipt=None) -> Decimal:
    sql = _INVOICE_SQL.format(exclude='AND a."receiptId" <> :ex' if exclude_receipt else '', where='i.id = :iid')
    row = _one(db, sql, {"iid": invoice_id, **({"ex": exclude_receipt} if exclude_receipt else {})})
    return Decimal(str(row["outstanding"] or 0)) if row else Decimal("0")


def _insert_receipts(db, user, batch, items):
    db.execute(text(f'''INSERT INTO {TABLE} (id,"receiptDate",bank,particulars,amount,utr,"companyName","customerKey","customerName",salesman,
            "invoiceRefs","receiptType","statementType","sourceFile","importBatch",excluded,"excludeReason","dedupeKey","uploadedById","createdAt")
            VALUES (:id,:d,:bank,:particulars,:amount,:utr,:company,:ck,:cname,:salesman,:refs,:rtype,:stype,:src,:batch,:excluded,:reason,:key,:uid,now())'''),
               [{"id": _id(), "d": i["date"], "bank": i["bank"], "particulars": i["particulars"], "amount": i["amount"], "utr": i.get("utr"),
                 "company": i.get("company"), "ck": i.get("customerId"), "cname": i.get("customerName"), "salesman": i.get("salesman"),
                 "refs": ",".join(i.get("refs") or []), "rtype": i.get("type"), "stype": i.get("type"), "src": i.get("sourceFile"),
                 "batch": batch, "excluded": bool(i.get("excluded")), "reason": i.get("excludeReason"), "key": i["key"], "uid": user["id"]}
                for i in items])


# ---------------------------------------------------------------------------------------------
# Matching helpers (invoices are the system's, read-only)
# ---------------------------------------------------------------------------------------------
def _rematch_unmatched(db) -> int:
    """Give receipts with no customer yet another go against the current invoice list (name match, then invoice number)."""
    pending = _rows(db, f'''SELECT id, "companyName" AS company, "invoiceRefs" AS refs FROM {TABLE}
            WHERE "customerKey" IS NULL AND excluded=false AND status='PENDING' ''')
    if not pending:
        return 0
    customers, index, salesman_by_customer = _customer_context(db)
    if not customers:
        return 0
    refs_needed = sorted({ref.upper() for r in pending for ref in (r["refs"] or "").split(",") if ref})
    by_number: dict[str, set] = {}
    if refs_needed:
        for r in _rows(db, 'SELECT "invoiceNumber" AS n, "customerId" AS ck FROM public."Invoice" WHERE upper("invoiceNumber") = ANY(:nums)', {"nums": refs_needed}):
            by_number.setdefault(str(r["n"]).upper(), set()).add(str(r["ck"]))
    names = {c["id"]: c["name"] for c in customers}
    cache: dict[str, dict | None] = {}
    updates = []
    for r in pending:
        customer_id = None
        if r["company"]:
            if r["company"] not in cache:
                cache[r["company"]] = match_customer(r["company"], customers, index)
            hit = cache[r["company"]]
            customer_id = hit["id"] if hit else None
        if not customer_id:
            owners = {c for ref in (r["refs"] or "").split(",") if ref for c in by_number.get(ref.upper(), ())}
            customer_id = next(iter(owners)) if len(owners) == 1 else None
        if customer_id:
            updates.append({"id": r["id"], "ck": customer_id, "cname": names.get(customer_id), "sm": salesman_by_customer.get(customer_id)})
    if updates:
        db.execute(text(f'''UPDATE {TABLE} SET "customerKey"=:ck, "customerName"=:cname, salesman=:sm WHERE id=:id AND "customerKey" IS NULL'''), updates)
    return len(updates)


# ---------------------------------------------------------------------------------------------
# Upload: bank statements
# ---------------------------------------------------------------------------------------------
def _read_all_sheets(name, content, fallback_reader):
    """[(sheet name, rows)] for every sheet of an .xlsx / .xls; other formats (CSV) are a single sheet."""
    import zipfile
    lower = name.lower()
    if zipfile.is_zipfile(BytesIO(content)) and bankparse._is_workbook_zip(content):
        from openpyxl import load_workbook
        try:
            wb = load_workbook(BytesIO(content), read_only=True, data_only=True)
        except Exception as exc:
            raise HTTPException(400, f"Could not read this workbook: {exc}") from exc
        out = []
        try:
            for ws in wb.worksheets:
                reset = getattr(ws, "reset_dimensions", None)
                if callable(reset):
                    reset()
                out.append((ws.title, [list(r) for r in ws.iter_rows(values_only=True)]))
        finally:
            wb.close()
        return out or [("Sheet1", [])]
    if content.startswith(bytes.fromhex("D0CF11E0A1B11AE1")):
        try:
            import xlrd
            book = xlrd.open_workbook(file_contents=content)
            return [(sh.name, [[sh.cell_value(r, c) if sh.cell_type(r, c) != 3 else _xls_date(book, sh.cell_value(r, c)) for c in range(sh.ncols)]
                                for r in range(sh.nrows)]) for sh in book.sheets()]
        except Exception:
            pass
    return [("Sheet1", fallback_reader(lower, content))]


def _xls_date(book, value):
    import xlrd
    try:
        return datetime(*xlrd.xldate_as_tuple(value, book.datemode))
    except Exception:
        return value


@router.post("/reconciliation/upload/statements")
def upload_statements(files: list[UploadFile] = File(...), db: Session = Depends(get_db), user=Depends(_require_user)):
    """Upload bank statements (one ZIP, or several files). Banks are identified from the sheet contents, only credits
    are kept, the configured exclusions are applied, and each credit is mapped to customer, salesman and invoices."""
    _require_accounts(user)
    raw_files, total = [], 0
    for f in files:
        content = f.file.read()
        total += len(content)
        if total > MAX_UPLOAD_BYTES:
            raise HTTPException(400, "The upload is too large.")
        if content:
            raw_files.append((f.filename or "statement", content))
    if not raw_files:
        raise HTTPException(400, "The uploaded files are empty.")
    try:
        expanded = bankparse.expand_uploads(raw_files)
    except Exception as exc:
        raise HTTPException(400, f"Could not unpack the upload: {exc}") from exc

    from apps.uploads.routes import _read_spreadsheet_raw
    rules = load_rules(db)
    file_reports, credits, seen_content = [], [], set()
    for name, content in expanded:
        digest = hashlib.sha1(content).hexdigest()
        if digest in seen_content:
            file_reports.append({"file": name, "bank": None, "status": "ignored", "message": "Same file uploaded twice; counted once."})
            continue
        seen_content.add(digest)
        if not name.lower().endswith(STATEMENT_SUFFIXES):
            file_reports.append({"file": name, "bank": None, "status": "ignored", "message": "Not a statement file (.csv, .xls, .xlsx)."})
            continue
        try:
            sheets = _read_all_sheets(name, content, _read_spreadsheet_raw)
        except HTTPException as exc:
            file_reports.append({"file": name, "bank": None, "status": "error", "message": str(exc.detail)})
            continue
        read_any, problems = False, []
        for sheet_name, grid in sheets:
            try:
                parsed = bankparse.parse_statement(grid, name)
            except ValueError as exc:
                problems.append(f"{sheet_name}: {exc}")
                continue
            if parsed["bank"] is None:
                continue
            read_any = True
            label = bankparse.BANK_LABEL[parsed["bank"]]
            file_reports.append({"file": name if len(sheets) == 1 else f"{name} [{sheet_name}]", "bank": label, "status": "read",
                                 "rows": parsed["rows"], "credits": len(parsed["credits"]),
                                 "creditsAmount": round(sum(float(c["amount"]) for c in parsed["credits"]), 2),
                                 "debitsDropped": parsed["debits"], "skippedNoDate": parsed["skipped"], "headerRow": parsed["headerRow"],
                                 "layout": "generic" if parsed["generic"] else "known"})
            for credit in parsed["credits"]:
                credits.append({**credit, "sourceFile": name})
        if not read_any:
            file_reports.append({"file": name, "bank": None, "status": "error" if problems else "unrecognised",
                                 "message": "; ".join(problems) or "No sheet has a date column together with a credit / deposit column (or an amount with Dr/Cr)."})
    if not credits and not any(r["status"] == "read" for r in file_reports):
        raise HTTPException(400, "None of the files is a recognised bank statement (YES, Kotak, RBL, ICICI or HSBC).")

    customers, index, salesman_by_customer = _customer_context(db)
    names = {c["id"]: c["name"] for c in customers}
    batch = _id()
    occurrence: dict[str, int] = {}
    match_cache: dict[str, dict | None] = {}
    items = []
    for credit in credits:
        particulars = credit["particulars"]
        reason, kind = bankparse.classify(particulars, rules)
        company, _rule = extract_company(particulars)
        refs = invoice_refs(particulars)
        base = dedupe_key(credit["date"], credit["bank"], particulars, credit["amount"])
        occurrence[base] = occurrence.get(base, 0) + 1
        customer = None
        if company:
            if company not in match_cache:
                match_cache[company] = match_customer(company, customers, index)
            customer = match_cache[company]
        items.append({**credit, "excluded": bool(reason), "excludeReason": reason, "type": kind, "company": company, "refs": refs,
                      "key": hashlib.sha1(f"{base}#{occurrence[base]}".encode()).hexdigest(),
                      "customerId": customer["id"] if customer else None})

    # No usable company name: an invoice number in the narration still identifies the customer.
    need_refs = sorted({ref for it in items if not it["customerId"] and not it["excluded"] for ref in it["refs"]})
    if need_refs:
        by_number: dict[str, set] = {}
        for r in _rows(db, 'SELECT "invoiceNumber" AS n, "customerId" AS ck FROM public."Invoice" WHERE upper("invoiceNumber") = ANY(:nums)',
                       {"nums": [x.upper() for x in need_refs]}):
            by_number.setdefault(str(r["n"]).upper(), set()).add(str(r["ck"]))
        for it in items:
            if it["customerId"] or it["excluded"]:
                continue
            owners = {c for ref in it["refs"] for c in by_number.get(ref.upper(), ())}
            if len(owners) == 1:
                it["customerId"] = owners.pop()
    for it in items:
        it["customerName"] = names.get(it["customerId"]) if it["customerId"] else None
        it["salesman"] = salesman_by_customer.get(str(it["customerId"])) if it["customerId"] else None

    existing = {r["dedupeKey"] for r in _rows(db, f'SELECT "dedupeKey" FROM {TABLE} WHERE "dedupeKey" = ANY(:keys)', {"keys": [i["key"] for i in items]})} if items else set()
    new_items = [i for i in items if i["key"] not in existing]
    if new_items:
        _insert_receipts(db, user, batch, new_items)

    def money(values):
        return round(sum(float(v["amount"]) for v in values), 2)
    by_bank = {}
    for label in [bankparse.BANK_LABEL[b] for b in bankparse.BANKS] + sorted({i["bank"] for i in items} - {bankparse.BANK_LABEL[b] for b in bankparse.BANKS}):
        mine = [i for i in items if i["bank"] == label]
        new_mine = [i for i in new_items if i["bank"] == label]
        by_bank[label] = {
            "credits": len(mine), "creditsAmount": money(mine),
            "excluded": sum(1 for i in mine if i["excluded"]), "excludedAmount": money([i for i in mine if i["excluded"]]),
            "imported": len(new_mine), "importedAmount": money(new_mine), "alreadyPresent": len(mine) - len(new_mine),
        }
    found = {r["bank"] for r in file_reports if r["status"] == "read"}
    missing = [bankparse.BANK_LABEL[b] for b in bankparse.BANKS if bankparse.BANK_LABEL[b] not in found]
    sales = [i for i in items if not i["excluded"]]
    have_invoices = int(_one(db, 'SELECT COUNT(*) AS n FROM public."Invoice" WHERE "isPaid"=false')["n"] or 0)
    # Step 2: of the credits that remain, which match the system's invoices?
    open_by_customer = _open_invoices(db, sorted({str(i["customerId"]) for i in sales if i["customerId"]}), [])
    to_invoice = customer_only = 0
    for i in sales:
        if not i["customerId"]:
            continue
        top = _candidates(open_by_customer.get(str(i["customerId"]), []), i["refs"], float(i["amount"]))
        if top and top[0]["reason"] in ("Invoice number in narration", "Exact amount"):
            to_invoice += 1
        else:
            customer_only += 1
    summary = {
        "files": file_reports, "banks": by_bank, "matchedToInvoice": to_invoice, "customerOnly": customer_only,
        "debitsDropped": sum(r.get("debitsDropped", 0) for r in file_reports), "rowsRead": sum(r.get("rows", 0) for r in file_reports), "missingBanks": missing,
        "credits": len(items), "creditsAmount": money(items),
        "excluded": len(items) - len(sales), "excludedAmount": money([i for i in items if i["excluded"]]),
        "salesCredits": len(sales), "salesAmount": money(sales),
        "imported": len(new_items), "alreadyPresent": len(items) - len(new_items),
        "matchedToCustomer": sum(1 for i in sales if i["customerId"]), "unmatchedToCustomer": sum(1 for i in sales if not i["customerId"]),
        "regular": sum(1 for i in sales if i["type"] == "REGULAR"), "discounting": sum(1 for i in sales if i["type"] == "DISCOUNTING"),
        "rulesConfigured": bool(rules["exclude"]), "invoicesAvailable": have_invoices > 0,
    }
    _audit(db, user, "RECONCILIATION_STATEMENTS_UPLOADED",
           f"{len(expanded)} files, credits={len(items)}, excluded={summary['excluded']}, imported={len(new_items)}")
    db.commit()
    return {"summary": summary, "message": f"{len(new_items)} credits imported, {summary['alreadyPresent']} already present."}


@router.post("/reconciliation/upload")
def upload_statement(file: UploadFile = File(...), db: Session = Depends(get_db), user=Depends(_require_user)):
    """Older single consolidated workbook (Date, Particulars, AMT columns)."""
    _require_accounts(user)
    filename = (file.filename or "").lower()
    if not filename.endswith((".xlsx", ".xlsm", ".xls", ".csv")):
        raise HTTPException(400, "Upload an .xlsx, .xlsm, .xls or .csv account statement.")
    content = file.file.read()
    if not content:
        raise HTTPException(400, "The uploaded file is empty.")
    from apps.uploads.routes import _read_spreadsheet_raw
    try:
        raw = _read_spreadsheet_raw(filename, content)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(400, f"Could not parse the statement: {exc}") from exc
    receipts, report = parse_statement_rows(raw)
    if not receipts:
        raise HTTPException(400, "No bank credit rows were found. Expected columns: Date, Particulars, AMT.")
    rules = load_rules(db)
    customers, index, salesman_by_customer = _customer_context(db)
    names = {c["id"]: c["name"] for c in customers}
    occurrence: dict[str, int] = {}
    cache: dict[str, dict | None] = {}
    items = []
    for r in receipts:
        base = r["dedupeKey"]
        occurrence[base] = occurrence.get(base, 0) + 1
        company = r["companyName"]
        if company and company not in cache:
            cache[company] = match_customer(company, customers, index)
        customer = cache.get(company) if company else None
        reason, kind = bankparse.classify(r["particulars"], rules)
        cid = customer["id"] if customer else None
        items.append({"date": r["receiptDate"], "bank": r["bank"], "particulars": r["particulars"], "amount": r["amount"], "utr": None,
                      "company": company, "customerId": cid, "customerName": names.get(cid), "salesman": salesman_by_customer.get(str(cid)) if cid else None,
                      "refs": r["invoiceRefs"], "type": r["statementType"] or kind, "sourceFile": file.filename, "excluded": bool(reason),
                      "excludeReason": reason, "key": hashlib.sha1(f"{base}#{occurrence[base]}".encode()).hexdigest()})
    existing = {r["dedupeKey"] for r in _rows(db, f'SELECT "dedupeKey" FROM {TABLE} WHERE "dedupeKey" = ANY(:keys)', {"keys": [i["key"] for i in items]})}
    new_rows = [i for i in items if i["key"] not in existing]
    if new_rows:
        _insert_receipts(db, user, _id(), new_rows)
    new_total = sum(float(i["amount"]) for i in new_rows)
    summary = {
        "filename": file.filename, "rowsInFile": report["totalRows"], "receiptRows": len(items),
        "skippedRows": report["totalRows"] - len(items), "imported": len(new_rows), "alreadyPresent": len(items) - len(new_rows),
        "companyNamesFound": sum(1 for i in items if i["company"]), "companyNamesMissing": sum(1 for i in items if not i["company"]),
        "matchedToCustomer": sum(1 for i in items if i["customerId"]), "unmatchedToCustomer": sum(1 for i in items if not i["customerId"]),
        "sourceTotal": report["sourceTotal"], "importedTotal": round(new_total, 2), "alreadyPresentTotal": round(report["sourceTotal"] - new_total, 2),
    }
    _audit(db, user, "RECONCILIATION_STATEMENT_UPLOADED", f"{file.filename}: imported={len(new_rows)}, already={summary['alreadyPresent']}")
    db.commit()
    return {"summary": summary, "message": f"{len(new_rows)} receipts imported, {summary['alreadyPresent']} already present."}


# ---------------------------------------------------------------------------------------------
# Rules, exclusions
# ---------------------------------------------------------------------------------------------
@router.get("/reconciliation/upload/rules")
def get_rules(db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_accounts(user)
    return load_rules(db)


@router.post("/reconciliation/upload/rules")
def set_rules(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Save the exclusion patterns and the discounting payer list. ``applyToPending`` re-checks credits that are
    still pending (nothing allocated), so a new pattern also cleans up what was uploaded earlier."""
    _require_accounts(user)
    rules = bankparse.clean_rules(body)
    for entry in rules["exclude"] + rules["discountingPayers"]:
        if entry.lower().startswith("re:"):
            try:
                re.compile(entry[3:])
            except re.error as exc:
                raise HTTPException(400, f"'{entry}' is not a valid regular expression: {exc}")
    save_rules(db, rules)
    changed = 0
    if body.get("applyToPending"):
        pending = _rows(db, f'''SELECT id, particulars, excluded, "excludeReason" AS reason, "receiptType" AS rtype FROM {TABLE}
                WHERE status='PENDING' AND "allocatedInvoiceId" IS NULL''')
        updates = []
        for r in pending:
            reason, kind = bankparse.classify(r["particulars"], rules)
            if bool(reason) != bool(r["excluded"]) or (reason or None) != (r["reason"] or None) or kind != r["rtype"]:
                updates.append({"id": r["id"], "excluded": bool(reason), "reason": reason, "rtype": kind})
        if updates:
            db.execute(text(f'UPDATE {TABLE} SET excluded=:excluded, "excludeReason"=:reason, "receiptType"=:rtype WHERE id=:id'), updates)
        changed = len(updates)
    _audit(db, user, "RECONCILIATION_RULES_SAVED", f"exclude={len(rules['exclude'])}, discountingPayers={len(rules['discountingPayers'])}, reapplied={changed}")
    db.commit()
    return {**rules, "reapplied": changed}


@router.get("/reconciliation/excluded")
def excluded_credits(start: str | None = None, end: str | None = None, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Everything the exclusion rules dropped, so nothing disappears silently."""
    _require_accounts(user)
    try:
        d_start = date.fromisoformat(start) if start else date(2000, 1, 1)
        d_end = date.fromisoformat(end) if end else date(2100, 1, 1)
    except ValueError:
        raise HTTPException(400, "start and end must be YYYY-MM-DD")
    rows = _rows(db, f'''SELECT id, "receiptDate" AS d, bank, particulars, amount, "excludeReason" AS reason, utr, "sourceFile" AS src
            FROM {TABLE} WHERE excluded=true AND "receiptDate" BETWEEN :s AND :e ORDER BY "receiptDate" DESC, amount DESC LIMIT 2000''',
               {"s": d_start, "e": d_end})
    out = [{"id": r["id"], "receiptDate": r["d"].isoformat(), "bank": r["bank"], "particulars": r["particulars"], "amount": _num(r["amount"]),
            "reason": r["reason"], "utr": r["utr"], "sourceFile": r["src"]} for r in rows]
    return {"rows": out, "count": len(out), "amount": round(sum(r["amount"] for r in out), 2)}


@router.post("/reconciliation/{receipt_id}/exclusion")
def set_exclusion(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Bring a wrongly excluded credit back into reconciliation, or exclude one by hand."""
    _require_accounts(user)
    row = _one(db, f'SELECT id, excluded, status, "allocatedInvoiceId" AS inv FROM {TABLE} WHERE id=:id', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    exclude = bool(body.get("excluded"))
    if exclude and row["inv"]:
        raise HTTPException(400, "This receipt is already allocated to an invoice. Undo it first.")
    db.execute(text(f'''UPDATE {TABLE} SET excluded=:e, "excludeReason"=:reason WHERE id=:id'''),
               {"e": exclude, "reason": (str(body.get("reason") or "Excluded by user")[:200] if exclude else None), "id": receipt_id})
    _audit(db, user, "RECONCILIATION_EXCLUSION", f"{receipt_id}: excluded={exclude}")
    db.commit()
    return {"id": receipt_id, "excluded": exclude}


# ---------------------------------------------------------------------------------------------
# Allocation inside the module's own invoice list
# ---------------------------------------------------------------------------------------------
def _release_allocation(db, row) -> None:
    """Undo the invoices mapped to a receipt (the system's invoices are untouched; only this module's links are removed)."""
    db.execute(text(f'DELETE FROM {ALLOCATION} WHERE "receiptId"=:id'), {"id": row["id"]})
    db.execute(text(f'''UPDATE {TABLE} SET "allocatedInvoiceId"=NULL, "allocatedInvoiceNumber"=NULL, "allocatedAmount"=NULL WHERE id=:id'''), {"id": row["id"]})


def _allocations_of(db, receipt_ids):
    out: dict[str, list[dict]] = {}
    if receipt_ids:
        for a in _rows(db, f'''SELECT "receiptId" AS rid, "invoiceId" AS iid, "invoiceNumber" AS number, amount, "mappedByName" AS by, "mappedAt" AS at
                FROM {ALLOCATION} WHERE "receiptId" = ANY(:ids) ORDER BY "mappedAt", "invoiceNumber"''', {"ids": list(receipt_ids)}):
            out.setdefault(a["rid"], []).append(a)
    return out


def _write_allocations(db, user, receipt_id, receipt_amount: Decimal, customer_id, items) -> list[dict]:
    """Replace the invoices mapped to one receipt. items = [{invoiceNumber, amount}]. Each amount must fit the invoice's
    open balance (before this receipt) and the total must not exceed the receipt."""
    wanted: dict[str, Decimal] = {}
    for it in items or []:
        number = str(it.get("invoiceNumber") or "").strip()
        try:
            amount = Decimal(str(it.get("amount"))).quantize(Decimal("0.01"))
        except Exception:
            raise HTTPException(400, f"Amount for invoice {number or '?'} is not a number.")
        if not number or amount <= 0:
            raise HTTPException(400, "Each mapped invoice needs an invoice number and an amount above zero.")
        wanted[number.upper()] = wanted.get(number.upper(), Decimal("0")) + amount
    total = sum(wanted.values(), Decimal("0"))
    if total > receipt_amount + Decimal("0.005"):
        raise HTTPException(400, f"The mapped amounts ({total:,.2f}) are more than the receipt ({receipt_amount:,.2f}).")
    resolved = []
    for number, amount in wanted.items():
        inv = _one(db, 'SELECT id, "invoiceNumber" AS number, "isPaid" AS is_paid FROM public."Invoice" WHERE "customerId"=:c AND upper("invoiceNumber")=:n LIMIT 1',
                   {"c": customer_id, "n": number})
        if not inv:
            raise HTTPException(404, f"Invoice {number} does not belong to this customer.")
        available = _effective_outstanding(db, inv["id"], exclude_receipt=receipt_id)
        if inv["is_paid"] or available <= PAID_LIMIT:
            raise HTTPException(400, f"Invoice {inv['number']} is already paid.")
        if amount > available + Decimal("0.005"):
            raise HTTPException(400, f"Invoice {inv['number']} has only {available:,.2f} outstanding.")
        resolved.append((inv, amount))
    db.execute(text(f'DELETE FROM {ALLOCATION} WHERE "receiptId"=:id'), {"id": receipt_id})
    name = user.get("name") or user.get("username")
    for inv, amount in resolved:
        db.execute(text(f'''INSERT INTO {ALLOCATION} (id,"receiptId","invoiceId","invoiceNumber",amount,"mappedById","mappedByName","mappedAt")
                VALUES (:id,:r,:i,:n,:a,:u,:nm,now())'''), {"id": _id(), "r": receipt_id, "i": inv["id"], "n": inv["number"], "a": amount, "u": user["id"], "nm": name})
    summary = ", ".join(inv["number"] for inv, _ in resolved) or None
    db.execute(text(f'''UPDATE {TABLE} SET "allocatedInvoiceId"=:iid, "allocatedInvoiceNumber"=:nums, "allocatedAmount"=:total WHERE id=:id'''),
               {"iid": resolved[0][0]["id"] if resolved else None, "nums": summary, "total": total if resolved else None, "id": receipt_id})
    return [{"invoiceNumber": inv["number"], "amount": float(amount)} for inv, amount in resolved]


def _open_invoices(db, customer_ids, marked_numbers):
    """{customerId: [invoice, ...]} - open invoices, oldest due first, plus any invoice already marked here."""
    out: dict[str, list[dict]] = {}
    if not customer_ids:
        return out

    def invoice_dict(inv):
        return {"id": inv["id"], "invoiceNumber": inv["number"], "dueDate": inv["due"].date().isoformat() if inv["due"] else None,
                "outstanding": _num(inv["outstanding"]), "isPaid": bool(inv["is_paid"]) or _num(inv["outstanding"]) <= 0.004}
    sql = _INVOICE_SQL.format(exclude="", where='i."customerId" = ANY(:cids) AND i."isPaid"=false') + ' WHERE t.outstanding > 0.004 ORDER BY t.due ASC NULLS LAST'
    for inv in _rows(db, sql, {"cids": customer_ids}):
        out.setdefault(str(inv["cid"]), []).append(invoice_dict(inv))
    if marked_numbers:
        sql = _INVOICE_SQL.format(exclude="", where='i."customerId" = ANY(:cids) AND i."invoiceNumber" = ANY(:nums)')
        for inv in _rows(db, sql, {"cids": customer_ids, "nums": marked_numbers}):
            bucket = out.setdefault(str(inv["cid"]), [])
            if not any(x["invoiceNumber"] == inv["number"] for x in bucket):
                bucket.append(invoice_dict(inv))
    return out


@router.get("/reconciliation/daily")
def reconciliation_daily(request_date: str | None = None, start: str | None = None, end: str | None = None,
                         db: Session = Depends(get_db), user=Depends(_require_user)):
    """Credits for ONE day (request_date), a date range (start / end), or - with none of them - every uploaded date."""
    names = _visible_salesman_names(user)
    scope_sql, scope_params = _scope(names)
    if not table_exists(db):
        return {"date": None, "prevDate": None, "nextDate": None, "summary": {}, "rows": [], "groups": [], "empty": True, "dates": []}
    try:
        single = date.fromisoformat(request_date) if request_date else None
        d_start = date.fromisoformat(start) if start else date(2000, 1, 1)
        d_end = date.fromisoformat(end) if end else date(2100, 1, 1)
    except ValueError:
        raise HTTPException(400, "dates must be YYYY-MM-DD")
    if single:
        d_start = d_end = single
    # Per-date counts (inside the person's scope) so the page can show what each statement date holds.
    dates = [{"date": r["d"].isoformat(), "count": int(r["n"]), "amount": round(_num(r["amt"]), 2)} for r in _rows(db, f'''SELECT r."receiptDate" AS d, COUNT(*) AS n, SUM(r.amount) AS amt
            FROM {TABLE} r WHERE r.excluded=false AND {scope_sql} GROUP BY r."receiptDate" ORDER BY r."receiptDate" DESC''', scope_params)]
    target = single or (d_end if d_end != date(2100, 1, 1) else None) or (date.fromisoformat(dates[0]["date"]) if dates else _business_today())
    nav = _one(db, f'''SELECT (SELECT MAX(r."receiptDate") FROM {TABLE} r WHERE r."receiptDate" < :d AND r.excluded=false AND {scope_sql}) AS prev_d,
            (SELECT MIN(r."receiptDate") FROM {TABLE} r WHERE r."receiptDate" > :d AND r.excluded=false AND {scope_sql}) AS next_d''',
               {**scope_params, "d": target})
    receipts = _rows(db, f'''SELECT r.id, r."receiptDate" AS receipt_date, r.bank, r.particulars, r.amount, r."companyName" AS company,
            r."customerKey" AS customer_id, r."customerName" AS customer_name, r.salesman, r."invoiceRefs" AS refs, r.status,
            r."statementType" AS statement_type, r."decidedByName" AS decided_by, r."decidedAt" AS decided_at, r."sourceFile" AS source_file,
            r."allocatedInvoiceNumber" AS alloc_no, r."allocatedAmount" AS alloc_amount, r."allocatedInvoiceId" AS alloc_id,
            r.utr, r."receiptType" AS rtype, r."salespersonStatus" AS sp_status, r."salespersonByName" AS sp_by, r."salespersonAt" AS sp_at
        FROM {TABLE} r
        WHERE r."receiptDate" BETWEEN :s AND :e AND r.excluded=false AND {scope_sql} ORDER BY r."receiptDate" DESC, r.amount DESC''',
               {**scope_params, "s": d_start, "e": d_end})

    # Receipts still without a customer get another go against the current invoice list.
    if any(not r["customer_id"] for r in receipts) and _rematch_unmatched(db):
        db.commit()
        for r in _rows(db, f'SELECT id, "customerKey" AS ck, "customerName" AS cn, salesman FROM {TABLE} WHERE id = ANY(:ids)',
                       {"ids": [x["id"] for x in receipts if not x["customer_id"]]}):
            for x in receipts:
                if x["id"] == r["id"] and r["ck"]:
                    x["customer_id"], x["customer_name"], x["salesman"] = r["ck"], r["cn"], r["salesman"]

    customer_ids = sorted({str(r["customer_id"]) for r in receipts if r["customer_id"]})
    alloc_by_receipt = _allocations_of(db, [r["id"] for r in receipts])
    marked = sorted({a["number"] for lst in alloc_by_receipt.values() for a in lst})
    open_by_customer = _open_invoices(db, customer_ids, marked)

    rows, totals = [], {"receipts": 0, "amount": 0.0, "approved": 0, "approvedAmount": 0.0,
                        "pending": 0, "pendingAmount": 0.0, "rejected": 0, "rejectedAmount": 0.0,
                        "spPending": 0, "spAccepted": 0, "spRejected": 0}
    for r in receipts:
        amount = _num(r["amount"])
        refs = [x for x in (r["refs"] or "").split(",") if x]
        cid = str(r["customer_id"]) if r["customer_id"] else None
        open_invoices = [i for i in open_by_customer.get(cid, []) if not i["isPaid"]] if cid else []
        candidates = _candidates(open_invoices, refs, amount)
        open_numbers = {i["invoiceNumber"].upper() for i in open_invoices}
        closed_refs = [x for x in refs if x.upper() not in open_numbers]
        status = r["status"]
        totals["receipts"] += 1
        totals["amount"] += amount
        key = status.lower()
        if key == "approved":
            if r["alloc_id"]:        # the accepted figure is what was actually allocated to an invoice
                totals["approved"] += 1
                totals["approvedAmount"] += _num(r["alloc_amount"])
        elif key in ("pending", "rejected"):
            totals[key] += 1
            totals[f"{key}Amount"] += amount
        sp = (r["sp_status"] or "PENDING")
        totals["sp" + sp.capitalize()] = totals.get("sp" + sp.capitalize(), 0) + 1
        can_edit = (names is None) or bool(r["salesman"] and r["salesman"].lower() in [n.lower() for n in names])
        mine = alloc_by_receipt.get(r["id"], [])
        mine_by_no = {a["number"].upper(): a for a in mine}
        reason_by_no = {c["invoiceNumber"].upper(): c["reason"] for c in candidates}
        choices = []
        for inv in (open_by_customer.get(cid, []) if cid else []):
            m = mine_by_no.get(inv["invoiceNumber"].upper())
            if inv["isPaid"] and not m:
                continue
            choices.append({"invoiceNumber": inv["invoiceNumber"], "dueDate": inv["dueDate"],
                            "outstanding": round(inv["outstanding"] + (_num(m["amount"]) if m else 0), 2),
                            "mappedAmount": _num(m["amount"]) if m else None, "hint": reason_by_no.get(inv["invoiceNumber"].upper())})
        rows.append({
            "invoices": choices, "hasInvoices": bool(choices),
            "allocations": [{"invoiceNumber": a["number"], "amount": _num(a["amount"]), "mappedBy": a["by"], "mappedAt": a["at"].isoformat() if a["at"] else None} for a in mine],
            "mappedBy": mine[0]["by"] if mine else None,
            "id": r["id"], "receiptDate": r["receipt_date"].isoformat() if r["receipt_date"] else None,
            "bank": r["bank"], "particulars": r["particulars"], "amount": amount,
            "companyName": r["company"], "customerId": cid, "customerName": r["customer_name"],
            "matched": bool(cid), "salesman": r["salesman"], "status": status,
            "statementType": r["statement_type"], "candidates": candidates,
            "candidateCoverage": round(sum(c["outstanding"] for c in candidates), 2),
            "closedInvoiceRefs": closed_refs,
            "allocatedInvoiceNumber": r["alloc_no"], "allocatedAmount": _num(r["alloc_amount"]) if r["alloc_amount"] is not None else None,
            "allocationId": r["alloc_id"], "canDecide": can_edit, "canEdit": can_edit,
            "decidedBy": r["decided_by"], "decidedAt": r["decided_at"].isoformat() if r["decided_at"] else None,
            "utr": r["utr"], "type": r["rtype"],
            "salespersonStatus": sp, "salespersonBy": r["sp_by"], "salespersonAt": r["sp_at"].isoformat() if r["sp_at"] else None,
            "suggestedInvoice": ({"invoiceNumber": candidates[0]["invoiceNumber"], "reason": candidates[0]["reason"],
                                  "outstanding": candidates[0]["outstanding"]} if candidates and not r["alloc_no"] else None),
        })

    # One group per customer (unmatched receipts group by company name), with that customer's invoices.
    groups: dict[str, dict] = {}
    for row in rows:
        key = f"c:{row['customerId']}" if row["customerId"] else f"n:{(row['companyName'] or row['particulars'] or '').lower()}"
        g = groups.get(key)
        if g is None:
            g = groups[key] = {"key": key, "customerId": row["customerId"], "customerName": row["customerName"],
                               "companyName": row["companyName"], "salesman": row["salesman"], "canDecide": False,
                               "amount": 0.0, "approvedAmount": 0.0, "pendingAmount": 0.0, "rejectedAmount": 0.0,
                               "receipts": [], "invoices": []}
        g["receipts"].append(row)
        g["amount"] += row["amount"]
        g["canDecide"] = g["canDecide"] or row["canDecide"]
        if row["status"] == "APPROVED":
            if row["allocationId"]:
                g["approvedAmount"] += _num(row["allocatedAmount"])
        elif row["status"] in ("PENDING", "REJECTED"):
            g[f"{row['status'].lower()}Amount"] += row["amount"]
    for g in groups.values():
        statuses = {r["status"] for r in g["receipts"]}
        g["status"] = statuses.pop() if len(statuses) == 1 else "MIXED"
        if g["customerId"]:
            marks = {}
            for r in g["receipts"]:
                for a in r["allocations"]:
                    marks.setdefault(a["invoiceNumber"], (r, a))
            for inv in open_by_customer.get(g["customerId"], []):
                mark = marks.get(inv["invoiceNumber"])
                g["invoices"].append({**inv, "markedReceiptId": mark[0]["id"] if mark else None,
                                      "markedAmount": mark[1]["amount"] if mark else None})
        g["unmarkedReceiptIds"] = [r["id"] for r in g["receipts"] if not r["allocatedInvoiceNumber"] and r["status"] != "REJECTED"]
        for k in ("amount", "approvedAmount", "pendingAmount", "rejectedAmount"):
            g[k] = round(g[k], 2)
    group_list = sorted(groups.values(), key=lambda g: -g["amount"])
    for k in ("amount", "approvedAmount", "pendingAmount", "rejectedAmount"):
        totals[k] = round(totals[k], 2)
    return {"date": target.isoformat(), "mode": "day" if single else "range", "start": None if d_start.year == 2000 else d_start.isoformat(),
            "end": None if d_end.year == 2100 else d_end.isoformat(), "dates": dates,
            "prevDate": nav["prev_d"].isoformat() if nav["prev_d"] else None,
            "nextDate": nav["next_d"].isoformat() if nav["next_d"] else None,
            "summary": totals, "rows": rows, "groups": group_list, "empty": not rows}


def _receipt_for_mapping(db, user, receipt_id):
    row = _one(db, f'''SELECT id, salesman, status, amount, "customerKey" AS ck, "allocatedInvoiceId" AS inv, excluded FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    if row["excluded"]:
        raise HTTPException(400, "This credit is excluded from sales collections. Include it first.")
    _assert_scope(user, row["salesman"])
    if not row["ck"]:
        raise HTTPException(400, "This receipt is not matched to a customer, so no invoice can be mapped to it.")
    if row["status"] == "REJECTED":
        raise HTTPException(400, "This receipt is rejected. Undo the rejection before mapping it.")
    return row


@router.post("/reconciliation/{receipt_id}/allocations")
def map_invoices(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Tick the invoices a receipt pays (accounts or the salesman of that customer). body.allocations = [{invoiceNumber, amount}];
    an empty list clears the mapping. The system's invoices are not changed."""
    row = _receipt_for_mapping(db, user, receipt_id)
    saved = _write_allocations(db, user, receipt_id, Decimal(str(row["amount"])), row["ck"], body.get("allocations") or [])
    if not saved and row["status"] == "APPROVED":
        db.execute(text(f"UPDATE {TABLE} SET status='PENDING' WHERE id=:id"), {"id": receipt_id})
    _audit(db, user, "RECONCILIATION_MAPPED", f"{receipt_id}: {', '.join(a['invoiceNumber'] + '=' + str(a['amount']) for a in saved) or 'cleared'}")
    db.commit()
    total = round(sum(a["amount"] for a in saved), 2)
    return {"id": receipt_id, "allocations": saved, "mapped": total, "unmapped": round(_num(row["amount"]) - total, 2)}


@router.post("/reconciliation/{receipt_id}/mark-payment")
def mark_payment(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Accept (approve) a receipt using the invoices already mapped to it. With body.invoiceNumber and nothing mapped yet, that
    invoice is mapped first (up to what is outstanding). The system's invoices are not changed."""
    row = _receipt_for_mapping(db, user, receipt_id)
    invoice_number = str(body.get("invoiceNumber") or "").strip()
    has_mapping = bool(row["inv"])
    if not has_mapping:
        if not invoice_number:
            raise HTTPException(400, "Map the receipt to at least one invoice first.")
        inv = _one(db, 'SELECT id FROM public."Invoice" WHERE "customerId"=:c AND upper("invoiceNumber")=upper(:n) LIMIT 1', {"c": row["ck"], "n": invoice_number})
        if not inv:
            raise HTTPException(404, "Invoice not found for this customer.")
        available = _effective_outstanding(db, inv["id"])
        if available <= PAID_LIMIT:
            raise HTTPException(400, "This invoice is already paid.")
        _write_allocations(db, user, receipt_id, Decimal(str(row["amount"])), row["ck"],
                           [{"invoiceNumber": invoice_number, "amount": min(Decimal(str(row["amount"])), available)}])
    db.execute(text(f'''UPDATE {TABLE} SET status='APPROVED', "decidedById"=:uid, "decidedByName"=:name, "decidedAt"=now() WHERE id=:id'''),
               {"uid": user["id"], "name": user.get("name") or user.get("username"), "id": receipt_id})
    _audit(db, user, "RECONCILIATION_ACCEPTED", f"{receipt_id} accepted")
    db.commit()
    done = _one(db, f'SELECT "allocatedInvoiceNumber" AS nums, "allocatedAmount" AS amt FROM {TABLE} WHERE id=:id', {"id": receipt_id})
    applied = _num(done["amt"])
    return {"id": receipt_id, "status": "APPROVED", "invoiceNumber": done["nums"], "applied": applied, "unapplied": round(_num(row["amount"]) - applied, 2)}


@router.patch("/reconciliation/{receipt_id}")
def edit_receipt(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Edit a receipt; if it is allocated, keep its allocation within what the invoice still owes."""
    row = _one(db, f'''SELECT id, salesman, amount, "receiptDate" AS receipt_date, "allocatedInvoiceId" AS inv_id,
            "allocatedAmount" AS allocated_amount FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    _assert_scope(user, row["salesman"])
    try:
        receipt_amount = Decimal(str(body.get("amount", row["amount"]))).quantize(Decimal("0.01"))
    except Exception:
        raise HTTPException(400, "Payment amount must be a valid number")
    if receipt_amount <= Decimal("0"):
        raise HTTPException(400, "Payment amount must be greater than zero")
    raw_date = body.get("receiptDate") or (row["receipt_date"].isoformat() if row["receipt_date"] else None)
    try:
        receipt_date = date.fromisoformat(str(raw_date)[:10])
    except (TypeError, ValueError):
        raise HTTPException(400, "Payment date must be YYYY-MM-DD")

    allocated_amount = None
    if row["inv_id"]:
        db.execute(text(f'UPDATE {TABLE} SET amount=:amount, "receiptDate"=:d WHERE id=:id'), {"amount": receipt_amount, "d": receipt_date, "id": receipt_id})
        current = _allocations_of(db, [receipt_id]).get(receipt_id, [])
        excess = sum((Decimal(str(a["amount"])) for a in current), Decimal("0")) - receipt_amount
        for a in reversed(current):          # a smaller receipt gives back the surplus from the last invoice mapped
            if excess <= 0:
                break
            cut = min(excess, Decimal(str(a["amount"])))
            left = Decimal(str(a["amount"])) - cut
            if left > 0:
                db.execute(text(f'UPDATE {ALLOCATION} SET amount=:a WHERE "receiptId"=:r AND "invoiceId"=:i'), {"a": left, "r": receipt_id, "i": a["iid"]})
            else:
                db.execute(text(f'DELETE FROM {ALLOCATION} WHERE "receiptId"=:r AND "invoiceId"=:i'), {"r": receipt_id, "i": a["iid"]})
            excess -= cut
        left_rows = _allocations_of(db, [receipt_id]).get(receipt_id, [])
        allocated_amount = sum((Decimal(str(a["amount"])) for a in left_rows), Decimal("0"))
        db.execute(text(f'''UPDATE {TABLE} SET "allocatedAmount"=:alloc, "allocatedInvoiceNumber"=:nums, "allocatedInvoiceId"=:iid WHERE id=:id'''),
                   {"alloc": allocated_amount if left_rows else None, "nums": ", ".join(a["number"] for a in left_rows) or None,
                    "iid": left_rows[0]["iid"] if left_rows else None, "id": receipt_id})
    else:
        db.execute(text(f'UPDATE {TABLE} SET amount=:amount, "receiptDate"=:d WHERE id=:id'), {"amount": receipt_amount, "d": receipt_date, "id": receipt_id})
    _audit(db, user, "RECONCILIATION_EDITED", f"{receipt_id}: amount={receipt_amount}, allocated={allocated_amount}, date={receipt_date.isoformat()}")
    db.commit()
    updated = bool(row["inv_id"])
    return {"success": True, "id": receipt_id, "amount": float(receipt_amount),
            "allocatedAmount": float(allocated_amount) if allocated_amount is not None else None,
            "receiptDate": receipt_date.isoformat(), "paymentUpdated": updated,
            "message": "Receipt and its invoice allocation updated." if updated else "Receipt details saved. Accept it against an invoice to allocate it."}


@router.post("/reconciliation/{receipt_id}/decision")
def decide_receipt(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    action = str(body.get("action") or "").lower()
    if action not in STATUS_FOR_ACTION:
        raise HTTPException(400, "action must be approve, reject or reset")
    row = _one(db, f'''SELECT id, salesman, status, amount, "allocatedInvoiceId", "allocatedAmount", excluded FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    if row["excluded"]:
        raise HTTPException(400, "This credit is excluded from sales collections. Include it first.")
    _assert_scope(user, row["salesman"])
    new_status = STATUS_FOR_ACTION[action]
    if action in ("reject", "reset"):
        _release_allocation(db, row)
    db.execute(text(f'''UPDATE {TABLE} SET status=:status, "decidedById"=:uid, "decidedByName"=:name, "decidedAt"=now()
        WHERE id=:id'''), {"status": new_status, "uid": user["id"], "name": user.get("name") or user.get("username"), "id": receipt_id})
    _audit(db, user, "RECONCILIATION_DECISION", f"{receipt_id}: {row['status']} -> {new_status} amount={row['amount']}")
    db.commit()
    return {"id": receipt_id, "status": new_status, "amount": _num(row["amount"])}


@router.post("/reconciliation/{receipt_id}/salesperson")
def salesperson_decision(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """The salesperson's own acknowledgement of a receipt. Independent of the accounts action: it never allocates anything."""
    action = str(body.get("action") or "").lower()
    if action not in SALESPERSON_ACTIONS:
        raise HTTPException(400, "action must be accept, reject or reset")
    row = _one(db, f'SELECT id, salesman, excluded, "salespersonStatus" AS sp FROM {TABLE} WHERE id=:id', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    if row["excluded"]:
        raise HTTPException(400, "This credit is excluded from sales collections.")
    _assert_scope(user, row["salesman"])
    status = SALESPERSON_ACTIONS[action]
    db.execute(text(f'''UPDATE {TABLE} SET "salespersonStatus"=:s, "salespersonById"=:uid, "salespersonByName"=:name,
            "salespersonAt"=CASE WHEN :s='PENDING' THEN NULL ELSE now() END WHERE id=:id'''),
               {"s": status, "uid": user["id"], "name": user.get("name") or user.get("username"), "id": receipt_id})
    _audit(db, user, "RECONCILIATION_SALESPERSON", f"{receipt_id}: {row['sp']} -> {status}")
    db.commit()
    return {"id": receipt_id, "salespersonStatus": status}


# ---------------------------------------------------------------------------------------------
# Consolidated Excel
# ---------------------------------------------------------------------------------------------
EXPORT_COLUMNS = ["BANK", "Date", "Particulars", "UTR", "AMT", "IN CR", "Month", "Weekly", "TYPE", "Customer", "Sales person",
                  "Invoice", "Invoice due date", "Invoice outstanding", "Allocated amount", "Mapping", "Mapped by", "Accounts status",
                  "Sales person accepted", "Source file"]


@router.get("/reconciliation/export")
def export_consolidated(start: str | None = None, end: str | None = None, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Consolidated Excel. Sheet 'Consolidated': credits whose customer is in the system and has invoices - one line per invoice
    mapped (or suggested) with customer, sales person, UTR, invoice, amounts and status; AMT is on the first line of a credit only,
    so the TOTAL is not double counted. 'Unmatched': the other credits. 'Excluded': dropped by the rules (accounts / admin only)."""
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment

    try:
        d_start = date.fromisoformat(start) if start else date(2000, 1, 1)
        d_end = date.fromisoformat(end) if end else date(2100, 1, 1)
    except ValueError:
        raise HTTPException(400, "start and end must be YYYY-MM-DD")
    if not table_exists(db):
        raise HTTPException(404, "No bank statements have been uploaded yet.")
    names = _visible_salesman_names(user)
    scope_sql, scope_params = _scope(names)
    receipts = _rows(db, f'''SELECT r.id, r."receiptDate" AS d, r.bank, r.particulars, r.amount, r.utr, r."receiptType" AS rtype,
            r."customerKey" AS cid, r."customerName" AS cname, r.salesman, r.status, r."invoiceRefs" AS refs, r."companyName" AS company,
            r."salespersonStatus" AS sp, r."salespersonByName" AS sp_by, r."sourceFile" AS src
        FROM {TABLE} r WHERE r.excluded=false AND r."receiptDate" BETWEEN :s AND :e AND {scope_sql}
        ORDER BY r."receiptDate", r.bank, r.amount DESC''', {**scope_params, "s": d_start, "e": d_end})
    allocs = _allocations_of(db, [r["id"] for r in receipts])
    marked = sorted({a["number"] for lst in allocs.values() for a in lst})
    open_by_customer = _open_invoices(db, sorted({str(r["cid"]) for r in receipts if r["cid"]}), marked)
    due_by = {(cid, inv["invoiceNumber"].upper()): inv for cid, lst in open_by_customer.items() for inv in lst}

    wb = Workbook()
    ws = wb.active
    ws.title = "Consolidated"
    head_fill = PatternFill("solid", fgColor="1F3864")

    def header(sheet, titles):
        for c, h in enumerate(titles, 1):
            cell = sheet.cell(row=1, column=c, value=h)
            cell.font, cell.fill, cell.alignment = Font(bold=True, color="FFFFFF"), head_fill, Alignment(horizontal="center", wrap_text=True)
    header(ws, EXPORT_COLUMNS)
    other = []
    n = 1
    for r in receipts:
        amount = _num(r["amount"])
        cid = str(r["cid"]) if r["cid"] else None
        mine = allocs.get(r["id"], [])
        usable = [i for i in open_by_customer.get(cid, []) if not i["isPaid"]] if cid else []
        if not cid or (not usable and not mine):
            other.append((r, "Customer not matched to the system" if not cid else "Customer matched, no open invoice"))
            continue
        lines = []                       # (invoice, due, outstanding, allocated, mapping)
        if mine:
            for a in mine:
                inv = due_by.get((cid, a["number"].upper()))
                lines.append((a["number"], inv["dueDate"] if inv else None, inv["outstanding"] if inv else None, _num(a["amount"]), "Mapped", a["by"]))
        else:
            cands = _candidates(usable, [x for x in (r["refs"] or "").split(",") if x], amount)
            for c in cands[:1] or [None]:
                lines.append((c["invoiceNumber"], c["dueDate"], c["outstanding"], None, f"Suggested - {c['reason']}", None) if c else ("", None, None, None, "No suggestion", None))
        for k, (number, due, out, alloc, mapping, by) in enumerate(lines):
            n += 1
            ws.append([bankparse.BANK_LABEL.get(r["bank"], r["bank"]), r["d"], r["particulars"], r["utr"] or "", amount if k == 0 else None, None,
                       f"{r['d']:%b}'{r['d']:%y}", bankparse.week_label(r["d"]), r["rtype"] or "REGULAR", r["cname"] or "", r["salesman"] or "",
                       number, date.fromisoformat(due) if due else None, out, alloc, mapping, by or "-", r["status"].title(),
                       r["sp_by"] if r["sp"] == "ACCEPTED" and r["sp_by"] else "-", r["src"] or ""])
            ws.cell(row=n, column=2).number_format = "dd-mmm-yyyy"
            ws.cell(row=n, column=13).number_format = "dd-mmm-yyyy"
            for col in (5, 14, 15):
                ws.cell(row=n, column=col).number_format = "#,##0.00"
            if k == 0:
                ws.cell(row=n, column=6, value=f"=E{n}/10000000").number_format = "0.0000"
    total = n + 1
    ws.cell(row=total, column=1, value="TOTAL").font = Font(bold=True)
    for col, letter in ((5, "E"), (6, "F"), (15, "O")):
        c = ws.cell(row=total, column=col, value=f"=SUM({letter}2:{letter}{max(n, 2)})")
        c.font, c.number_format = Font(bold=True), ("0.0000" if col == 6 else "#,##0.00")
    ws.freeze_panes = "A2"
    for col, width in zip("ABCDEFGHIJKLMNOPQRST", (11, 12, 60, 24, 15, 10, 9, 11, 12, 30, 16, 12, 14, 16, 16, 26, 16, 14, 18, 28)):
        ws.column_dimensions[col].width = width
    ws.auto_filter.ref = f"A1:T{max(n, 1)}"

    if other:
        un = wb.create_sheet("Unmatched")
        header(un, ["BANK", "Date", "Particulars", "UTR", "AMT", "Company read from narration", "Why", "Source file"])
        for r, why in other:
            un.append([bankparse.BANK_LABEL.get(r["bank"], r["bank"]), r["d"], r["particulars"], r["utr"] or "", _num(r["amount"]), r["company"] or "", why, r["src"] or ""])
        for row in un.iter_rows(min_row=2):
            row[1].number_format, row[4].number_format = "dd-mmm-yyyy", "#,##0.00"
        for col, width in zip("ABCDEFGH", (11, 12, 60, 24, 15, 30, 34, 28)):
            un.column_dimensions[col].width = width
        un.freeze_panes = "A2"

    if names is None:   # exclusions are not tied to a salesman, so only accounts / admin see them
        ex = wb.create_sheet("Excluded")
        header(ex, ["BANK", "Date", "Particulars", "UTR", "AMT", "Reason", "Source file"])
        for r in _rows(db, f'''SELECT "receiptDate" AS d, bank, particulars, utr, amount, "excludeReason" AS reason, "sourceFile" AS src
                FROM {TABLE} WHERE excluded=true AND "receiptDate" BETWEEN :s AND :e ORDER BY "receiptDate", amount DESC''', {"s": d_start, "e": d_end}):
            ex.append([bankparse.BANK_LABEL.get(r["bank"], r["bank"]), r["d"], r["particulars"], r["utr"] or "", _num(r["amount"]), r["reason"] or "", r["src"] or ""])
        for row in ex.iter_rows(min_row=2):
            row[1].number_format, row[4].number_format = "dd-mmm-yyyy", "#,##0.00"
        for col, width in zip("ABCDEFG", (11, 12, 60, 24, 15, 30, 28)):
            ex.column_dimensions[col].width = width
        ex.freeze_panes = "A2"

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)
    label = f"{d_start:%d%b%Y}_{d_end:%d%b%Y}" if start and end else "all"
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": f'attachment; filename="Reconciliation_consolidated_{label}.xlsx"'})
