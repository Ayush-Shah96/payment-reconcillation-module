"""One-time rebuild of past forecast history from the Invoice / Payment / Snapshot tables.

For every Snapshot date that has no OutstandingLedger rows, the open balance of each invoice on that date is
reconstructed backwards from the current balance:

    outstanding(invoice, d) = current outstanding + payments dated after d

(an invoice exists on d if its invoice date and first-load date are <= d). Rows are written to OutstandingLedger
(snapshotId='backfill') with each customer's payment delay from the Excel / 15-day default, then Collected is
frozen from consecutive days exactly as for real uploads. Real uploads are never overwritten.
Run it once; afterwards the days are frozen like any other upload.
"""
from __future__ import annotations

from datetime import date

from sqlalchemy import text

from apps.legacy_api.common import _one, _rows
from apps.analytics.outstanding_ledger import (
    LEDGER, ENTRIES, DEFAULT_DELAY_DAYS, ensure_ledger, book_upload_collected, upload_days, _profiles_for_ledger,
)


def backfill_history(db, start: date | None = None, end: date | None = None) -> dict:
    ensure_ledger(db)
    existing = set(upload_days(db))
    snap_days = [r["d"] for r in _rows(db, 'SELECT DISTINCT "asOn"::date AS d FROM public."Snapshot" ORDER BY 1')]
    targets = [d for d in snap_days if d not in existing and (start is None or d >= start) and (end is None or d <= end)]
    if not targets:
        return {"daysBackfilled": 0, "message": "Nothing to backfill (every snapshot date already has ledger rows)."}
    profiles, _ = _profiles_for_ledger(db)
    for d in targets:
        db.execute(text(f'''
            INSERT INTO {LEDGER} (id,"asOn","customerId","customerName","invoiceKey","invoiceNumber","dueDate",
                                  outstanding,"avgDays","avgDaysSource",salesman,"snapshotId")
            SELECT 'bf_' || md5(random()::text || clock_timestamp()::text || x.cid || x.ikey), :d, x.cid, x.cname, x.ikey,
                   x.inum, x.due, x.amount, :dflt, 'default', x.salesman, 'backfill'
            FROM (
              SELECT i."customerId" AS cid, max(c.name) AS cname, lower(btrim(i."invoiceNumber")) AS ikey,
                     max(i."invoiceNumber") AS inum, min(i."dueDate")::date AS due,
                     max(i."extraFields"->>'Salesman') AS salesman,
                     sum(i."outstandingAmount" + COALESCE(p.after, 0)) AS amount
              FROM public."Invoice" i
              JOIN public."Customer" c ON c.id = i."customerId"
              LEFT JOIN (SELECT pp."invoiceId" AS iid, SUM(pp.amount) AS after FROM public."Payment" pp
                          WHERE pp."paymentDate"::date > :d GROUP BY pp."invoiceId") p ON p.iid = i.id
              WHERE i."invoiceDate"::date <= :d AND i."createdAt"::date <= :d AND i."dueDate" IS NOT NULL
              GROUP BY i."customerId", lower(btrim(i."invoiceNumber"))
            ) x WHERE x.amount > 0.004'''), {"d": d, "dflt": float(DEFAULT_DELAY_DAYS)})
    db.execute(text("CREATE TEMP TABLE _bf_prof (cid text PRIMARY KEY, avg numeric, src text) ON COMMIT DROP"))
    params = [{"c": cid, "avg": p["averageDaysToPay"], "src": p["source"]} for cid, p in profiles.items()]
    if params:
        db.execute(text("INSERT INTO _bf_prof VALUES (:c,:avg,:src)"), params)
        db.execute(text(f'''UPDATE {LEDGER} l SET "avgDays"=f.avg, "avgDaysSource"=f.src
                            FROM _bf_prof f WHERE l."snapshotId"='backfill' AND l."customerId"=f.cid'''))
    db.execute(text(f'ANALYZE {LEDGER}'))
    stale_removed = _drop_stale_mass_closures(db, targets)  # fresh stats: the day-over-day joins depend on them
    # Freeze Collected: every backfilled day, plus the first real upload after them (its comparison base changed).
    after = sorted(d for d in existing if targets and d > min(targets))
    for d in sorted(set(targets) | set(after[:1])):
        book_upload_collected(db, d)
    total = _one(db, f'''SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS s FROM {ENTRIES}
                         WHERE kind='UPLOAD' AND "uploadDate" = ANY(:ds)''', {"ds": targets})
    return {"staleInvoiceRowsRemoved": stale_removed, "daysBackfilled": len(targets), "firstDay": targets[0].isoformat(), "lastDay": targets[-1].isoformat(),
            "collectedEntries": int(total["n"] or 0), "collectedAmount": float(total["s"] or 0)}


def _drop_stale_mass_closures(db, targets: list[date]) -> int:
    """A day where the open book suddenly shrinks by >40% is a bulk clean-up of invoices that had already
    dropped out of the uploaded files (stale rows), not real collections. Remove those invoices from the
    earlier backfilled days so Due/Forecast are not inflated by them."""
    counts = {r["d"]: int(r["n"]) for r in _rows(db, f'''SELECT "asOn" AS d, COUNT(*) AS n FROM {LEDGER}
            WHERE "snapshotId"='backfill' GROUP BY 1''')}
    days = sorted(counts)
    removed = 0
    for prev, cur in zip(days, days[1:]):
        if counts[prev] >= 200 and counts[cur] < 0.6 * counts[prev]:
            res = db.execute(text(f'''DELETE FROM {LEDGER} l
                WHERE l."snapshotId"='backfill' AND l."asOn" < :cur
                  AND EXISTS (SELECT 1 FROM {LEDGER} p WHERE p."asOn"=:prev AND p."customerId"=l."customerId" AND p."invoiceKey"=l."invoiceKey")
                  AND NOT EXISTS (SELECT 1 FROM {LEDGER} c WHERE c."asOn"=:cur AND c."customerId"=l."customerId" AND c."invoiceKey"=l."invoiceKey")'''),
                {"prev": prev, "cur": cur})
            removed += res.rowcount or 0
            db.execute(text(f'ANALYZE {LEDGER}'))
    return removed
