"""Payment types, the customer card, credit balances and the finance-code / promoter lists (used by the Payments page)."""
from __future__ import annotations

import json
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from apps.reconciliation.cache import bump_version
from apps.reconciliation import matching
from apps.reconciliation import parties as party_rules
from apps.reconciliation.routes import (_assert_scope, _business_today, _effective_outstanding, _id, _mappable_invoices, _num, _one,
                                        _require_accounts, _require_sales_side, _require_user, _rows)
from apps.analytics.payment_days import load_tds_percent
from apps.reconciliation.document_types import invoice_document_type_sql
from apps.reconciliation.store import RECEIPT, audit
from apps.legacy_api.common import get_db

router = APIRouter()


@router.get("/reconciliation/upload/parties")
def get_parties(db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_accounts(user)
    return party_rules.load_parties(db)


@router.post("/reconciliation/upload/parties")
def set_parties(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Save our own account names, promoter names and finance programme codes, and apply them to untouched credits."""
    _require_accounts(user)
    saved = party_rules.save_parties(db, {**party_rules.load_parties(db), **body})
    done = party_rules.sweep(db)
    audit(db, user, "RECONCILIATION_PARTIES_SAVED", f"{json.dumps(saved)[:2000]} excluded={done['excluded']} restored={done['restored']}")
    bump_version(db)
    db.commit()
    return {**saved, **done}


def _salesman_of(db, customer_id) -> str | None:
    row = _one(db, '''SELECT "extraFields"->>'Salesman' AS s FROM public."Invoice" WHERE "customerId"=:c AND COALESCE("extraFields"->>'Salesman','')<>''
            ORDER BY "invoiceDate" DESC NULLS LAST LIMIT 1''', {"c": customer_id})
    return row["s"] if row else None


def _customer(db, user, customer_id) -> dict:
    row = _one(db, 'SELECT id, name FROM public."Customer" WHERE id=:id', {"id": customer_id})
    if not row:
        raise HTTPException(404, "Customer not found")
    _assert_scope(user, _salesman_of(db, customer_id))
    return row


def _sheet_credits(db, customer_id) -> list[dict]:
    """Credit balances from the latest sheet, less what has been set against invoices here and is not yet in the books."""
    rows = _rows(db, '''SELECT c."docNumber" AS doc, c."entryType" AS type, c."docDate" AS d, c.amount,
            COALESCE((SELECT GREATEST(0, SUM(a.amount) - GREATEST(0, MAX(a."creditAtMapping") - c.amount)) FROM recon.credit_adjustment a
                      WHERE a.kind='CREDIT' AND a."customerId"=c."customerId" AND a."docNumber"=c."docNumber"), 0) AS used
            FROM recon.customer_credit c WHERE c."customerId"=:c ORDER BY c."docDate" NULLS LAST, c."docNumber"''', {"c": customer_id})
    return [{"docNumber": r["doc"], "entryType": r["type"], "docDate": r["d"].isoformat() if r["d"] else None,
             "amount": _num(r["amount"]), "remaining": round(max(0.0, _num(r["amount"]) - _num(r["used"])), 2)} for r in rows]


@router.get("/reconciliation/sales/customers/{customer_id}/card")
def customer_card(customer_id: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    """What is known about how this customer pays, to help whoever is mapping a receipt."""
    customer = _customer(db, user, customer_id)
    today = _business_today()
    invoices = _mappable_invoices(db, customer_id, "")
    overdue = [i for i in invoices if i["dueDate"] and i["dueDate"] < today.isoformat()]
    held = _rows(db, f'''SELECT r.id, r."receiptDate" AS d, r.amount, r."paymentType" AS type, r."paymentNote" AS note,
            COALESCE(r."allocatedAmount",0) AS used FROM {RECEIPT} r WHERE r."customerKey"=:c AND r.excluded=false AND r.status<>'REJECTED'
            AND r."paymentType" IN ('ADVANCE','ON_ACCOUNT') AND r.amount - COALESCE(r."allocatedAmount",0) > 0.004 ORDER BY r."receiptDate"''', {"c": customer_id})
    recent = _rows(db, f'''SELECT r."receiptDate" AS d, r.bank, r.amount, r."allocatedInvoiceNumber" AS invoices, r."paymentType" AS type
            FROM {RECEIPT} r WHERE r."customerKey"=:c AND r.excluded=false ORDER BY r."receiptDate" DESC, r.amount DESC LIMIT 8''', {"c": customer_id})
    paid = _one(db, '''SELECT COUNT(*) AS n, CASE WHEN COUNT(DISTINCT "collectedOn") >= 3 THEN AVG("collectedOn" - "dueDate") END AS late FROM recon.collected
            WHERE "customerId"=:c AND "dueDate" IS NOT NULL''', {"c": customer_id})
    history = _one(db, '''SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE NOT changed) AS same FROM recon.suggestion
            WHERE "customerId"=:c AND COALESCE(suggested,'{}')<>'{}' ''', {"c": customer_id})
    profile = _one(db, 'SELECT "financeProgramme" AS finance, note FROM recon.customer_profile WHERE "customerId"=:c', {"c": customer_id})
    adjustments = _rows(db, '''SELECT id, "docNumber" AS doc, "invoiceNumber" AS invoice, amount, "byName" AS by FROM recon.credit_adjustment
            WHERE "customerId"=:c AND kind='CREDIT' ORDER BY "createdAt" DESC LIMIT 20''', {"c": customer_id})
    return {
        "customerId": customer_id, "name": customer["name"], "salesman": _salesman_of(db, customer_id),
        "openCount": len(invoices), "openAmount": round(sum(i["outstanding"] for i in invoices), 2),
        "overdueCount": len(overdue), "overdueAmount": round(sum(i["outstanding"] for i in overdue), 2),
        "tdsPercent": round(float(load_tds_percent(db, customer["name"])), 4),
        "financeProgramme": bool(profile and profile["finance"]), "note": (profile or {}).get("note") or "",
        "collections": int(paid["n"] or 0), "avgDaysFromDue": round(float(paid["late"]), 1) if paid["late"] is not None else None,
        "suggestions": int(history["n"] or 0), "suggestionsAccepted": int(history["same"] or 0),
        "onAccount": [{"receiptId": r["id"], "date": r["d"].isoformat(), "type": r["type"], "note": r["note"], "amount": _num(r["amount"]),
                       "balance": round(_num(r["amount"]) - _num(r["used"]), 2)} for r in held],
        "sheetCredits": _sheet_credits(db, customer_id),
        "adjustments": [{"id": a["id"], "docNumber": a["doc"], "invoiceNumber": a["invoice"], "amount": _num(a["amount"]), "by": a["by"]} for a in adjustments],
        "recent": [{"date": r["d"].isoformat(), "bank": r["bank"], "amount": _num(r["amount"]), "invoices": r["invoices"], "type": r["type"]} for r in recent],
    }


@router.post("/reconciliation/sales/customers/{customer_id}/profile")
def save_profile(customer_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_sales_side(user)
    _customer(db, user, customer_id)
    db.execute(text('''INSERT INTO recon.customer_profile ("customerId","financeProgramme",note,"updatedByName","updatedAt")
            VALUES (:c,:f,:n,:u,now()) ON CONFLICT ("customerId") DO UPDATE SET "financeProgramme"=:f, note=:n, "updatedByName"=:u, "updatedAt"=now()'''),
               {"c": customer_id, "f": bool(body.get("financeProgramme")), "n": str(body.get("note") or "")[:500],
                "u": user.get("name") or user.get("username")})
    audit(db, user, "RECONCILIATION_CUSTOMER_PROFILE", f"{customer_id} finance={bool(body.get('financeProgramme'))}")
    bump_version(db)
    db.commit()
    return {"customerId": customer_id}


@router.post("/reconciliation/sales/customers/{customer_id}/credits/adjust")
def adjust_credit(customer_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Set part of a sheet credit (on account / credit note) against one invoice. Only ever done by a person. The books
    are not changed: Accounts sees it under Approved Invoices and books it there."""
    _require_sales_side(user)
    _customer(db, user, customer_id)
    doc, number = str(body.get("docNumber") or ""), str(body.get("invoiceNumber") or "").strip()
    try:
        amount = Decimal(str(body.get("amount"))).quantize(Decimal("0.01"))
    except Exception:
        raise HTTPException(400, "Enter the amount to adjust.")
    # Lock the credit so two people cannot spend the same balance at once.
    credit = _one(db, 'SELECT amount FROM recon.customer_credit WHERE "customerId"=:c AND "docNumber"=:d FOR UPDATE', {"c": customer_id, "d": doc})
    if not credit:
        raise HTTPException(404, "That credit is not on the latest outstanding sheet.")
    left = next((x["remaining"] for x in _sheet_credits(db, customer_id) if x["docNumber"] == doc), 0)
    invoice = _one(db, f'SELECT i.id, i."invoiceNumber" AS number FROM public."Invoice" i WHERE i."customerId"=:c AND upper(i."invoiceNumber")=upper(:n) AND i."isPaid"=false AND {invoice_document_type_sql("i")} LIMIT 1',
                   {"c": customer_id, "n": number})
    if not invoice:
        raise HTTPException(404, f"Invoice {number} is not open for this customer.")
    if amount <= 0 or amount > Decimal(str(left)) + Decimal("0.005"):
        raise HTTPException(400, f"Credit {doc} has {left:,.2f} left.")
    available = _effective_outstanding(db, invoice["id"])
    if amount > available + Decimal("0.005"):
        raise HTTPException(400, f"Invoice {invoice['number']} has only {available:,.2f} outstanding.")
    db.execute(text('''INSERT INTO recon.credit_adjustment (id,kind,"customerId","docNumber","invoiceId","invoiceNumber",amount,
            "outstandingAtMapping","creditAtMapping","byId","byName") VALUES (:id,'CREDIT',:c,:d,:i,:n,:a,
            (SELECT "outstandingAmount" FROM public."Invoice" WHERE id=:i),:ca,:u,:nm)'''),
               {"id": _id(), "c": customer_id, "d": doc, "i": invoice["id"], "n": invoice["number"], "a": amount, "ca": credit["amount"],
                "u": user["id"], "nm": user.get("name") or user.get("username")})
    audit(db, user, "RECONCILIATION_CREDIT_ADJUSTED", f"{customer_id} {doc} -> {invoice['number']} = {amount}")
    bump_version(db)
    db.commit()
    return {"sheetCredits": _sheet_credits(db, customer_id)}


@router.delete("/reconciliation/sales/customers/{customer_id}/credits/{adjustment_id}")
def undo_adjustment(customer_id: str, adjustment_id: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_sales_side(user)
    _customer(db, user, customer_id)
    result = db.execute(text('''DELETE FROM recon.credit_adjustment WHERE id=:id AND "customerId"=:c AND kind='CREDIT' '''),
                        {"id": adjustment_id, "c": customer_id})
    if not result.rowcount:
        raise HTTPException(404, "Adjustment not found")
    audit(db, user, "RECONCILIATION_CREDIT_UNDONE", f"{customer_id} {adjustment_id}")
    bump_version(db)
    db.commit()
    return {"sheetCredits": _sheet_credits(db, customer_id)}
