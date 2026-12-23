"""Reconciliation > Daily Analysis (accounts): one bank-statement day at a time - what each bank took in and paid out, how much
each customer paid, and which invoices those payments knocked off.  READ ONLY: nothing here writes.

Customer money comes from the statement credits (recon.receipt) without internal transfers and other excluded lines; bank totals
and debits come from the statement lines.  Invoices of a payment are, in this order: those marked by the salesman, those on a
discounting voucher, or those the outstanding upload showed as collected against that credit.
"""
from __future__ import annotations

import json
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from apps.legacy_api.common import _require_user, _rows, get_db
from apps.reconciliation import balances
from apps.reconciliation.routes import _require_accounts
from apps.reconciliation.store import ALLOCATION, COLLECTED, LINE, TABLE, table_exists

router = APIRouter(tags=["Reconciliation"])
COUNTED = 'r.excluded=false AND COALESCE(r."isSplitParent",false)=false'


def _n(v) -> float:
    return round(float(v or 0), 2)


def _iso(v):
    return v.isoformat()[:10] if v else None


@router.get("/reconciliation/day-analysis")
def day_analysis(day: str | None = Query(None, alias="date"), db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_accounts(user)
    empty = {"date": None, "dates": [], "banks": [], "customers": [], "debits": [], "excluded": [], "totals": {}}
    if not table_exists(db):
        return empty
    dates = [r["d"] for r in _rows(db, f'''SELECT d FROM (SELECT "lineDate" AS d FROM {LINE} UNION SELECT r."receiptDate" FROM {TABLE} r WHERE {COUNTED}) x
                                          ORDER BY d DESC''')]
    if not dates:
        return empty
    try:
        picked = date.fromisoformat(day) if day else dates[0]
    except ValueError:
        raise HTTPException(400, "date must be YYYY-MM-DD")

    receipts = _rows(db, f'''SELECT r.id, r.bank, r.particulars, r.utr, r.amount, r."customerKey" AS cid, r."customerName" AS customer,
            r."companyName" AS company, r.salesman, r.status, r."salespersonStatus" AS sp, r."paymentKind" AS kind
        FROM {TABLE} r WHERE r."receiptDate"=:d AND {COUNTED} ORDER BY r.amount DESC, r.id''', {"d": picked})
    ids = [r["id"] for r in receipts]
    found: dict[str, list[dict]] = {}
    if ids:
        fields = 'i."dueDate"::date AS due, i."invoiceAmount" AS invoice_amount'
        for a in _rows(db, f'''SELECT a."receiptId" AS rid, a."invoiceNumber" AS number, a.amount, {fields}
                FROM {ALLOCATION} a LEFT JOIN public."Invoice" i ON i.id=a."invoiceId" WHERE a."receiptId" = ANY(:ids) ORDER BY a."invoiceNumber"''', {"ids": ids}):
            found.setdefault(a["rid"], []).append({**a, "source": "Salesman"})
        marked = set(found)
        for a in _rows(db, f'''SELECT v."receiptId" AS rid, v."invoiceNumber" AS number, v."netAmount" AS amount, v."dueDate" AS due, v."invoiceAmount" AS invoice_amount
                FROM recon.discount_voucher_line v WHERE v."receiptId" = ANY(:ids) ORDER BY v."invoiceNumber"''', {"ids": ids}):
            if a["rid"] not in marked:
                found.setdefault(a["rid"], []).append({**a, "source": "Discount voucher"})
        marked, wanted = set(found), set(ids)
        for c in _rows(db, f'''SELECT "invoiceNumber" AS number, "collectedAmount" AS amount, "dueDate" AS due, "receiptIds" FROM {COLLECTED}
                WHERE "receiptIds" IS NOT NULL ORDER BY "invoiceNumber"'''):
            try:
                of = json.loads(c["receiptIds"] or "[]")
            except ValueError:
                continue
            # An amount covered by several credits cannot be split between them, so it is listed without one.
            for rid in wanted.intersection(of) - marked:
                found.setdefault(rid, []).append({"number": c["number"], "amount": c["amount"] if len(of) == 1 else None,
                                                  "due": c["due"], "invoice_amount": None, "source": "Outstanding upload"})

    customers: dict[str, dict] = {}
    for r in receipts:
        amount = _n(r["amount"])
        invoices = [{"number": i["number"], "amount": None if i["amount"] is None else _n(i["amount"]), "dueDate": _iso(i["due"]),
                     "invoiceAmount": None if i["invoice_amount"] is None else _n(i["invoice_amount"]),
                     "daysLate": (picked - date.fromisoformat(_iso(i["due"]))).days if i["due"] else None, "source": i["source"]}
                    for i in found.get(r["id"], [])]
        applied = round(min(amount, sum(i["amount"] or 0 for i in invoices)), 2)
        state = ("Updated" if r["status"] == "APPROVED" else "Rejected" if "REJECTED" in (r["status"], r["sp"])
                 else "Marked by salesman" if r["sp"] == "ACCEPTED" else "Invoices found" if invoices else "Pending")
        name = r["customer"] or r["company"] or "Not identified"
        key = str(r["cid"]) if r["cid"] else f"?{name.strip().lower()}"
        c = customers.setdefault(key, {"key": key, "customer": name, "identified": bool(r["cid"]), "salesman": r["salesman"], "amount": 0.0,
                                       "applied": 0.0, "banks": [], "receipts": []})
        c["amount"] = round(c["amount"] + amount, 2)
        c["applied"] = round(c["applied"] + applied, 2)
        c["salesman"] = c["salesman"] or r["salesman"]
        if r["bank"] and r["bank"] not in c["banks"]:
            c["banks"].append(r["bank"])
        c["receipts"].append({"id": r["id"], "bank": r["bank"], "utr": r["utr"], "particulars": r["particulars"], "amount": amount,
                              "applied": applied, "status": state, "discounting": str(r["kind"] or "").upper() == "DISCOUNTING", "invoices": invoices})
    rows = sorted(customers.values(), key=lambda c: -c["amount"])
    for c in rows:
        c["unapplied"] = round(c["amount"] - c["applied"], 2)
        numbers = [i["number"] for x in c["receipts"] for i in x["invoices"]]
        c["invoiceNumbers"] = sorted(set(numbers))
        c["credits"] = len(c["receipts"])

    # Banks: the day's statement lines; each bank's closing is the last balance of that day.
    lines = _rows(db, f'''SELECT id, bank, "lineDate" AS d, seq, withdrawal, deposit, balance, particulars, utr FROM {LINE}''')
    position, _closing = balances.order_by_date(lines)
    banks: dict[str, dict] = {}
    debits = []
    for x in sorted((x for x in lines if x["d"] == picked), key=lambda x: position[x["id"]]):          # newest first
        b = banks.setdefault(x["bank"], {"bank": x["bank"], "credits": 0, "credit": 0.0, "debits": 0, "debit": 0.0, "closing": None})
        if x["deposit"]:
            b["credits"] += 1
            b["credit"] = round(b["credit"] + _n(x["deposit"]), 2)
        if x["withdrawal"]:
            b["debits"] += 1
            b["debit"] = round(b["debit"] + _n(x["withdrawal"]), 2)
            debits.append({"id": x["id"], "bank": x["bank"], "utr": x["utr"], "particulars": x["particulars"], "amount": _n(x["withdrawal"])})
        if b["closing"] is None and x["balance"] is not None:
            b["closing"] = _n(x["balance"])
    for c in rows:          # a day without statement lines (older uploads) still shows its banks
        for x in c["receipts"]:
            name = x["bank"] or "Bank not given"
            if name not in banks:
                banks[name] = {"bank": name, "credits": None, "credit": None, "debits": None, "debit": None, "closing": None}
            banks[name]["customerAmount"] = round(banks[name].get("customerAmount", 0) + x["amount"], 2)

    excluded = [{"id": r["id"], "bank": r["bank"], "particulars": r["particulars"], "amount": _n(r["amount"]), "reason": r["reason"] or "Excluded"}
                for r in _rows(db, f'''SELECT id, bank, particulars, amount, "excludeReason" AS reason FROM {TABLE} r
                    WHERE r."receiptDate"=:d AND r.excluded=true AND COALESCE(r."isSplitParent",false)=false ORDER BY amount DESC''', {"d": picked})]
    total = lambda items, key: round(sum(i[key] or 0 for i in items), 2)
    return {"date": picked.isoformat(), "dates": [d.isoformat() for d in dates], "customers": rows, "debits": sorted(debits, key=lambda d: -d["amount"]),
            "excluded": excluded, "banks": sorted(banks.values(), key=lambda b: b["bank"]),
            "totals": {"received": total(rows, "amount"), "applied": total(rows, "applied"), "unapplied": total(rows, "unapplied"),
                       "credits": total(rows, "credits"), "customers": sum(1 for c in rows if c["identified"]),
                       "unidentified": total([c for c in rows if not c["identified"]], "amount"),
                       "invoices": len({(c["key"], n) for c in rows for n in c["invoiceNumbers"]}),
                       "statementCredit": total(banks.values(), "credit"), "debit": total(banks.values(), "debit")}}
