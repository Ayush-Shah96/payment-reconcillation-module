"""Reconciliation -> Collected: all money received from customers.

Two sources, shown together:
* bank credits the salesman marked paid and Accounts then marked updated (recon.receipt, status APPROVED);
* payments a person records here by hand (recon.manual_receipt), for money with no statement line behind it.

Recording a payment here is a register entry only. Like "Mark updated", it does not change any invoice's outstanding.
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal, InvalidOperation

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from apps.legacy_api.common import get_db
from apps.reconciliation.consolidated import transaction_id
from apps.reconciliation.routes import (ALLOCATION, TABLE, _audit, _business_today, _id, _num, _one, _require_accounts,
                                        _require_user, _rows, table_exists)

router = APIRouter(tags=["Reconciliation"])
MANUAL = "recon.manual_receipt"
MODES = ("NEFT / RTGS / IMPS", "Cheque", "UPI", "Cash", "Finance discounting", "Other")


def _ref(value) -> str:
    return "".join(str(value or "").split()).upper()


@router.get("/reconciliation/received")
def received(db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_accounts(user)
    customers = _rows(db, 'SELECT id, name FROM public."Customer" ORDER BY name')
    if not table_exists(db):
        return {"rows": [], "customers": customers, "modes": MODES, "hiddenManual": 0}
    receipts = _rows(db, f'''SELECT id, "receiptDate" AS d, bank, utr, "bankRef" AS bank_ref, particulars, amount, "customerName" AS customer,
            salesman, "decidedByName" AS by, "decidedAt" AS at, "paymentNote" AS note FROM {TABLE}
            WHERE excluded=false AND status='APPROVED' ''')
    allocations: dict = {}
    for a in _rows(db, f'''SELECT a."receiptId" AS rid, a."invoiceNumber" AS number, a.amount FROM {ALLOCATION} a
            JOIN {TABLE} r ON r.id=a."receiptId" WHERE r.excluded=false AND r.status='APPROVED' ORDER BY a."invoiceNumber"'''):
        allocations.setdefault(a["rid"], []).append({"invoiceNumber": a["number"], "amount": _num(a["amount"])})
    rows, on_statement = [], set()
    for r in receipts:
        for reference in (r["utr"], r["bank_ref"]):
            if _ref(reference):
                on_statement.add((_ref(reference), round(_num(r["amount"]), 2)))
        invoices = allocations.get(r["id"], [])
        rows.append({"id": r["id"], "source": "BANK", "date": r["d"].isoformat(), "customerName": r["customer"],
                     "transactionId": transaction_id(r["bank_ref"], r["utr"]), "utr": r["utr"], "bank": r["bank"], "mode": None,
                     "amount": _num(r["amount"]), "invoices": invoices, "invoiceText": ", ".join(i["invoiceNumber"] for i in invoices),
                     "salesman": r["salesman"], "by": r["by"], "at": r["at"].isoformat() if r["at"] else None,
                     "note": r["note"] or "", "narration": r["particulars"]})
    hidden = 0
    for m in _rows(db, f'''SELECT id, "receiptDate" AS d, "customerName" AS customer, amount, "transactionId" AS ref, bank, mode,
            "invoiceNumbers" AS invoices, note, "recordedByName" AS by, "createdAt" AS at FROM {MANUAL}'''):
        # The same money later arrived on a bank statement and was marked updated: count it once.
        if _ref(m["ref"]) and (_ref(m["ref"]), round(_num(m["amount"]), 2)) in on_statement:
            hidden += 1
            continue
        rows.append({"id": m["id"], "source": "MANUAL", "date": m["d"].isoformat(), "customerName": m["customer"],
                     "transactionId": m["ref"] or "", "utr": None, "bank": m["bank"], "mode": m["mode"], "amount": _num(m["amount"]),
                     "invoices": [], "invoiceText": m["invoices"] or "", "salesman": None, "by": m["by"],
                     "at": m["at"].isoformat() if m["at"] else None, "note": m["note"] or "", "narration": ""})
    rows.sort(key=lambda x: (x["date"], x["at"] or ""), reverse=True)
    return {"rows": rows, "customers": customers, "modes": MODES, "hiddenManual": hidden}


@router.post("/reconciliation/received")
def record_payment(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_accounts(user)
    customer = _one(db, 'SELECT id, name FROM public."Customer" WHERE id=:id', {"id": str(body.get("customerId") or "")})
    if not customer:
        raise HTTPException(400, "Choose a customer from the list.")
    try:
        amount = Decimal(str(body.get("amount")).replace(",", "").strip()).quantize(Decimal("0.01"))
        valid = amount.is_finite() and Decimal("0") < amount < Decimal("100000000000000")
    except (InvalidOperation, ValueError):
        valid = False
    if not valid:
        raise HTTPException(400, "Enter an amount greater than zero.")
    try:
        day = date.fromisoformat(str(body.get("date") or ""))
    except ValueError:
        raise HTTPException(400, "Enter the date the money was received.")
    if day > _business_today():
        raise HTTPException(400, "The received date cannot be in the future.")

    def clean(key, limit=200):
        return str(body.get(key) or "").strip()[:limit] or None

    reference = clean("transactionId", 100)
    if reference and not body.get("confirmDuplicate"):
        key = {"r": _ref(reference), "a": amount}
        if _one(db, f'SELECT 1 AS x FROM {MANUAL} WHERE upper(replace("transactionId", \' \', \'\'))=:r AND amount=:a LIMIT 1', key):
            raise HTTPException(409, "A payment with this Transaction ID and amount has already been recorded.")
        if _one(db, f'''SELECT 1 AS x FROM {TABLE} WHERE excluded=false AND amount=:a
                AND (upper(utr)=:r OR upper("bankRef")=:r) LIMIT 1''', key):
            raise HTTPException(409, "This credit is already on a bank statement. It appears here once it is marked updated.")
    pid = _id()
    db.execute(text(f'''INSERT INTO {MANUAL} (id,"receiptDate","customerId","customerName",amount,"transactionId",bank,mode,"invoiceNumbers",note,
            "recordedById","recordedByName") VALUES (:id,:d,:cid,:cn,:a,:ref,:bank,:mode,:inv,:note,:uid,:name)'''),
               {"id": pid, "d": day, "cid": customer["id"], "cn": customer["name"], "a": amount, "ref": reference, "bank": clean("bank", 60),
                "mode": clean("mode", 60), "inv": clean("invoiceNumbers", 1000), "note": clean("note", 500), "uid": user["id"],
                "name": user.get("name") or user.get("username")})
    _audit(db, user, "PAYMENT_RECEIVED_RECORDED", f"{customer['name']}: {amount} on {day.isoformat()} ({reference or 'no reference'})")
    db.commit()
    return {"id": pid}


@router.delete("/reconciliation/received/{payment_id}")
def delete_recorded(payment_id: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Only a hand-recorded entry can be removed here; a bank credit is sent back through Approved Invoices."""
    _require_accounts(user)
    row = _one(db, f'SELECT "customerName" AS customer, amount, "receiptDate" AS d FROM {MANUAL} WHERE id=:id', {"id": payment_id})
    if not row:
        raise HTTPException(404, "Recorded payment not found.")
    db.execute(text(f"DELETE FROM {MANUAL} WHERE id=:id"), {"id": payment_id})
    _audit(db, user, "PAYMENT_RECEIVED_DELETED", f"{row['customer']}: {row['amount']} on {row['d'].isoformat()}")
    db.commit()
    return {"success": True}
