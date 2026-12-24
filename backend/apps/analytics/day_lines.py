"""Invoice-level columns of the Forecast day pop-up: expected payment date and UTR / cheque number (READ ONLY)."""
from __future__ import annotations

import json
from datetime import date, timedelta

from apps.legacy_api.common import _num, _one, _rows
from apps.reconciliation.store import ALLOCATION, CHEQUE, COLLECTED, LEDGER as BOOK, RECEIPT

LEDGER = 'public."OutstandingLedger"'
MARKED_PAID_NOTE = "Marked as paid manually"          # written by the "Mark Paid" button; not a payment reference


def _key(number) -> str:
    return str(number or "").strip().casefold()


def _exists(db, name: str) -> bool:
    return bool(_one(db, "SELECT to_regclass(:n) IS NOT NULL AS ok", {"n": name})["ok"])


def expected_fields(due: date | None, delay) -> dict:
    """Expected payment date = due date + the customer's average delay in days."""
    days = None if delay is None else int(round(float(delay)))
    return {"dueDate": due.isoformat() if due else None, "delayDays": days,
            "predictedDate": (due + timedelta(days=days)).isoformat() if due and days is not None else None}


def _delays(db, customer_ids: list[str], day: date) -> dict:
    """(customer id, invoice key) -> delay stored with the invoice, preferring the last upload before ``day``."""
    if not customer_ids or not _exists(db, LEDGER):
        return {}
    return {(r["cid"], r["ikey"]): r["delay"] for r in _rows(db, f'''SELECT DISTINCT ON ("customerId","invoiceKey")
            "customerId" AS cid, "invoiceKey" AS ikey, "avgDays" AS delay FROM {LEDGER}
            WHERE "customerId" = ANY(:ids) AND "avgDays" IS NOT NULL
            ORDER BY "customerId","invoiceKey", ("asOn" < :d) DESC, "asOn" DESC''', {"ids": customer_ids, "d": day})}


def _cheques(db, receipt_ids: list[str]) -> dict[str, list[str]]:
    """Cheque numbers paired with each receipt, from the cheque register and the accounts receipt book."""
    out: dict[str, list[str]] = {}
    if not receipt_ids:
        return out
    for table in (CHEQUE, BOOK):
        if not _exists(db, table):
            continue
        for r in _rows(db, f'''SELECT "receiptId" AS rid, "chequeNo" AS no FROM {table}
                WHERE "receiptId" = ANY(:ids) AND COALESCE("chequeNo",'')<>'' ORDER BY "chequeNo"''', {"ids": receipt_ids}):
            numbers = out.setdefault(r["rid"], [])
            if r["no"] not in numbers:
                numbers.append(r["no"])
    return out


def _reference(utr, cheque_numbers) -> str | None:
    parts = [str(utr).strip()] if str(utr or "").strip() else []
    parts += [f"Chq {n}" for n in cheque_numbers if n not in parts]
    return " · ".join(parts) or None


def bank_collected_lines(db, receipts: list[dict], day: date) -> list[dict]:
    """``receipts``: {id, cid, cname, amount, utr, bank, particulars}. One row per invoice a credit paid; a credit's rows
    always add up to the credit itself, so the pop-up total stays equal to the calendar."""
    ids = [r["id"] for r in receipts]
    if not ids:
        return []
    allocations: dict[str, list[dict]] = {}
    if _exists(db, ALLOCATION):
        for a in _rows(db, f'''SELECT a."receiptId" AS rid, a."invoiceNumber" AS number, a.amount, i."dueDate"::date AS due, i."customerId" AS cid
                FROM {ALLOCATION} a LEFT JOIN public."Invoice" i ON i.id=a."invoiceId"
                WHERE a."receiptId" = ANY(:ids) ORDER BY i."dueDate", a."invoiceNumber"''', {"ids": ids}):
            allocations.setdefault(a["rid"], []).append({**a, "shared": False})
    # Credits nobody allocated by hand: the invoices the outstanding upload showed as collected against them.
    booked: dict[str, list[dict]] = {}
    if _exists(db, COLLECTED):
        wanted = set(ids)
        for c in _rows(db, f'''SELECT "invoiceNumber" AS number, "collectedAmount" AS amount, "dueDate" AS due, "customerId" AS cid, "receiptIds" AS rids
                FROM {COLLECTED} WHERE "receiptIds" IS NOT NULL ORDER BY "dueDate", "invoiceNumber"'''):
            try:
                of = json.loads(c["rids"] or "[]")
            except ValueError:
                continue
            for rid in wanted.intersection(of):
                booked.setdefault(rid, []).append({**c, "shared": len(of) > 1})
    # An invoice may be billed under another name than the payer's (group companies): its own customer holds the delay.
    owners = {str(i["cid"]) for group in (allocations, booked) for items in group.values() for i in items if i["cid"]}
    delays = _delays(db, sorted(owners), day)
    cheques = _cheques(db, ids)

    out = []
    for r in receipts:
        items = allocations.get(r["id"]) or booked.get(r["id"]) or []
        cid, amount = str(r["cid"] or ""), _num(r["amount"])
        base = {"customerName": r["cname"], "utr": r["utr"], "bank": r["bank"], "narration": r["particulars"],
                "reference": _reference(r["utr"], cheques.get(r["id"], [])), "basis": "Customer credit in bank statement"}

        def line(number, due, value, owner=None):
            return {**base, "invoiceNumber": number, "outstanding": round(value, 2),
                    **expected_fields(due, delays.get((str(owner or cid), _key(number))))}

        if any(i["shared"] for i in items):          # one booking covered by several credits: it cannot be split between them
            first = min(items, key=lambda i: i["due"] or date.max)
            row = line(first["number"], first["due"], amount, first["cid"])
            row["invoiceNumber"] = ", ".join(dict.fromkeys(str(i["number"]) for i in items))
            out.append(row)
            continue
        left = amount
        for item in items:
            value = min(left, _num(item["amount"]))
            if value > 0:
                out.append(line(item["number"], item["due"], value, item["cid"]))
                left = round(left - value, 2)
        if left > 0.5 or not items:
            out.append(line(None, None, left))
    return out


def os_collected_lines(db, entries: list[dict], day: date) -> list[dict]:
    """``entries``: CollectionsCollectedEntry rows {id, kind, cid, cname, num, due, amount, pid}."""
    if not entries:
        return []
    booked: dict[str, dict] = {}
    if _exists(db, COLLECTED):
        booked = {r["id"]: r for r in _rows(db, f'''SELECT "entryId" AS id, utr, bank, "receiptIds" AS rids
                FROM {COLLECTED} WHERE "entryId" = ANY(:ids)''', {"ids": [e["id"] for e in entries]})}
    links = {}
    for entry_id, row in booked.items():
        try:
            links[entry_id] = json.loads(row["rids"] or "[]")
        except ValueError:
            links[entry_id] = []
    cheques = _cheques(db, sorted({rid for ids in links.values() for rid in ids}))
    payment_ids = [e["pid"] for e in entries if e["kind"] == "MANUAL" and e["pid"]]
    notes = {r["id"]: r["note"] for r in _rows(db, 'SELECT id, note FROM public."Payment" WHERE id = ANY(:ids)', {"ids": payment_ids})} if payment_ids else {}
    delays = _delays(db, sorted({str(e["cid"]) for e in entries if e["cid"]}), day)

    out = []
    for e in entries:
        row = booked.get(e["id"]) or {}
        numbers = [n for rid in links.get(e["id"], []) for n in cheques.get(rid, [])]
        reference = _reference(row.get("utr"), list(dict.fromkeys(numbers)))
        note = str(notes.get(e["pid"]) or "").strip()
        if not reference and note and note != MARKED_PAID_NOTE:
            reference = note
        out.append({"customerName": e["cname"], "invoiceNumber": e["num"], "outstanding": round(_num(e["amount"]), 2),
                    "reference": reference, "utr": row.get("utr"), "bank": row.get("bank"),
                    "basis": "Manual payment entry" if e["kind"] == "MANUAL" else "Reduction between outstanding uploads",
                    **expected_fields(e["due"], delays.get((str(e["cid"] or ""), _key(e["num"]))))})
    return out
