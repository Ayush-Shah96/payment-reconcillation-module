"""The Collected register (recon.collected) and the Collected view built from it.

What was collected is decided in ONE place, apps/analytics/outstanding_ledger (previous upload against the new one, plus
manual entries). This module only copies those bookings into the register, from the day this went live, and works out which
bank credit each one belongs to. Forecast reads the same bookings, so for any date from go-live the two totals are equal.
"""
from __future__ import annotations

import json
from datetime import date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import text

from apps.reconciliation.matching import match_collected, suggest
from apps.reconciliation.parser import INVOICE_REF
from apps.reconciliation.document_types import invoice_document_type_sql
from apps.reconciliation.store import ALLOCATION, COLLECTED, SETTING, TABLE, num, one_of, rows_of
from core.settings import settings as app_settings

LEDGER = 'public."OutstandingLedger"'
ENTRIES = 'public."CollectionsCollectedEntry"'
START_KEY = "collectedFrom"
SETTLED_DAYS = 90          # older rows that already have a bank credit keep it and are not matched again


def _ready(db) -> bool:
    return bool(one_of(db, """SELECT to_regclass('recon.collected') IS NOT NULL AND to_regclass('public."CollectionsCollectedEntry"') IS NOT NULL
        AND to_regclass('public."OutstandingLedger"') IS NOT NULL AS ok""")["ok"])


def start_date(db) -> date:
    """The first collection date the register holds: the latest upload at the moment of go-live (set once)."""
    row = one_of(db, f"SELECT value FROM {SETTING} WHERE key=:k", {"k": START_KEY})
    if row:
        return date.fromisoformat(row["value"])
    today = datetime.now(ZoneInfo(app_settings.business_timezone)).date()
    latest = one_of(db, f'SELECT MAX("asOn") AS d FROM {LEDGER} WHERE "asOn" <= :t', {"t": today})["d"]
    start = latest or today
    db.execute(text(f'INSERT INTO {SETTING} (key,value,"updatedAt") VALUES (:k,:v,now()) ON CONFLICT (key) DO NOTHING'),
               {"k": START_KEY, "v": start.isoformat()})
    return start


def sync_register(db) -> None:
    """Make the register hold exactly the bookings since go-live. Safe to run any number of times; the caller commits."""
    if not _ready(db):
        return
    start = start_date(db)
    db.execute(text(f'''DELETE FROM {COLLECTED} c WHERE NOT EXISTS
        (SELECT 1 FROM {ENTRIES} e WHERE e.id=c."entryId" AND e.kind IN ('UPLOAD','MANUAL'))'''))
    db.execute(text(f'''INSERT INTO {COLLECTED} ("entryId","collectedOn",source,"customerId","customerName","invoiceId","invoiceNumber",
            "invoiceKey","dueDate","dueAmount","collectedAmount",salesman)
        SELECT e.id, e."asOn", e.kind, e."customerId", e."customerName", i.id, e."invoiceNumber", e."invoiceKey", e."dueDate",
               COALESCE(l.outstanding, e.amount), e.amount, e.salesman
        FROM {ENTRIES} e
        LEFT JOIN LATERAL (SELECT id FROM public."Invoice" i WHERE i."customerId"=e."customerId"
                           AND lower(btrim(i."invoiceNumber"))=e."invoiceKey" AND {invoice_document_type_sql("i")}
                           ORDER BY i."updatedAt" DESC LIMIT 1) i ON TRUE
        LEFT JOIN LATERAL (SELECT outstanding FROM {LEDGER} WHERE "customerId"=e."customerId" AND "invoiceKey"=e."invoiceKey"
                           AND (CASE WHEN e.kind='UPLOAD' THEN "asOn" < e."asOn" ELSE "asOn" <= e."asOn" END)
                           ORDER BY "asOn" DESC LIMIT 1) l ON TRUE
        WHERE e.kind IN ('UPLOAD','MANUAL') AND e."asOn" >= :start
        ON CONFLICT ("entryId") DO NOTHING'''), {"start": start})


def _day(value):
    return value.date() if isinstance(value, datetime) else value


def _join(values) -> str:
    return ", ".join(dict.fromkeys(str(v) for v in values if v))


def collected_view(db, names: list[str] | None = None) -> dict:
    """Refresh the register and return it grouped by date, customer and bank credit, plus the credits not (yet) matched.

    ``names`` limits the result to a salesman's own rows (None = everything, for accounts).
    """
    empty = {"since": None, "rows": [], "credits": [], "heldBack": {"count": 0, "amount": 0}}
    if not _ready(db):
        return empty
    sync_register(db)
    since = start_date(db)
    register = rows_of(db, f'''SELECT "entryId" AS id, "collectedOn" AS d, source, "customerId" AS cid, "customerName" AS cname, "invoiceId" AS iid,
            "invoiceNumber" AS number, "dueDate" AS due, "dueAmount" AS due_amount, "collectedAmount" AS amount, salesman,
            "receiptIds", "matchBasis", utr, bank FROM {COLLECTED}''')
    receipts = rows_of(db, f'''SELECT id, "receiptDate" AS d, bank, utr, particulars, amount, "companyName" AS company, "customerKey" AS cid,
            "customerName" AS cname, salesman, status, "salespersonStatus" AS sp, "receiptType" AS rtype
        FROM {TABLE} WHERE excluded=false AND COALESCE("isSplitParent",false)=false''')
    allocations: dict = {}
    for a in rows_of(db, f'SELECT "receiptId" AS rid, "invoiceId" AS iid, "invoiceNumber" AS number, amount FROM {ALLOCATION} ORDER BY "invoiceNumber"'):
        allocations.setdefault(a["rid"], []).append(a)
    usable = [r for r in receipts if r["cid"] and r["status"] != "REJECTED" and r["sp"] != "REJECTED"]
    valid = {r["id"] for r in usable}
    newest = max((r["d"] for r in register), default=since)
    settled = {}                                      # row id -> stored link, for old rows whose credits are all still valid
    for row in register:
        ids = json.loads(row["receiptIds"] or "[]")
        if ids and (newest - row["d"]).days > SETTLED_DAYS and set(ids) <= valid:
            settled[row["id"]] = {"credits": ids, "basis": row["matchBasis"]}
    taken = {i for link in settled.values() for i in link["credits"]}
    links = match_collected(
        [{"id": r["id"], "cid": str(r["cid"]), "date": r["d"], "amount": num(r["amount"]),
          "refs": INVOICE_REF.findall(str(r["particulars"] or "").upper()), "allocated": {a["iid"] for a in allocations.get(r["id"], [])}}
         for r in usable if r["id"] not in taken],
        [{"id": r["id"], "cid": str(r["cid"]), "date": r["d"], "amount": num(r["amount"]), "invoiceId": r["iid"], "number": r["number"]}
         for r in register if r["id"] not in settled])
    links.update(settled)

    by_id = {r["id"]: r for r in receipts}
    updates = []
    for row in register:                              # keep the stored bank link equal to what is shown
        link = links.get(row["id"])
        credits = [by_id[i] for i in link["credits"]] if link else []
        stored = {"receiptIds": json.dumps([c["id"] for c in credits]) if credits else None, "matchBasis": link["basis"] if link else None,
                  "utr": _join(c["utr"] for c in credits) or None, "bank": _join(c["bank"] for c in credits) or None}
        if any(row[k] != v for k, v in stored.items()):
            row.update(stored)
            updates.append({"id": row["id"], "rdate": max((c["d"] for c in credits), default=None), **stored})
    if updates:
        db.execute(text(f'''UPDATE {COLLECTED} SET "receiptIds"=:receiptIds, "matchBasis"=:matchBasis, utr=:utr, bank=:bank,
            "receiptDate"=:rdate, "updatedAt"=now() WHERE "entryId"=:id'''), updates)

    wanted = None if names is None else {n.lower() for n in names}
    mine = (lambda salesman: True) if wanted is None else (lambda salesman: str(salesman or "").lower() in wanted)
    groups: dict = {}
    for row in sorted(register, key=lambda r: (r["d"], str(r["number"]))):
        if mine(row["salesman"]):
            groups.setdefault((row["d"], str(row["cid"]), row["receiptIds"] or ""), []).append(row)
    rows = []
    for (day, cid, receipt_ids), items in groups.items():
        credits = [by_id[i] for i in json.loads(receipt_ids or "[]") if i in by_id]
        dues = [r["due"] for r in items if r["due"]]
        rows.append({
            "key": f"{day.isoformat()}|{cid}|{receipt_ids}", "date": day.isoformat(), "customerId": cid, "customerName": items[0]["cname"],
            "utr": _join(c["utr"] for c in credits) or None, "bank": _join(c["bank"] for c in credits) or None,
            "salesman": _join(r["salesman"] for r in items) or None, "matched": bool(credits),
            "due": round(sum(num(r["due_amount"]) for r in items), 2), "collected": round(sum(num(r["amount"]) for r in items), 2),
            "dueDate": min(dues).isoformat() if dues else None,
            "credits": [{"date": c["d"].isoformat(), "bank": c["bank"], "utr": c["utr"], "amount": num(c["amount"]),
                         "particulars": c["particulars"]} for c in credits],
            "invoices": [{"invoiceNumber": r["number"], "dueDate": r["due"].isoformat() if r["due"] else None, "due": num(r["due_amount"]),
                          "amount": num(r["amount"]), "source": r["source"], "basis": r["matchBasis"]} for r in items]})
    rows.sort(key=lambda x: (x["date"], x["collected"]), reverse=True)

    matched = {i for link in links.values() for i in link["credits"]}
    waiting = [r for r in receipts if r["id"] not in matched and mine(r["salesman"])]
    open_invoices = _open_invoices(db, sorted({str(r["cid"]) for r in waiting if r["cid"]}))
    credits = []
    for r in sorted(waiting, key=lambda r: (r["d"], r["id"])):
        cid = str(r["cid"]) if r["cid"] else None
        items = [{"invoiceNumber": a["number"], "amount": num(a["amount"]), "source": "SALES"} for a in allocations.get(r["id"], [])]
        pool = open_invoices.get(cid, [])
        if not items and r["id"] in {u["id"] for u in usable}:
            usable_pool = [i for i in pool if i["outstanding"] > 0 and (not i["invoiceDate"] or i["invoiceDate"] <= r["d"].isoformat())]
            picked, basis = suggest(usable_pool, num(r["amount"]), INVOICE_REF.findall(str(r["particulars"] or "").upper()))
            by_number = {i["invoiceNumber"]: i for i in usable_pool}
            for number, amount in picked.items():
                items.append({"invoiceNumber": number, "amount": amount, "source": "SUGGESTED", "basis": basis})
                by_number[number]["outstanding"] = round(by_number[number]["outstanding"] - amount, 2)
        details = {i["invoiceNumber"]: i for i in pool}
        for item in items:
            found = details.get(item["invoiceNumber"])
            item["dueDate"] = found["dueDate"] if found else None
            item["due"] = found["total"] if found else None
        credits.append({"id": r["id"], "date": r["d"].isoformat(), "bank": r["bank"], "utr": r["utr"], "particulars": r["particulars"],
                        "amount": num(r["amount"]), "customerId": cid, "customerName": r["cname"], "companyName": r["company"],
                        "salesman": r["salesman"], "status": r["status"], "salespersonStatus": r["sp"], "type": r["rtype"], "invoices": items,
                        "customerOutstanding": round(sum(i["total"] for i in pool), 2) if cid else None})
    credits.sort(key=lambda x: (x["date"], x["amount"]), reverse=True)

    held = [r for r in rows_of(db, f"SELECT amount, salesman FROM {ENTRIES} WHERE kind='QUARANTINED' AND \"asOn\" >= :s", {"s": since})
            if mine(r["salesman"])]
    return {"since": since.isoformat(), "rows": rows, "credits": credits,
            "heldBack": {"count": len(held), "amount": round(sum(num(r["amount"]) for r in held), 2)}}


def _open_invoices(db, cids: list[str]) -> dict[str, list[dict]]:
    out: dict = {}
    for r in rows_of(db, f'''SELECT i.id, i."customerId" AS cid, i."invoiceNumber" AS number, i."dueDate" AS due, i."invoiceDate" AS inv_date,
            i."outstandingAmount" AS total,
            i."outstandingAmount" - COALESCE((SELECT SUM(a.amount) FROM {ALLOCATION} a JOIN {TABLE} r ON r.id = a."receiptId"
                WHERE a."invoiceId" = i.id AND r.status <> 'REJECTED' AND r.excluded = false AND a."mappedAt" >= i."updatedAt"), 0) AS outstanding
            FROM public."Invoice" i WHERE i."isPaid" = false AND i."customerId" = ANY(:cids)
              AND {invoice_document_type_sql("i")}''', {"cids": cids}):
        out.setdefault(str(r["cid"]), []).append({"id": r["id"], "invoiceNumber": r["number"], "total": num(r["total"]),
            "outstanding": num(r["outstanding"]), "dueDate": _day(r["due"]).isoformat() if r["due"] else None,
            "invoiceDate": _day(r["inv_date"]).isoformat() if r["inv_date"] else None})
    return out
