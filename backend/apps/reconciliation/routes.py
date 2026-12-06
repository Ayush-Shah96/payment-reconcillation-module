"""Reconcillation tab API: upload bank statements, review receipts, approve or reject them."""
from __future__ import annotations

import hashlib
from datetime import date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy import text
from sqlalchemy.orm import Session

from config.settings import settings as app_settings
from apps.legacy_api.common import _id, _one, _rows, _num, _require_user, _audit, _visible_salesman_names, get_db
from apps.reconciliation.parser import parse_statement_rows, name_key, match_customer
from apps.reconciliation.store import TABLE, table_exists

router = APIRouter(tags=['Reconciliation'])
MAX_CANDIDATES = 8
STATUS_FOR_ACTION = {"approve": "APPROVED", "reject": "REJECTED", "reset": "PENDING"}


def _scope(names):
    """SQL limiting receipts to the salesmen this login can see. None means everything."""
    if names is None:
        return "TRUE", {}
    if not names:
        return "FALSE", {}
    return "lower(COALESCE(r.salesman,'')) = ANY(:names)", {"names": [n.lower() for n in names]}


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


@router.post("/reconciliation/upload")
def upload_statement(file: UploadFile = File(...), db: Session = Depends(get_db), user=Depends(_require_user)):
    if user.get("role") == "SALESMAN":
        raise HTTPException(403, "Bank statements are uploaded by accounts users or administrators.")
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

    customers = [{"id": r["id"], "name": r["name"], "_key": name_key(r["name"])}
                 for r in _rows(db, 'SELECT id, name FROM public."Customer"')]
    index = {}
    for c in customers:
        index.setdefault(c["_key"], []).append(c)
    salesman_by_customer = {str(r["cid"]): r["salesman"] for r in _rows(db, '''SELECT DISTINCT ON ("customerId") "customerId" AS cid,
            "extraFields"->>'Salesman' AS salesman FROM public."Invoice"
            WHERE "extraFields"->>'Salesman' IS NOT NULL AND "extraFields"->>'Salesman' <> ''
            ORDER BY "customerId", "invoiceDate" DESC NULLS LAST''')}

    # Same-looking rows inside one file are real separate receipts; number them so a re-upload matches.
    occurrence: dict[str, int] = {}
    cache: dict[str, dict | None] = {}
    for item in receipts:
        base = item["dedupeKey"]
        occurrence[base] = occurrence.get(base, 0) + 1
        item["dedupeKey"] = hashlib.sha1(f"{base}#{occurrence[base]}".encode()).hexdigest()
        company = item["companyName"]
        if company not in cache:
            cache[company] = match_customer(company, customers, index)
        customer = cache[company]
        item["customerId"] = customer["id"] if customer else None
        item["customerName"] = customer["name"] if customer else None
        item["salesman"] = salesman_by_customer.get(str(customer["id"])) if customer else None

    keys = [r["dedupeKey"] for r in receipts]
    existing = {r["dedupeKey"] for r in _rows(db, f'SELECT "dedupeKey" FROM {TABLE} WHERE "dedupeKey" = ANY(:keys)', {"keys": keys})}
    new_rows = [r for r in receipts if r["dedupeKey"] not in existing]
    if new_rows:
        db.execute(text(f'''INSERT INTO {TABLE} (id,"receiptDate",bank,particulars,amount,"companyName","customerId",
                salesman,"invoiceRefs","statementType","sourceFile","dedupeKey","uploadedById","createdAt")
                VALUES (:id,:receiptDate,:bank,:particulars,:amount,:companyName,:customerId,:salesman,:refs,:statementType,
                :sourceFile,:dedupeKey,:uploadedById,now())'''),
                   [{"id": _id(), "receiptDate": r["receiptDate"], "bank": r["bank"], "particulars": r["particulars"],
                     "amount": r["amount"], "companyName": r["companyName"], "customerId": r["customerId"],
                     "salesman": r["salesman"], "refs": ",".join(r["invoiceRefs"]), "statementType": r["statementType"],
                     "sourceFile": file.filename, "dedupeKey": r["dedupeKey"], "uploadedById": user["id"]} for r in new_rows])
    new_total = sum(float(r["amount"]) for r in new_rows)
    matched_new = sum(1 for r in new_rows if r["customerId"])
    summary = {
        "filename": file.filename,
        "rowsInFile": report["totalRows"],
        "receiptRows": len(receipts),
        "skippedRows": report["totalRows"] - len(receipts),
        "imported": len(new_rows),
        "alreadyPresent": len(receipts) - len(new_rows),
        "companyNamesFound": sum(1 for r in receipts if r["companyName"]),
        "companyNamesMissing": sum(1 for r in receipts if not r["companyName"]),
        "matchedToCustomer": sum(1 for r in receipts if r["customerId"]),
        "unmatchedToCustomer": sum(1 for r in receipts if not r["customerId"]),
        "importedMatched": matched_new,
        "sourceTotal": report["sourceTotal"],
        "importedTotal": round(new_total, 2),
        "alreadyPresentTotal": round(report["sourceTotal"] - new_total, 2),
    }
    _audit(db, user, "RECONCILIATION_STATEMENT_UPLOADED", f"{file.filename}: imported={len(new_rows)}, already={summary['alreadyPresent']}")
    db.commit()
    return {"summary": summary, "message": f"{len(new_rows)} receipts imported, {summary['alreadyPresent']} already present."}


def _assert_scope(db, user, salesman):
    names = _visible_salesman_names(db, user)
    if names is not None and not (salesman and salesman.lower() in [n.lower() for n in names]):
        raise HTTPException(403, "This receipt belongs to a salesman outside your scope.")


def _set_invoice_outstanding(db, invoice_id, customer_id, value: Decimal) -> None:
    value = max(Decimal("0"), value)
    paid = value <= Decimal("0.004")
    db.execute(text('UPDATE public."Invoice" SET "outstandingAmount"=:v, "isPaid"=:paid, "updatedAt"=now() WHERE id=:id'),
               {"v": value, "paid": paid, "id": invoice_id})
    open_rows = _one(db, 'SELECT COUNT(*) FILTER (WHERE "isPaid"=false) AS n FROM public."Invoice" WHERE "customerId"=:cid',
                     {"cid": customer_id})
    db.execute(text('UPDATE public."Customer" SET "isPaid"=:cpaid, "updatedAt"=now() WHERE id=:cid'),
               {"cpaid": int(open_rows["n"] or 0) == 0, "cid": customer_id})


def _release_allocation(db, row) -> None:
    """Undo a receipt marked against an invoice: remove its payment and restore the invoice."""
    if not row.get("allocatedPaymentId"):
        return
    payment = _one(db, 'SELECT "invoiceId" AS iid, amount FROM public."Payment" WHERE id=:id', {"id": row["allocatedPaymentId"]})
    if payment:
        from apps.analytics.outstanding_ledger import remove_manual_collection
        remove_manual_collection(db, str(row["allocatedPaymentId"]))
        db.execute(text('DELETE FROM public."Payment" WHERE id=:id'), {"id": row["allocatedPaymentId"]})
        inv = _one(db, 'SELECT id, "customerId" AS cid, "invoiceAmount" AS amount, "outstandingAmount" AS outstanding FROM public."Invoice" WHERE id=:id',
                   {"id": payment["iid"]})
        if inv:
            restored = min(Decimal(str(inv["amount"] or 0)), Decimal(str(inv["outstanding"] or 0)) + Decimal(str(payment["amount"])))
            _set_invoice_outstanding(db, inv["id"], inv["cid"], restored)
    db.execute(text(f'''UPDATE {TABLE} SET "allocatedInvoiceNumber"=NULL, "allocatedAmount"=NULL, "allocatedPaymentId"=NULL WHERE id=:id'''),
               {"id": row["id"]})


@router.get("/reconciliation/daily")
def reconciliation_daily(request_date: str | None = None, db: Session = Depends(get_db), user=Depends(_require_user)):
    names = _visible_salesman_names(db, user)
    scope_sql, scope_params = _scope(names)
    if not table_exists(db):
        return {"date": None, "prevDate": None, "nextDate": None, "summary": {}, "rows": [], "groups": [], "empty": True}
    if request_date:
        try:
            target = date.fromisoformat(request_date)
        except ValueError:
            raise HTTPException(400, "date must be YYYY-MM-DD")
    else:
        latest = _one(db, f'SELECT MAX(r."receiptDate") AS d FROM {TABLE} r WHERE {scope_sql}', scope_params)["d"]
        target = latest or _business_today()
    nav = _one(db, f'''SELECT (SELECT MAX(r."receiptDate") FROM {TABLE} r WHERE r."receiptDate" < :d AND {scope_sql}) AS prev_d,
            (SELECT MIN(r."receiptDate") FROM {TABLE} r WHERE r."receiptDate" > :d AND {scope_sql}) AS next_d''',
               {**scope_params, "d": target})
    receipts = _rows(db, f'''SELECT r.id, r."receiptDate" AS receipt_date, r.bank, r.particulars, r.amount, r."companyName" AS company,
            r."customerId" AS customer_id, c.name AS customer_name, r.salesman, r."invoiceRefs" AS refs, r.status,
            r."statementType" AS statement_type, r."decidedByName" AS decided_by, r."decidedAt" AS decided_at, r."sourceFile" AS source_file,
            r."allocatedInvoiceNumber" AS alloc_no, r."allocatedAmount" AS alloc_amount, r."allocatedPaymentId" AS alloc_pid
        FROM {TABLE} r LEFT JOIN public."Customer" c ON c.id = r."customerId"
        WHERE r."receiptDate" = :d AND {scope_sql} ORDER BY r.amount DESC''', {**scope_params, "d": target})

    # Re-run the improved company-master matcher for receipts imported before
    # the Excel company reference was bundled. Only high-confidence, unique
    # matches are backfilled; uncertain matches remain pending for review.
    unmatched = [r for r in receipts if not r["customer_id"] and r["company"]]
    if unmatched:
        all_customers = [{"id": r["id"], "name": r["name"], "_key": name_key(r["name"])}
                         for r in _rows(db, 'SELECT id, name FROM public."Customer"')]
        all_index = {}
        for customer in all_customers:
            all_index.setdefault(customer["_key"], []).append(customer)
        salesman_rows = _rows(db, '''SELECT DISTINCT ON ("customerId") "customerId" AS cid,
                "extraFields"->>'Salesman' AS salesman FROM public."Invoice"
                WHERE "extraFields"->>'Salesman' IS NOT NULL AND "extraFields"->>'Salesman' <> ''
                ORDER BY "customerId", "invoiceDate" DESC NULLS LAST''')
        salesman_by_customer = {str(r["cid"]): r["salesman"] for r in salesman_rows}
        remapped = 0
        match_cache: dict[str, dict | None] = {}
        for receipt in unmatched:
            company_key = str(receipt["company"] or "")
            if company_key not in match_cache:
                match_cache[company_key] = match_customer(company_key, all_customers, all_index)
            customer = match_cache[company_key]
            if not customer:
                continue
            cid = str(customer["id"])
            salesman = salesman_by_customer.get(cid)
            db.execute(text(f'''UPDATE {TABLE} SET "customerId"=:cid, salesman=:salesman WHERE id=:id AND "customerId" IS NULL'''),
                       {"cid": cid, "salesman": salesman, "id": receipt["id"]})
            receipt["customer_id"] = cid
            receipt["customer_name"] = customer["name"]
            receipt["salesman"] = salesman
            remapped += 1
        if remapped:
            db.commit()

    customer_ids = sorted({str(r["customer_id"]) for r in receipts if r["customer_id"]})
    open_by_customer: dict[str, list[dict]] = {}
    if customer_ids:
        for inv in _rows(db, '''SELECT "customerId" AS cid, "invoiceNumber" AS number, "dueDate" AS due, "outstandingAmount" AS outstanding, "isPaid" AS is_paid
                FROM public."Invoice" WHERE "customerId" = ANY(:cids) AND "isPaid"=false AND "outstandingAmount" > 0.004
                ORDER BY "dueDate" ASC NULLS LAST''', {"cids": customer_ids}):
            open_by_customer.setdefault(str(inv["cid"]), []).append(
                {"invoiceNumber": inv["number"], "dueDate": inv["due"].date().isoformat() if inv["due"] else None,
                 "outstanding": _num(inv["outstanding"]), "isPaid": False})
        # Invoices marked against a receipt today stay listed even once they are fully paid.
        marked_numbers = sorted({r["alloc_no"] for r in receipts if r["alloc_no"]})
        if marked_numbers:
            for inv in _rows(db, '''SELECT "customerId" AS cid, "invoiceNumber" AS number, "dueDate" AS due, "outstandingAmount" AS outstanding, "isPaid" AS is_paid
                    FROM public."Invoice" WHERE "customerId" = ANY(:cids) AND "invoiceNumber" = ANY(:nums)''',
                    {"cids": customer_ids, "nums": marked_numbers}):
                bucket = open_by_customer.setdefault(str(inv["cid"]), [])
                if not any(x["invoiceNumber"] == inv["number"] for x in bucket):
                    bucket.append({"invoiceNumber": inv["number"], "dueDate": inv["due"].date().isoformat() if inv["due"] else None,
                                   "outstanding": _num(inv["outstanding"]), "isPaid": bool(inv["is_paid"])})

    rows, totals = [], {"receipts": 0, "amount": 0.0, "approved": 0, "approvedAmount": 0.0,
                        "pending": 0, "pendingAmount": 0.0, "rejected": 0, "rejectedAmount": 0.0}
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
            # The dashboard's accepted figure is the value actually posted to
            # Payment, not any receipt remainder left unapplied to an invoice.
            if r["alloc_pid"]:
                totals["approved"] += 1
                totals["approvedAmount"] += _num(r["alloc_amount"])
        elif key in ("pending", "rejected"):
            totals[key] += 1
            totals[f"{key}Amount"] += amount
        can_edit = (names is None) or bool(r["salesman"] and r["salesman"].lower() in [n.lower() for n in names])
        rows.append({
            "id": r["id"], "receiptDate": r["receipt_date"].isoformat() if r["receipt_date"] else None,
            "bank": r["bank"], "particulars": r["particulars"], "amount": amount,
            "companyName": r["company"], "customerId": cid, "customerName": r["customer_name"],
            "matched": bool(cid), "salesman": r["salesman"], "status": status,
            "statementType": r["statement_type"], "candidates": candidates,
            "candidateCoverage": round(sum(c["outstanding"] for c in candidates), 2),
            "closedInvoiceRefs": closed_refs,
            "allocatedInvoiceNumber": r["alloc_no"], "allocatedAmount": _num(r["alloc_amount"]) if r["alloc_amount"] is not None else None,
            "allocatedPaymentId": r["alloc_pid"], "canDecide": can_edit, "canEdit": can_edit,
            "decidedBy": r["decided_by"], "decidedAt": r["decided_at"].isoformat() if r["decided_at"] else None,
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
            if row["allocatedPaymentId"]:
                g["approvedAmount"] += _num(row["allocatedAmount"])
        elif row["status"] in ("PENDING", "REJECTED"):
            g[f"{row['status'].lower()}Amount"] += row["amount"]
    for g in groups.values():
        statuses = {r["status"] for r in g["receipts"]}
        g["status"] = statuses.pop() if len(statuses) == 1 else "MIXED"
        if g["customerId"]:
            marks = {r["allocatedInvoiceNumber"]: r for r in g["receipts"] if r["allocatedInvoiceNumber"]}
            for inv in open_by_customer.get(g["customerId"], []):
                mark = marks.get(inv["invoiceNumber"])
                g["invoices"].append({**inv,
                                      "markedReceiptId": mark["id"] if mark else None,
                                      "markedAmount": mark["allocatedAmount"] if mark else None})
        # Receipts not yet marked against an invoice, for the Mark as payment picker.
        g["unmarkedReceiptIds"] = [r["id"] for r in g["receipts"] if not r["allocatedInvoiceNumber"] and r["status"] != "REJECTED"]
        for k in ("amount", "approvedAmount", "pendingAmount", "rejectedAmount"):
            g[k] = round(g[k], 2)
    group_list = sorted(groups.values(), key=lambda g: -g["amount"])
    for k in ("amount", "approvedAmount", "pendingAmount", "rejectedAmount"):
        totals[k] = round(totals[k], 2)
    return {"date": target.isoformat(), "prevDate": nav["prev_d"].isoformat() if nav["prev_d"] else None,
            "nextDate": nav["next_d"].isoformat() if nav["next_d"] else None,
            "summary": totals, "rows": rows, "groups": group_list, "empty": not rows}


@router.post("/reconciliation/{receipt_id}/mark-payment")
def mark_payment(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Mark a receipt as the payment of one of its customer's invoices: records a manual payment for the
    amount received (up to the invoice's outstanding) and approves the receipt."""
    invoice_number = str(body.get("invoiceNumber") or "").strip()
    if not invoice_number:
        raise HTTPException(400, "invoiceNumber is required")
    row = _one(db, f'''SELECT id, salesman, status, amount, "customerId" AS cid, "receiptDate" AS rdate,
            "allocatedPaymentId" AS pid FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    _assert_scope(db, user, row["salesman"])
    if not row["cid"]:
        raise HTTPException(400, "This receipt is not matched to a customer, so it cannot be marked against an invoice.")
    if row["pid"]:
        raise HTTPException(400, "This receipt is already marked against an invoice. Undo it first.")
    if row["status"] == "REJECTED":
        raise HTTPException(400, "This receipt is rejected. Undo the rejection before marking it.")
    inv = _one(db, '''SELECT id, "outstandingAmount" AS outstanding, "isPaid" AS is_paid FROM public."Invoice"
            WHERE "customerId"=:cid AND "invoiceNumber"=:num''', {"cid": row["cid"], "num": invoice_number})
    if not inv:
        raise HTTPException(404, "Invoice not found for this customer.")
    outstanding = Decimal(str(inv["outstanding"] or 0))
    if inv["is_paid"] or outstanding <= Decimal("0.004"):
        raise HTTPException(400, "This invoice is already paid.")
    applied = min(Decimal(str(row["amount"])), outstanding).quantize(Decimal("0.01"))
    pid = _id()
    db.execute(text('''INSERT INTO public."Payment" (id,amount,"paymentDate",source,note,"createdAt","invoiceId")
            VALUES (:id,:amount,:date,CAST('MANUAL' AS public."PaymentSource"),:note,now(),:iid)'''),
               {"id": pid, "amount": applied, "date": row["rdate"], "note": f"Reconciled receipt {receipt_id}", "iid": inv["id"]})
    _set_invoice_outstanding(db, inv["id"], row["cid"], outstanding - applied)
    from apps.analytics.outstanding_ledger import book_manual_collection
    book_manual_collection(db, pid, str(inv["id"]), applied, row["rdate"])
    db.execute(text('INSERT INTO public."InvoiceAudit" (id,event,description,"createdAt","invoiceId") VALUES (:id,\'PAYMENT_RECORDED\',:d,now(),:iid)'),
               {"id": _id(), "d": f"Payment {applied} marked from bank receipt {receipt_id}", "iid": inv["id"]})
    db.execute(text(f'''UPDATE {TABLE} SET status='APPROVED', "allocatedInvoiceNumber"=:num, "allocatedAmount"=:applied,
            "allocatedPaymentId"=:pid, "decidedById"=:uid, "decidedByName"=:name, "decidedAt"=now() WHERE id=:id'''),
               {"num": invoice_number, "applied": applied, "pid": pid, "uid": user["id"],
                "name": user.get("name") or user.get("username"), "id": receipt_id})
    _audit(db, user, "RECONCILIATION_MARKED_PAYMENT", f"{receipt_id} -> invoice {invoice_number}: {applied}")
    db.commit()
    received = _num(row["amount"])
    return {"id": receipt_id, "status": "APPROVED", "invoiceNumber": invoice_number,
            "applied": _num(applied), "unapplied": round(received - _num(applied), 2)}


@router.patch("/reconciliation/{receipt_id}")
def edit_receipt(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Edit a receipt; if allocated, synchronise its linked Payment row safely."""
    row = _one(db, f'''SELECT id, salesman, amount, "receiptDate" AS receipt_date,
            "allocatedPaymentId" AS payment_id, "allocatedInvoiceNumber" AS invoice_number,
            "allocatedAmount" AS allocated_amount, "customerId" AS customer_id
        FROM {TABLE} WHERE id=:id''', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    _assert_scope(db, user, row["salesman"])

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

    payment_updated = False
    allocated_amount = None
    if row["payment_id"]:
        payment = _one(db, '''SELECT p.id, p.amount, p.note,
                    i.id AS invoice_id, i."customerId" AS customer_id,
                    i."invoiceNumber" AS invoice_number, i."outstandingAmount" AS current_outstanding
                FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId"
                WHERE p.id=:id''', {"id": row["payment_id"]})
        if not payment:
            raise HTTPException(409, "The linked payment no longer exists. Refresh reconciliation before editing.")
        if not row["customer_id"] or str(payment["customer_id"]) != str(row["customer_id"]):
            raise HTTPException(409, "The linked payment does not belong to this receipt's company.")
        if str(payment["invoice_number"]) != str(row["invoice_number"]):
            raise HTTPException(409, "The linked payment invoice does not match the receipt allocation.")

        # Preserve the existing invoice balance and apply only the change in
        # this receipt's allocated payment. Snapshot adjustments may also
        # affect outstanding, so do not rebuild it solely from Payment rows.
        old_applied = Decimal(str(payment["amount"] or 0)).quantize(Decimal("0.01"))
        current_outstanding = Decimal(str(payment["current_outstanding"] or 0)).quantize(Decimal("0.01"))
        available_for_this_receipt = max(Decimal("0"), current_outstanding + old_applied)
        allocated_amount = min(receipt_amount, available_for_this_receipt).quantize(Decimal("0.01"))
        new_outstanding = current_outstanding + old_applied - allocated_amount
        if new_outstanding < Decimal("0"):
            raise HTTPException(400, "The edited payment would make invoice outstanding negative")

        note = body.get("note") if "note" in body else payment["note"]
        db.execute(text('''UPDATE public."Payment" SET amount=:amount, "paymentDate"=:payment_date, note=:note
            WHERE id=:id'''), {"amount": allocated_amount, "payment_date": receipt_date, "note": note, "id": payment["id"]})
        _set_invoice_outstanding(db, payment["invoice_id"], payment["customer_id"], new_outstanding)
        from apps.analytics.outstanding_ledger import book_manual_collection, remove_manual_collection
        remove_manual_collection(db, str(payment["id"]))
        book_manual_collection(db, str(payment["id"]), str(payment["invoice_id"]), allocated_amount, receipt_date)
        db.execute(text(f'''UPDATE {TABLE} SET amount=:amount, "receiptDate"=:receipt_date,
            "allocatedAmount"=:allocated_amount WHERE id=:id'''),
            {"amount": receipt_amount, "receipt_date": receipt_date, "allocated_amount": allocated_amount, "id": receipt_id})
        db.execute(text('''INSERT INTO public."InvoiceAudit" (id,event,description,"createdAt","invoiceId")
            VALUES (:id,'PAYMENT_RECORDED',:description,now(),:invoice_id)'''),
            {"id": _id(), "description": f"Reconciled receipt edited to {receipt_amount}; allocated {allocated_amount} dated {receipt_date.isoformat()}", "invoice_id": payment["invoice_id"]})
        payment_updated = True
    else:
        # Payment.invoiceId is mandatory; before allocation save the receipt,
        # then create its Payment row when the user accepts and selects an invoice.
        db.execute(text(f'''UPDATE {TABLE} SET amount=:amount, "receiptDate"=:receipt_date WHERE id=:id'''),
                   {"amount": receipt_amount, "receipt_date": receipt_date, "id": receipt_id})

    _audit(db, user, "RECONCILIATION_PAYMENT_EDITED", f"{receipt_id}: receipt_amount={receipt_amount}, allocated_amount={allocated_amount}, date={receipt_date.isoformat()}, payment_updated={payment_updated}")
    db.commit()
    return {"success": True, "id": receipt_id, "amount": float(receipt_amount), "allocatedAmount": float(allocated_amount) if allocated_amount is not None else None,
            "receiptDate": receipt_date.isoformat(), "paymentUpdated": payment_updated,
            "message": "Receipt and linked Payment record updated." if payment_updated else "Receipt details saved. Allocate it to an invoice to create a Payment record."}


@router.post("/reconciliation/{receipt_id}/decision")
def decide_receipt(receipt_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    action = str(body.get("action") or "").lower()
    if action not in STATUS_FOR_ACTION:
        raise HTTPException(400, "action must be approve, reject or reset")
    row = _one(db, f'SELECT id, salesman, status, amount, "allocatedPaymentId" AS "allocatedPaymentId" FROM {TABLE} WHERE id=:id', {"id": receipt_id})
    if not row:
        raise HTTPException(404, "Receipt not found")
    _assert_scope(db, user, row["salesman"])
    new_status = STATUS_FOR_ACTION[action]
    if action in ("reject", "reset"):
        _release_allocation(db, row)
    db.execute(text(f'''UPDATE {TABLE} SET status=:status, "decidedById"=:uid, "decidedByName"=:name, "decidedAt"=now()
        WHERE id=:id'''), {"status": new_status, "uid": user["id"], "name": user.get("name") or user.get("username"), "id": receipt_id})
    _audit(db, user, "RECONCILIATION_DECISION", f"{receipt_id}: {row['status']} -> {new_status} amount={row['amount']}")
    db.commit()
    return {"id": receipt_id, "status": new_status, "amount": _num(row["amount"])}
