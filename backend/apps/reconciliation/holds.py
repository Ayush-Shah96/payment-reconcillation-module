"""Payments on hold: when money already received stops being held.

A hold is created for every customer credit when the bank statement is uploaded. It is released only by evidence that the
books have used the money, and every release is written to ``recon.hold_release`` against the reduction that proves it:

* AUTO      an outstanding upload reduced an invoice that a receipt is mapped to; that receipt's hold is released.
* CONFIRMED Accounts confirmed that a reduction nobody had mapped (ON ACC money, another invoice knocked off) used this money.
* DISMISSED Accounts said a reduction was not from any payment (credit note, return, correction).
* TDS       the small remainder of an invoice reduction after its receipt, which is the tax deducted by the customer.
* MANUAL    an administrator released a hold by hand, with a reason.
* LEGACY    released before this ledger existed.

Because releases are tied to (upload date, customer, invoice), uploading the same outstanding file again releases nothing twice.
A hold's activeAmount is always its amount less its releases (0 while the receipt is excluded).
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy import text

from apps.reconciliation.store import ALLOCATION, TABLE, new_id, one_of, rows_of

ZERO = Decimal("0")
CENT = Decimal("0.004")
TDS_RATE = Decimal("0.001")
ENTRIES = 'public."CollectionsCollectedEntry"'


def _d(value) -> Decimal:
    return Decimal(str(value or 0))


def _invoice_key(number) -> str:
    from apps.reports.outstanding_ledger import invoice_key
    return invoice_key(number)


def ready(db) -> bool:
    return bool(one_of(db, f"""SELECT to_regclass('recon.hold_release') IS NOT NULL
        AND to_regclass('{ENTRIES}') IS NOT NULL AS ok""")["ok"])


def _since(db) -> date:
    row = one_of(db, "SELECT value FROM recon.setting WHERE key='holdReleaseFrom'")
    return date.fromisoformat(row["value"]) if row else date(2000, 1, 1)


def refresh(db, hold_id) -> None:
    db.execute(text(f'''UPDATE recon.payment_hold h SET
            "activeAmount" = CASE WHEN r.excluded THEN 0 ELSE GREATEST(h.amount - COALESCE((SELECT SUM(x.amount) FROM recon.hold_release x WHERE x."holdId"=h.id), 0), 0) END,
            "releasedAt" = CASE WHEN r.excluded OR h.amount - COALESCE((SELECT SUM(x.amount) FROM recon.hold_release x WHERE x."holdId"=h.id), 0) <= 0.004
                                THEN COALESCE(h."releasedAt", now()) ELSE NULL END
        FROM {TABLE} r WHERE r.id=h."receiptId" AND h.id=:id'''), {"id": hold_id})


def _write(db, kind, amount, customer, ikey, upload_date, hold=None, invoice_id=None, by=None, note=None) -> None:
    db.execute(text('''INSERT INTO recon.hold_release (id,"holdId","receiptId","customerKey","invoiceKey","invoiceId",amount,"uploadDate",kind,"byName",note,"createdAt")
            VALUES (:id,:h,:r,:c,:k,:i,:a,:d,:kind,:by,:note,now())'''),
               {"id": new_id(), "h": hold["id"] if hold else None, "r": hold["rid"] if hold else None, "c": str(customer), "k": ikey,
                "i": invoice_id, "a": amount, "d": upload_date, "kind": kind, "by": by, "note": note})
    if hold:
        refresh(db, hold["id"])


def reductions(db, customer_id=None, day: date | None = None) -> list[dict]:
    """Invoice reductions from the outstanding uploads with the part no release or dismissal has explained yet."""
    where, params = ['e.kind=\'UPLOAD\'', 'e."uploadDate" > :since'], {"since": _since(db)}
    if customer_id:
        where.append('e."customerId" = :c')
        params["c"] = str(customer_id)
    if day:
        where.append('e."uploadDate" = :d')
        params["d"] = day
    rows = rows_of(db, f'''SELECT e."uploadDate" AS d, e."customerId" AS cid, MAX(e."customerName") AS cname, e."invoiceKey" AS ikey,
            MAX(e."invoiceNumber") AS number, SUM(e.amount) AS amount,
            COALESCE((SELECT SUM(x.amount) FROM recon.hold_release x WHERE x."uploadDate"=e."uploadDate"
                AND x."customerKey"=e."customerId" AND x."invoiceKey"=e."invoiceKey"), 0) AS explained
        FROM {ENTRIES} e WHERE {' AND '.join(where)}
        GROUP BY e."uploadDate", e."customerId", e."invoiceKey" ORDER BY e."uploadDate", e."customerId", e."invoiceKey"''', params)
    out = []
    for r in rows:
        left = _d(r["amount"]) - _d(r["explained"])
        if left > CENT:
            out.append({**r, "left": left})
    return out


def _active_holds(db, customer_id=None) -> list[dict]:
    extra = ' AND h."customerKey"=:c' if customer_id else ''
    return rows_of(db, f'''SELECT h.id, h."receiptId" AS rid, h."customerKey" AS cid, h."activeAmount" AS active,
            r."receiptDate" AS rdate, r."customerName" AS cname, r.salesman, r.bank, r.utr, r.amount AS receipt_amount, r."onAccount" AS on_account,
            r."allocatedInvoiceNumber" AS invoices
        FROM recon.payment_hold h JOIN {TABLE} r ON r.id=h."receiptId"
        WHERE h."activeAmount" > 0 AND r.excluded=false AND h."customerKey" IS NOT NULL{extra}
        ORDER BY r."receiptDate", h."createdAt", h.id''', {"c": str(customer_id)} if customer_id else {})


def release_for_upload(db, day: date) -> float:
    """Release what the outstanding upload of ``day`` proves. Safe to run again for the same day."""
    if not ready(db):
        return 0.0
    # Start this day afresh: a corrected file must not leave releases it no longer proves.
    stale = rows_of(db, '''DELETE FROM recon.hold_release WHERE "uploadDate"=:d AND kind IN ('AUTO','TDS') RETURNING "holdId" AS h''', {"d": day})
    for hold_id in {r["h"] for r in stale if r["h"]}:
        refresh(db, hold_id)
    gone = rows_of(db, f'''DELETE FROM recon.hold_release x WHERE x."uploadDate"=:d AND x.kind IN ('CONFIRMED','DISMISSED')
            AND NOT EXISTS (SELECT 1 FROM {ENTRIES} e WHERE e.kind='UPLOAD' AND e."uploadDate"=x."uploadDate"
                AND e."customerId"=x."customerKey" AND e."invoiceKey"=x."invoiceKey") RETURNING x."holdId" AS h''', {"d": day})
    for hold_id in {r["h"] for r in gone if r["h"]}:
        refresh(db, hold_id)

    released = ZERO
    for red in reductions(db, day=day):
        left = red["left"]
        taken = ZERO
        allocations = rows_of(db, f'''SELECT h.id AS hold, h."receiptId" AS rid, a."invoiceId" AS iid, a."invoiceNumber" AS number, a.amount,
                COALESCE((SELECT SUM(x.amount) FROM recon.hold_release x WHERE x."receiptId"=a."receiptId" AND x."invoiceId"=a."invoiceId"), 0) AS used
            FROM {ALLOCATION} a JOIN {TABLE} r ON r.id=a."receiptId"
            JOIN recon.payment_hold h ON h."receiptId"=r.id AND h."customerKey"=r."customerKey"
            WHERE r."customerKey"=:c AND r.excluded=false AND r.status <> 'REJECTED' AND r."receiptDate" <= :d
            ORDER BY r."receiptDate", h."createdAt", h.id''', {"c": str(red["cid"]), "d": day})
        for a in allocations:
            if left <= CENT:
                break
            if _invoice_key(a["number"]) != red["ikey"]:
                continue
            active = _d(one_of(db, 'SELECT "activeAmount" AS a FROM recon.payment_hold WHERE id=:id FOR UPDATE', {"id": a["hold"]})["a"])
            take = min(left, _d(a["amount"]) - _d(a["used"]), active)
            if take <= CENT:
                continue
            _write(db, "AUTO", take, red["cid"], red["ikey"], day, hold={"id": a["hold"], "rid": a["rid"]}, invoice_id=a["iid"])
            left -= take
            taken += take
        # What is left of a fully explained invoice, within 0.1%, is TDS; it must not look like money from somewhere else.
        if taken > ZERO and CENT < left <= (taken + left) * TDS_RATE + Decimal("1"):
            _write(db, "TDS", left, red["cid"], red["ikey"], day)
        released += taken
    return float(released)


def suggestions(db) -> dict:
    """What Accounts should look at: reductions that may have used held money, and reductions with no money behind them."""
    if not ready(db):
        return {"release": [], "noCredit": []}
    pool: dict[str, list[dict]] = {}
    for red in reductions(db):
        pool.setdefault(str(red["cid"]), []).append(dict(red))
    release = []
    for hold in _active_holds(db):
        need, used = _d(hold["active"]), []
        for red in pool.get(str(hold["cid"]), []):
            if need <= CENT:
                break
            if red["d"] < hold["rdate"] or red["left"] <= CENT:
                continue
            take = min(need, red["left"])
            red["left"] -= take
            need -= take
            used.append({"invoiceNumber": red["number"], "uploadDate": red["d"].isoformat(), "amount": float(take)})
        if used:
            release.append({"holdId": hold["id"], "receiptId": hold["rid"], "customerName": hold["cname"], "salesman": hold["salesman"],
                            "receiptDate": hold["rdate"].isoformat(), "bank": hold["bank"], "utr": hold["utr"], "onAccount": hold["on_account"],
                            "mappedInvoices": hold["invoices"], "held": float(_d(hold["active"])),
                            "suggested": round(sum(u["amount"] for u in used), 2), "reductions": used})
    held = {str(h["cid"]) for h in _active_holds(db)}
    no_credit = [{"customerName": r["cname"], "invoiceNumber": r["number"], "uploadDate": r["d"].isoformat(), "amount": float(r["left"])}
                 for cid, items in pool.items() if cid not in held for r in items]
    no_credit.sort(key=lambda x: (x["uploadDate"], x["amount"]), reverse=True)
    return {"release": release, "noCredit": no_credit[:500]}


def not_knocked_off(db) -> list[dict]:
    """Invoices marked paid by the salesman that a later outstanding file still shows as open against this money."""
    if not ready(db) or not one_of(db, """SELECT to_regclass('public."OutstandingLedger"') IS NOT NULL AS ok""")["ok"]:
        return []
    rows = rows_of(db, f'''SELECT r.id AS rid, r."customerName" AS cname, r.salesman, r.utr, r.bank, a."invoiceNumber" AS number,
            a.amount - COALESCE((SELECT SUM(x.amount) FROM recon.hold_release x WHERE x."receiptId"=a."receiptId" AND x."invoiceId"=a."invoiceId"),0) AS open,
            CASE WHEN r.status='APPROVED' THEN r."decidedAt" ELSE r."salespersonAt" END AS decided, i."invoiceAmount" AS bill, i."outstandingAmount" AS outstanding
        FROM {ALLOCATION} a JOIN {TABLE} r ON r.id=a."receiptId" LEFT JOIN public."Invoice" i ON i.id=a."invoiceId"
        WHERE (r."salespersonStatus"='ACCEPTED' OR r.status='APPROVED') AND r.excluded=false
          AND EXISTS (SELECT 1 FROM recon.payment_hold h WHERE h."receiptId"=r.id AND h."activeAmount">0)
          AND EXISTS (SELECT 1 FROM public."OutstandingLedger" l WHERE l."asOn" > (CASE WHEN r.status='APPROVED' THEN r."decidedAt" ELSE r."salespersonAt" END)::date)
          AND COALESCE(i."isPaid", false)=false
        ORDER BY 8, r."customerName", a."invoiceNumber" LIMIT 500''')
    return [{"receiptId": r["rid"], "customerName": r["cname"], "salesman": r["salesman"], "utr": r["utr"], "bank": r["bank"],
             "invoiceNumber": r["number"], "amount": float(_d(r["open"])), "markedOn": r["decided"].date().isoformat(),
             "outstanding": float(_d(r["outstanding"]))}
            for r in rows if _d(r["open"]) > _d(r["bill"]) * TDS_RATE + Decimal("1")]


def confirm(db, hold_id: str, expected: float, user_name: str, dismiss: bool = False) -> float:
    """Release a hold by the suggested reductions, or (dismiss) record that those reductions were not from any payment."""
    hit = next((s for s in suggestions(db)["release"] if s["holdId"] == hold_id), None)
    if not hit or abs(hit["suggested"] - float(expected)) > 0.01:
        raise LookupError("This suggestion has changed. Refresh and check it again.")
    hold = one_of(db, 'SELECT id, "receiptId" AS rid, "customerKey" AS cid FROM recon.payment_hold WHERE id=:id FOR UPDATE', {"id": hold_id})
    for red in hit["reductions"]:
        _write(db, "DISMISSED" if dismiss else "CONFIRMED", Decimal(str(red["amount"])).quantize(Decimal("0.01")), hold["cid"],
               _invoice_key(red["invoiceNumber"]), date.fromisoformat(red["uploadDate"]), hold=None if dismiss else hold, by=user_name)
    return hit["suggested"]


def release_by_hand(db, hold_id: str, user_name: str, reason: str) -> float:
    hold = one_of(db, '''SELECT id, "receiptId" AS rid, "customerKey" AS cid, "activeAmount" AS active FROM recon.payment_hold
            WHERE id=:id AND "activeAmount">0 FOR UPDATE''', {"id": hold_id})
    if not hold:
        raise LookupError("This hold is already released.")
    _write(db, "MANUAL", _d(hold["active"]), hold["cid"], "", None, hold=hold, by=user_name, note=reason[:300])
    return float(_d(hold["active"]))


def do_not_chase(db, salesman_filter_sql: str, params: dict) -> list[dict]:
    """Customers with money on hold: what the outstanding says, what is held and what is still fine to ask for."""
    if not ready(db):
        return []
    rows = rows_of(db, f'''SELECT h.id AS hold, h."customerKey" AS cid, h."activeAmount" AS active, r."customerName" AS cname, r.salesman,
            r.id AS rid, r."receiptDate" AS rdate, r.bank, r.utr, r.amount, r."onAccount" AS on_account,
            (SELECT string_agg(a."invoiceNumber", ', ' ORDER BY a."invoiceNumber") FROM {ALLOCATION} a WHERE a."receiptId"=r.id) AS invoices,
            COALESCE((SELECT SUM(i."outstandingAmount") FROM public."Invoice" i WHERE i."customerId"=h."customerKey" AND i."isPaid"=false), 0) AS os,
            COALESCE((SELECT SUM(x."activeAmount") FROM recon.payment_hold x WHERE x."customerKey"=h."customerKey" AND x."activeAmount">0), 0) AS total_held
        FROM recon.payment_hold h JOIN {TABLE} r ON r.id=h."receiptId"
        WHERE h."activeAmount">0 AND r.excluded=false AND h."customerKey" IS NOT NULL AND {salesman_filter_sql}
        ORDER BY r."customerName", r."receiptDate"''', params)
    groups: dict[str, dict] = {}
    for r in rows:
        g = groups.setdefault(str(r["cid"]), {"customerId": str(r["cid"]), "customerName": r["cname"], "salesman": r["salesman"],
                                               "outstanding": float(_d(r["os"])), "held": float(_d(r["total_held"])),
                                               "chaseable": float(max(ZERO, _d(r["os"]) - _d(r["total_held"]))), "receipts": []})
        g["receipts"].append({"holdId": r["hold"], "receiptId": r["rid"], "date": r["rdate"].isoformat(), "bank": r["bank"], "utr": r["utr"],
                              "amount": float(_d(r["amount"])), "held": float(_d(r["active"])), "invoices": r["invoices"], "onAccount": r["on_account"]})
    return sorted(groups.values(), key=lambda g: -g["held"])
