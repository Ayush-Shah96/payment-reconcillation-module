"""Read-only helpers built from receipts and invoices: customer name choices and the voucher."""
from __future__ import annotations

import difflib

import json

from sqlalchemy.orm import Session

from apps.reconciliation.namematch import loose_key, clean_sender, spelled
from apps.reconciliation.parser import _similarity
from apps.reconciliation.store import num, one_of, rows_of


_TRADE_WORDS = {"CHEMICAL", "ENTERPRISE", "INDUSTRY", "TRADING", "TRADER", "AGENCY", "CORPORATION", "PHARMACEUTICAL", "PHARMA",
                "ORGANIC", "INTERMEDIATE", "SOLVENT", "PRODUCT", "POLYMER", "PAINT", "COLOUR", "DYE", "DYES", "CHEM", "INTERNATIONAL",
                "SALES", "SERVICES", "SCIENCES", "LABS", "LABORATORIES", "IMPEX", "EXPORTS", "OVERSEAS"}


def _distinct(name: str) -> str:
    """The part of a name that is its own: trade words removed (kept when there is nothing else)."""
    words = spelled(name)
    return "".join(w for w in words if w not in _TRADE_WORDS) or "".join(words)


def suggest_customers(name: str, customers: list[dict], limit: int = 8) -> list[dict]:
    """Closest customer names to a bank's spelling, for the administrator to choose from. Judged on the words that tell
    companies apart: sharing "Chemicals" or "Enterprises" does not make two names close."""
    name = clean_sender(name)
    key, own = loose_key(name), _distinct(name)
    scored = []
    for c in customers:
        other, theirs = loose_key(c["name"]), _distinct(c["name"])
        score = difflib.SequenceMatcher(None, own, theirs).ratio() if own and theirs else 0.0
        if len(own) >= 5 and len(theirs) >= 5 and (theirs.startswith(own) or own.startswith(theirs)):
            score = max(score, 0.85)
        if key and other and len(key) >= 8 and (other.startswith(key) or key.startswith(other)):
            score = max(score, 0.9)
        if score >= 0.72:
            scored.append((-score, not c.get("_open"), c["name"], c["id"]))
    return [{"id": i, "name": n} for _s, _o, n, i in sorted(scored)[:limit]]


def _day(value):
    return value.date() if hasattr(value, "date") else value


def _list(value) -> list[str]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            value = []
    return [str(v).strip() for v in value or [] if str(v or "").strip()]


def voucher(db: Session, receipt: dict, allocations: list[dict], outstanding_after) -> dict:
    customer = one_of(db, '''SELECT name, email1, email2, email3, emails, "toMails" AS to_mails, "ccMails" AS cc_mails
            FROM public."Customer" WHERE id=:id''', {"id": receipt["ck"]}) or {}
    to = _list(customer.get("to_mails")) or _list(customer.get("emails")) or _list([customer.get(k) for k in ("email1", "email2", "email3")])
    staff = one_of(db, 'SELECT email FROM public."Staff" WHERE lower(name)=lower(:n) AND email IS NOT NULL LIMIT 1', {"n": receipt["salesman"] or ""})
    cc = _list(customer.get("cc_mails")) + ([staff["email"]] if staff and staff["email"] else [])
    invoices = {r["id"]: r for r in rows_of(db, '''SELECT id, "invoiceDate" AS inv_date, "dueDate" AS due, "invoiceAmount" AS amount,
            "outstandingAmount" AS outstanding FROM public."Invoice" WHERE id = ANY(:ids)''', {"ids": [a["iid"] for a in allocations]})}
    lines = []
    for a in allocations:
        inv = invoices.get(a["iid"], {})
        lines.append({"invoiceNumber": a["number"], "amount": num(a["amount"]), "note": a.get("note"),
                      "invoiceDate": _day(inv["inv_date"]).isoformat() if inv.get("inv_date") else None,
                      "dueDate": _day(inv["due"]).isoformat() if inv.get("due") else None,
                      "invoiceAmount": num(inv.get("amount")), "balance": max(0.0, float(outstanding_after(a["iid"])))})
    return {"id": receipt["id"], "voucherNo": f"RV-{receipt['d']:%Y%m%d}-{str(receipt['id'])[-6:].upper()}", "receiptDate": receipt["d"].isoformat(),
            "amount": num(receipt["amount"]), "bank": receipt["bank"], "utr": receipt["utr"], "customerId": receipt["ck"],
            "customerName": receipt["cname"], "salesman": receipt["salesman"], "onAccount": receipt.get("on_account"),
            "onAccountNote": receipt.get("on_account_note"), "approved": receipt.get("sp") == "ACCEPTED", "to": to, "cc": list(dict.fromkeys(cc)), "lines": lines}
