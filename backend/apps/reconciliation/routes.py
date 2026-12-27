"""Reconcillation tab API - accounts-team module.

Accounts uploads the bank statements (YES / Kotak / RBL / ICICI / HSBC) in Master Data. Every line is kept (Payments > Bank
Statement); debits and internal transfers (rules, or a credit whose UTR is also a debit) are filtered out, and the remaining
credits are the receipts to reconcile: matched to a customer, then to the SYSTEM's invoices (read-only) by accounts, with the
salesperson's own approval alongside. The module writes only to its own ``recon`` schema (see store.py): accepting a receipt
records an allocation there and never changes the system's Invoice, Payment or Customer tables. The consolidated Excel
(same layout as the accounts team's own workbook) can be downloaded after each upload.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import time
from datetime import date, datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from io import BytesIO

from fastapi import APIRouter, Body, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import text
from sqlalchemy.orm import Session

from core.settings import settings as app_settings
# Only the login (who is calling) and the database connection come from the shared application.
from core.common import _require_user, _upload_accounts, get_db
from apps.reconciliation import banks as bankparse, matching, balances, collected, ledger
from apps.reconciliation import parties as party_rules
from apps.reconciliation import holds, voucher_sheet, allocate
from apps.reconciliation.namematch import clean_sender, loose_key, spelled, tokens as name_tokens
from apps.reconciliation import company as company_match
from apps.reconciliation.namematch import safe_match, names_several, loose_key
from apps.reconciliation.parser import parse_statement_rows, name_key, match_customer, extract_company, invoice_refs, dedupe_key
from apps.reconciliation.consolidated import build_consolidated_workbook, build_statement_workbook, utr_or_remark
from apps.reconciliation import kinds, utrmap, utrflow
from apps.reconciliation.document_types import invoice_document_type_sql
from apps.reconciliation.cache import bump_version, cached_read
from apps.reconciliation.store import (TABLE, ALLOCATION, LINE, CHEQUE, table_exists, load_rules, save_rules, remember_own_names, audit as _audit,
                                       new_id as _id, load_aliases, save_alias, load_sender_memory, save_sender_memory, load_profile, save_profile, log_suggestion, load_payer_kinds, save_payer_kind, create_payment_hold, active_holds_by_customer, load_statement_range, save_statement_range, one_of as _one, rows_of as _rows, num as _num)

router = APIRouter(tags=['Reconciliation'])
MAX_CANDIDATES = 8
MAX_UPLOAD_BYTES = 120 * 1024 * 1024
MAX_STATEMENT_ROWS = 50000                 # lines sent to the Bank Statement table, which sorts and filters them in the browser
STATEMENT_SUFFIXES = (".csv", ".xls", ".xlsx", ".xlsm")
STATUS_FOR_ACTION = {"approve": "APPROVED", "reject": "REJECTED", "reset": "PENDING"}
SALESPERSON_ACTIONS = {"accept": "ACCEPTED", "reject": "REJECTED", "reset": "PENDING"}
PAID_LIMIT = Decimal("0.004")
ON_ACCOUNT_LABELS = ("GUJ", "MUM", "MAH")          # as written in the accounts team's voucher sheet: "ON ACC GUJ"
ON_ACCOUNT_SLACK = Decimal("1")                     # rupees of rounding that do not need an ON ACC line
NOTE_LIMIT = 300
INTERNAL_MIN_UTR = 8                       # shorter references are too weak to pair a credit with a debit
INTERNAL_PREFIX = "Internal transfer"


# ---------------------------------------------------------------------------------------------
# Scope and small helpers
# ---------------------------------------------------------------------------------------------
def _visible_salesman_names(user):
    """Names a SALESMAN login may see (its own name, alias or username). None = unrestricted.
    Taken from the login itself: the Collections Staff / mapping tables are not read."""
    if str(user.get("role") or "").upper() != "SALESMAN":
        return None
    return sorted({str(user.get(k) or "").strip() for k in ("name", "alias", "username")} - {""})


def _skey(value) -> str:
    """Same person whatever the quotes, spaces, dashes or the word BULK: '"AARTI KATKE"' == 'AARTI KATKE- BULK'."""
    key = re.sub(r"[^a-z0-9]+", "", str(value or "").casefold())
    return key[:-4] if key.endswith("bulk") and len(key) > 4 else key


_SKEY_SQL = "regexp_replace(regexp_replace(lower(COALESCE(r.salesman,'')),'[^a-z0-9]+','','g'),'(.)bulk$','\\1')"


def _scope(names):
    """SQL limiting receipts to the salesmen this login can see. None means everything."""
    if names is None:
        return "TRUE", {}
    if not names:
        return "FALSE", {}
    return f"{_SKEY_SQL} = ANY(:names)", {"names": sorted({_skey(n) for n in names} - {""})}


def _assert_scope(user, salesman):
    names = _visible_salesman_names(user)
    if names is not None and not (salesman and _skey(salesman) in {_skey(n) for n in names}):
        raise HTTPException(403, "This receipt belongs to a salesman outside your scope.")


def _require_accounts(user):
    if user.get("role") == "SALESMAN":
        raise HTTPException(403, "Bank statements and their rules are managed by accounts users or administrators.")


ADMIN_ROLES = ("ADMIN", "SUPER_ADMIN", "SUPERADMIN")


def _is_admin(user) -> bool:
    return str(user.get("role") or "").upper() in ADMIN_ROLES


def _require_admin(user):
    if not _is_admin(user):
        raise HTTPException(403, "Only an administrator or super administrator can do this.")


def _require_sales_side(user):
    """Mapping invoices and marking them paid / not paid is the sales team's call (admins may too); accounts only reviews."""
    if str(user.get("role") or "").upper() in ("ACCOUNTS", "ACCOUNTANT"):
        raise HTTPException(403, "Invoices are marked paid or not paid by the salesman. Accounts reviews them in Reconciliation -> Approved Invoices.")


def _business_today() -> date:
    return datetime.now(ZoneInfo(app_settings.business_timezone)).date()


def _candidates(open_invoices: list[dict], refs: list[str], amount: float) -> list[dict]:
    """Show only evidence-backed invoice suggestions; never fill a receipt with FIFO guesses."""
    picked, reason = matching.suggest(open_invoices, amount, refs)
    if not picked:
        return []
    by_number = {str(i["invoiceNumber"]).upper(): i for i in open_invoices}
    out = []
    for number, value in picked.items():
        invoice = by_number.get(str(number).upper())
        if invoice:
            out.append({"invoiceNumber": invoice["invoiceNumber"], "dueDate": invoice["dueDate"],
                        "outstanding": invoice["outstanding"], "suggestedAmount": round(value, 2), "reason": reason})
    return out[:MAX_CANDIDATES]


def _customer_context(db):
    """Customers and their salesman, read (read-only) from the system's Customer / Invoice data."""
    customers = [{"id": r["id"], "name": r["name"], "_key": name_key(r["name"]), "_open": bool(r["open_n"]), "_count": int(r["open_n"])} for r in _rows(db, f'''SELECT c.id, c.name,
            COALESCE(o.n, 0) AS open_n FROM public."Customer" c
            LEFT JOIN (SELECT i."customerId", COUNT(*) AS n FROM public."Invoice" i
                       WHERE i."isPaid"=false AND {invoice_document_type_sql("i")} GROUP BY i."customerId") o ON o."customerId" = c.id''')]
    index: dict = {}
    for c in customers:
        index.setdefault(c["_key"], []).append(c)
    salesman_by_customer = {str(r["cid"]): r["salesman"] for r in _rows(db, f'''SELECT DISTINCT ON ("customerId") "customerId" AS cid,
            i."extraFields"->>'Salesman' AS salesman FROM public."Invoice" i
            WHERE i."extraFields"->>'Salesman' IS NOT NULL AND i."extraFields"->>'Salesman' <> ''
              AND {invoice_document_type_sql("i")}
            ORDER BY i."customerId", i."invoiceDate" DESC NULLS LAST''')}
    return customers, index, salesman_by_customer


# Outstanding of a system invoice, less what has been mapped to it here since the system last updated that invoice
# (once the system's own figure is refreshed it already reflects the payment, so the mapping stops being deducted).
_INVOICE_SQL = f'''SELECT * FROM (
    SELECT i.id, i."customerId" AS cid, i."invoiceNumber" AS number, i."dueDate" AS due, i."invoiceDate" AS inv_date, i."invoiceAmount" AS inv_amount,
           CASE WHEN COALESCE(i."extraFields"->>'Taxable Value', i."extraFields"->>'Taxable Amount', i."extraFields"->>'Assessable Value') ~ '^[0-9]+([.][0-9]+)?$'
                THEN COALESCE(i."extraFields"->>'Taxable Value', i."extraFields"->>'Taxable Amount', i."extraFields"->>'Assessable Value')::numeric ELSE NULL END AS taxable_value,
           i."isPaid" AS is_paid,
           i."outstandingAmount" - COALESCE((SELECT SUM(a.amount) FROM {ALLOCATION} a JOIN {TABLE} r ON r.id = a."receiptId"
               WHERE a."invoiceId" = i.id AND r.status <> 'REJECTED' AND r.excluded = false
                 AND EXISTS (SELECT 1 FROM recon.payment_hold h WHERE h."receiptId"=r.id AND h."customerKey"=r."customerKey" AND h."activeAmount">0)
                 {{exclude}}), 0)
           + COALESCE((SELECT SUM(x.amount) FROM recon.hold_release x JOIN {ALLOCATION} a ON a."receiptId"=x."receiptId" AND a."invoiceId"=x."invoiceId"
               JOIN {TABLE} r ON r.id=a."receiptId" WHERE x."invoiceId"=i.id AND r.status <> 'REJECTED' AND r.excluded = false
                 AND EXISTS (SELECT 1 FROM recon.payment_hold h WHERE h."receiptId"=r.id AND h."customerKey"=r."customerKey" AND h."activeAmount">0)
                 {{exclude}}), 0) AS outstanding
    FROM public."Invoice" i WHERE {{where}} AND {{invoice_type}}) t'''


def _effective_outstanding(db, invoice_id, exclude_receipt=None) -> Decimal:
    sql = _INVOICE_SQL.format(exclude='AND a."receiptId" <> :ex' if exclude_receipt else '', where='i.id = :iid', invoice_type=invoice_document_type_sql("i"))
    row = _one(db, sql, {"iid": invoice_id, **({"ex": exclude_receipt} if exclude_receipt else {})})
    return Decimal(str(row["outstanding"] or 0)) if row else Decimal("0")


def _receipt_settlement_capacity(amount, discount_rate=0) -> Decimal:
    """Gross invoice settlement supported by a net bank credit after customer discount and standard 0.1% taxable-value TDS."""
    net = Decimal(str(amount or 0))
    rate = Decimal(str(discount_rate or 0)) / Decimal("100")
    if rate < 0 or rate >= 1:
        return net
    # TDS is 0.1% of taxable value; with the standard 18% GST assumption, net cash is 0.1%/1.18 below gross.
    tds_factor = Decimal("1") - (Decimal("0.001") / Decimal("1.18"))
    return (net / ((Decimal("1") - rate) * tds_factor)).quantize(Decimal("0.01"))


def _kind_fields(r, cid, has_invoices, cheque=False, standing=False) -> dict:
    """What kind of payment this is. Discounting is only ever what an Admin set; Cheque and Advance are also recognised from the
    credit itself. "REGULAR" only means "not Discounting", so it hides neither."""
    if standing:                  # a customer with an invoice still outstanding is never an Advance, whoever said so earlier
        has_invoices = True
        if str(r.get("pkind") or "") == "ADVANCE":
            r = {**r, "pkind": "REGULAR", "pkind_by": "open_invoice"}
    if str(r.get("pkind") or "REGULAR") == "REGULAR" and cid and not standing:
        if not has_invoices:
            return {"paymentKind": r.get("pkind"), "kind": "ADVANCE", "kindSource": "no_invoice", "kindWhy": "No open invoice on or before this payment date"}
        if not cheque and kinds.suggest_kind(r.get("particulars"))[0] == "ADVANCE":
            return {"paymentKind": r.get("pkind"), "kind": "ADVANCE", "kindSource": "narration", "kindWhy": "Narration says advance"}
    # A cheque deposit is a Cheque, not a bank transfer. "REGULAR" only means "not Discounting", so it does not override this.
    if cheque and str(r.get("pkind") or "REGULAR") == "REGULAR":
        return {"paymentKind": r.get("pkind"), "kind": "CHEQUE", "kindSource": "narration", "kindWhy": "Cheque deposit"}
    if r.get("pkind"):
        return {"paymentKind": r["pkind"], "kind": r["pkind"], "kindSource": r.get("pkind_by") or "set", "kindWhy": ""}
    if r.get("review_status") == "REVIEWED":
        return {"paymentKind": "REGULAR", "kind": "REGULAR", "kindSource": "review_default", "kindWhy": ""}
    return {"paymentKind": None, "kind": None, "kindSource": "admin_review_pending", "kindWhy": "Awaiting Admin daily review"}


def _insert_receipts(db, user, batch, items):
    """Persist new bank credits. Discounting is never inherited; each receipt awaits Admin review."""
    db.execute(text(f'''INSERT INTO {TABLE} (id,"receiptDate",bank,particulars,amount,utr,"companyName","customerKey","customerName",salesman,
            "invoiceRefs","paymentKind","paymentKindBy","reviewStatus","receiptType","statementType","sourceFile","importBatch",excluded,"excludeReason","dedupeKey","uploadedById","createdAt")
            VALUES (:id,:d,:bank,:particulars,:amount,:utr,:company,:ck,:cname,:salesman,:refs,NULL,NULL,'NOT_REVIEWED',:rtype,:stype,:src,:batch,:excluded,:reason,:key,:uid,now())'''),
        [{"id": _id(), "d": i["date"], "bank": i["bank"], "particulars": i["particulars"], "amount": i["amount"], "utr": i.get("utr"),
          "company": i.get("company"), "ck": i.get("customerId"), "cname": i.get("customerName"), "salesman": i.get("salesman"),
          "refs": ",".join(i.get("refs") or []), "rtype": i.get("type"), "stype": i.get("type"), "src": i.get("sourceFile"),
          "batch": batch, "excluded": bool(i.get("excluded")), "reason": i.get("excludeReason"), "key": i["key"], "uid": user["id"]}
         for i in items])
    # Create holds at import, before Admin review and invoice allocation.
    for i in items:
        if not i.get("excluded"):
            rid = _one(db, f'SELECT id FROM {TABLE} WHERE "dedupeKey"=:k', {"k": i["key"]})
            if rid:
                create_payment_hold(db, rid["id"], i.get("customerId"), i["amount"])
    # A late-arriving credit reopens that date's review so it cannot silently remain unclassified.
    dates = list({i["date"] for i in items if not i.get("excluded")})
    if dates:
        db.execute(text("UPDATE recon.daily_review SET status='REOPENED', \"updatedAt\"=now() WHERE \"reviewDate\"=ANY(:dates) AND status='FINALIZED'"), {"dates": dates})


# ---------------------------------------------------------------------------------------------
# Matching helpers (invoices are the system's, read-only)
# ---------------------------------------------------------------------------------------------
# Name matching costs about 0.1 s per credit, and credits nobody can match stay unmatched, so without a memory every page load
# would redo it for all of them. The answer only changes when the customers, their open-invoice counts, the saved aliases or the
# party rules change, so it is remembered per worker until one of those does.
_IDENTIFY_MEMO: dict = {"sig": None, "hits": {}}
_IDENTIFY_MEMO_MAX = 20000


def _identify_signature(customers, aliases, parties, memory=None) -> str:
    raw = json.dumps([[(c["id"], c["name"], c.get("_count", 0)) for c in customers], sorted((str(k), str(v)) for k, v in (aliases or {}).items()), parties,
                      sorted((k, sorted(v)) for k, v in (memory or {}).items())],
                     sort_keys=True, default=str)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


def _identify_remembered(company, particulars, customers, index, aliases, parties, signature=None, memory=None, bank=None) -> dict | None:
    signature = signature or _identify_signature(customers, aliases, parties, memory)
    if _IDENTIFY_MEMO["sig"] != signature or len(_IDENTIFY_MEMO["hits"]) > _IDENTIFY_MEMO_MAX:
        _IDENTIFY_MEMO["sig"], _IDENTIFY_MEMO["hits"] = signature, {}
    key = (company, particulars, bank)
    if key not in _IDENTIFY_MEMO["hits"]:
        _IDENTIFY_MEMO["hits"][key] = _identify(company, particulars, customers, index, aliases, parties, memory=memory, bank=bank)
    return _IDENTIFY_MEMO["hits"][key]


def _remembered_owner(memory, customers, keys) -> dict | None:
    """The customer a person confirmed for these sender keys (utrmap.resolve_by_memory), if that customer is in the list."""
    if not memory or not keys:
        return None
    cid = utrmap.resolve_by_memory(memory, keys)
    owner = next((c for c in customers if str(c["id"]) == str(cid)), None) if cid else None
    return {**owner, "_matchMethod": "remembered"} if owner else None


def _identify(company, particulars, customers, index, aliases, parties, memory=None, bank=None) -> dict | None:
    """The customer of one credit, strongest evidence first:

    1. a finance programme / collection code, or a payer account number confirmed before;
    2. a sender name a person assigned or confirmed (or the accounts team's books booked);
    3. the company in the customer master (company.py): all spellings and units of a company are one, then one record is chosen;
    4. the older name rules, only when they also agree on how the name starts and add no other words.

    A name that fits two different companies, or none, is left unmapped."""
    sender = utrmap.sender_keys(particulars, company, bank)

    def remembered(kinds):
        return _remembered_owner(memory, customers, [k for k in sender if k[0] in kinds])

    def of_company(records, method):
        known = {cid for k in sender for cid in (memory or {}).get(f"{k[0]}:{k[1]}", [])}
        owner = company_match.choose(records, known)
        if not owner:
            return None
        units = [str(c["id"]) for c in records] if len(records) > 1 else []
        return {**owner, "_matchMethod": method, "_siblings": units}

    programme = party_rules.programme_of(particulars, parties)
    if programme and programme["assign"]:
        records, _how = company_match.find(programme["customer"], "", customers)
        owner = of_company(records, "finance_code")
        if owner:
            return owner
    strong = remembered(("prog", "acct"))
    if strong:
        return strong
    assigned = (aliases or {}).get(loose_key(company or ""))
    if assigned:
        owner = next((c for c in customers if str(c["id"]) == str(assigned)), None)
        if owner:
            return {**owner, "_matchMethod": "assigned_before"}
    confirmed = remembered(("name",))
    if confirmed:
        return confirmed
    if company_match.find(company, particulars, customers)[1] == "ambiguous" or names_several(particulars, customers):
        return None
    records, _how = company_match.find(company, particulars, customers)
    if records:
        return of_company(records, "company")

    hit = match_customer(company, customers, index, aliases=aliases, narration=particulars)
    if not hit:
        hit, _names = party_rules.match_by_list(particulars, company, customers)
        hit = {**hit, "_matchMethod": "customer_list"} if hit else None
    if hit and hit.get("_matchMethod") != "assigned_before":
        theirs, ours = party_rules.initials(company or ""), party_rules.initials(hit.get("name") or "")
        if (theirs and ours and theirs != ours) or not safe_match(company, particulars, hit["name"], customers) \
                or (company and not company_match.first_word_agrees(company, hit["name"])):
            hit = None
    return hit


def _pick_unit_by_amount(db, items: list[dict], customers: list[dict]) -> None:
    """A company with several records: when exactly one of them has open invoices that explain the amount, use that one."""
    for item in items:
        if not item["customerId"] and not item.get("excluded") and not item.get("customerMatchConflict") and item.get("company"):
            records, _how = company_match.find(item["company"], item["particulars"], customers)
            item["siblings"] = [str(c["id"]) for c in records] if len(records) > 1 else None
    wanted = [i for i in items if i.get("siblings")]
    if not wanted:
        return
    open_by = _open_invoices(db, sorted({c for i in wanted for c in i["siblings"]}), [])
    names = {str(c["id"]): c["name"] for c in customers}
    for item in wanted:
        fits = [c for c in item["siblings"] if matching.suggest(open_by.get(c, []), float(item["amount"]), item.get("refs") or ())[0]]
        if len(fits) == 1:
            item["customerId"] = next(c["id"] for c in customers if str(c["id"]) == fits[0])
            item["customerName"] = names[fits[0]]


_log = logging.getLogger(__name__)


def _latest_os_date(db):
    if not _one(db, """SELECT to_regclass('public."OutstandingLedger"') IS NOT NULL AS ok""")["ok"]:
        return None
    return _one(db, 'SELECT MAX("asOn") AS d FROM public."OutstandingLedger"')["d"]
_REMATCH_RUNNING = threading.Lock()


def _rematch_in_background() -> bool:
    """Start the re-match of unmatched credits on its own thread (one at a time) and return at once.

    Matching names against every customer takes ~0.1 s per credit that nobody can match, so for thousands of such credits it ran for
    minutes inside the page request and the page sat on "Loading". The page now answers with what is already matched; credits
    matched by the pass are saved in batches and show on the next refresh."""
    if not _REMATCH_RUNNING.acquire(blocking=False):
        return False

    def work():
        try:
            from core.database import SessionLocal
            with SessionLocal() as session:
                party_rules.sweep(session)          # loans / promoters / own transfers among credits already stored
                session.commit()
                _rematch_unmatched(session, commit_every=100)
                session.commit()
        except Exception:                                   # a failed pass must never affect a page; it is tried again later
            _log.exception("Background re-match of unmatched credits failed")
        finally:
            _REMATCH_RUNNING.release()
    threading.Thread(target=work, name="rematch-unmatched", daemon=True).start()
    return True


def _rematch_unmatched(db, commit_every: int | None = None) -> int:
    """Give receipts with no customer yet another go against the current invoice list (name match, then invoice number)."""
    pending = _rows(db, f'''SELECT id, "companyName" AS company, "invoiceRefs" AS refs, particulars, bank FROM {TABLE}
            WHERE "customerKey" IS NULL AND excluded=false AND status='PENDING' ''')
    if not pending:
        return 0
    customers, index, salesman_by_customer = _customer_context(db)
    if not customers:
        return 0
    refs_needed = sorted({ref.upper() for r in pending for ref in (r["refs"] or "").split(",") if ref})
    by_number: dict[str, set] = {}
    if refs_needed:
        for r in _rows(db, f'SELECT i."invoiceNumber" AS n, i."customerId" AS ck FROM public."Invoice" i WHERE upper(i."invoiceNumber") = ANY(:nums) AND {invoice_document_type_sql("i")}', {"nums": refs_needed}):
            by_number.setdefault(str(r["n"]).upper(), set()).add(str(r["ck"]))
    names = {c["id"]: c["name"] for c in customers}
    aliases = load_aliases(db)
    parties = party_rules.load_parties(db)
    memory = load_sender_memory(db)
    signature = _identify_signature(customers, aliases, parties, memory)
    cache: dict[str, dict | None] = {}
    updates = []
    saved = 0

    def flush():
        nonlocal updates, saved
        if updates:
            db.execute(text(f'''UPDATE {TABLE} SET "customerKey"=:ck, "customerName"=:cname, salesman=:sm WHERE id=:id AND "customerKey" IS NULL'''), updates)
            since = _latest_os_date(db)
            for u in updates:                  # money that arrived since the last outstanding file must be on hold like any other
                credit = _one(db, f'SELECT amount, "receiptDate" AS d FROM {TABLE} WHERE id=:id AND excluded=false', {"id": u["id"]})
                if credit and (since is None or credit["d"] >= since):
                    _ensure_hold(db, u["id"], u["ck"], credit["amount"])
            saved += len(updates)
            updates = []
            if commit_every:
                db.commit()

    for r in pending:
        found_by = (r["company"], r["particulars"], r["bank"])
        if found_by not in cache:
            cache[found_by] = _identify_remembered(r["company"], r["particulars"], customers, index, aliases, parties, signature, memory, r["bank"])
        hit = cache[found_by]
        customer_id = hit["id"] if hit else None
        owners = {c for ref in (r["refs"] or "").split(",") if ref for c in by_number.get(ref.upper(), ())}
        # A unique invoice owner that contradicts the remitter-name match is a conflict,
        # not a reason to silently attach the receipt to either customer.
        if customer_id and owners and (len(owners) != 1 or customer_id not in owners):
            continue
        if not customer_id:
            customer_id = next(iter(owners)) if len(owners) == 1 else None
        if customer_id:
            updates.append({"id": r["id"], "ck": customer_id, "cname": names.get(customer_id), "sm": salesman_by_customer.get(customer_id)})
            if commit_every and len(updates) >= commit_every:
                flush()
    flush()
    return saved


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


def _line_key(line: dict, occurrence: int) -> str:
    """Identity of one statement line. The running balance is part of it, so two identical-looking lines on one day stay distinct."""
    raw = "|".join([line["bank"], line["date"].isoformat(), line["particulars"], str(line["withdrawal"] or ""), str(line["deposit"] or ""),
                    str(line["balance"] if line["balance"] is not None else "")])
    return hashlib.sha1(f"{raw}#{occurrence}".encode()).hexdigest()


def _store_statement_lines(db, user, batch, lines) -> dict:
    """Keep EVERY line of the uploaded statements (credits and debits). Re-uploading the same statement adds nothing."""
    occurrence: dict[str, int] = {}
    keyed = []
    for line in lines:
        base = _line_key(line, 0)
        occurrence[base] = occurrence.get(base, 0) + 1
        keyed.append({**line, "key": _line_key(line, occurrence[base])})
    if not keyed:
        return {"read": 0, "imported": 0, "debits": 0, "debitsAmount": 0.0}
    existing = {r["dedupeKey"] for r in _rows(db, f'SELECT "dedupeKey" FROM {LINE} WHERE "dedupeKey" = ANY(:keys)', {"keys": [k["key"] for k in keyed]})}
    new, repeats = _drop_reworded(db, [k for k in keyed if k["key"] not in existing], keyed, existing)
    if new:
        db.execute(text(f'''INSERT INTO {LINE} (id,bank,"lineDate","txnId",particulars,utr,withdrawal,deposit,balance,direction,"sourceFile","importBatch",
                "dedupeKey","uploadedById","createdAt")
                VALUES (:id,:bank,:d,:txn,:particulars,:utr,:w,:dep,:bal,:dir,:src,:batch,:key,:uid,now())'''),
                   [{"id": _id(), "bank": k["bank"], "d": k["date"], "txn": k.get("txnId"), "particulars": k["particulars"], "utr": k.get("utr"),
                     "w": k["withdrawal"], "dep": k["deposit"], "bal": k["balance"], "dir": k["direction"], "src": k.get("sourceFile"),
                     "batch": batch, "key": k["key"], "uid": user["id"]} for k in new])
    debits = [k for k in keyed if k["direction"] == "DR"]
    return {"read": len(keyed), "imported": len(new), "repeats": repeats, "debits": len(debits), "debitsAmount": round(sum(float(k["withdrawal"]) for k in debits), 2)}


def _identity(line) -> tuple | None:
    """Bank, date, amount and running balance name one transaction, however the bank words it."""
    if line.get("balance") is None:
        return None
    paise = lambda v: round(float(v or 0) * 100)
    return (line["bank"], line.get("date") or line.get("lineDate"), paise(line["withdrawal"]), paise(line["deposit"]), paise(line["balance"]))


def _drop_reworded(db, new, keyed, existing) -> tuple[list[dict], list[dict]]:
    """Banks change a narration between the intraday and the end-of-day statement (cheques especially), which used to store the
    transaction twice. A transaction is kept as often as the fullest single file shows it, less what is already stored."""
    per_file: dict[tuple, dict] = {}
    for k in keyed:
        ident = _identity(k)
        if ident:
            files = per_file.setdefault(ident, {})
            files[k.get("sourceFile")] = files.get(k.get("sourceFile"), 0) + 1
    if not per_file:
        return new, []
    stored: dict[tuple, int] = {}
    for r in _rows(db, f'''SELECT bank, "lineDate", withdrawal, deposit, balance FROM {LINE}
            WHERE "lineDate" = ANY(:days) AND balance IS NOT NULL''', {"days": sorted({i[1] for i in per_file})}):
        ident = _identity(r)
        stored[ident] = stored.get(ident, 0) + 1
    room = {ident: max(files.values()) - stored.get(ident, 0) for ident, files in per_file.items()}
    kept, repeats, taken = [], [], set()
    for k in new:
        ident = _identity(k)
        if ident is None or (k["key"] not in taken and room[ident] > 0):
            kept.append(k)
            taken.add(k["key"])
            if ident:
                room[ident] -= 1
        elif k["key"] not in taken:
            repeats.append(k)
    return kept, repeats


def _mark_internal_by_utr(db, items) -> int:
    """A credit whose UTR also appears as a DEBIT in the uploaded statements is money moved between our own accounts, not a sale.
    Marks those items excluded (they stay visible under Excluded, and can be brought back by hand)."""
    utrs = sorted({i["utr"].upper() for i in items if i.get("utr") and len(i["utr"]) >= INTERNAL_MIN_UTR and not i["excluded"]})
    if not utrs:
        return 0
    debit_bank: dict[tuple, str] = {}     # (reference, amount): banks reuse short internal references on unrelated lines
    for r in _rows(db, f"SELECT upper(utr) AS u, withdrawal AS w, bank FROM {LINE} WHERE direction='DR' AND upper(utr) = ANY(:u) ORDER BY seq", {"u": utrs}):
        debit_bank.setdefault((r["u"], r["w"]), r["bank"])
    marked = 0
    for i in items:
        bank = None if i["excluded"] or not i.get("utr") else debit_bank.get((i["utr"].upper(), i["amount"]))
        if bank:
            i["excluded"], i["excludeReason"] = True, f"{INTERNAL_PREFIX} - UTR {i['utr']} also debited in {bank}"
            marked += 1
    return marked


def _mark_internal_by_outside_debits(items, debits, own_names) -> int:
    """The same two internal-transfer checks against debits that the chosen dates left out of the stored statement lines."""
    by_utr = {(d["utr"].upper(), d["withdrawal"]): d["bank"] for d in debits if d.get("utr") and len(d["utr"]) >= INTERNAL_MIN_UTR}
    marked = 0
    for i in items:
        if i["excluded"]:
            continue
        bank = by_utr.get(((i.get("utr") or "").upper(), i["amount"]))
        if bank:
            i["excluded"], i["excludeReason"] = True, f"{INTERNAL_PREFIX} - UTR {i['utr']} also debited in {bank}"
        elif party_rules.sent_by_us(i["particulars"], list(own_names) + party_rules.DEFAULTS["ownNames"]):
            twin = next((d for d in debits if d["bank"] != i["bank"] and d["withdrawal"] == i["amount"] and abs((d["date"] - i["date"]).days) <= 1), None)
            if not twin:
                continue
            i["excluded"], i["excludeReason"] = True, f"{INTERNAL_PREFIX} - same amount, {twin['bank']} debit on {twin['date']:%d %b}"
        else:
            continue
        marked += 1
    return marked


def _sync_split_parent_exclusions(db) -> None:
    """Propagate an excluded original bank credit to its customer split receipts and release their holds."""
    parents = _rows(db, f'SELECT id FROM {TABLE} WHERE "isSplitParent"=true AND excluded=true')
    ids = [r["id"] for r in parents]
    if not ids:
        return
    db.execute(text(f'''UPDATE {TABLE} child SET excluded=true,"excludeReason"=parent."excludeReason",overridden=parent.overridden
        FROM {TABLE} parent WHERE child."parentReceiptId"=parent.id AND parent.id=ANY(:ids)'''), {"ids": ids})
    db.execute(text(f'''UPDATE recon.payment_hold SET "activeAmount"=0,"releasedAt"=now(),"releaseNote"='Parent receipt excluded'
        WHERE "receiptId" IN (SELECT id FROM {TABLE} WHERE "parentReceiptId"=ANY(:ids)) AND "activeAmount">0'''), {"ids": ids})


def _flag_older_receipts_by_utr(db) -> int:
    """Debits uploaded AFTER a credit (another bank's statement came later) still catch that credit. Hand-made decisions are left alone."""
    result = db.execute(text(f'''UPDATE {TABLE} r SET excluded=true, "excludeReason"=:prefix || ' - UTR ' || r.utr || ' also debited in ' || d.bank
            FROM (SELECT DISTINCT ON (upper(utr), withdrawal) upper(utr) AS u, withdrawal AS w, bank FROM {LINE}
                  WHERE direction='DR' AND utr IS NOT NULL AND length(utr) >= :n ORDER BY upper(utr), withdrawal, seq) d
            WHERE upper(r.utr) = d.u AND r.amount = d.w AND length(r.utr) >= :n AND r.excluded=false AND r.overridden=false
              AND r.status='PENDING' AND r."allocatedInvoiceId" IS NULL'''), {"prefix": INTERNAL_PREFIX, "n": INTERNAL_MIN_UTR})
    if result.rowcount:
        db.execute(text(f'''UPDATE recon.payment_hold SET "activeAmount"=0,"releasedAt"=now(),"releaseNote"='Excluded as internal transfer'
            WHERE "receiptId" IN (SELECT id FROM {TABLE} WHERE excluded=true AND "excludeReason" LIKE :prefix) AND "activeAmount">0'''), {"prefix": INTERNAL_PREFIX + "%"})
    _sync_split_parent_exclusions(db)
    return int(result.rowcount or 0)


def _flag_internal_by_amount(db, own_names) -> int:
    """A credit that WE sent, and whose exact amount left ANOTHER of our bank accounts the same day (or the day before /
    after), is money moved between our own accounts. Used to give the matching debit in the reason. Our name appearing as
    the receiver does not count: every customer credit names us. Hand-made decisions are left alone."""
    match = f'''SELECT d.bank || ' debit on ' || to_char(d."lineDate", 'DD Mon') FROM {LINE} d
            WHERE d.direction='DR' AND d.withdrawal = r.amount AND d.bank <> r.bank AND abs(d."lineDate" - r."receiptDate") <= 1 LIMIT 1'''
    rows = _rows(db, f'''SELECT r.id, r.particulars, ({match}) AS twin FROM {TABLE} r
            WHERE r.excluded=false AND r.overridden=false AND r.status='PENDING' AND r."allocatedInvoiceId" IS NULL AND EXISTS ({match})''')
    names = list(own_names) + party_rules.load_parties(db)["ownNames"]
    updates = [{"id": r["id"], "reason": f"{INTERNAL_PREFIX} - same amount, {r['twin']}"} for r in rows if party_rules.sent_by_us(r["particulars"], names)]
    if updates:
        db.execute(text(f'UPDATE {TABLE} SET excluded=true, "excludeReason"=:reason WHERE id=:id'), updates)
        db.execute(text(f'''UPDATE recon.payment_hold SET "activeAmount"=0,"releasedAt"=now(),"releaseNote"='Excluded as internal transfer'
            WHERE "receiptId"=ANY(:ids) AND "activeAmount">0'''), {"ids": [u["id"] for u in updates]})
    _sync_split_parent_exclusions(db)
    return len(updates)


@router.post("/reconciliation/upload/statements")
def upload_statements(files: list[UploadFile] = File(...), start: str | None = Form(None), end: str | None = Form(None),
                      on_date: str | None = Form(None, alias="date"), db: Session = Depends(get_db), user=Depends(_require_user)):
    """Upload bank statements (one ZIP, or several files). Banks are identified from the sheet contents, only credits
    are kept, the configured exclusions are applied, and each credit is mapped to customer, salesman and invoices.
    ALL transactions in the files are stored regardless of the date range; duplicates (same bank/date/particulars/amount)
    are silently skipped. The ``start`` / ``end`` / ``date`` fields are saved as the display range for the Bank Statement
    view (opening/closing balance) and are used for internal-transfer detection only."""
    _upload_accounts(user)
    if on_date:                              # one statement date: the files of a later upload may also carry the next day's lines
        start = end = on_date
    d_start, d_end = _date_range(start, end)
    if d_start > d_end:
        raise HTTPException(400, "The \"from\" date is after the \"to\" date.")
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
    file_reports, credits, all_lines, seen_content, holders = [], [], [], set(), set()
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
            if parsed.get("accountHolder"):
                holders.add(parsed["accountHolder"])
            label = bankparse.BANK_LABEL[parsed["bank"]]
            file_reports.append({"file": name if len(sheets) == 1 else f"{name} [{sheet_name}]", "bank": label, "status": "read",
                                 "rows": parsed["rows"], "credits": len(parsed["credits"]),
                                 "creditsAmount": round(sum(float(c["amount"]) for c in parsed["credits"]), 2),
                                 "debitsDropped": parsed["debits"], "skippedNoDate": parsed["skipped"], "headerRow": parsed["headerRow"],
                                 "layout": "generic" if parsed["generic"] else "known", "columns": parsed["columns"], "lines": len(parsed["lines"]),
                                 "warnings": parsed["warnings"]})
            for credit in parsed["credits"]:
                credits.append({**credit, "sourceFile": name})
            for line in parsed["lines"]:
                all_lines.append({**line, "sourceFile": name})
        if not read_any:
            file_reports.append({"file": name, "bank": None, "status": "error" if problems else "unrecognised",
                                 "message": "; ".join(problems) or "No sheet has a date column together with a credit / deposit column (or an amount with Dr/Cr)."})
    if not credits and not any(r["status"] == "read" for r in file_reports):
        raise HTTPException(400, "None of the files is a recognised bank statement (YES, Kotak, RBL, ICICI or HSBC).")

    # ALL lines and credits in the files are stored; deduplication handles re-uploads.
    # Debits are still kept for internal-transfer detection across the full file.
    every_debit = [line for line in all_lines if line["direction"] == "DR"]
    read_lines = len(all_lines)
    outside = 0   # nothing is left out by date anymore

    customers, index, salesman_by_customer = _customer_context(db)
    names = {c["id"]: c["name"] for c in customers}
    batch = _id()
    occurrence: dict[str, int] = {}
    match_cache: dict[str, dict | None] = {}
    aliases = load_aliases(db)
    parties = party_rules.load_parties(db)
    memory = load_sender_memory(db)
    signature = _identify_signature(customers, aliases, parties, memory)
    items = []
    for credit in credits:
        particulars = credit["particulars"]
        reason, kind = bankparse.classify(particulars, rules)
        company, _rule = extract_company(particulars)
        refs = invoice_refs(particulars)
        base = dedupe_key(credit["date"], credit["bank"], particulars, credit["amount"])
        occurrence[base] = occurrence.get(base, 0) + 1
        customer = None
        if not reason:
            found_by = (company, particulars, credit["bank"])
            if found_by not in match_cache:
                match_cache[found_by] = _identify_remembered(company, particulars, customers, index, aliases, parties, signature, memory, credit["bank"])
            customer = match_cache[found_by]
            # Loans, promoters' own money (Shaurya, Aashil, Apurva) and money we sent ourselves are not collections - unless an
            # administrator assigned that name to a customer by hand, which outranks the automatic rules.
            # Loan drawdowns are never customer collections, even if a sender was mapped previously.
            if party_rules.LOAN.search(str(particulars or "")):
                reason, customer = party_rules.LOAN_REASON, None
            elif not (customer and customer.get("_matchMethod") in ("assigned_before", "remembered")):
                reason = party_rules.not_a_collection(particulars, parties)
                if reason:
                    customer = None
        items.append({**credit, "excluded": bool(reason), "excludeReason": reason, "type": kind, "company": company, "refs": refs,
                      "key": hashlib.sha1(f"{base}#{occurrence[base]}".encode()).hexdigest(),
                      "customerId": customer["id"] if customer else None, "siblings": customer.get("_siblings") if customer else None})

    # No usable company name: an invoice number in the narration still identifies the customer.
    need_refs = sorted({ref for it in items if not it["excluded"] for ref in it["refs"]})
    if need_refs:
        by_number: dict[str, set] = {}
        for r in _rows(db, f'SELECT i."invoiceNumber" AS n, i."customerId" AS ck FROM public."Invoice" i WHERE upper(i."invoiceNumber") = ANY(:nums) AND {invoice_document_type_sql("i")}',
                       {"nums": [x.upper() for x in need_refs]}):
            by_number.setdefault(str(r["n"]).upper(), set()).add(str(r["ck"]))
        for it in items:
            if it["excluded"]:
                continue
            owners = {c for ref in it["refs"] for c in by_number.get(ref.upper(), ())}
            if it["customerId"] and owners and (len(owners) != 1 or it["customerId"] not in owners):
                # Do not let a plausible remitter name override explicit invoice
                # references owned by another / multiple customers. Leave it for admin resolution.
                it["customerId"] = None
                it["customerMatchConflict"] = True
            elif not it["customerId"] and len(owners) == 1:
                it["customerId"] = owners.pop()
    for it in items:
        it["customerName"] = names.get(it["customerId"]) if it["customerId"] else None
    _pick_unit_by_amount(db, items, customers)
    for it in items:
        it["salesman"] = salesman_by_customer.get(str(it["customerId"])) if it["customerId"] else None

    # Step 1b: keep every line (debits too) for Payments > Bank Statement, then drop credits that are our own money moving between banks.
    line_stats = _store_statement_lines(db, user, batch, all_lines)
    internal_now = _mark_internal_by_utr(db, items)
    if outside:
        internal_now += _mark_internal_by_outside_debits(items, every_debit, remember_own_names(db, holders))
    save_statement_range(db, start, end)
    party_rules.sweep(db)
    existing = {r["dedupeKey"] for r in _rows(db, f'SELECT "dedupeKey" FROM {TABLE} WHERE "dedupeKey" = ANY(:keys)', {"keys": [i["key"] for i in items]})} if items else set()
    new_items = [i for i in items if i["key"] not in existing]
    # A credit whose statement line was recognised as an already stored transaction is not a second receipt.
    for line in line_stats.get("repeats", []):
        if line["direction"] != "CR":
            continue
        twin = next((i for i in new_items if (i["bank"], i["date"], i["particulars"], i["amount"]) == (line["bank"], line["date"], line["particulars"], line["deposit"])), None)
        if twin:
            new_items.remove(twin)
    if new_items:
        _insert_receipts(db, user, batch, new_items)
    from apps.reconciliation.returns import apply_returns
    returns = apply_returns(db)                 # bounced cheques: the money went back, so the invoices are due again
    if returns["excluded"]:
        _audit(db, user, "RECONCILIATION_CHEQUES_RETURNED", "; ".join(f'{x["customer"]} {x["amount"]}' for x in returns["excluded"])[:500])
    internal_older = _flag_older_receipts_by_utr(db)
    internal_amount = _flag_internal_by_amount(db, remember_own_names(db, holders))
    if internal_older or internal_amount:      # keep the in-memory credits in step with what the sweeps just excluded
        flagged = {r["dedupeKey"]: r["reason"] for r in _rows(db, f'''SELECT "dedupeKey", "excludeReason" AS reason FROM {TABLE}
                WHERE "dedupeKey" = ANY(:keys) AND excluded=true AND "excludeReason" LIKE :p''', {"keys": [i["key"] for i in items], "p": INTERNAL_PREFIX + "%"})}
        for i in items:
            if i["key"] in flagged and not i["excluded"]:
                i["excluded"], i["excludeReason"] = True, flagged[i["key"]]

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
    # Credits that arrive AFTER their cheque entry or ledger voucher (a post-dated cheque, a ledger uploaded first) are paired now, not only when
    # the cheque file / ledger was uploaded. A problem here must never spoil the statement upload.
    cheques_paired, ledger_result = 0, {}
    try:
        with db.begin_nested():
            from apps.reconciliation.bookledger import apply_ledger
            from apps.reconciliation.cheques import apply_cheques
            cheques_paired = apply_cheques(db)
            ledger_result = apply_ledger(db, user)
    except Exception:
        logging.getLogger(__name__).exception("pairing cheques / ledger after a statement upload failed")
    missing = [bankparse.BANK_LABEL[b] for b in bankparse.BANKS if bankparse.BANK_LABEL[b] not in found]
    sales = [i for i in items if not i["excluded"]]
    have_invoices = int(_one(db, f'SELECT COUNT(*) AS n FROM public."Invoice" i WHERE i."isPaid"=false AND {invoice_document_type_sql("i")}')["n"] or 0)
    # Step 2: of the credits that remain, which match the system's invoices?
    open_by_customer = _open_invoices(db, sorted({str(i["customerId"]) for i in sales if i["customerId"]}), [])
    to_invoice = customer_only = 0
    for i in sales:
        if not i["customerId"]:
            continue
        top = _candidates(open_by_customer.get(str(i["customerId"]), []), i["refs"], float(i["amount"]))
        if top:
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
        "customerInvoiceConflicts": sum(1 for i in sales if i.get("customerMatchConflict")),
        "regular": sum(1 for i in sales if i["type"] == "REGULAR"), "discounting": sum(1 for i in sales if i["type"] == "DISCOUNTING"),
        "rulesConfigured": bool(rules["exclude"]), "invoicesAvailable": have_invoices > 0,
        "chequesPaired": cheques_paired, "ledger": ledger_result,
        "returnedCheques": returns["excluded"], "returnsToCheck": returns["check"],
    }
    dates = [i["date"] for i in items]
    summary.update({
        "lines": line_stats["read"], "linesImported": line_stats["imported"], "debitLines": line_stats["debits"], "debitLinesAmount": line_stats["debitsAmount"],
        "period": {"start": start or None, "end": end or None}, "outsidePeriod": 0,
        "internalByUtr": internal_now, "internalOlder": internal_older, "internalByAmount": internal_amount, "batch": batch,
        "exportRange": {"start": min(dates).isoformat(), "end": max(dates).isoformat()} if dates else None,
    })
    _audit(db, user, "RECONCILIATION_STATEMENTS_UPLOADED",
           f"{len(expanded)} files, lines={line_stats['read']}, credits={len(items)}, excluded={summary['excluded']} (internal by UTR={internal_now}+{internal_older}), imported={len(new_items)}")
    bump_version(db)
    db.commit()
    return {"summary": summary, "message": f"{len(new_items)} credits imported, {summary['alreadyPresent']} already present."}


@router.post("/reconciliation/upload")
def upload_statement(file: UploadFile = File(...), db: Session = Depends(get_db), user=Depends(_require_user)):
    """Older single consolidated workbook (Date, Particulars, AMT columns)."""
    _upload_accounts(user)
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
    cache: dict[tuple, dict | None] = {}
    parties = party_rules.load_parties(db)
    memory = load_sender_memory(db)
    aliases = load_aliases(db)
    items = []
    for r in receipts:
        label = bankparse.BANK_LABEL.get(r["bank"], r["bank"])          # same label as the statement uploader, so the two never double-import
        base = dedupe_key(r["receiptDate"], label, r["particulars"], r["amount"])
        occurrence[base] = occurrence.get(base, 0) + 1
        company = r["companyName"]
        found_by = (company, r["particulars"], label)
        if found_by not in cache:
            cache[found_by] = _identify(company, r["particulars"], customers, index, aliases, parties, memory=memory, bank=label)
        customer = cache[found_by]
        reason, kind = bankparse.classify(r["particulars"], rules)
        reason = reason or party_rules.not_a_collection(r["particulars"], parties)
        if reason:
            customer = None
        cid = customer["id"] if customer else None
        legacy_key = hashlib.sha1(f"{r['dedupeKey']}#{occurrence[base]}".encode()).hexdigest()   # how earlier legacy uploads were keyed
        items.append({"date": r["receiptDate"], "bank": label, "particulars": r["particulars"], "amount": r["amount"], "utr": None, "legacyKey": legacy_key,
                      "company": company, "customerId": cid, "customerName": names.get(cid), "salesman": salesman_by_customer.get(str(cid)) if cid else None,
                      "refs": r["invoiceRefs"], "type": r["statementType"] or kind, "sourceFile": file.filename, "excluded": bool(reason),
                      "excludeReason": reason, "key": hashlib.sha1(f"{base}#{occurrence[base]}".encode()).hexdigest()})
    existing = {r["dedupeKey"] for r in _rows(db, f'SELECT "dedupeKey" FROM {TABLE} WHERE "dedupeKey" = ANY(:keys)',
                                              {"keys": [i["key"] for i in items] + [i["legacyKey"] for i in items]})}
    new_rows = [i for i in items if i["key"] not in existing and i["legacyKey"] not in existing]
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
    bump_version(db)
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
                WHERE status='PENDING' AND "allocatedInvoiceId" IS NULL AND overridden=false
                  AND COALESCE("excludeReason", '') NOT LIKE :internal''', {"internal": INTERNAL_PREFIX + "%"})
        updates = []
        for r in pending:
            reason, kind = bankparse.classify(r["particulars"], rules)
            if bool(reason) != bool(r["excluded"]) or (reason or None) != (r["reason"] or None) or kind != r["rtype"]:
                updates.append({"id": r["id"], "excluded": bool(reason), "reason": reason, "rtype": kind})
        if updates:
            db.execute(text(f'UPDATE {TABLE} SET excluded=:excluded, "excludeReason"=:reason, "receiptType"=:rtype WHERE id=:id'), updates)
        changed = len(updates)
    _audit(db, user, "RECONCILIATION_RULES_SAVED", f"exclude={len(rules['exclude'])}, discountingPayers={len(rules['discountingPayers'])}, reapplied={changed}")
    bump_version(db)
    db.commit()
    return {**rules, "reapplied": changed}


@router.get("/reconciliation/excluded")
@cached_read("excluded")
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
    row = _one(db, f'SELECT id, excluded, status, amount, "customerKey" AS ck, "isSplitParent" AS is_split_parent, "allocatedInvoiceId" AS inv FROM {TABLE} WHERE id=:id', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    exclude = bool(body.get("excluded"))
    if exclude and row["inv"]:
        raise HTTPException(400, "This receipt is already allocated to an invoice. Undo it first.")
    db.execute(text(f'''UPDATE {TABLE} SET excluded=:e, "excludeReason"=:reason, overridden=true WHERE id=:id'''),
               {"e": exclude, "reason": (str(body.get("reason") or "Excluded by user")[:200] if exclude else None), "id": receipt_id})
    if row.get("is_split_parent"):
        children = _rows(db, f'SELECT id,amount,"customerKey" AS ck FROM {TABLE} WHERE "parentReceiptId"=:id', {"id": receipt_id})
        db.execute(text(f'UPDATE {TABLE} SET excluded=:e,"excludeReason"=:reason WHERE "parentReceiptId"=:id'),
            {"e": exclude, "reason": (str(body.get("reason") or "Parent receipt excluded")[:200] if exclude else None), "id": receipt_id})
        for child in children:
            if exclude:
                db.execute(text("UPDATE recon.payment_hold SET \"activeAmount\"=0,\"releasedAt\"=now(),\"releaseNote\"='Parent receipt excluded' WHERE \"receiptId\"=:id"), {"id": child["id"]})
            else:
                create_payment_hold(db, child["id"], child["ck"], child["amount"])
    elif exclude:
        db.execute(text("UPDATE recon.payment_hold SET \"activeAmount\"=0,\"releasedAt\"=now(),\"releaseNote\"='Receipt excluded' WHERE \"receiptId\"=:id"), {"id": receipt_id})
    else:
        db.execute(text('DELETE FROM recon.payment_hold WHERE "receiptId"=:id'), {"id": receipt_id})
        create_payment_hold(db, receipt_id, row.get("ck"), row["amount"])
    _audit(db, user, "RECONCILIATION_EXCLUSION", f"{receipt_id}: excluded={exclude}")
    bump_version(db)
    db.commit()
    return {"id": receipt_id, "excluded": exclude}


# ---------------------------------------------------------------------------------------------
# Allocation inside the module's own invoice list
# ---------------------------------------------------------------------------------------------
def _release_allocation(db, row) -> None:
    """Undo the invoices mapped to a receipt (the system's invoices are untouched; only this module's links are removed)."""
    db.execute(text(f'DELETE FROM {ALLOCATION} WHERE "receiptId"=:id'), {"id": row["id"]})
    db.execute(text(f'''UPDATE {TABLE} SET "allocatedInvoiceId"=NULL, "allocatedInvoiceNumber"=NULL, "allocatedAmount"=NULL,
        "matchMethod"=NULL, "matchEdited"=false, "onAccount"=NULL, "onAccountNote"=NULL WHERE id=:id'''), {"id": row["id"]})


def _allocations_of(db, receipt_ids):
    out: dict[str, list[dict]] = {}
    if receipt_ids:
        for a in _rows(db, f'''SELECT "receiptId" AS rid, "invoiceId" AS iid, "invoiceNumber" AS number, amount, note, "mappedByName" AS by, "mappedAt" AS at
                FROM {ALLOCATION} WHERE "receiptId" = ANY(:ids) ORDER BY "mappedAt", "invoiceNumber"''', {"ids": list(receipt_ids)}):
            out.setdefault(a["rid"], []).append(a)
    return out


def _write_allocations(db, user, receipt_id, receipt_amount: Decimal, customer_id, items) -> list[dict]:
    """Replace the invoices mapped to one receipt. items = [{invoiceNumber, amount}]. Each amount must fit the invoice's
    open balance (before this receipt) and the total must not exceed the receipt."""
    wanted: dict[str, Decimal] = {}
    notes: dict[str, str | None] = {}
    previous = {a["number"].upper(): a.get("note") for a in _allocations_of(db, [receipt_id]).get(receipt_id, [])}
    for it in items or []:
        number = str(it.get("invoiceNumber") or "").strip()
        try:
            amount = Decimal(str(it.get("amount"))).quantize(Decimal("0.01"))
        except Exception:
            raise HTTPException(400, f"Amount for invoice {number or '?'} is not a number.")
        if not number or amount <= 0:
            raise HTTPException(400, "Each mapped invoice needs an invoice number and an amount above zero.")
        wanted[number.upper()] = wanted.get(number.upper(), Decimal("0")) + amount
        # A caller that sends no "note" field keeps the note already saved; an empty one clears it.
        notes[number.upper()] = (str(it.get("note") or "").strip()[:NOTE_LIMIT] or None) if "note" in it else previous.get(number.upper())
    total = sum(wanted.values(), Decimal("0"))
    if total > receipt_amount + Decimal("0.005"):
        raise HTTPException(400, f"The mapped amounts ({total:,.2f}) are more than the receipt ({receipt_amount:,.2f}).")
    resolved = []
    for number, amount in wanted.items():
        inv = _one(db, f'SELECT i.id, i."invoiceNumber" AS number, i."isPaid" AS is_paid FROM public."Invoice" i WHERE i."customerId"=:c AND upper(i."invoiceNumber")=:n AND {invoice_document_type_sql("i")} LIMIT 1',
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
        db.execute(text(f'''INSERT INTO {ALLOCATION} (id,"receiptId","invoiceId","invoiceNumber",amount,note,"mappedById","mappedByName","mappedAt")
                VALUES (:id,:r,:i,:n,:a,:note,:u,:nm,now())'''), {"id": _id(), "r": receipt_id, "i": inv["id"], "n": inv["number"], "a": amount,
                                                              "note": notes.get(inv["number"].upper()), "u": user["id"], "nm": name})
    summary = ", ".join(inv["number"] for inv, _ in resolved) or None
    db.execute(text(f'''UPDATE {TABLE} SET "allocatedInvoiceId"=:iid, "allocatedInvoiceNumber"=:nums, "allocatedAmount"=:total WHERE id=:id'''),
               {"iid": resolved[0][0]["id"] if resolved else None, "nums": summary, "total": total if resolved else None, "id": receipt_id})
    return [{"invoiceNumber": inv["number"], "amount": float(amount), "note": notes.get(inv["number"].upper())} for inv, amount in resolved]


def _open_invoices(db, customer_ids, marked_numbers):
    """{customerId: [invoice, ...]} - open invoices, oldest due first, plus any invoice already marked here."""
    out: dict[str, list[dict]] = {}
    if not customer_ids:
        return out

    def invoice_dict(inv):
        due_day = inv["due"].date() if isinstance(inv["due"], datetime) else inv["due"]
        invoice_day = inv["inv_date"].date() if isinstance(inv.get("inv_date"), datetime) else inv.get("inv_date")
        return {"id": inv["id"], "invoiceNumber": inv["number"], "dueDate": due_day.isoformat() if due_day else None,
                "invoiceDate": invoice_day.isoformat() if invoice_day else None,
                "outstanding": _num(inv["outstanding"]), "invoiceAmount": _num(inv["inv_amount"]) if inv.get("inv_amount") is not None else None,
                "taxableValue": _num(inv["taxable_value"]) if inv.get("taxable_value") is not None else None,
                "isPaid": bool(inv["is_paid"]) or _num(inv["outstanding"]) <= 0.004}
    sql = _INVOICE_SQL.format(exclude="", where='i."customerId" = ANY(:cids) AND i."isPaid"=false', invoice_type=invoice_document_type_sql("i")) + ' WHERE t.outstanding > 0.004 ORDER BY t.due ASC NULLS LAST'
    for inv in _rows(db, sql, {"cids": customer_ids}):
        out.setdefault(str(inv["cid"]), []).append(invoice_dict(inv))
    if marked_numbers:
        sql = _INVOICE_SQL.format(exclude="", where='i."customerId" = ANY(:cids) AND i."invoiceNumber" = ANY(:nums)', invoice_type=invoice_document_type_sql("i"))
        for inv in _rows(db, sql, {"cids": customer_ids, "nums": marked_numbers}):
            bucket = out.setdefault(str(inv["cid"]), [])
            if not any(x["invoiceNumber"] == inv["number"] for x in bucket):
                bucket.append(invoice_dict(inv))
    return out


@router.get("/reconciliation/sales/receipts")
@router.get("/reconciliation/daily")
def reconciliation_daily(request_date: str | None = None, start: str | None = None, end: str | None = None,
                         suggestions: bool = False, page: int = Query(1, ge=1), page_size: int | None = Query(None, ge=1, le=2000, alias="pageSize"), offset: int | None = Query(None, ge=0),
                         db: Session = Depends(get_db), user=Depends(_require_user)):
    """Credits for ONE day (request_date), a date range (start / end), or - with none of them - every uploaded date.

    With pageSize the credits come a page at a time, newest first (response: totalRows, page, totalPages) so a screen can show the first
    page at once and fetch the rest in the background. Without it, every credit is returned as before."""
    clock = {"start": time.perf_counter()}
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
            FROM {TABLE} r WHERE r.excluded=false AND COALESCE(r."isSplitParent",false)=false AND {scope_sql} GROUP BY r."receiptDate" ORDER BY r."receiptDate" DESC''', scope_params)]
    target = single or (d_end if d_end != date(2100, 1, 1) else None) or (date.fromisoformat(dates[0]["date"]) if dates else _business_today())
    nav = _one(db, f'''SELECT (SELECT MAX(r."receiptDate") FROM {TABLE} r WHERE r."receiptDate" < :d AND r.excluded=false AND COALESCE(r."isSplitParent",false)=false AND {scope_sql}) AS prev_d,
            (SELECT MIN(r."receiptDate") FROM {TABLE} r WHERE r."receiptDate" > :d AND r.excluded=false AND COALESCE(r."isSplitParent",false)=false AND {scope_sql}) AS next_d''',
               {**scope_params, "d": target})
    receipts = _rows(db, f'''SELECT r.id, r."receiptDate" AS receipt_date, r.bank, r.particulars, r.amount, r."companyName" AS company,
            r."customerKey" AS customer_id, r."customerName" AS customer_name, r.salesman, r."invoiceRefs" AS refs, r.status,
            r."statementType" AS statement_type, r."decidedByName" AS decided_by, r."decidedAt" AS decided_at, r."sourceFile" AS source_file,
            r."allocatedInvoiceNumber" AS alloc_no, r."allocatedAmount" AS alloc_amount, r."allocatedInvoiceId" AS alloc_id,
            r.utr, r."receiptType" AS rtype, r."paymentKind" AS pkind, r."paymentKindBy" AS pkind_by,
            COALESCE(r."reviewStatus",'REVIEWED') AS review_status, r."salespersonStatus" AS sp_status, r."salespersonByName" AS sp_by, r."salespersonAt" AS sp_at,
            r."matchMethod" AS match_method, r."matchEdited" AS match_edited, r."onAccount" AS on_account, r."onAccountNote" AS on_account_note, COALESCE(r."discountRate",0) AS discount_rate,
            (SELECT c."chequeNo" FROM {CHEQUE} c WHERE c."receiptId" = r.id LIMIT 1) AS cheque_no
        FROM {TABLE} r
        WHERE r."receiptDate" BETWEEN :s AND :e AND r.excluded=false AND COALESCE(r."isSplitParent",false)=false AND {scope_sql} ORDER BY r."receiptDate" DESC, r.amount DESC, r.id
        {"LIMIT :lim OFFSET :off" if page_size else ""}''',
               {**scope_params, "s": d_start, "e": d_end, **({"lim": page_size, "off": offset if offset is not None else (page - 1) * page_size} if page_size else {})})
    if page_size:
        total_rows = int(_one(db, f'''SELECT COUNT(*) AS n FROM {TABLE} r WHERE r."receiptDate" BETWEEN :s AND :e AND r.excluded=false AND COALESCE(r."isSplitParent",false)=false AND {scope_sql}''',
                              {**scope_params, "s": d_start, "e": d_end})["n"] or 0)
    else:
        total_rows = len(receipts)

    clock["credits"] = time.perf_counter()
    # Receipts still without a customer get another go against the current invoice list - in the background, so the page is not held up.
    if any(not r["customer_id"] for r in receipts):
        _rematch_in_background()

    customer_ids = sorted({str(r["customer_id"]) for r in receipts if r["customer_id"]})
    alloc_by_receipt = _allocations_of(db, [r["id"] for r in receipts])
    marked = sorted({a["number"] for lst in alloc_by_receipt.values() for a in lst})
    open_by_customer = _open_invoices(db, customer_ids, marked)
    # Non-INV Tally documents are not selectable sales invoices, but a positive
    # JOV/CDN-style receivable still means the customer has an outstanding
    # balance. Keep such receipts out of automatic ADVANCE classification until
    # Accounts has determined how that balance should be handled.
    other_open_balance_by_customer: dict[str, list[date | None]] = {}
    if customer_ids:
        for item in _rows(db, f'''SELECT i."customerId" AS cid, i."invoiceDate" AS doc_date
            FROM public."Invoice" i WHERE i."customerId"=ANY(:cids) AND i."isPaid"=false
              AND i."outstandingAmount">1 AND NOT ({invoice_document_type_sql("i")})''', {"cids": customer_ids}):
            doc_day = item["doc_date"].date() if isinstance(item["doc_date"], datetime) else item["doc_date"]
            other_open_balance_by_customer.setdefault(str(item["cid"]), []).append(doc_day)

    rows, totals = [], {"receipts": 0, "amount": 0.0, "approved": 0, "approvedAmount": 0.0,
                        "pending": 0, "pendingAmount": 0.0, "rejected": 0, "rejectedAmount": 0.0,
                        "spPending": 0, "spAccepted": 0, "spRejected": 0}
    clock["invoices"] = time.perf_counter()
    suggestion_memo: dict = {}
    aliases = load_aliases(db)
    admin_notes = {x["id"]: x["note"] for x in _rows(db, f'SELECT id, "adminNote" AS note FROM {TABLE} WHERE id = ANY(:ids) AND "adminNote" IS NOT NULL',
                                                      {"ids": [r["id"] for r in receipts]})}
    for r in receipts:
        amount = _num(r["amount"])
        refs = [x for x in (r["refs"] or "").split(",") if x]
        cid = str(r["customer_id"]) if r["customer_id"] else None
        open_invoices = [i for i in open_by_customer.get(cid, []) if not i["isPaid"]] if cid else []
        # The invoice suggestion is a search over combinations of the customer's open invoices (up to ~0.2 s for a customer with
        # many), so thousands of pending receipts took minutes. No screen reads it from this list (the invoice popup asks for its own
        # proposal), so it is only worked out when asked for with ?suggestions=true, and then only for receipts nobody has worked on;
        # equal credits of one customer (same amount, same references) share one search.
        if not suggestions or r["alloc_no"] or r["status"] != "PENDING":
            candidates = []
        else:
            memo_key = (cid, round(amount, 2), tuple(refs))
            if memo_key not in suggestion_memo:
                suggestion_memo[memo_key] = _candidates(open_invoices, refs, amount)
            candidates = suggestion_memo[memo_key]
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
        can_edit = names is None                                   # accounts / admins: send back, mark updated
        allowed_salesmen = {_skey(n) for n in names} if names is not None else set()
        in_scope = names is None or bool(r["salesman"] and _skey(r["salesman"]) in allowed_salesmen)
        is_accounts = str(user.get("role") or "").upper() in ("ACCOUNTS", "ACCOUNTANT")
        is_discounting = str(r["pkind"] or "").upper() == "DISCOUNTING"
        can_approve = in_scope and not is_accounts and not is_discounting and status != "APPROVED"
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
                            "invoiceDate": inv.get("invoiceDate"), "invoiceAmount": inv.get("invoiceAmount"),
                            "mappedAmount": _num(m["amount"]) if m else None, "hint": reason_by_no.get(inv["invoiceNumber"].upper())})
        cheque = bool(r["cheque_no"]) or matching.is_cheque(r["particulars"], r["utr"])
        receipt_day = r["receipt_date"].date() if isinstance(r["receipt_date"], datetime) else r["receipt_date"]
        payable = bool(mine) or any(not (c["invoiceDate"] and receipt_day and c["invoiceDate"] > receipt_day.isoformat()) for c in choices)
        other_open_balance = any(d is None or receipt_day is None or d <= receipt_day
                                 for d in other_open_balance_by_customer.get(cid, [])) if cid else False
        rows.append({
            "checkCustomer": _doubtful_customer(r["company"], r["particulars"], r["customer_name"], cid, aliases) if cid and sp != "ACCEPTED" and status == "PENDING" else None,
            "invoices": choices, "hasInvoices": bool(choices), "advanceReviewRequired": other_open_balance,
            "onAccount": r["on_account"], "onAccountNote": r["on_account_note"],
            "allocations": [{"invoiceNumber": a["number"], "amount": _num(a["amount"]), "note": a["note"], "mappedBy": a["by"], "mappedAt": a["at"].isoformat() if a["at"] else None} for a in mine],
            "mappedBy": mine[0]["by"] if mine else None,
            "matchMethod": r["match_method"] if mine else None, "matchEdited": bool(r["match_edited"]) if mine else False,
            "id": r["id"], "receiptDate": r["receipt_date"].isoformat() if r["receipt_date"] else None, "discountRate": _num(r.get("discount_rate")),
            "bank": r["bank"], "particulars": r["particulars"], "amount": amount,
            "companyName": r["company"], "customerId": cid, "customerName": r["customer_name"],
            "matched": bool(cid), "salesman": r["salesman"], "status": status,
            "statementType": r["statement_type"], "candidates": candidates,
            "candidateCoverage": round(sum(c["outstanding"] for c in candidates), 2),
            "closedInvoiceRefs": closed_refs,
            "allocatedInvoiceNumber": r["alloc_no"], "allocatedAmount": _num(r["alloc_amount"]) if r["alloc_amount"] is not None else None,
            "allocationId": r["alloc_id"], "adminNote": admin_notes.get(r["id"]),
            "canOnAccount": bool(cid) and in_scope and not is_discounting and status != "APPROVED",
            "canSendToAdmin": bool(cid) and in_scope and not is_discounting and status != "APPROVED",
            "canDecide": can_edit, "canEdit": can_approve, "canApprove": can_approve,
            "decidedBy": r["decided_by"], "decidedAt": r["decided_at"].isoformat() if r["decided_at"] else None,
            "utr": r["utr"], "type": r["rtype"],
            # "Advance" is determined as of the receipt date.  A future-dated
            # invoice may be open in today's snapshot, but it cannot make an
            # earlier receipt a normal invoice payment.  Use the same date-
            # filtered predicate for both payable and standing.
            **_kind_fields(r, cid, payable, cheque, standing=other_open_balance or
                           (payable and any(c["outstanding"] > 1 for c in choices
                                            if not (c["invoiceDate"] and r["receipt_date"]
                                                    and c["invoiceDate"] > r["receipt_date"].isoformat()[:10])))),
            "chequeNo": r["cheque_no"], "isCheque": cheque,
            "salespersonStatus": sp, "salespersonBy": r["sp_by"], "salespersonAt": r["sp_at"].isoformat() if r["sp_at"] else None,
            "suggestedInvoice": ({"invoiceNumber": candidates[0]["invoiceNumber"], "reason": candidates[0]["reason"],
                                  "outstanding": candidates[0]["outstanding"]} if candidates and not r["alloc_no"] else None),
        })

    clock["rows"] = time.perf_counter()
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
    clock["end"] = time.perf_counter()
    if clock["end"] - clock["start"] > 2:      # leaves a trail in the log for the next "why is it slow"
        _log.warning("Payments list took %.1fs: dates+credits %.1fs (%d credits), invoices %.1fs (%d customers), rows %.1fs, groups %.1fs",
                     clock["end"] - clock["start"], clock["credits"] - clock["start"], len(receipts), clock["invoices"] - clock["credits"],
                     len(customer_ids), clock["rows"] - clock["invoices"], clock["end"] - clock["rows"])
    return {"totalRows": total_rows, "page": page if page_size else 1, "pageSize": page_size,
            "totalPages": max(1, -(-total_rows // page_size)) if page_size else 1,
            "date": target.isoformat(), "mode": "day" if single else "range", "start": None if d_start.year == 2000 else d_start.isoformat(),
            "end": None if d_end.year == 2100 else d_end.isoformat(), "dates": dates,
            "prevDate": nav["prev_d"].isoformat() if nav["prev_d"] else None,
            "nextDate": nav["next_d"].isoformat() if nav["next_d"] else None,
            "summary": totals, "rows": rows, "groups": group_list, "empty": not rows}


def _receipt_for_mapping(db, user, receipt_id):
    _require_sales_side(user)
    row = _one(db, f'''SELECT id, salesman, status, amount, "customerKey" AS ck, "allocatedInvoiceId" AS inv, "invoiceRefs" AS refs, excluded,
            particulars, utr, bank, "companyName" AS company, "receiptDate" AS rdate, "matchMethod" AS saved_method, "onAccount" AS on_account, "onAccountNote" AS on_account_note,
            COALESCE("reviewStatus",'REVIEWED') AS review_status, COALESCE("discountRate",0) AS discount_rate,
            "paymentKind" AS payment_kind,
            EXISTS (SELECT 1 FROM {CHEQUE} c WHERE c."receiptId" = {TABLE}.id) AS in_cheque_register FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    if row["excluded"]:
        raise HTTPException(400, "This credit is excluded from sales collections. Include it first.")
    if str(row.get("payment_kind") or "").upper() == "DISCOUNTING":
        raise HTTPException(403, "Discounting invoices are selected and maintained by Admin in Payments → Discounts. Salespeople cannot allocate these invoices.")
    _assert_scope(user, row["salesman"])
    if not row["ck"]:
        raise HTTPException(400, "This receipt is not matched to a customer, so no invoice can be mapped to it.")
    if row["status"] == "APPROVED":
        raise HTTPException(400, "Accounts has already updated this receipt in the outstanding. Ask accounts to send it back first.")
    if row["status"] == "REJECTED":
        raise HTTPException(400, "This receipt is rejected. Undo the rejection before mapping it.")
    return row


def _is_cheque(row) -> bool:
    """A credit paid in by cheque: paired with a cheque register entry, or recognised from the credit itself."""
    return bool(row.get("in_cheque_register")) or matching.is_cheque(row.get("particulars"), row.get("utr"))


def _doubtful_customer(company, particulars, customer_name, cid, aliases) -> str | None:
    """The name the bank printed, when it does not clearly say it is this customer (a similar-looking name was matched).
    Names a person has confirmed before, cut-off and abbreviated names, and programme codes are not doubtful."""
    theirs, ours = loose_key(clean_sender(company or "")), loose_key(customer_name or "")
    if not ours:
        return None
    if theirs and (theirs == ours or (len(theirs) >= 8 and ours.startswith(theirs)) or (len(ours) >= 10 and theirs.startswith(ours))):
        return None
    if theirs and str((aliases or {}).get(theirs) or "") == str(cid):
        return None
    words, full = spelled(clean_sender(company or "")), spelled(customer_name or "")
    if len(words) >= 2 and len(words) <= len(full) and all(f.startswith(w) and len(w) >= 3 for w, f in zip(words, full)):
        return None
    if ours in "".join(name_tokens(particulars or "")) or party_rules.programme_of(particulars, party_rules.DEFAULTS):
        return None
    return company or "not printed by the bank"


def _ensure_hold(db, receipt_id, customer_id, amount) -> None:
    """Saved invoices are only set aside from the outstanding while the money is on hold. A credit whose customer was matched
    after the upload has no hold yet: without one the same invoice could be paid a second time."""
    if customer_id and not _one(db, 'SELECT 1 AS x FROM recon.payment_hold WHERE "receiptId"=:r AND "customerKey"=:c', {"r": receipt_id, "c": str(customer_id)}):
        db.execute(text('DELETE FROM recon.payment_hold WHERE "receiptId"=:r AND "customerKey" IS NULL'), {"r": receipt_id})
        create_payment_hold(db, receipt_id, customer_id, amount)


PLAN_WINDOW_DAYS = 45      # waiting payments this close together compete for the same invoices
PLAN_LIMIT = 60


def _plan_for(db, ck, targets: list[str], profile, fifo_only=(), exclude_receipt: str = "") -> tuple[dict, list[dict]]:
    """The suggestion for each target credit of one customer, planned together with the customer's other waiting credits."""
    waiting = _rows(db, f'''SELECT r.id, r."receiptDate" AS d, r.amount, r."invoiceRefs" AS refs, r.particulars, r.utr,
            EXISTS (SELECT 1 FROM {CHEQUE} c WHERE c."receiptId" = r.id) AS in_cheque_register
        FROM {TABLE} r WHERE r."customerKey"=:c AND (r.id = ANY(:t) OR (r.excluded=false AND r.status='PENDING' AND COALESCE(r."isSplitParent",false)=false
              AND COALESCE(r."salespersonStatus",'PENDING')='PENDING' AND COALESCE(r."paymentKind",'') NOT IN ('ADVANCE','LC','OTHER','DISCOUNTING')
              AND r."onAccount" IS NULL AND NOT EXISTS (SELECT 1 FROM {ALLOCATION} a WHERE a."receiptId" = r.id)))''', {"c": str(ck), "t": targets})
    wanted = [w["d"] for w in waiting if w["id"] in targets]
    if not wanted:
        return {}, []
    since, until = min(wanted) - timedelta(days=PLAN_WINDOW_DAYS), max(wanted) + timedelta(days=PLAN_WINDOW_DAYS)
    near = [w for w in waiting if w["id"] in targets or since <= w["d"] <= until]
    near.sort(key=lambda w: (w["id"] not in targets, abs((w["d"] - max(wanted)).days)))
    near = near[:max(PLAN_LIMIT, len(targets))]
    invoices = _mappable_invoices(db, ck, exclude_receipt)
    receipts = [{"id": w["id"], "date": w["d"], "amount": _num(w["amount"]), "refs": [x for x in (w["refs"] or "").split(",") if x],
                 "cheque": _is_cheque(w)} for w in near]
    return allocate.plan(invoices, receipts, profile=profile, fifo_only=fifo_only), invoices


def _mappable_invoices(db, customer_id, receipt_id) -> list[dict]:
    """The customer's open invoices as this receipt sees them (its own saved mapping is not deducted), oldest first."""
    sql = _INVOICE_SQL.format(exclude='AND a."receiptId" <> :ex', where='i."customerId" = :cid AND i."isPaid"=false', invoice_type=invoice_document_type_sql("i")) + '''
        WHERE t.outstanding > 0.004
          AND NOT EXISTS (SELECT 1 FROM recon.discount_voucher_line dv WHERE dv."invoiceId"=t.id AND dv."receiptId"<>:ex)'''
    def iso_day(value):
        value = value.date() if isinstance(value, datetime) else value
        return value.isoformat() if value else None
    return matching.oldest_first([{"invoiceId": r["id"], "invoiceNumber": r["number"], "outstanding": _num(r["outstanding"]),
                                   "dueDate": iso_day(r["due"]),
                                   "invoiceDate": iso_day(r["inv_date"]),
                                   "invoiceAmount": _num(r["inv_amount"]), "taxableValue": _num(r["taxable_value"]) if r.get("taxable_value") is not None else None}
                                  for r in _rows(db, sql, {"cid": customer_id, "ex": receipt_id})])


@router.post("/reconciliation/sales/receipts/auto")
def automatic_choices(body: dict = Body(...), db: Session = Depends(get_db), user=Depends(_require_user)):
    """The automatic Best Case / FIFO / Manual choice for the receipts shown on screen (the table asks for a screenful at a time).

    Only receipts nobody has worked on get one: matched to a customer, pending, no invoices saved. Nothing is written. The search is
    cut off after a few seconds; receipts it did not reach come back in ``later`` for the screen to ask again."""
    if str(user.get("role") or "").upper() in ("ACCOUNTS", "ACCOUNTANT"):
        return {"results": {}, "later": []}
    ids = [str(i) for i in (body.get("ids") or [])][:60]
    if not ids:
        return {"results": {}, "later": []}
    rows = _rows(db, f'''SELECT r.id, r.salesman, r.amount, COALESCE(r."discountRate",0) AS discount_rate, r."paymentKind" AS payment_kind, r."customerKey" AS ck, r."invoiceRefs" AS refs, r.particulars, r.utr, r."receiptDate" AS rdate,
            EXISTS (SELECT 1 FROM {CHEQUE} c WHERE c."receiptId" = r.id) AS in_cheque_register
        FROM {TABLE} r WHERE r.id = ANY(:ids) AND r.excluded=false AND r.status='PENDING' AND r."customerKey" IS NOT NULL
          AND COALESCE(r."paymentKind", '') NOT IN ('ADVANCE', 'LC', 'OTHER', 'DISCOUNTING')
          AND r."onAccount" IS NULL AND NOT EXISTS (SELECT 1 FROM {ALLOCATION} a WHERE a."receiptId" = r.id)''', {"ids": ids})
    deadline = time.perf_counter() + 6
    by_customer: dict[str, list[dict]] = {}
    for row in rows:
        try:
            _assert_scope(user, row["salesman"])
        except HTTPException:
            continue
        by_customer.setdefault(str(row["ck"]), []).append(row)
    results, later = {}, []
    for ck, mine in by_customer.items():
        if time.perf_counter() > deadline:
            later.extend(r["id"] for r in mine)
            continue
        plans, invoices = _plan_for(db, ck, [r["id"] for r in mine], utrflow.customer_profile(db, ck))
        for row in mine:
            entry = plans.get(row["id"])
            if not entry:
                continue
            picks = [{"invoiceNumber": number, "amount": round(value, 2)} for number, value in entry["picks"].items()]
            matched = "MATCH" in entry["basis"].values()
            method = "BEST" if matched else "FIFO" if picks else "MANUAL"
            results[row["id"]] = {"method": method, "decided": bool(picks), "basis": allocate.describe(entry), "count": len(picks),
                                  "confidence": entry["confidence"] or "LOW",
                                  # One click only when every rupee is explained by evidence; anything filled by age needs a look.
                                  "oneClick": matched and entry["confidence"] == "HIGH" and not entry["filled"] and entry["unallocated"] <= 1,
                                  "filled": entry["filled"], "total": round(sum(p["amount"] for p in picks), 2),
                                  "invoices": picks, "hasInvoices": bool(invoices)}
    return {"results": results, "later": later}


@router.get("/reconciliation/sales/receipts/{receipt_id}/proposal")
def invoice_proposal(receipt_id: str, method: str = "MANUAL", fresh: bool = False, db: Session = Depends(get_db), user=Depends(_require_user)):
    """What the invoice popup shows: the customer's open invoices with the amounts pre-filled by the chosen method.
    BEST and FIFO propose afresh; MANUAL shows what is saved now. AUTO shows what is saved if anything is, and otherwise
    chooses between Best Case and FIFO (whichever pays off more invoices) and says which it chose; when it cannot decide it
    answers MANUAL with nothing selected. fresh=true makes AUTO ignore a saved selection. Nothing is written."""
    method = method.upper()
    if method not in matching.METHODS + ("AUTO",):
        raise HTTPException(400, "method must be AUTO, BEST, FIFO or MANUAL")
    row = _receipt_for_mapping(db, user, receipt_id)
    invoices = _mappable_invoices(db, row["ck"], receipt_id)
    amount = _num(row["amount"])
    settlement_amount = _receipt_settlement_capacity(amount, row.get("discount_rate")) if row.get("discount_rate") else Decimal(str(amount))
    refs = [x for x in (row.get("refs") or "").split(",") if x]
    cheque = _is_cheque(row)
    saved = {a["number"]: _num(a["amount"]) for a in _allocations_of(db, [receipt_id]).get(receipt_id, [])}
    extra: dict = {"cheque": cheque}
    basis_by_invoice: dict = {}
    if method == "AUTO" and (saved or row.get("on_account")) and not fresh:      # fresh=true chooses again whatever is saved
        method, picked = (row.get("saved_method") or "MANUAL"), saved
        extra.update(saved=True, decided=True, basis="Saved invoice selection.")
    elif method == "MANUAL":
        picked = saved
    else:
        plans, _seen = _plan_for(db, row["ck"], [receipt_id], utrflow.customer_profile(db, row["ck"]),
                                 fifo_only={receipt_id} if method == "FIFO" else (), exclude_receipt=receipt_id)
        entry = plans.get(receipt_id) or {"picks": {}, "basis": {}, "unallocated": amount, "rule": "", "setAside": 0}
        picked, basis_by_invoice = entry["picks"], entry["basis"]
        chosen = "BEST" if "MATCH" in basis_by_invoice.values() else "FIFO" if picked else "MANUAL"
        method = chosen if method == "AUTO" else method
        extra.update(saved=False, decided=bool(picked), basis=allocate.describe(entry))
    notes = {a["number"]: a["note"] for a in _allocations_of(db, [receipt_id]).get(receipt_id, [])}
    last = _one(db, f'''SELECT "onAccount" AS label FROM {TABLE} WHERE "customerKey"=:c AND "onAccount" IS NOT NULL
            ORDER BY "receiptDate" DESC, "createdAt" DESC LIMIT 1''', {"c": row["ck"]})
    return {"id": receipt_id, "method": method, "amount": amount, "settlementCapacity": float(settlement_amount), "discountRate": _num(row.get("discount_rate")), "selected": round(sum(picked.values()), 2), **extra,
            "onAccount": row.get("on_account"), "onAccountNote": row.get("on_account_note"), "onAccountLabels": list(ON_ACCOUNT_LABELS),
            "onAccountSuggested": last["label"] if last else None,
            "invoices": [{**i, "amount": picked.get(i["invoiceNumber"]), "note": notes.get(i["invoiceNumber"]),
                          "basis": basis_by_invoice.get(i["invoiceNumber"])} for i in invoices]}


@router.post("/reconciliation/{receipt_id}/allocations")
def map_invoices(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Save the invoices a receipt pays (the salesman of that customer, or an admin). body.allocations = [{invoiceNumber, amount}];
    an empty list clears the mapping. body.method (optional) records how they were picked. The system's invoices are not changed."""
    row = _receipt_for_mapping(db, user, receipt_id)
    method = str(body.get("method") or "").upper() or None
    if method and method not in matching.METHODS:
        raise HTTPException(400, "method must be BEST, FIFO or MANUAL")
    # The proposal is worked out before saving, so an edited selection can be told apart from an accepted one.
    settlement_capacity = _receipt_settlement_capacity(row["amount"], row.get("discount_rate")) if row.get("discount_rate") else Decimal(str(row["amount"]))
    proposal = None
    if method in ("BEST", "FIFO"):
        plans, _seen = _plan_for(db, row["ck"], [receipt_id], utrflow.customer_profile(db, row["ck"]),
                                 fifo_only={receipt_id} if method == "FIFO" else (), exclude_receipt=receipt_id)
        proposal = (plans.get(receipt_id) or {}).get("picks")
    open_invoices = _mappable_invoices(db, row["ck"], receipt_id)          # as the engine saw them: this receipt's own mapping not deducted
    profile = utrflow.customer_profile(db, row["ck"])                      # before anything is written: it may commit its own upsert
    on_account = row.get("on_account")
    on_account_note = row.get("on_account_note")
    if "onAccount" in body:
        on_account = str(body.get("onAccount") or "").strip().upper() or None
        if on_account and on_account not in ON_ACCOUNT_LABELS:
            raise HTTPException(400, f"ON ACC must be one of {', '.join(ON_ACCOUNT_LABELS)}.")
        on_account_note = (str(body.get("onAccountNote") or "").strip()[:NOTE_LIMIT] or None) if on_account else None
    saved = _write_allocations(db, user, receipt_id, settlement_capacity, row["ck"], body.get("allocations") or [])
    if saved or on_account:
        _ensure_hold(db, receipt_id, row["ck"], row["amount"])
    db.execute(text(f'UPDATE {TABLE} SET "onAccount"=:a, "onAccountNote"=:n WHERE id=:id'), {"a": on_account, "n": on_account_note, "id": receipt_id})
    outcome = utrflow.learn_from_save(db, user, row, open_invoices, saved, profile, row.get("rdate"), _is_cheque(row))
    edited = proposal is not None and {k.upper(): round(v, 2) for k, v in proposal.items()} != {a["invoiceNumber"].upper(): round(a["amount"], 2) for a in saved}
    db.execute(text(f'UPDATE {TABLE} SET "matchMethod"=:m, "matchEdited"=:e WHERE id=:id'),
               {"m": method if saved else None, "e": bool(saved) and edited, "id": receipt_id})
    # Whatever was changed has not been approved yet: the salesman approves what he sees.
    db.execute(text(f'''UPDATE {TABLE} SET "salespersonStatus"='PENDING', "salespersonAt"=NULL WHERE id=:id AND "salespersonStatus"='ACCEPTED' '''),
               {"id": receipt_id})
    _audit(db, user, "RECONCILIATION_MAPPED", f"{receipt_id}: {', '.join(a['invoiceNumber'] + '=' + str(a['amount']) for a in saved) or 'cleared'}"
           + (f" ({method}{' edited' if edited else ''})" if method and saved else ""))
    bump_version(db)
    db.commit()
    total = round(sum(a["amount"] for a in saved), 2)
    return {"id": receipt_id, "allocations": saved, "mapped": total, "unmapped": round(_num(row["amount"]) - total, 2),
            "matchMethod": method if saved else None, "matchEdited": bool(saved) and edited, "suggestionOutcome": outcome,
            "onAccount": on_account, "onAccountNote": on_account_note}


def _mark_updated(db, user, receipt_id) -> dict:
    """Accounts' step: a receipt the salesman marked paid has been updated in the outstanding."""
    row = _one(db, f'''SELECT id, salesman, status, amount, excluded, "salespersonStatus" AS sp, "allocatedInvoiceId" AS inv,
            "allocatedAmount" AS alloc, "onAccount" AS on_account FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    if row["excluded"]:
        raise HTTPException(400, "This credit is excluded from sales collections.")
    if row["sp"] != "ACCEPTED" or not (row["inv"] or row["on_account"]):
        raise HTTPException(400, "The salesman has not marked this receipt paid against invoices yet.")
    db.execute(text(f'''UPDATE {TABLE} SET status='APPROVED', "decidedById"=:uid, "decidedByName"=:name, "decidedAt"=now() WHERE id=:id'''),
               {"uid": user["id"], "name": user.get("name") or user.get("username"), "id": receipt_id})
    _audit(db, user, "RECONCILIATION_ACCEPTED", f"{receipt_id} updated in outstanding")
    return {"id": receipt_id, "status": "APPROVED", "applied": _num(row["alloc"]), "unapplied": round(_num(row["amount"]) - _num(row["alloc"]), 2)}


@router.post("/reconciliation/{receipt_id}/mark-payment")
def mark_payment(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Accounts: confirm that a receipt the salesman marked paid is now updated in the outstanding. Invoices are not changed here."""
    _require_accounts(user)
    result = _mark_updated(db, user, receipt_id)
    bump_version(db)
    db.commit()
    return result


@router.post("/reconciliation/approved-invoices/mark-updated")
def mark_many_updated(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Accounts: mark several receipts (everything the salesman approved) as updated in the outstanding in one go."""
    _require_accounts(user)
    ids = [str(i) for i in (body.get("receiptIds") or []) if i]
    if not ids:
        raise HTTPException(400, "Select at least one row.")
    done, skipped = [], []
    for rid in dict.fromkeys(ids):
        try:
            _mark_updated(db, user, rid)
            done.append(rid)
        except HTTPException as exc:
            skipped.append({"id": rid, "reason": exc.detail})
    bump_version(db)
    db.commit()
    return {"updated": len(done), "skipped": skipped}


@router.patch("/reconciliation/{receipt_id}")
def edit_receipt(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Edit a receipt; if it is allocated, keep its allocation within what the invoice still owes."""
    _require_accounts(user)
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
    for hold in _rows(db, 'UPDATE recon.payment_hold SET amount=:a WHERE "receiptId"=:r RETURNING id', {"a": receipt_amount, "r": receipt_id}):
        holds.refresh(db, hold["id"])
    _audit(db, user, "RECONCILIATION_EDITED", f"{receipt_id}: amount={receipt_amount}, allocated={allocated_amount}, date={receipt_date.isoformat()}")
    bump_version(db)
    db.commit()
    updated = bool(row["inv_id"])
    return {"success": True, "id": receipt_id, "amount": float(receipt_amount),
            "allocatedAmount": float(allocated_amount) if allocated_amount is not None else None,
            "receiptDate": receipt_date.isoformat(), "paymentUpdated": updated,
            "message": "Receipt and its invoice allocation updated." if updated else "Receipt details saved. Accept it against an invoice to allocate it."}


@router.post("/reconciliation/{receipt_id}/decision")
def decide_receipt(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Accounts: approve = updated in outstanding (needs the salesman's approval first); reset = send back to the salesman."""
    _require_accounts(user)
    action = str(body.get("action") or "").lower()
    if action not in STATUS_FOR_ACTION:
        raise HTTPException(400, "action must be approve, reject or reset")
    row = _one(db, f'''SELECT id, salesman, status, amount, "allocatedInvoiceId", "allocatedAmount", excluded FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    if row["excluded"]:
        raise HTTPException(400, "This credit is excluded from sales collections. Include it first.")
    _assert_scope(user, row["salesman"])
    if action == "approve":
        _mark_updated(db, user, receipt_id)
        bump_version(db)
        db.commit()
        return {"id": receipt_id, "status": "APPROVED", "amount": _num(row["amount"])}
    new_status = STATUS_FOR_ACTION[action]
    if action == "reject":
        _release_allocation(db, row)
    db.execute(text(f'''UPDATE {TABLE} SET status=:status, "decidedById"=:uid, "decidedByName"=:name, "decidedAt"=now() WHERE id=:id'''),
               {"status": new_status, "uid": user["id"], "name": user.get("name") or user.get("username"), "id": receipt_id})
    if action == "reset":          # sent back: the salesman looks at it again (his mapping is kept for him to correct)
        db.execute(text(f'''UPDATE {TABLE} SET "salespersonStatus"='PENDING', "salespersonAt"=NULL WHERE id=:id'''), {"id": receipt_id})
    _audit(db, user, "RECONCILIATION_DECISION", f"{receipt_id}: {row['status']} -> {new_status} amount={row['amount']}")
    bump_version(db)
    db.commit()
    return {"id": receipt_id, "status": new_status, "amount": _num(row["amount"])}


@router.post("/reconciliation/{receipt_id}/salesperson")
def salesperson_decision(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """The salesman's decision: accept = PAID against the invoices he mapped, reject = NOT PAID, reset = back to pending."""
    action = str(body.get("action") or "").lower()
    if action not in SALESPERSON_ACTIONS:
        raise HTTPException(400, "action must be accept, reject or reset")
    if action != "reject":                  # anybody who sees a payment may send it to the administrator
        _require_sales_side(user)
    row = _one(db, f'''SELECT id, salesman, excluded, status, "salespersonStatus" AS sp, "allocatedInvoiceId" AS inv, "allocatedInvoiceNumber" AS nums,
            amount, "allocatedAmount" AS alloc, "onAccount" AS on_account, "customerKey" AS ck, particulars, "companyName" AS company, bank,
            COALESCE("reviewStatus",'REVIEWED') AS review_status FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    if row["excluded"]:
        raise HTTPException(400, "This credit is excluded from sales collections.")
    _assert_scope(user, row["salesman"])
    if row["status"] == "APPROVED":
        raise HTTPException(400, "Accounts has already updated this receipt in the outstanding. Ask accounts to send it back first.")
    if action == "accept":
        if not row["inv"] and not row["on_account"]:
            raise HTTPException(400, "Select the invoices this payment settles, or mark it ON ACC, before marking it paid.")
        left = Decimal(str(row["amount"])) - Decimal(str(row["alloc"] or 0))
        if left > ON_ACCOUNT_SLACK and not row["on_account"]:
            raise HTTPException(400, f"₹{left:,.2f} of this payment is not against any invoice. Choose ON ACC for the balance, then mark it paid.")
        for a in _allocations_of(db, [receipt_id]).get(receipt_id, []):
            open_now = _effective_outstanding(db, a["iid"], exclude_receipt=receipt_id)
            if Decimal(str(a["amount"])) > open_now + ON_ACCOUNT_SLACK:
                raise HTTPException(409, f"Invoice {a['number']} now has only ₹{max(open_now, Decimal('0')):,.2f} open. Open the payment and choose the invoices again.")
        _ensure_hold(db, receipt_id, row["ck"], row["amount"])
        utrflow.learn_sender(db, user, row, row["ck"])         # approved by a person: this sender is this customer
    status = SALESPERSON_ACTIONS[action]
    if action == "reject":          # not paid: nothing stays mapped
        _release_allocation(db, row)
    db.execute(text(f'''UPDATE {TABLE} SET "salespersonStatus"=:s, "salespersonById"=:uid, "salespersonByName"=:name,
            "salespersonAt"=CASE WHEN :s='PENDING' THEN NULL ELSE now() END WHERE id=:id'''),
               {"s": status, "uid": user["id"], "name": user.get("name") or user.get("username"), "id": receipt_id})
    admin_note = (str(body.get("note") or "").strip()[:NOTE_LIMIT] or None) if action == "reject" else None
    db.execute(text(f'UPDATE {TABLE} SET "adminNote"=:n WHERE id=:id'), {"n": admin_note, "id": receipt_id})
    _audit(db, user, "RECONCILIATION_SALESPERSON", f"{receipt_id}: {row['sp']} -> {status}")
    bump_version(db)
    db.commit()
    return {"id": receipt_id, "salespersonStatus": status}


@router.post("/reconciliation/{receipt_id}/on-account")
def mark_on_account(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Put what is not against an invoice ON ACC and mark the payment paid. For the salesman of the customer, accounts and
    administrators. Invoices already saved on the payment are kept."""
    label = str(body.get("onAccount") or "").strip().upper()
    if label not in ON_ACCOUNT_LABELS:
        raise HTTPException(400, f"ON ACC must be one of {', '.join(ON_ACCOUNT_LABELS)}.")
    note = str(body.get("note") or "").strip()[:NOTE_LIMIT] or None
    row = _one(db, f'''SELECT id, salesman, excluded, status, amount, "allocatedAmount" AS alloc, "customerKey" AS ck, "paymentKind" AS kind,
            particulars, "companyName" AS company, bank FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row or row["excluded"]:
        raise HTTPException(404, "Receipt not found")
    _assert_scope(user, row["salesman"])
    if not row["ck"]:
        raise HTTPException(400, "This payment is unmapped. Give it a customer first.")
    if row["status"] == "APPROVED":
        raise HTTPException(400, "Accounts has already updated this receipt in the outstanding.")
    if str(row["kind"] or "").upper() == "DISCOUNTING":
        raise HTTPException(400, "A discounting payment is handled by the administrator under Discounts.")
    if Decimal(str(row["amount"])) - Decimal(str(row["alloc"] or 0)) <= ON_ACCOUNT_SLACK:
        raise HTTPException(400, "The whole payment is already against invoices; there is nothing to put ON ACC.")
    _ensure_hold(db, receipt_id, row["ck"], row["amount"])
    db.execute(text(f'''UPDATE {TABLE} SET "onAccount"=:a, "onAccountNote"=:n, "adminNote"=NULL, "salespersonStatus"='ACCEPTED',
            "salespersonById"=:uid, "salespersonByName"=:name, "salespersonAt"=now() WHERE id=:id'''),
               {"a": label, "n": note, "uid": user["id"], "name": user.get("name") or user.get("username"), "id": receipt_id})
    _audit(db, user, "RECONCILIATION_ON_ACCOUNT", f"{receipt_id}: ON ACC {label}")
    bump_version(db)
    db.commit()
    return {"id": receipt_id, "onAccount": label}


@router.post("/reconciliation/{receipt_id}/customer")
def assign_customer(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Admin: attach a credit the system could not match to a customer, so that customer's salesman receives it."""
    _require_admin(user)
    cid = str(body.get("customerId") or "").strip()
    row = _one(db, f'SELECT id, status, excluded, "isSplitParent" AS is_split_parent, "companyName" AS company, particulars, bank, "customerKey" AS ck FROM {TABLE} WHERE id=:id', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    if row["excluded"]:
        raise HTTPException(400, "Excluded credits cannot be assigned to a customer.")
    if row.get("is_split_parent"):
        legacy_children = _rows(db, f'SELECT id,status FROM {TABLE} WHERE "parentReceiptId"=:id', {"id": receipt_id})
        if any(child["status"] == "APPROVED" or _one(db, f'SELECT 1 AS x FROM {ALLOCATION} WHERE "receiptId"=:id LIMIT 1', {"id": child["id"]}) for child in legacy_children):
            raise HTTPException(409, "This legacy split receipt already has invoice allocations or an Accounts update. Resolve those child records before remapping the original credit.")
        db.execute(text(f'DELETE FROM {TABLE} WHERE "parentReceiptId"=:id'), {"id": receipt_id})
        db.execute(text(f'UPDATE {TABLE} SET "isSplitParent"=false WHERE id=:id'), {"id": receipt_id})
    if row["status"] == "APPROVED":
        raise HTTPException(400, "This receipt is already updated in the outstanding.")
    customers, _index, salesman_by_customer = _customer_context(db)
    hit = next((c for c in customers if str(c["id"]) == cid), None)
    if not hit:
        raise HTTPException(404, "Customer not found.")
    _release_allocation(db, row)
    if str(row.get("ck") or "") != str(hit["id"]):
        db.execute(text('DELETE FROM recon.discount_voucher_line WHERE "receiptId"=:id'), {"id": receipt_id})
    utrflow.learn_sender(db, user, row, hit["id"], replace_customer=row.get("ck"))     # the sender of this credit is this customer, whoever it pointed at before
    db.execute(text(f'''UPDATE {TABLE} SET "customerKey"=:ck, "customerName"=:cn, salesman=:sm, "salespersonStatus"='PENDING', "salespersonAt"=NULL WHERE id=:id'''),
               {"ck": hit["id"], "cn": hit["name"], "sm": salesman_by_customer.get(str(hit["id"])), "id": receipt_id})
    db.execute(text('DELETE FROM recon.payment_hold WHERE "receiptId"=:id'), {"id": receipt_id})
    amount_row = _one(db, f'SELECT amount FROM {TABLE} WHERE id=:id', {"id": receipt_id})
    create_payment_hold(db, receipt_id, hit["id"], amount_row["amount"])
    salesman = salesman_by_customer.get(str(hit["id"]))
    key = loose_key(clean_sender(row["company"] or ""))
    also = 0
    if len(key) >= 4:
        save_alias(db, user, key, hit["id"])
        waiting = _rows(db, f'''SELECT id, amount, "companyName" AS company FROM {TABLE} WHERE "customerKey" IS NULL AND excluded=false
                AND status='PENDING' AND COALESCE("isSplitParent",false)=false AND id<>:id''', {"id": receipt_id})
        for other in waiting:                                   # exactly the same payer name, nothing looser
            if loose_key(clean_sender(other["company"] or "")) == key:
                db.execute(text(f'UPDATE {TABLE} SET "customerKey"=:ck, "customerName"=:cn, salesman=:sm WHERE id=:id'),
                           {"ck": hit["id"], "cn": hit["name"], "sm": salesman, "id": other["id"]})
                _ensure_hold(db, other["id"], hit["id"], other["amount"])
                also += 1
    _audit(db, user, "RECONCILIATION_CUSTOMER", f"{receipt_id} assigned to {hit['name']}")
    bump_version(db)
    db.commit()
    return {"id": receipt_id, "customerName": hit["name"], "salesman": salesman, "alsoApplied": also}


@router.post("/reconciliation/{receipt_id}/classify")
def classify_receipt(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Admin: give a credit its customer and say what kind of payment it is (the "Map customer & type" / "Set type" window)."""
    _require_admin(user)
    kind = kinds.clean_kind(body.get("kind"))
    if not kind:
        raise HTTPException(400, "Choose the kind of payment.")
    row = _one(db, f'''SELECT id, status, excluded, "customerKey" AS ck, "receiptDate" AS rdate, "paymentKind" AS kind FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row or row["excluded"]:
        raise HTTPException(404, "Receipt not found")
    if row["status"] == "APPROVED":
        raise HTTPException(400, "This receipt is already updated in the outstanding.")
    cid = str(body.get("customerId") or "").strip()
    owner = cid or str(row["ck"] or "")
    if kind == "ADVANCE" and owner:
        receipt_day = row["rdate"].date() if isinstance(row["rdate"], datetime) else row["rdate"]
        has_open_invoice = any(i["outstanding"] > 1 and
                               (not i.get("invoiceDate") or date.fromisoformat(i["invoiceDate"]) <= receipt_day)
                               for i in _mappable_invoices(db, owner, receipt_id))
        has_other_open_balance = bool(_one(db, f'''SELECT 1 AS x FROM public."Invoice" i
            WHERE i."customerId"=:cid AND i."isPaid"=false AND i."outstandingAmount">1
              AND (i."invoiceDate" IS NULL OR i."invoiceDate"::date<=:rdate)
              AND NOT ({invoice_document_type_sql("i")}) LIMIT 1''', {"cid": owner, "rdate": row["rdate"]}))
        if has_open_invoice or has_other_open_balance:
            raise HTTPException(400, "This customer still has an open invoice or another positive outstanding balance, so the payment cannot be marked as Advance. Resolve the outstanding item first.")
    discounting, was_discounting = kind == "DISCOUNTING", str(row["kind"] or "").upper() == "DISCOUNTING"
    also = 0
    # Everything is checked before anything is saved.
    if discounting and not (cid or row["ck"]):
        raise HTTPException(400, "Assign a customer before selecting Discounting.")
    if discounting != was_discounting and _one(db, 'SELECT 1 AS x FROM recon.daily_review WHERE "reviewDate"=:d AND status=\'FINALIZED\'', {"d": row["rdate"]}):
        raise HTTPException(409, "This date is already finalised. Reopen it under Payments → Discounts to change Discounting.")
    if cid and cid != str(row["ck"] or ""):
        also = assign_customer(receipt_id, {"customerId": cid}, db, user)["alsoApplied"]
    db.execute(text(f'''UPDATE {TABLE} SET "paymentKind"=:k,"paymentKindBy"=:by WHERE id=:id OR "parentReceiptId"=:id'''),
               {"k": kind, "by": str(user.get("name") or user.get("username") or "")[:120], "id": receipt_id})
    if was_discounting and not discounting:
        db.execute(text('DELETE FROM recon.discount_voucher_line WHERE "receiptId"=:id'), {"id": receipt_id})
        db.execute(text(f'UPDATE {TABLE} SET "discountRate"=0 WHERE id=:id'), {"id": receipt_id})
    _audit(db, user, "RECONCILIATION_KIND", f"{receipt_id}: {kind}")
    bump_version(db); db.commit()
    return {"id": receipt_id, "kind": kind, "alsoApplied": also}


@router.get("/payments/discounts/{receipt_id}/invoices")
def discount_voucher_invoices(receipt_id: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_admin(user)
    row = _one(db, f'''SELECT id, "customerKey" AS cid, "customerName" AS cname, "receiptDate" AS rdate,
            amount, COALESCE("discountRate",0) AS rate, "paymentKind" AS kind, excluded
        FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row or row["excluded"]:
        raise HTTPException(404, "Discounting receipt not found.")
    if not row["cid"]:
        raise HTTPException(400, "Assign a customer before selecting discounted invoices.")
    invoices = _mappable_invoices(db, str(row["cid"]), receipt_id)
    saved = _rows(db, '''SELECT "invoiceId" AS id,"invoiceNumber" AS "invoiceNumber","discountRate" AS "discountRate"
        FROM recon.discount_voucher_line WHERE "receiptId"=:rid''', {"rid": receipt_id})
    selected = {str(x["id"]): x for x in saved}
    return {"receiptId": receipt_id, "customer": row["cname"], "receiptDate": row["rdate"].isoformat() if row["rdate"] else None,
        "amount": _num(row["amount"]), "discountRate": _num(row["rate"]),
        "invoices": [{**i, "selected": str(i["invoiceId"]) in selected,
            "savedDiscountRate": _num(selected[str(i["invoiceId"])]["discountRate"]) if str(i["invoiceId"]) in selected else None} for i in invoices]}


@router.post("/payments/discounts/{receipt_id}/vouchers")
def save_discount_vouchers(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_admin(user)
    row = _one(db, f'''SELECT id, "customerKey" AS cid, "receiptDate" AS rdate, COALESCE("discountRate",0) AS rate,
            "paymentKind" AS kind, status, excluded FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row or row["excluded"]:
        raise HTTPException(404, "Discounting receipt not found.")
    # A receipt already marked Discounting can get its invoices at any time, also after the date is finalised.
    if str(row["kind"] or "").upper() != "DISCOUNTING" and _one(db, "SELECT 1 AS x FROM recon.daily_review WHERE \"reviewDate\"=:d AND status='FINALIZED'", {"d": row["rdate"]}):
        raise HTTPException(409, "This date is already finalised. Reopen it with a reason before editing.")
    if row["status"] == "APPROVED":
        raise HTTPException(400, "An Accounts-updated receipt cannot be changed into a discount voucher.")
    if not row["cid"]:
        raise HTTPException(400, "Assign a customer before selecting discounted invoices.")
    rate = Decimal(str(body.get("discountRate", row["rate"] or 0)))
    if rate < 0 or rate > 100:
        raise HTTPException(400, "Discounting rate must be between 0 and 100%.")
    invoice_ids = list(dict.fromkeys(str(x) for x in (body.get("invoiceIds") or []) if x))
    available_ids = {str(i["invoiceId"]) for i in _mappable_invoices(db, str(row["cid"]), receipt_id)}
    if not set(invoice_ids).issubset(available_ids):
        raise HTTPException(400, "One or more selected invoices are no longer available or have already been assigned to another receipt.")
    invoices = _rows(db, f'''SELECT id, "invoiceNumber" AS number, "invoiceAmount" AS amount, "dueDate" AS due,
            CASE WHEN COALESCE("extraFields"->>'Taxable Value',"extraFields"->>'Taxable Amount',"extraFields"->>'Assessable Value') ~ '^[0-9]+([.][0-9]+)?$'
            THEN COALESCE("extraFields"->>'Taxable Value',"extraFields"->>'Taxable Amount',"extraFields"->>'Assessable Value')::numeric ELSE NULL END AS taxable
        FROM public."Invoice" i WHERE i.id=ANY(:ids) AND i."customerId"=:cid AND i."isPaid"=false AND {invoice_document_type_sql("i")}''',
        {"ids": invoice_ids, "cid": str(row["cid"])}) if invoice_ids else []
    if len(invoices) != len(invoice_ids):
        raise HTTPException(400, "One or more selected invoices are no longer open or do not belong to this customer.")
    db.execute(text('DELETE FROM recon.discount_voucher_line WHERE "receiptId"=:rid'), {"rid": receipt_id})
    total_discount = Decimal("0")
    for inv in invoices:
        gross = Decimal(str(inv["amount"] or 0))
        taxable = Decimal(str(inv["taxable"])) if inv["taxable"] is not None else (gross / Decimal("1.18")).quantize(Decimal("0.01"))
        tds = (taxable * Decimal("0.001")).quantize(Decimal("0.01"))
        due = inv["due"].date() if inv["due"] else None
        early = max(0, (due - row["rdate"]).days) if due and row["rdate"] else 0
        discount = ((gross - tds) * rate / Decimal("100") * Decimal(early) / Decimal("365")).quantize(Decimal("0.01"))
        net = gross - tds - discount
        total_discount += discount
        db.execute(text('''INSERT INTO recon.discount_voucher_line
            (id,"receiptId","invoiceId","invoiceNumber","invoiceAmount","taxableValue","discountRate","discountAmount","tdsAmount","netAmount","dueDate","earlyDays","createdById","createdByName")
            VALUES (:id,:rid,:iid,:num,:amt,:tax,:rate,:disc,:tds,:net,:due,:early,:uid,:name)'''),
            {"id": _id(), "rid": receipt_id, "iid": inv["id"], "num": inv["number"], "amt": gross, "tax": taxable,
             "rate": rate, "disc": discount, "tds": tds, "net": net, "due": due, "early": early,
             "uid": user["id"], "name": user.get("name") or user.get("username")})
    db.execute(text(f'''UPDATE {TABLE} SET "paymentKind"='DISCOUNTING',"paymentKindBy"=:by,"discountRate"=:rate WHERE id=:id'''),
        {"by": user.get("name") or user.get("username"), "rate": rate, "id": receipt_id})
    _audit(db, user, "DISCOUNTING_VOUCHER_SAVED", f"{receipt_id}: invoices={len(invoices)}, rate={rate}, discount={total_discount}")
    bump_version(db); db.commit()
    return {"receiptId": receipt_id, "invoiceCount": len(invoices), "discountAmount": float(total_discount), "saved": True}


@router.get("/payments/discounts/vouchers")
def discount_voucher_export(date_from: date = Query(alias="date"), db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_admin(user)
    rows = _rows(db, f'''SELECT r.id AS "receiptId",r."receiptDate" AS "receiptDate",r.bank,r.utr,r.amount AS "bankAmount",
            r."customerName" AS customer,r."discountRate" AS "discountRate",
            v."invoiceNumber" AS "invoiceNumber",v."invoiceAmount" AS "invoiceAmount",v."taxableValue" AS "taxableValue",
            v."tdsAmount" AS "tdsAmount",v."discountAmount" AS "discountAmount",v."netAmount" AS "netAmount",
            v."dueDate" AS "dueDate",v."earlyDays" AS "earlyDays",i."invoiceDate" AS "invoiceDate"
        FROM recon.discount_voucher_line v JOIN {TABLE} r ON r.id=v."receiptId"
        JOIN public."Invoice" i ON i.id=v."invoiceId"
        WHERE r."receiptDate"=:d AND r.excluded=false AND r."paymentKind"='DISCOUNTING'
        ORDER BY r."customerName",r."receiptDate",v."dueDate",v."invoiceNumber"''', {"d": date_from})
    return {"date": date_from.isoformat(), "rows": [{**r, "receiptDate": r["receiptDate"].isoformat() if r["receiptDate"] else None,
        "dueDate": r["dueDate"].isoformat() if r["dueDate"] else None,
        "invoiceDate": r["invoiceDate"].isoformat() if r["invoiceDate"] else None,
        **{k: _num(r[k]) for k in ("bankAmount","discountRate","invoiceAmount","taxableValue","tdsAmount","discountAmount","netAmount")}} for r in rows]}


@router.post("/payments/discounts/{receipt_id}/mark")
def mark_discounting(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Admin: save one credit as Discounting or Regular. Rate and invoices can be assigned later."""
    _require_admin(user)
    discounting = bool(body.get("discounting"))
    row = _one(db, f'''SELECT id, "customerKey" AS cid, "receiptDate" AS rdate, status, excluded FROM {TABLE} WHERE id=:id FOR UPDATE''', {"id": receipt_id})
    if not row or row["excluded"]:
        raise HTTPException(404, "Receipt not found.")
    if row["status"] == "APPROVED":
        raise HTTPException(400, "An Accounts-updated receipt cannot be reclassified.")
    if discounting and not row["cid"]:
        raise HTTPException(400, "Assign a customer before selecting Discounting.")
    if _one(db, 'SELECT 1 AS x FROM recon.daily_review WHERE "reviewDate"=:d AND status=\'FINALIZED\'', {"d": row["rdate"]}):
        raise HTTPException(409, "This date is already finalised. Reopen it with a reason before editing.")
    kind = "DISCOUNTING" if discounting else "REGULAR"
    db.execute(text(f'''UPDATE {TABLE} SET "paymentKind"=:k,"paymentKindBy"=:by WHERE id=:id OR "parentReceiptId"=:id'''),
               {"k": kind, "by": str(user.get("name") or user.get("username") or "")[:120], "id": receipt_id})
    if not discounting:
        db.execute(text('DELETE FROM recon.discount_voucher_line WHERE "receiptId"=:id'), {"id": receipt_id})
        db.execute(text(f'UPDATE {TABLE} SET "discountRate"=0 WHERE id=:id'), {"id": receipt_id})
    _audit(db, user, "DISCOUNTING_MARKED", f"{receipt_id}: {kind}")
    bump_version(db); db.commit()
    return {"id": receipt_id, "paymentKind": kind}


@router.get("/payments/discounts/unassigned")
def discounts_unassigned(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Admin: Discounting credits of any date that have no invoices assigned yet."""
    _require_admin(user)
    rows = _rows(db, f'''SELECT r.id,r."receiptDate" AS "receiptDate",r.bank,r.particulars,r.utr,r.amount,
        r."customerKey" AS "customerId",r."customerName" AS "customerName",COALESCE(r."discountRate",0) AS "discountRate"
        FROM {TABLE} r WHERE r."paymentKind"='DISCOUNTING' AND r.excluded=false AND r."parentReceiptId" IS NULL
          AND r.status<>'APPROVED' AND NOT EXISTS (SELECT 1 FROM recon.discount_voucher_line v WHERE v."receiptId"=r.id)
        ORDER BY r."receiptDate" DESC,r.amount DESC,r.id''', {})
    for r in rows:
        r["receiptDate"] = r["receiptDate"].isoformat() if r["receiptDate"] else None
        r["amount"] = _num(r["amount"])
        r["discountRate"] = _num(r["discountRate"])
    return {"rows": rows}


@router.get("/payments/discounts/daily")
def discounts_daily(review_date: date | None = Query(default=None, alias="date"), db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_admin(user)
    day = review_date or _business_today()
    rows = _rows(db, f'''SELECT r.id,r."receiptDate" AS "receiptDate",r.bank,r.particulars,r.utr,r.amount,
        r."companyName" AS "companyName",r."customerKey" AS "customerId",r."customerName" AS "customerName",r.salesman,
        COALESCE(r."reviewStatus",'NOT_REVIEWED') AS "reviewStatus",r."paymentKind" AS "paymentKind",
        r."reviewedBy" AS "reviewedBy",r."reviewedAt" AS "reviewedAt",COALESCE(r."discountRate",0) AS "discountRate",r.excluded,r."excludeReason" AS "excludeReason",
        r."isSplitParent" AS "isSplitParent",
        (SELECT COUNT(*) FROM recon.discount_voucher_line v WHERE v."receiptId"=r.id) AS "voucherCount"
        FROM {TABLE} r WHERE r."receiptDate"=:d AND r."parentReceiptId" IS NULL AND r.excluded=false ORDER BY r.amount DESC,r.id''', {"d": day})
    review = _one(db, 'SELECT * FROM recon.daily_review WHERE "reviewDate"=:d', {"d": day})
    for r in rows:
        r["receiptDate"] = r["receiptDate"].isoformat() if r["receiptDate"] else None
        r["reviewedAt"] = r["reviewedAt"].isoformat() if r.get("reviewedAt") else None
        r["amount"] = _num(r["amount"])
        r["discountRate"] = _num(r.get("discountRate"))
    return {"date": day.isoformat(), "rows": rows,
        "summary": {"count": len(rows), "amount": round(sum(r["amount"] for r in rows),2),
            "unmappedCount": sum(1 for r in rows if not r["customerId"]),
            "unmappedAmount": round(sum(r["amount"] for r in rows if not r["customerId"]),2),
            "discountingCount": sum(1 for r in rows if r["paymentKind"] == "DISCOUNTING"),
            "discountingAmount": round(sum(r["amount"] for r in rows if r["paymentKind"] == "DISCOUNTING"),2),
            "pendingCount": sum(1 for r in rows if r["reviewStatus"] != "REVIEWED")},
        "review": ({"status": review["status"], "discountingCount": review["discountingCount"],
            "discountingAmount": _num(review["discountingAmount"]), "regularCount": review["regularCount"],
            "regularAmount": _num(review["regularAmount"])} if review else None)}



@router.post("/payments/discounts/review")
def save_discounts_review(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_admin(user)
    try:
        day = date.fromisoformat(str(body.get("date") or ""))
    except ValueError:
        raise HTTPException(400, "A valid review date is required.")
    existing_review = _one(db, 'SELECT status FROM recon.daily_review WHERE "reviewDate"=:d', {"d": day})
    if existing_review and existing_review["status"] == "FINALIZED":
        raise HTTPException(409, "This date is already finalised. Reopen it with a reason before editing.")
    selected = list(dict.fromkeys(str(x) for x in (body.get("discountingReceiptIds") or []) if x))
    rows = _rows(db, f'''SELECT r.id,r.amount,r."customerKey" AS ck,r.status,r.excluded
        FROM {TABLE} r WHERE r."receiptDate"=:d AND r."parentReceiptId" IS NULL AND r.excluded=false ORDER BY r.id FOR UPDATE''', {"d": day})
    eligible_ids = {r["id"] for r in rows}
    if not set(selected).issubset(eligible_ids):
        raise HTTPException(400, "The selection contains a transaction outside this review date.")
    missing_customer = [r["id"] for r in rows if r["id"] in selected and not r["ck"]]
    if missing_customer:
        raise HTTPException(400, "Assign a customer to every selected Discounting transaction before saving.")
    raw_rates = body.get("discountRates") or {}
    clean_rates = {}
    for rid in selected:
        try:
            rate = Decimal(str(raw_rates.get(rid, 0) or 0))
        except Exception:
            raise HTTPException(400, f"Invalid discount rate for receipt {rid}.")
        if rate < 0 or rate > 100:
            raise HTTPException(400, "Discount rate must be between 0 and 100 percent.")
        clean_rates[rid] = rate
    if any(r["status"] == "APPROVED" for r in rows if r["id"] in selected):
        raise HTTPException(400, "An Accounts-updated receipt cannot be reclassified in this review.")
    discount_total = sum((Decimal(str(r["amount"])) for r in rows if r["id"] in selected), Decimal("0"))
    regular_total = sum((Decimal(str(r["amount"])) for r in rows if r["id"] not in selected), Decimal("0"))
    discount_count = len(selected); regular_count = len(rows) - discount_count
    who = str(user.get("name") or user.get("username") or "")[:120]
    db.execute(text(f'''UPDATE {TABLE} SET "paymentKind"=CASE WHEN id=ANY(:selected) THEN 'DISCOUNTING' WHEN "paymentKind" IN ('CHEQUE','ADVANCE','LC','OTHER') THEN "paymentKind" ELSE 'REGULAR' END,
        "paymentKindBy"=:by,"reviewStatus"='REVIEWED',"reviewedBy"=:by,"reviewedAt"=now(),"reviewReason"=NULL
        WHERE "receiptDate"=:d AND excluded=false'''), {"selected": selected or ["__none__"], "by": who, "d": day})
    db.execute(text(f'''DELETE FROM recon.discount_voucher_line WHERE "receiptId" IN
        (SELECT id FROM {TABLE} WHERE "receiptDate"=:d AND excluded=false AND NOT (id=ANY(:selected)))'''),
        {"d": day, "selected": selected or ["__none__"]})
    # Rates are receipt-specific and only retained for transactions explicitly selected as Discounting.
    for rid, rate in clean_rates.items():
        db.execute(text(f'UPDATE {TABLE} SET "discountRate"=:rate WHERE id=:id'), {"rate": rate, "id": rid})
    db.execute(text(f'UPDATE {TABLE} SET "discountRate"=0 WHERE "receiptDate"=:d AND excluded=false AND NOT (id=ANY(:selected))'),
               {"d": day, "selected": selected or ["__none__"]})
    db.execute(text(f'''UPDATE {TABLE} child SET "paymentKind"=parent."paymentKind","paymentKindBy"=parent."paymentKindBy",
        "reviewStatus"=parent."reviewStatus","reviewedBy"=parent."reviewedBy","reviewedAt"=parent."reviewedAt"
        FROM {TABLE} parent WHERE child."parentReceiptId"=parent.id AND parent."receiptDate"=:d AND parent."parentReceiptId" IS NULL'''), {"d": day})
    db.execute(text('''INSERT INTO recon.daily_review (id,"reviewDate",status,"discountingCount","discountingAmount","regularCount","regularAmount","createdById","createdByName","createdAt","updatedById","updatedByName","updatedAt")
        VALUES (:id,:d,'FINALIZED',:dc,:da,:rc,:ra,:uid,:name,now(),:uid,:name,now())
        ON CONFLICT ("reviewDate") DO UPDATE SET status='FINALIZED',"discountingCount"=EXCLUDED."discountingCount",
        "discountingAmount"=EXCLUDED."discountingAmount","regularCount"=EXCLUDED."regularCount","regularAmount"=EXCLUDED."regularAmount",
        "updatedById"=EXCLUDED."updatedById","updatedByName"=EXCLUDED."updatedByName","updatedAt"=now()'''),
        {"id": _id(), "d": day, "dc": discount_count, "da": discount_total, "rc": regular_count, "ra": regular_total,
         "uid": user["id"], "name": who})
    _audit(db, user, "PAYMENT_DAILY_REVIEW_FINALIZED", f"{day}: discounting={discount_count}/{discount_total}, regular={regular_count}/{regular_total}")
    bump_version(db); db.commit()
    return {"date": day.isoformat(), "status": "FINALIZED", "discountingCount": discount_count,
        "discountingAmount": float(discount_total), "regularCount": regular_count, "regularAmount": float(regular_total)}


@router.post("/payments/discounts/reopen")
def reopen_discounts_review(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_admin(user)
    try:
        day = date.fromisoformat(str(body.get("date") or ""))
    except ValueError:
        raise HTTPException(400, "A valid review date is required.")
    reason = str(body.get("reason") or "").strip()
    if len(reason) < 5:
        raise HTTPException(400, "Please provide a reason of at least 5 characters.")
    affected = [r["id"] for r in _rows(db, f'''SELECT id FROM {TABLE} WHERE "receiptDate"=:d AND excluded=false AND status<>'APPROVED'
        AND COALESCE("salespersonStatus",'PENDING')<>'ACCEPTED' ''', {"d": day})]      # a ticked payment is final and is left as it is
    if affected:
        db.execute(text(f'DELETE FROM {ALLOCATION} WHERE "receiptId"=ANY(:ids)'), {"ids": affected})
        db.execute(text(f'''UPDATE {TABLE} SET "allocatedInvoiceId"=NULL,"allocatedInvoiceNumber"=NULL,"allocatedAmount"=NULL,
            "matchMethod"=NULL,"matchEdited"=false WHERE id=ANY(:ids)'''), {"ids": affected})
    updated = db.execute(text(f'''UPDATE {TABLE} SET "reviewStatus"='NOT_REVIEWED',"reviewedBy"=NULL,"reviewedAt"=NULL,
        "reviewReason"=:reason,
        "paymentKind"=NULLIF("paymentKind",'REGULAR'),
        "paymentKindBy"=CASE WHEN "paymentKind"<>'REGULAR' THEN "paymentKindBy" END,"salespersonStatus"='PENDING',"salespersonAt"=NULL
        WHERE "receiptDate"=:d AND excluded=false AND status<>'APPROVED' AND COALESCE("salespersonStatus",'PENDING')<>'ACCEPTED' '''), {"d": day, "reason": reason}).rowcount
    db.execute(text('UPDATE recon.daily_review SET status=\'REOPENED\',"updatedById"=:uid,"updatedByName"=:name,"updatedAt"=now() WHERE "reviewDate"=:d'),
        {"uid": user["id"], "name": user.get("name") or user.get("username"), "d": day})
    _audit(db, user, "PAYMENT_DAILY_REVIEW_REOPENED", f"{day}: {reason}; receipts={updated}")
    bump_version(db); db.commit()
    return {"date": day.isoformat(), "status": "REOPENED", "updatedReceipts": updated}

@router.post("/reconciliation/utr/learn")
def utr_learn(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Admin: learn from everything people already confirmed (senders -> customers, customers' TDS and discount habits). Safe to repeat."""
    _require_admin(user)
    result = utrflow.learn_all(db, user)
    _audit(db, user, "RECONCILIATION_UTR_LEARN", json.dumps(result))
    bump_version(db)
    db.commit()
    return result


@router.get("/reconciliation/utr/accuracy")
def utr_accuracy(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Admin: how often the engine's suggestion was saved exactly as suggested, per confidence (HIGH / MEDIUM / LOW)."""
    _require_admin(user)
    return utrflow.accuracy(db)


@router.get("/reconciliation/utr/explain/{receipt_id}")
def utr_explain(receipt_id: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Why the system thinks what it thinks about one credit: the sender keys found in its narration, which customers they were
    confirmed for, the customer's learned habits and the suggestion. Read-only."""
    _require_sales_side(user)
    row = _one(db, f'''SELECT id, salesman, amount, particulars, bank, "companyName" AS company, "customerKey" AS ck, "customerName" AS cname,
            "invoiceRefs" AS refs, "receiptDate" AS rdate FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    _assert_scope(user, row["salesman"])
    memory = load_sender_memory(db)
    keys = utrflow.sender_keys_of(row)
    out = {"id": receipt_id, "customer": row["cname"],
           "senderKeys": [{"kind": k, "key": v, "confirmedFor": memory.get(f"{k}:{v}", [])} for k, v in keys],
           "rememberedCustomer": utrmap.resolve_by_memory(memory, keys), "profile": None, "suggestion": None}
    if row["ck"]:
        out["profile"] = utrflow.customer_profile(db, row["ck"])
        invoices = _mappable_invoices(db, row["ck"], receipt_id)
        refs = [x for x in (row.get("refs") or "").split(",") if x]
        out["suggestion"] = utrflow.auto_choice(invoices, _num(row["amount"]), refs=refs, profile=out["profile"], pay_date=row.get("rdate"))
    return out


@router.get("/reconciliation/customers")
def customer_options(search: str = "", receipt_id: str | None = Query(None, alias="receiptId"), limit: int = 5000, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Admin customer picker. Empty search returns the full practical customer master; search narrows it."""
    _require_admin(user)
    q = search.strip().lower()
    if not q and receipt_id:
        row = _one(db, f'SELECT "companyName" AS company, particulars FROM {TABLE} WHERE id=:id', {"id": receipt_id})
        if row:
            return {"customers": ledger.suggest_customers(row["company"] or row["particulars"], _customer_context(db)[0]), "suggested": True}
    safe_limit = max(1, min(int(limit or 5000), 10000))
    if q:
        rows = _rows(db, 'SELECT id, name FROM public."Customer" WHERE lower(name) LIKE :q ORDER BY name LIMIT :lim', {"q": f"%{q}%", "lim": safe_limit})
    else:
        rows = _rows(db, 'SELECT id, name FROM public."Customer" ORDER BY name LIMIT :lim', {"lim": safe_limit})
    return {"customers": rows, "totalReturned": len(rows)}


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
    receipts = _rows(db, f'''SELECT r.id, r."receiptDate" AS d, r.bank, r.particulars, r.amount, r.utr, COALESCE(r."paymentKind", r."receiptType") AS rtype,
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


# ---------------------------------------------------------------------------------------------
# Consolidated Excel in the accounts team's own layout (BANK | Date | Particulars | UTR | AMT | IN CR | Month | Weekly | TYPE)
# ---------------------------------------------------------------------------------------------
def _date_range(start: str | None, end: str | None) -> tuple[date, date]:
    try:
        return (date.fromisoformat(start) if start else date(2000, 1, 1)), (date.fromisoformat(end) if end else date(2100, 1, 1))
    except ValueError:
        raise HTTPException(400, "start and end must be YYYY-MM-DD")


def _xlsx_response(content: bytes, filename: str) -> StreamingResponse:
    return StreamingResponse(BytesIO(content), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": f'attachment; filename="{filename}"'})


def _range_label(d_start: date, d_end: date, start, end) -> str:
    return f"{d_start:%d%b%Y}_{d_end:%d%b%Y}" if start and end else "all"


@router.get("/reconciliation/consolidated")
def consolidated_statement(start: str | None = None, end: str | None = None, db: Session = Depends(get_db), user=Depends(_require_user)):
    """The credits that remain after debits and internal transfers are filtered out, as one Excel: BANK, Date, Particulars, UTR,
    AMT, IN CR (crore), Month, Weekly, TYPE - the same layout the accounts team maintains by hand."""
    _require_admin(user)                       # the downloadable Consolidated Statements workbook is for administrators
    d_start, d_end = _date_range(start, end)
    if not table_exists(db):
        raise HTTPException(404, "No bank statements have been uploaded yet.")
    rows = _rows(db, f'''SELECT "receiptDate" AS date, bank, particulars, utr, amount, "receiptType" AS type FROM {TABLE}
            WHERE excluded=false AND "parentReceiptId" IS NULL AND "receiptDate" BETWEEN :s AND :e ORDER BY "receiptDate", bank, amount DESC, id''', {"s": d_start, "e": d_end})
    if not rows:
        raise HTTPException(404, "There are no credits in this period.")
    return _xlsx_response(build_consolidated_workbook(rows), f"Consolidated_Statements_{_range_label(d_start, d_end, start, end)}.xlsx")


# ---------------------------------------------------------------------------------------------
# Inferred payments: invoices the system treated as collected because an outstanding upload showed them reduced / gone
# ---------------------------------------------------------------------------------------------
_SNAPSHOT_MARK = re.compile(r"\s*\[snapshot:([^\]]*)\]")


@router.get("/reconciliation/inferred")
@cached_read("inferred")
def inferred_payments(start: str | None = None, end: str | None = None, search: str | None = None,
                      db: Session = Depends(get_db), user=Depends(_require_user)):
    """Customer-wise list of the invoices considered collected as 'Inferred from upload' (Payment source SNAPSHOT_INFERRED), with the
    bank credits received from the same customer in the same period alongside, so accounts can see what is still unexplained."""
    _require_accounts(user)
    return _inferred_report(db, start, end, search, None)


@router.get("/reconciliation/sales/inferred")
def sales_inferred_payments(start: str | None = None, end: str | None = None, search: str | None = None,
                            db: Session = Depends(get_db), user=Depends(_require_user)):
    """The same list for the Payments tab. A salesman sees only invoices that carry his own name."""
    return _inferred_report(db, start, end, search, _visible_salesman_names(user))


def _inferred_report(db, start, end, search, names):
    d_start, d_end = _date_range(start, end)
    clauses, params = ['p.source::text = \'SNAPSHOT_INFERRED\'', 'p."paymentDate"::date BETWEEN :s AND :e'], {"s": d_start, "e": d_end}
    if names is not None:
        clauses.append('lower(COALESCE(i."extraFields"->>\'Salesman\',\'\')) = ANY(:names)')
        params["names"] = [n.lower() for n in names]
    if (search or "").strip():
        clauses.append('(c.name ILIKE :q OR i."invoiceNumber" ILIKE :q)')
        params["q"] = f"%{search.strip()}%"
    rows = _rows(db, f'''SELECT p.id AS pid, p.amount, p."paymentDate" AS pdate, p.note, i.id AS iid, i."invoiceNumber" AS number, i."dueDate" AS due,
            i."invoiceAmount" AS inv_amount, i."outstandingAmount" AS outstanding, c.id AS cid, c.name AS cname
        FROM public."Payment" p JOIN public."Invoice" i ON i.id = p."invoiceId" JOIN public."Customer" c ON c.id = i."customerId"
        WHERE {" AND ".join(clauses)} ORDER BY c.name, p."paymentDate" DESC, i."invoiceNumber"''', params)
    credits: dict[str, dict] = {}
    cids = sorted({str(r["cid"]) for r in rows})
    if cids and table_exists(db):
        for r in _rows(db, f'''SELECT "customerKey" AS cid, COUNT(*) AS n, SUM(amount) AS amt FROM {TABLE}
                WHERE excluded=false AND status <> 'REJECTED' AND "customerKey" = ANY(:cids) AND "receiptDate" BETWEEN :s AND :e GROUP BY "customerKey"''',
                       {"cids": cids, "s": d_start, "e": d_end}):
            credits[str(r["cid"])] = {"count": int(r["n"]), "amount": _num(r["amt"])}
    grouped: dict[str, dict] = {}
    for r in rows:
        cid = str(r["cid"])
        g = grouped.setdefault(cid, {"customerId": cid, "customerName": r["cname"], "total": 0.0, "count": 0, "invoices": []})
        note = r["note"] or ""
        marker = _SNAPSHOT_MARK.search(note)
        amount = _num(r["amount"])
        g["total"] += amount
        g["count"] += 1
        g["invoices"].append({"paymentId": r["pid"], "invoiceNumber": r["number"], "dueDate": r["due"].date().isoformat() if r["due"] else None,
                              "invoiceAmount": _num(r["inv_amount"]), "outstanding": _num(r["outstanding"]), "inferredAmount": amount,
                              "inferredOn": r["pdate"].date().isoformat() if hasattr(r["pdate"], "date") else str(r["pdate"])[:10],
                              "basis": "Invoice no longer in the upload" if note.startswith("Invoice disappeared") else "Outstanding reduced in the upload",
                              "snapshotId": marker.group(1) if marker else None, "note": _SNAPSHOT_MARK.sub("", note).strip()})
    customers = []
    for cid, g in grouped.items():
        bank = credits.get(cid, {"count": 0, "amount": 0.0})
        g["total"] = round(g["total"], 2)
        g.update({"bankCredits": round(bank["amount"], 2), "bankCreditCount": bank["count"], "difference": round(g["total"] - bank["amount"], 2)})
        customers.append(g)
    customers.sort(key=lambda g: -g["total"])
    return {"customers": customers, "start": None if d_start.year == 2000 else d_start.isoformat(), "end": None if d_end.year == 2100 else d_end.isoformat(),
            "summary": {"customers": len(customers), "invoices": sum(g["count"] for g in customers), "amount": round(sum(g["total"] for g in customers), 2),
                        "bankCredits": round(sum(g["bankCredits"] for g in customers), 2)}}


# ---------------------------------------------------------------------------------------------
# Bank statement lines (Payments > Bank Statement): BANK | TRANSACTION ID | DATE | UTR / REMARK | WITHDRAWAL | DEPOSIT | BALANCE
# ---------------------------------------------------------------------------------------------
def _line_filters(start, end, bank, direction, search):
    d_start, d_end = _date_range(start, end)
    clauses, params = ['"lineDate" BETWEEN :s AND :e'], {"s": d_start, "e": d_end}
    if bank:
        clauses.append("bank = :bank")
        params["bank"] = bank
    if direction in ("in", "out"):
        clauses.append("direction = :dir")
        params["dir"] = "CR" if direction == "in" else "DR"
    if (search or "").strip():
        clauses.append('(particulars ILIKE :q OR utr ILIKE :q OR "txnId" ILIKE :q)')
        params["q"] = f"%{search.strip()}%"
    return " AND ".join(clauses), params, d_start, d_end


def _line_row(r) -> dict:
    return {"id": r["id"], "bank": r["bank"], "txnId": r["txnId"], "date": r["lineDate"].isoformat(), "utr": r["utr"], "particulars": r["particulars"],
            "remark": utr_or_remark(r["utr"], r["particulars"]), "withdrawal": None if r["withdrawal"] is None else _num(r["withdrawal"]),
            "deposit": None if r["deposit"] is None else _num(r["deposit"]), "balance": None if r["balance"] is None else _num(r["balance"])}


def _order_and_balances(db, bank: str | None = None):
    """Row order and each bank's opening / closing balance. One rule for the Bank Statement page and Daily Analysis."""
    day_lines = _rows(db, f'''SELECT id, bank, "lineDate" AS d, seq, withdrawal, deposit, balance FROM {LINE}
            WHERE (CAST(:bank AS text) IS NULL OR bank = :bank)''', {"bank": bank or None})
    saved_period = load_statement_range(db)
    try:
        ref_date = date.fromisoformat(saved_period["start"]) if saved_period.get("start") else None
    except (ValueError, TypeError):
        ref_date = None
    return balances.order_by_date(day_lines, reference_date=ref_date)


@router.get("/reconciliation/bank-balances")
def bank_balances(db: Session = Depends(get_db), user=Depends(_require_user)):
    """The balance cards of the Bank Statement page, without its lines (for Daily Analysis)."""
    _require_admin(user)
    if not table_exists(db):
        return {"closing": []}
    return {"closing": _order_and_balances(db)[1]}


@router.get("/reconciliation/customer-position")
def customer_position(day: str | None = Query(None, alias="date"), db: Session = Depends(get_db), user=Depends(_require_user)):
    """Administrators only: each customer's open outstanding (as on the Dashboard) beside the money received from them
    in the bank statements - on the chosen day, in that month up to the day, the last payment, and overall (all statements)."""
    _require_admin(user)
    try:
        picked = date.fromisoformat(day) if day else _business_today()
    except ValueError:
        raise HTTPException(400, "date must be YYYY-MM-DD")
    today = _business_today()
    rows: dict[str, dict] = {}

    def row(cid, name):
        return rows.setdefault(str(cid), {"customerId": str(cid), "customer": name, "salesman": None, "outstanding": 0.0, "overdue": 0.0,
                                          "receivedDay": 0.0, "receivedMonth": 0.0, "receivedTotal": 0.0, "lastDate": None, "lastAmount": None})

    for r in _rows(db, '''SELECT c.id, c.name, SUM(i."outstandingAmount") AS outstanding,
            COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."dueDate"::date <= :today), 0) AS overdue,
            string_agg(DISTINCT NULLIF(btrim(i."extraFields"->>'Salesman'), ''), ', ') AS salesman
            FROM public."Customer" c JOIN public."Invoice" i ON i."customerId"=c.id AND i."isPaid"=false
            WHERE c."isPaid"=false GROUP BY c.id, c.name''', {"today": today}):
        item = row(r["id"], r["name"])
        item.update(outstanding=round(_num(r["outstanding"]), 2), overdue=round(_num(r["overdue"]), 2), salesman=r["salesman"])
    if table_exists(db):
        counted = f'''{TABLE} r WHERE r.excluded=false AND COALESCE(r."isSplitParent",false)=false AND r."customerKey" IS NOT NULL
            AND r.status <> 'REJECTED' AND COALESCE(r."salespersonStatus",'PENDING') <> 'REJECTED' '''
        for r in _rows(db, f'''SELECT r."customerKey" AS cid, MAX(r."customerName") AS name, MAX(r.salesman) AS salesman, SUM(r.amount) AS amount
                FROM {counted} GROUP BY r."customerKey"'''):
            item = row(r["cid"], r["name"])
            item["receivedTotal"] = round(_num(r["amount"]), 2)
            item["salesman"] = item["salesman"] or r["salesman"]
        for r in _rows(db, f'''SELECT r."customerKey" AS cid, r."receiptDate" AS d, MAX(r."customerName") AS name, MAX(r.salesman) AS salesman,
                SUM(r.amount) AS amount,
                SUM(SUM(r.amount) FILTER (WHERE r."receiptDate" >= :m)) OVER (PARTITION BY r."customerKey") AS month_amount,
                ROW_NUMBER() OVER (PARTITION BY r."customerKey" ORDER BY r."receiptDate" DESC) AS n
                FROM {counted} AND r."receiptDate" <= :d GROUP BY r."customerKey", r."receiptDate"''', {"d": picked, "m": picked.replace(day=1)}):
            if r["n"] != 1:
                continue
            received = _num(r["month_amount"])
            item = row(r["cid"], r["name"])
            item.update(lastDate=r["d"].isoformat(), lastAmount=round(_num(r["amount"]), 2), receivedMonth=round(received, 2),
                        receivedDay=round(_num(r["amount"]), 2) if r["d"] == picked else 0.0)
    return {"date": picked.isoformat(), "rows": sorted(rows.values(), key=lambda x: (-x["outstanding"], str(x["customer"])))}


@router.get("/reconciliation/statement-lines")
@cached_read("lines")
def statement_lines(start: str | None = None, end: str | None = None, bank: str | None = None, direction: str | None = None,
                    search: str | None = None, page: int = Query(1, ge=1), page_size: int = Query(200, ge=1, le=1000, alias="pageSize"),
                    everything: bool = Query(False, alias="all"), db: Session = Depends(get_db), user=Depends(_require_user)):
    """Every line of the uploaded bank statements (credits and debits) for the accounts team."""
    _require_accounts(user)
    if not table_exists(db):
        return {"rows": [], "total": 0, "page": 1, "pageSize": page_size, "totals": {"deposit": 0, "withdrawal": 0, "count": 0}, "banks": [], "closing": [], "empty": True}
    where, params, _s, d_end = _line_filters(start, end, bank, direction, search)
    totals = _one(db, f'SELECT COUNT(*) AS n, COALESCE(SUM(deposit),0) AS dep, COALESCE(SUM(withdrawal),0) AS wd FROM {LINE} WHERE {where}', params)
    # Closing balance and row order come from the DATES (and each day's running balance), never from the Excel row order.
    # Search and the deposit/withdrawal filter must not change them, so they are worked out from ALL stored lines.
    # The reference_date (saved at upload time) tells order_by_date:
    #   closing = last balance of lineDate < reference_date  (previous day end-of-business)
    #   opening = last balance of lineDate = reference_date  (today's latest transaction, updates on re-upload)
    position, closing = _order_and_balances(db, bank)
    matching_ids = [r["id"] for r in _rows(db, f'SELECT id FROM {LINE} WHERE {where}', params)]
    ordered_ids = sorted(matching_ids, key=position.__getitem__)
    page_ids = ordered_ids[:MAX_STATEMENT_ROWS] if everything else ordered_ids[(page - 1) * page_size: page * page_size]
    found = {r["id"]: r for r in _rows(db, f'''SELECT id, bank, "txnId", "lineDate", particulars, utr, withdrawal, deposit, balance FROM {LINE}
            WHERE id = ANY(:ids)''', {"ids": page_ids})}
    rows = [found[i] for i in page_ids]
    banks = [r["bank"] for r in _rows(db, f"SELECT DISTINCT bank FROM {LINE} ORDER BY bank")]
    total = int(totals["n"] or 0)
    return {"rows": [_line_row(r) for r in rows], "total": total, "page": page, "pageSize": page_size, "totalPages": max(1, -(-total // page_size)),
            "totals": {"count": total, "deposit": round(_num(totals["dep"]), 2), "withdrawal": round(_num(totals["wd"]), 2)},
            "banks": banks, "closing": closing, "period": load_statement_range(db), "truncated": everything and total > MAX_STATEMENT_ROWS}


@router.get("/reconciliation/statement-lines/export")
def statement_lines_export(start: str | None = None, end: str | None = None, bank: str | None = None, direction: str | None = None,
                           search: str | None = None, db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_accounts(user)
    if not table_exists(db):
        raise HTTPException(404, "No bank statements have been uploaded yet.")
    where, params, d_start, d_end = _line_filters(start, end, bank, direction, search)
    rows = _rows(db, f'''SELECT id, bank, "txnId", "lineDate", particulars, utr, withdrawal, deposit, balance FROM {LINE} WHERE {where}
            LIMIT 100000''', params)
    return _statement_download(db, rows, d_start, d_end, _range_label(d_start, d_end, start, end))


@router.post("/reconciliation/statement-lines/export")
def statement_lines_export_selected(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Excel of exactly the lines left on screen after the column filters."""
    _require_accounts(user)
    ids = [str(i) for i in body.get("ids") or []][:100000]
    rows = _rows(db, f'''SELECT id, bank, "txnId", "lineDate", particulars, utr, withdrawal, deposit, balance FROM {LINE}
            WHERE id = ANY(:ids)''', {"ids": ids}) if ids and table_exists(db) else []
    dates = [r["lineDate"] for r in rows] or [_business_today()]
    return _statement_download(db, rows, min(dates), max(dates), f"{min(dates):%d%b%Y}_{max(dates):%d%b%Y}")


def _statement_download(db, rows, d_start, d_end, label):
    if not rows:
        raise HTTPException(404, "There are no statement lines in this selection.")
    position, _closing = balances.order_by_date(_rows(db, f'''SELECT id, bank, "lineDate" AS d, seq, withdrawal, deposit, balance FROM {LINE}
            WHERE "lineDate" <= :e''', {"e": d_end}))
    rows.sort(key=lambda r: -position[r["id"]])          # oldest first, in the order the balance ran
    out = [{"bank": r["bank"], "txnId": r["txnId"], "date": r["lineDate"], "utr": r["utr"], "particulars": r["particulars"],
            "withdrawal": r["withdrawal"], "deposit": r["deposit"], "balance": r["balance"]} for r in rows]
    return _xlsx_response(build_statement_workbook(out), f"Bank_Statement_{label}.xlsx")


# ---------------------------------------------------------------------------------------------
# Approved invoices: what salesmen marked paid, invoice by invoice, for accounts to update in the outstanding
# ---------------------------------------------------------------------------------------------
def _on_account_lines(db, where, params, search) -> list[dict]:
    """The ON ACC part of each approved receipt, as its own line for Accounts."""
    where = [w for w in where if 'a."invoiceNumber"' not in w] + ['r."onAccount" IS NOT NULL',
             'r.amount - COALESCE(r."allocatedAmount",0) > :slack']
    if search and search.strip():
        where.append('''(lower(concat_ws(' ', 'on acc', r."onAccount", r."customerName", r.utr, r.particulars, r.salesman, r.bank)) LIKE :q)''')
    rows = _rows(db, f'''SELECT r.id, r."receiptDate" AS receipt_date, r.bank, r.utr, r.amount, r.particulars, r."customerName" AS customer,
            r.salesman, r."salespersonByName" AS approved_by, r."salespersonAt" AS approved_at, r.status, r."decidedByName" AS updated_by,
            r."decidedAt" AS updated_at, r."onAccount" AS label, r."onAccountNote" AS note, COALESCE(r."allocatedAmount",0) AS alloc
        FROM {TABLE} r WHERE {' AND '.join(where)} LIMIT 5000''', {**params, "slack": ON_ACCOUNT_SLACK})
    return [{"id": f"onacc:{r['id']}", "receiptId": r["id"], "invoiceNumber": f"ON ACC {r['label']}", "customer": r["customer"], "salesman": r["salesman"],
             "approvedBy": r["approved_by"], "approvedAt": r["approved_at"].isoformat() if r["approved_at"] else None,
             "paidAmount": _num(r["amount"]) - _num(r["alloc"]), "invoiceAmount": None, "dueDate": None, "systemOutstanding": None,
             "bank": r["bank"], "utr": r["utr"], "receiptDate": r["receipt_date"].isoformat() if r["receipt_date"] else None,
             "receiptAmount": _num(r["amount"]), "narration": r["particulars"], "note": r["note"], "onAccount": True,
             "voucher": None, "ledgerState": None, "ledgerNote": None, "updated": r["status"] == "APPROVED",
             "updatedBy": r["updated_by"] if r["status"] == "APPROVED" else None,
             "updatedAt": r["updated_at"].isoformat() if r["updated_at"] and r["status"] == "APPROVED" else None} for r in rows]


@router.get("/reconciliation/approved-invoices")
@cached_read("approved")
def approved_invoices(start: str | None = None, end: str | None = None, status: str = "pending", search: str | None = None,
                      salesman: str | None = None, db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_accounts(user)
    if not table_exists(db):
        return {"rows": [], "summary": {}, "salesmen": []}
    try:
        d_start = date.fromisoformat(start) if start else date(2000, 1, 1)
        d_end = date.fromisoformat(end) if end else date(2100, 1, 1)
    except ValueError:
        raise HTTPException(400, "dates must be YYYY-MM-DD")
    where, params = ['r.excluded=false', "r.\"salespersonStatus\"='ACCEPTED'", 'COALESCE(r."salespersonAt"::date, r."receiptDate") BETWEEN :s AND :e'], {"s": d_start, "e": d_end}
    if status == "pending":
        where.append("r.status <> 'APPROVED'")
    elif status == "updated":
        where.append("r.status = 'APPROVED'")
    if salesman:
        where.append("lower(COALESCE(r.salesman,'')) = :sm")
        params["sm"] = salesman.strip().lower()
    if search and search.strip():
        where.append('''(lower(concat_ws(' ', a."invoiceNumber", r."customerName", r.utr, r.particulars, r.salesman, r."salespersonByName", r.bank)) LIKE :q)''')
        params["q"] = f"%{search.strip().lower()}%"
    rows = _rows(db, f'''SELECT a.id AS alloc_id, a."invoiceNumber" AS invoice_number, a.amount AS alloc_amount, a."invoiceId" AS invoice_id,
            a.note, r.id AS receipt_id, r."receiptDate" AS receipt_date, r.bank, r.utr, r.amount AS receipt_amount, r.particulars,
            r."customerName" AS customer, r.salesman, r."salespersonByName" AS approved_by, r."salespersonAt" AS approved_at,
            r.status, r."decidedByName" AS updated_by, r."decidedAt" AS updated_at,
            i."dueDate" AS due, i."invoiceDate" AS inv_date, i."invoiceAmount" AS invoice_amount, i."outstandingAmount" AS outstanding,
            (SELECT string_agg(DISTINCT l."voucherNo", ', ') FROM recon.ledger_entry l WHERE l."receiptId" = r.id) AS voucher,
            (SELECT min(l."matchState") FROM recon.ledger_entry l WHERE l."receiptId" = r.id) AS ledger_state,
            (SELECT min(l."matchNote") FROM recon.ledger_entry l WHERE l."receiptId" = r.id AND l."matchState" = 'CHECK') AS ledger_note
        FROM {ALLOCATION} a JOIN {TABLE} r ON r.id = a."receiptId" LEFT JOIN public."Invoice" i ON i.id = a."invoiceId"
        WHERE {' AND '.join(where)} ORDER BY r."salespersonAt" DESC NULLS LAST, r."customerName", a."invoiceNumber" LIMIT 5000''', params)
    out = [{"id": r["alloc_id"], "receiptId": r["receipt_id"], "invoiceNumber": r["invoice_number"], "customer": r["customer"], "salesman": r["salesman"],
            "approvedBy": r["approved_by"], "approvedAt": r["approved_at"].isoformat() if r["approved_at"] else None,
            "paidAmount": _num(r["alloc_amount"]), "invoiceAmount": _num(r["invoice_amount"]) if r["invoice_amount"] is not None else None,
            "dueDate": r["due"].date().isoformat() if r["due"] else None,
            "invoiceDate": r["inv_date"].date().isoformat() if r["inv_date"] else None,
            "systemOutstanding": _num(r["outstanding"]) if r["outstanding"] is not None else None,
            "bank": r["bank"], "utr": r["utr"], "receiptDate": r["receipt_date"].isoformat() if r["receipt_date"] else None,
            "receiptAmount": _num(r["receipt_amount"]), "narration": r["particulars"],
            "note": r["note"], "onAccount": False,
            "voucher": r["voucher"], "ledgerState": r["ledger_state"], "ledgerNote": r["ledger_note"],
            "updated": r["status"] == "APPROVED", "updatedBy": r["updated_by"] if r["status"] == "APPROVED" else None,
            "updatedAt": r["updated_at"].isoformat() if r["updated_at"] and r["status"] == "APPROVED" else None} for r in rows]
    out += _on_account_lines(db, where, params, search)
    out.sort(key=lambda x: x["approvedAt"] or "", reverse=True)
    pending = [x for x in out if not x["updated"]]
    names = sorted({r["salesman"] for r in _rows(db, f'SELECT DISTINCT salesman FROM {TABLE} r WHERE r."salespersonStatus"=\'ACCEPTED\' AND salesman IS NOT NULL')})
    return {"rows": out, "salesmen": names, "summary": {
        "invoices": len(out), "amount": round(sum(x["paidAmount"] for x in out), 2),
        "pendingInvoices": len(pending), "pendingAmount": round(sum(x["paidAmount"] for x in pending), 2),
        "updatedInvoices": len(out) - len(pending), "customers": len({x["customer"] for x in out})}}


# ---------------------------------------------------------------------------------------------
# Collected (Reconciliation and Payments): what the outstanding uploads show as collected, with the bank credit of each
# ---------------------------------------------------------------------------------------------
@router.get("/reconciliation/collections")
def customer_collections(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Date, UTR, customer, invoices, due, collected, bank and salesman from go-live, plus bank credits not yet matched (accounts)."""
    _require_accounts(user)
    if table_exists(db) and _rows(db, f'SELECT 1 AS x FROM {TABLE} WHERE "customerKey" IS NULL AND excluded=false AND status=\'PENDING\' LIMIT 1'):
        _rematch_in_background()
    return _collected(db, None)


@router.get("/reconciliation/sales/collections")
def sales_collections(db: Session = Depends(get_db), user=Depends(_require_user)):
    """The same view for the Payments tab. A salesman sees only rows that carry his own name."""
    return _collected(db, _visible_salesman_names(user))


def _collected(db, names):
    if not table_exists(db):
        return {"since": None, "rows": [], "credits": [], "heldBack": {"count": 0, "amount": 0}}
    view = collected.collected_view(db, names)
    db.commit()                      # the register and its bank links are saved as shown
    return view


# ---------------------------------------------------------------------------------------------
# Payments > Invoices: the receipt voucher mailed to the customer
# ---------------------------------------------------------------------------------------------
@router.get("/reconciliation/sales/receipts/{receipt_id}/voucher")
def receipt_voucher(receipt_id: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Everything the voucher mail needs for one receipt: the customer's mail ids and the saved invoices. Nothing is written."""
    row = _one(db, f'''SELECT id, salesman, excluded, status, amount, "receiptDate" AS d, bank, utr, particulars, "customerKey" AS ck, "customerName" AS cname,
            "onAccount" AS on_account, "onAccountNote" AS on_account_note, "salespersonStatus" AS sp
            FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row or row["excluded"]:
        raise HTTPException(404, "Receipt not found")
    _assert_scope(user, row["salesman"])
    if not row["ck"]:
        raise HTTPException(400, "This receipt is not matched to a customer.")
    allocations = _allocations_of(db, [receipt_id]).get(receipt_id, [])
    voucher = ledger.voucher(db, row, allocations, lambda invoice_id: _effective_outstanding(db, invoice_id))
    # Unmapped credits do not reduce any customer's balance, but a similar-sized credit
    # is a possible payment warning before the salesperson sends the Accounts email.
    possible = []
    if allocations:
        unmapped = _rows(db, f'''SELECT id,"receiptDate" AS d,bank,utr,amount,particulars FROM {TABLE}
            WHERE "customerKey" IS NULL AND COALESCE("isSplitParent",false)=false AND "parentReceiptId" IS NULL
              AND excluded=false AND status<>'REJECTED' AND "receiptDate" BETWEEN :from_d AND :to_d AND id<>:id
            ORDER BY "receiptDate" DESC,amount DESC LIMIT 500''',
            {"from_d": row["d"] - timedelta(days=7), "to_d": row["d"], "id": receipt_id})
        for credit in unmapped:
            match = next((a for a in allocations if abs(_num(a["amount"]) - _num(credit["amount"])) <= max(1.0, _num(a["amount"]) * 0.001)), None)
            if match:
                possible.append({"receiptId": credit["id"], "date": credit["d"].isoformat(), "bank": credit["bank"],
                    "utr": credit["utr"], "amount": _num(credit["amount"]), "invoiceNumber": match["number"],
                    "message": f"Unmapped bank credit may also relate to invoice {match['number']}"})
    voucher["possiblePaymentWarnings"] = possible[:10]
    voucher["block"] = voucher_sheet.as_json(voucher_sheet.blocks(db, [row], {receipt_id: allocations})[0])
    return voucher


# ---------------------------------------------------------------------------------------------
# Voucher sheet (Excel), outstanding check and the "do not chase" list
# ---------------------------------------------------------------------------------------------
@router.post("/reconciliation/sales/vouchers.xlsx")
def voucher_sheet_download(body: dict = Body(...), db: Session = Depends(get_db), user=Depends(_require_user)):
    """The approved receipts as an Excel file laid out like the accounts team's voucher sheet."""
    ids = list(dict.fromkeys(str(i) for i in (body.get("receiptIds") or []) if i))[:2000]
    if not ids:
        raise HTTPException(400, "There is no approved payment to download.")
    scope_sql, scope_params = _scope(_visible_salesman_names(user))
    receipts = _rows(db, f'''SELECT r.id, r."receiptDate" AS d, r.bank, r.utr, r.particulars, r.amount, r.salesman, r."customerKey" AS ck, r."customerName" AS cname,
            r."onAccount" AS on_account, r."onAccountNote" AS on_account_note
        FROM {TABLE} r WHERE r.id = ANY(:ids) AND r.excluded=false AND r."salespersonStatus"='ACCEPTED' AND {scope_sql}
        ORDER BY r."receiptDate", r."customerName", r.id''', {**scope_params, "ids": ids})
    if not receipts:
        raise HTTPException(400, "Only payments you have marked paid can be downloaded.")
    data = voucher_sheet.build(db, receipts, _allocations_of(db, [r["id"] for r in receipts]))
    name = f"Voucher_sheet_{_business_today():%d-%m-%Y}.xlsx"
    return StreamingResponse(BytesIO(data), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/reconciliation/sales/knocked-off")
def knocked_off(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Bank credits a salesman has knocked off (marked paid), with what each was set against. A salesman sees only his own."""
    scope_sql, scope_params = _scope(_visible_salesman_names(user))
    receipts = _rows(db, f'''SELECT r.id, r."receiptDate" AS d, r.bank, r.utr, r.particulars, r.amount, r.salesman, r."customerName" AS cname,
            r."onAccount" AS on_account, r."onAccountNote" AS on_account_note, r."salespersonByName" AS by, r."salespersonAt" AS at, r.status
        FROM {TABLE} r WHERE r.excluded=false AND r."salespersonStatus"='ACCEPTED' AND COALESCE(r."isSplitParent",false)=false AND {scope_sql}
        ORDER BY r."salespersonAt" DESC NULLS LAST, r."receiptDate" DESC, r.id''', scope_params)
    allocations = _allocations_of(db, [r["id"] for r in receipts])
    ids = [a["iid"] for items in allocations.values() for a in items]
    invoices = {i["id"]: i for i in _rows(db, '''SELECT id, "invoiceDate" AS inv_date, "dueDate" AS due, "invoiceAmount" AS amount
            FROM public."Invoice" WHERE id = ANY(:ids)''', {"ids": ids})}
    out = []
    for r in receipts:
        items = []
        for a in allocations.get(r["id"], []):
            inv = invoices.get(a["iid"], {})
            items.append({"invoiceNumber": a["number"], "amount": _num(a["amount"]), "note": a["note"],
                          "invoiceDate": inv["inv_date"].date().isoformat() if inv.get("inv_date") else None,
                          "dueDate": inv["due"].date().isoformat() if inv.get("due") else None,
                          "invoiceAmount": _num(inv["amount"]) if inv.get("amount") is not None else None})
        left = round(_num(r["amount"]) - sum(i["amount"] for i in items), 2)
        out.append({"id": r["id"], "date": r["d"].isoformat(), "bank": r["bank"], "utr": r["utr"], "particulars": r["particulars"],
                    "amount": _num(r["amount"]), "customerName": r["cname"], "salesman": r["salesman"], "invoices": items,
                    "onAccount": r["on_account"], "onAccountAmount": left if left > 0.004 and r["on_account"] else 0, "onAccountNote": r["on_account_note"],
                    "approvedBy": r["by"], "approvedOn": r["at"].isoformat() if r["at"] else None,
                    "status": "Paid"})
    return {"rows": out}


@router.get("/reconciliation/os-check")
def os_check(db: Session = Depends(get_db), user=Depends(_require_user)):
    """What the outstanding uploads leave for Accounts to decide or follow up."""
    _require_accounts(user)
    return {**holds.suggestions(db), "notKnockedOff": holds.not_knocked_off(db)}


@router.post("/reconciliation/os-check/{hold_id}")
def os_check_decide(hold_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """body = {action: release | dismiss, amount}: the reduction used this money, or it was not from any payment."""
    _require_accounts(user)
    action = str(body.get("action") or "").lower()
    if action not in ("release", "dismiss"):
        raise HTTPException(400, "action must be release or dismiss")
    who = str(user.get("name") or user.get("username") or "")[:120]
    try:
        amount = holds.confirm(db, hold_id, float(body.get("amount") or 0), who, dismiss=action == "dismiss")
    except LookupError as exc:
        raise HTTPException(409, str(exc))
    _audit(db, user, "HOLD_" + action.upper(), f"{hold_id}: {amount}")
    bump_version(db)
    db.commit()
    return {"holdId": hold_id, "action": action, "amount": amount}


@router.get("/reconciliation/sales/do-not-chase")
def do_not_chase_list(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Customers whose money is in the bank but not yet knocked off. A salesman sees his own receipts only."""
    scope_sql, scope_params = _scope(_visible_salesman_names(user))
    return {"rows": holds.do_not_chase(db, scope_sql, scope_params), "canRelease": _is_admin(user)}


@router.post("/reconciliation/holds/{hold_id}/release")
def release_hold(hold_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_admin(user)
    reason = str(body.get("reason") or "").strip()
    if len(reason) < 5:
        raise HTTPException(400, "Write the reason for releasing this hold.")
    try:
        amount = holds.release_by_hand(db, hold_id, str(user.get("name") or user.get("username") or "")[:120], reason)
    except LookupError as exc:
        raise HTTPException(409, str(exc))
    _audit(db, user, "HOLD_RELEASED_BY_HAND", f"{hold_id}: {amount} - {reason}")
    bump_version(db)
    db.commit()
    return {"holdId": hold_id, "amount": amount}
