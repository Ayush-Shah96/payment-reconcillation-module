"""Frozen-history collections forecast built from Outstanding uploads.

One collection rule for the whole application
- An invoice that was in the previous Outstanding upload and is not in the new one is PAID; a reduced balance is collected
  for the difference. The result is booked into CollectionsCollectedEntry, and Forecast, Reconciliation > Collected,
  Payments, the invoice's paid flag and the Payment rows written by the upload all follow that booking.

Source of truth
- The daily Outstanding Excel is primary. Each upload is stored invoice-by-invoice in
  OutstandingLedger with the customer's payment delay frozen at upload time.
- Collected is booked ONCE, when it happens, into CollectionsCollectedEntry and never
  recomputed from later data. Only two things create Collected:
    1. UPLOAD  - the reduction of an invoice's outstanding versus the previous upload
                 (a disappearing invoice counts in full), net of manual payments already
                 booked for that invoice since the previous upload (no double counting).
    2. MANUAL  - a payment entered in the Payments tab (salesman / accounts team).
- Suspicious disappearances are QUARANTINED, not counted and not marked paid: an invoice that existed in a single
  upload and was >= Rs 1 crore, or any disappearance when the upload has far fewer invoices or customers than the last
  full one (partial file). A partial file is also not used as the base for the next comparison; two similar smaller
  uploads in a row are accepted as the new size of the book.
- An invoice that only moved to another customer name (same number and due date) is not a collection.

Rules
- Due(d)      = outstanding of the upload dated d with due date d (latest upload for future days).
- Forecast(d) = from the latest upload strictly before d: due date + frozen average delay
                (Customer Average Payment Days Excel in AppSetting; 15-day default). An
                invoice already late when first observed is forecast once, the day after.
                Late invoices present at the very first upload are a baseline and are not
                dumped on one day unless AppSetting forecast_include_baseline_overdue=true.
- Collected(d) = UPLOAD entries (upload days with a previous upload) + MANUAL entries dated d.
                 Days with neither are None (no data), never 0.
- Past days are never rebuilt or estimated; a new upload cannot change them. Read endpoints
  do not write to the database.
"""
from __future__ import annotations

import bisect
import math
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import text

from apps.legacy_api.common import _id, _json, _num, _one, _rows, _visible_salesman_names
from apps.analytics.payment_days import (
    DEFAULT_DELAY_DAYS,
    EXCEL_SETTING,
    load_customer_delay_profiles,
    normalize_customer_name,
)

LEDGER = 'public."OutstandingLedger"'

_DDL = [
    '''CREATE TABLE IF NOT EXISTS public."OutstandingLedger" (
        id text PRIMARY KEY,
        "asOn" date NOT NULL,
        "customerId" text NOT NULL,
        "customerName" text,
        "invoiceKey" text NOT NULL,
        "invoiceNumber" text,
        "dueDate" date,
        outstanding numeric(16,2) NOT NULL,
        "avgDays" numeric(12,6),
        "avgDaysSource" text,
        salesman text,
        "snapshotId" text,
        CONSTRAINT "OutstandingLedger_day_invoice_key" UNIQUE ("asOn", "customerId", "invoiceKey"))''',
    'ALTER TABLE public."OutstandingLedger" ADD COLUMN IF NOT EXISTS "avgDaysSource" text',
    """UPDATE public."OutstandingLedger"
       SET "avgDaysSource" = CASE WHEN "avgDays" IS NULL THEN 'legacy_unmapped' ELSE 'legacy_unverified' END
       WHERE "avgDaysSource" IS NULL""",
    'CREATE INDEX IF NOT EXISTS "OutstandingLedger_asOn_due_idx" ON public."OutstandingLedger" ("asOn", "dueDate")',
    '''CREATE TABLE IF NOT EXISTS public."CollectionsCollectedEntry" (
        id text PRIMARY KEY,
        "asOn" date NOT NULL,
        kind text NOT NULL,
        "customerId" text,
        "customerName" text,
        "invoiceKey" text,
        "invoiceNumber" text,
        "dueDate" date,
        amount numeric(16,2) NOT NULL,
        salesman text,
        "paymentId" text,
        "uploadDate" date,
        note text,
        "createdAt" timestamptz NOT NULL DEFAULT now())''',
    'CREATE INDEX IF NOT EXISTS "OutstandingLedger_inv_idx" ON public."OutstandingLedger" ("customerId", "invoiceKey")',
    'CREATE INDEX IF NOT EXISTS "CollectedEntry_asOn_idx" ON public."CollectionsCollectedEntry" ("asOn")',
    'CREATE INDEX IF NOT EXISTS "CollectedEntry_payment_idx" ON public."CollectionsCollectedEntry" ("paymentId")',
    'CREATE INDEX IF NOT EXISTS "CollectedEntry_invoice_idx" ON public."CollectionsCollectedEntry" ("customerId","invoiceKey")',
]
ENTRIES = 'public."CollectionsCollectedEntry"'
SUSPECT_SINGLE_UPLOAD_AMOUNT = Decimal("10000000")   # Rs 1 crore
PARTIAL_FILE_RATIO = 0.6                              # upload has < 60% of previous invoice count
PARTIAL_FILE_MIN_PREVIOUS = 20
PARTIAL_FILE_MIN_CUSTOMERS = 3


def forecast_name_key(value) -> str:
    """Compatibility alias for the shared customer-name normalizer."""
    return normalize_customer_name(value)


def invoice_key(number) -> str:
    return str(number or "").strip().casefold()


def table_exists(db) -> bool:
    return bool(_one(db, "SELECT to_regclass('public.\"OutstandingLedger\"') IS NOT NULL AS ok")["ok"])


def _source_column_exists(db) -> bool:
    return bool(_one(db, """SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='OutstandingLedger' AND column_name='avgDaysSource'
    ) AS ok""")["ok"])


def _delay_source_expr(db, alias: str = "l") -> str:
    if _source_column_exists(db):
        return f"COALESCE({alias}.\"avgDaysSource\", CASE WHEN {alias}.\"avgDays\" IS NULL THEN 'legacy_unmapped' ELSE 'legacy_unverified' END)"
    return f"CASE WHEN {alias}.\"avgDays\" IS NULL THEN 'legacy_unmapped' ELSE 'legacy_unverified' END"


_SCHEMA_READY = False


def ensure_ledger(db) -> None:
    """Create/extend the upload ledger. Write paths and start-up only; never from a read endpoint.

    DDL runs at most once per process and under an advisory lock, so concurrent requests cannot
    deadlock on ALTER TABLE locks.
    """
    global _SCHEMA_READY
    if _SCHEMA_READY:
        return
    if _one(db, """SELECT to_regclass('public."CollectionsCollectedEntry"') IS NOT NULL
                   AND to_regclass('public."OutstandingLedger_inv_idx"') IS NOT NULL
                   AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
                       AND table_name='OutstandingLedger' AND column_name='avgDaysSource') AS ok""")["ok"]:
        _SCHEMA_READY = True   # already migrated: no DDL, no locks
        return
    db.execute(text("SELECT pg_advisory_xact_lock(724001)"))
    for statement in _DDL:
        db.execute(text(statement))
    _SCHEMA_READY = True


def _profiles_for_ledger(db) -> tuple[dict[str, dict], dict]:
    return load_customer_delay_profiles(db, DEFAULT_DELAY_DAYS)


def record_day(db, as_on: date, lines: list[dict], snapshot_id: str | None, held: set | None = None) -> dict:
    """Store one day's outstanding upload with a frozen customer payment delay.

    A second upload for the same date replaces that day's rows. Excel values are
    matched through Customer.id; missing or ambiguous matches use the explicit
    15-calendar-day fallback. Previous upload dates are never restamped here.
    """
    ensure_ledger(db)
    profiles, diagnostics = _profiles_for_ledger(db)
    merged: dict[tuple[str, str], dict] = {}
    for line in lines:
        amount = Decimal(str(line.get("outstanding") or 0))
        if amount <= 0:
            continue  # only open, positive invoices enter the forecast ledger
        customer_id = str(line["customerId"])
        key = (customer_id, invoice_key(line.get("invoiceNumber")))
        profile = profiles.get(customer_id) or {
            "averageDaysToPay": float(DEFAULT_DELAY_DAYS), "source": "default"
        }
        if key in merged:
            merged[key]["outstanding"] += amount
            continue
        merged[key] = {
            "id": _id(), "asOn": as_on, "customerId": customer_id,
            "customerName": line.get("customerName"), "invoiceKey": key[1],
            "invoiceNumber": line.get("invoiceNumber"), "dueDate": line.get("dueDate"),
            "outstanding": amount, "avgDays": profile["averageDaysToPay"],
            "avgDaysSource": profile["source"],
            "salesman": (line.get("salesman") or None), "snapshotId": snapshot_id,
        }
    # A row of the file that could not be imported (``held``: customer id, invoice key) is still in the file: carry its last
    # known balance forward so that it is not read as paid.
    for cid, ikey in sorted(held or ()):
        if (cid, ikey) in merged:
            continue
        last = _one(db, f'''SELECT "customerName","invoiceNumber","dueDate",outstanding,"avgDays","avgDaysSource",salesman FROM {LEDGER}
                           WHERE "customerId"=:c AND "invoiceKey"=:k AND "asOn" <= :d ORDER BY "asOn" DESC LIMIT 1''',
                    {"c": cid, "k": ikey, "d": as_on})
        if last:
            merged[(cid, ikey)] = {**last, "id": _id(), "asOn": as_on, "customerId": cid, "invoiceKey": ikey, "snapshotId": snapshot_id}
    rows = list(merged.values())
    db.execute(text(f'DELETE FROM {LEDGER} WHERE "asOn"=:d'), {"d": as_on})
    if rows:
        db.execute(text(f'''INSERT INTO {LEDGER} (id,"asOn","customerId","customerName","invoiceKey","invoiceNumber",
            "dueDate",outstanding,"avgDays","avgDaysSource",salesman,"snapshotId")
            VALUES (:id,:asOn,:customerId,:customerName,:invoiceKey,:invoiceNumber,:dueDate,:outstanding,
            :avgDays,:avgDaysSource,:salesman,:snapshotId)'''), rows)
    collected_summary = book_upload_collected(db, as_on)
    partial_file = bool(collected_summary.get("partialFileSuspected"))
    quarantined = collected_summary.pop("quarantinedKeys", set())
    nxt = _one(db, f'SELECT MIN("asOn") AS d FROM {LEDGER} WHERE "asOn" > :d', {"d": as_on})["d"]
    if nxt:  # a back-dated/re-uploaded day changes the comparison base of the following upload
        book_upload_collected(db, nxt)
    # Bank-backed holds are released only by a later full OS upload that records an actual reduction.
    # Mark Updated in Reconciliation is deliberately not proof and never releases a hold.
    released_holds = 0.0
    has_holds = bool(_one(db, "SELECT to_regclass('recon.payment_hold') IS NOT NULL AS ok")["ok"])
    if has_holds and not nxt and not partial_file:
        reductions = _rows(db, f'''SELECT "customerId" AS cid, SUM(amount) AS amount FROM {ENTRIES}
            WHERE kind='UPLOAD' AND "uploadDate"=:d GROUP BY "customerId"''', {"d": as_on})
        for reduction in reductions:
            left = Decimal(str(reduction["amount"] or 0))
            if left <= Decimal("0.004"):
                continue
            holds = _rows(db, '''SELECT id,"activeAmount" AS active FROM recon.payment_hold
                WHERE "customerKey"=:cid AND "activeAmount">0 ORDER BY "createdAt",id FOR UPDATE''', {"cid": str(reduction["cid"])})
            for hold in holds:
                if left <= Decimal("0.004"):
                    break
                active = Decimal(str(hold["active"]))
                released = min(active, left)
                remaining = active - released
                db.execute(text('''UPDATE recon.payment_hold SET "activeAmount"=:remaining,
                    "releasedAt"=CASE WHEN :remaining<=0.004 THEN now() ELSE NULL END,
                    "releaseNote"=:note WHERE id=:id'''),
                    {"remaining": remaining, "note": f"Released by OS upload {as_on.isoformat()}", "id": hold["id"]})
                left -= released
                released_holds += float(released)
    excel_rows = [r for r in rows if r["avgDaysSource"] == "excel"]
    default_rows = [r for r in rows if r["avgDaysSource"] == "default"]
    return {
        "bookedDays": [as_on] + ([nxt] if nxt else []), "isLatest": not nxt, "quarantinedKeys": quarantined,
        "collected": collected_summary,
        "asOn": as_on.isoformat(),
        "invoices": len(rows),
        "amount": float(sum((r["outstanding"] for r in rows), Decimal("0"))),
        "invoicesWithExcelDelay": len(excel_rows),
        "invoicesUsingDefaultDelay": len(default_rows),
        "amountUsingDefaultDelay": float(sum((r["outstanding"] for r in default_rows), Decimal("0"))),
        "customersWithExcelDelay": len({r["customerId"] for r in excel_rows}),
        "customersUsingDefaultDelay": len({r["customerId"] for r in default_rows}),
        "defaultDelayDays": DEFAULT_DELAY_DAYS,
        "withoutDueDate": sum(1 for r in lines if not r.get("dueDate") and Decimal(str(r.get("outstanding") or 0)) > 0),
        "mappingDiagnostics": diagnostics,
        "paymentHoldsReleased": round(released_holds, 2),
    }


def baseline_overdue_included(db) -> bool:
    row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:k LIMIT 1', {"k": "forecast_include_baseline_overdue"})
    return str(_json(row["value"], row["value"]) if row else "").strip().lower() in ("true", "1", "yes")


def _comparison_base(db, as_on: date) -> tuple[date | None, date | None, bool]:
    """(previous upload date, last full upload before ``as_on``, is the upload of ``as_on`` a partial file).

    The base is walked forward over all earlier uploads so that one partial file never becomes the thing later uploads are
    compared with. Two similar smaller uploads in a row are taken as the book really having shrunk.
    """
    days = _rows(db, f'''SELECT "asOn" AS d, COUNT(*) AS n, COUNT(DISTINCT "customerId") AS c FROM {LEDGER}
                          WHERE "asOn" <= :d GROUP BY 1 ORDER BY 1''', {"d": as_on})
    earlier = [x for x in days if x["d"] < as_on]
    if not earlier:
        return None, None, False
    current = next((x for x in days if x["d"] == as_on), {"d": as_on, "n": 0, "c": 0})

    def small(day, base):
        return ((base["n"] >= PARTIAL_FILE_MIN_PREVIOUS and day["n"] < PARTIAL_FILE_RATIO * base["n"])
                or (base["c"] >= PARTIAL_FILE_MIN_CUSTOMERS and day["c"] < PARTIAL_FILE_MIN_CUSTOMERS))

    def confirms(day, pending):
        return (pending is not None and pending["c"] >= PARTIAL_FILE_MIN_CUSTOMERS and day["c"] >= PARTIAL_FILE_MIN_CUSTOMERS
                and day["n"] >= PARTIAL_FILE_RATIO * pending["n"])

    base, pending = earlier[0], None
    for day in earlier[1:]:
        if not small(day, base) or confirms(day, pending):
            base, pending = day, None
        else:
            pending = day
    return earlier[-1]["d"], base["d"], small(current, base) and not confirms(current, pending)


def book_upload_collected(db, as_on: date) -> dict:
    """Freeze the Collected implied by the upload dated ``as_on``: every invoice that was open before and is now missing or lower.

    Idempotent per upload date: replaces that date's UPLOAD/QUARANTINED entries. MANUAL entries are
    untouched and are netted off so the same rupee is never counted twice.
    """
    ensure_ledger(db)
    prev, base, partial_file = _comparison_base(db, as_on)
    db.execute(text(f"DELETE FROM {ENTRIES} WHERE \"uploadDate\"=:d AND kind IN ('UPLOAD','QUARANTINED')"), {"d": as_on})
    if not prev:
        return {"previousUpload": None, "collected": 0.0, "quarantined": 0.0, "quarantinedInvoices": 0,
                "partialFileSuspected": False, "quarantinedKeys": set()}
    # The latest known balance of every invoice since the last full upload.
    before = _rows(db, f'''SELECT DISTINCT ON ("customerId","invoiceKey") "customerId" AS cid, "customerName" AS cname,
            "invoiceKey" AS ikey, "invoiceNumber" AS inum, "dueDate" AS due, salesman, outstanding, "asOn" AS seen_on
        FROM {LEDGER} WHERE "asOn" >= :base AND "asOn" < :cur
        ORDER BY "customerId","invoiceKey","asOn" DESC''', {"base": base, "cur": as_on})
    now_rows = {(r["cid"], r["ikey"]): r for r in _rows(db, f'''SELECT "customerId" AS cid, "invoiceKey" AS ikey,
            "dueDate" AS due, outstanding FROM {LEDGER} WHERE "asOn"=:cur''', {"cur": as_on})}
    manual: dict = {}
    for m in _rows(db, f'''SELECT "customerId" AS cid, "invoiceKey" AS ikey, "asOn" AS d, amount FROM {ENTRIES}
            WHERE kind='MANUAL' AND "asOn" > :base AND "asOn" <= :cur''', {"base": base, "cur": as_on}):
        manual.setdefault((m["cid"], m["ikey"]), []).append((m["d"], Decimal(str(m["amount"]))))
    known = {(r["cid"], r["ikey"]) for r in before}
    arrived: dict = {}                       # invoices new in this file, to recognise a changed customer name
    for key, r in now_rows.items():
        if key not in known:
            arrived.setdefault((key[1], r["due"]), []).append(key[0])

    out, collected, quarantined, q_keys = [], Decimal("0"), Decimal("0"), set()
    for r in before:
        key = (r["cid"], r["ikey"])
        current = now_rows.get(key)
        gone = current is None
        previous = Decimal(str(r["outstanding"]))
        reduction = previous - Decimal(str(current["outstanding"] if current else 0))
        net = reduction - sum((a for d, a in manual.get(key, []) if d > r["seen_on"]), Decimal("0"))
        if net <= Decimal("0.004"):
            continue
        if gone and r["ikey"] and arrived.get((r["ikey"], r["due"])):
            arrived[(r["ikey"], r["due"])].pop()
            continue
        kind, note = "UPLOAD", "Reduction versus upload dated %s" % r["seen_on"].isoformat()
        if gone:
            if partial_file:
                kind, note = "QUARANTINED", "Invoice missing from a much smaller upload (partial file?)"
            elif previous >= SUSPECT_SINGLE_UPLOAD_AMOUNT and int(_one(db, f'''SELECT COUNT(*) AS n FROM {LEDGER}
                    WHERE "customerId"=:c AND "invoiceKey"=:k AND "asOn" < :cur''', {"c": r["cid"], "k": r["ikey"], "cur": as_on})["n"]) <= 1:
                kind, note = "QUARANTINED", "Large invoice seen in only one upload then disappeared (possible data error)"
        if kind == "QUARANTINED":
            quarantined += net
            q_keys.add(key)
        else:
            collected += net
        out.append({"id": _id(), "asOn": as_on, "kind": kind, "cid": r["cid"], "cname": r["cname"], "ikey": r["ikey"],
                    "inum": r["inum"], "due": r["due"], "amount": net, "salesman": r["salesman"],
                    "uploadDate": as_on, "note": note})
    if out:
        db.execute(text(f'''INSERT INTO {ENTRIES} (id,"asOn",kind,"customerId","customerName","invoiceKey","invoiceNumber",
            "dueDate",amount,salesman,"uploadDate",note)
            VALUES (:id,:asOn,:kind,:cid,:cname,:ikey,:inum,:due,:amount,:salesman,:uploadDate,:note)'''), out)
    return {"previousUpload": prev.isoformat(), "collected": float(collected), "quarantined": float(quarantined),
            "quarantinedInvoices": len(q_keys), "partialFileSuspected": partial_file, "quarantinedKeys": q_keys}


def write_collected_payments(db, day: date) -> int:
    """Make the Payment rows (source SNAPSHOT_INFERRED) of one upload date say exactly what was booked for it.

    Money that already has its own Payment row (a payments-file import, "mark as paid") is not written a second time.
    """
    previous = _one(db, f'SELECT MAX("asOn") AS d FROM {LEDGER} WHERE "asOn" < :d', {"d": day})["d"]
    if not previous:
        return 0
    snapshot = _one(db, f'SELECT MAX("snapshotId") AS s FROM {LEDGER} WHERE "asOn"=:d', {"d": day})["s"]
    db.execute(text('''DELETE FROM public."Payment" WHERE source::text='SNAPSHOT_INFERRED' AND "paymentDate"::date=:d'''), {"d": day})
    written = 0
    for e in _rows(db, f'''SELECT e.amount, i.id AS iid, l.outstanding AS now_out, (l.id IS NULL) AS gone
            FROM {ENTRIES} e
            JOIN LATERAL (SELECT id FROM public."Invoice" WHERE "customerId"=e."customerId"
                          AND lower(btrim("invoiceNumber"))=e."invoiceKey" ORDER BY "updatedAt" DESC LIMIT 1) i ON TRUE
            LEFT JOIN {LEDGER} l ON l."asOn"=:d AND l."customerId"=e."customerId" AND l."invoiceKey"=e."invoiceKey"
            WHERE e.kind='UPLOAD' AND e."uploadDate"=:d''', {"d": day}):
        other = _one(db, f'''SELECT COALESCE(SUM(p.amount),0) AS s FROM public."Payment" p
                WHERE p."invoiceId"=:iid AND p.source::text<>'SNAPSHOT_INFERRED' AND p."paymentDate"::date > :prev AND p."paymentDate"::date <= :d
                  AND NOT EXISTS (SELECT 1 FROM {ENTRIES} m WHERE m.kind='MANUAL' AND m."paymentId"=p.id)''',
                     {"iid": e["iid"], "prev": previous, "d": day})["s"]
        amount = Decimal(str(e["amount"])) - Decimal(str(other or 0))
        if amount <= Decimal("0.01"):
            continue
        if e["gone"]:
            note = f"Invoice disappeared in upload dated {day.isoformat()} — inferred as paid [snapshot:{snapshot}]"
        else:
            now_out = Decimal(str(e["now_out"]))
            note = (f"Payment inferred from upload (outstanding reduced from {now_out + Decimal(str(e['amount']))} to {now_out}) "
                    f"[snapshot:{snapshot}]")
        db.execute(text('''INSERT INTO public."Payment" (id,amount,"paymentDate",source,note,"createdAt","invoiceId")
            VALUES (:id,:amount,:d,CAST('SNAPSHOT_INFERRED' AS public."PaymentSource"),:note,now(),:iid)'''),
                   {"id": _id(), "amount": amount, "d": day, "note": note, "iid": e["iid"]})
        written += 1
    return written


def remove_uploads(db, snapshot_ids: list[str]) -> None:
    """Undo the ledger rows and bookings of deleted uploads and book the following upload again."""
    if not table_exists(db):
        return
    ensure_ledger(db)
    days = [r["d"] for r in _rows(db, f'SELECT DISTINCT "asOn" AS d FROM {LEDGER} WHERE "snapshotId"=ANY(:ids) ORDER BY 1',
                                  {"ids": snapshot_ids})]
    if not days:
        return
    db.execute(text(f'DELETE FROM {LEDGER} WHERE "snapshotId"=ANY(:ids)'), {"ids": snapshot_ids})
    db.execute(text(f"DELETE FROM {ENTRIES} WHERE kind IN ('UPLOAD','QUARANTINED') AND \"uploadDate\"=ANY(:days)"), {"days": days})
    following = set()
    for day in days:
        nxt = _one(db, f'SELECT MIN("asOn") AS d FROM {LEDGER} WHERE "asOn" >= :d', {"d": day})["d"]
        if nxt:
            following.add(nxt)
    for day in sorted(following):
        book_upload_collected(db, day)
        write_collected_payments(db, day)


def backfill_collected(db) -> int:
    """Book frozen Collected for ledger days that have none (first run after upgrade)."""
    if not table_exists(db):
        return 0
    ensure_ledger(db)
    days = [r["d"] for r in _rows(db, f'''SELECT DISTINCT l."asOn" AS d FROM {LEDGER} l
            WHERE NOT EXISTS (SELECT 1 FROM {ENTRIES} e WHERE e."uploadDate"=l."asOn") ORDER BY 1''')]
    for d in days:
        book_upload_collected(db, d)
    return len(days)


def book_manual_collection(db, payment_id: str, invoice_id: str, amount, on: date) -> None:
    """Freeze a manual (Payments tab) collection on the date it was entered/received."""
    if not table_exists(db):
        ensure_ledger(db)
    inv = _one(db, '''SELECT i."customerId" AS cid, c.name AS cname, i."invoiceNumber" AS num, i."dueDate"::date AS due,
            i."extraFields"->>'Salesman' AS salesman
            FROM public."Invoice" i LEFT JOIN public."Customer" c ON c.id=i."customerId" WHERE i.id=:id''', {"id": invoice_id})
    if not inv:
        return
    db.execute(text(f'''INSERT INTO {ENTRIES} (id,"asOn",kind,"customerId","customerName","invoiceKey","invoiceNumber",
        "dueDate",amount,salesman,"paymentId",note) VALUES (:id,:d,'MANUAL',:cid,:cname,:ikey,:num,:due,:amt,:sm,:pid,'Manual payment entry')'''),
        {"id": _id(), "d": on, "cid": str(inv["cid"]), "cname": inv["cname"], "ikey": invoice_key(inv["num"]),
         "num": inv["num"], "due": inv["due"], "amt": Decimal(str(amount)), "sm": (inv["salesman"] or None), "pid": str(payment_id)})


def remove_manual_collection(db, payment_id: str) -> None:
    if table_exists(db):
        ensure_ledger(db)
        db.execute(text(f"DELETE FROM {ENTRIES} WHERE kind='MANUAL' AND \"paymentId\"=:p"), {"p": str(payment_id)})


def quarantined_entries(db, user, limit: int = 200) -> list[dict]:
    if not _entries_exist(db):
        return []
    scope, params = _scope(db, user, "e")
    return [{"asOn": r["d"].isoformat(), "customerName": r["cname"], "invoiceNumber": r["num"],
             "amount": _num(r["amount"]), "note": r["note"]}
            for r in _rows(db, f'''SELECT e."asOn" AS d, e."customerName" AS cname, e."invoiceNumber" AS num, e.amount, e.note
                FROM {ENTRIES} e WHERE e.kind='QUARANTINED' AND {scope} ORDER BY e."asOn" DESC, e.amount DESC LIMIT :n''',
                {**params, "n": limit})]


def restamp_latest_avg_days(db) -> int:
    """Apply the current Excel/fallback mapping to the latest upload only.

    Older upload rows remain immutable so historical forecasts keep their
    original customer-delay assumptions.
    """
    if not table_exists(db):
        return 0
    ensure_ledger(db)
    latest = _one(db, f'SELECT MAX("asOn") AS d FROM {LEDGER}')["d"]
    if not latest:
        return 0
    profiles, _ = _profiles_for_ledger(db)
    rows = _rows(db, f'SELECT id, "customerId" AS customer_id FROM {LEDGER} WHERE "asOn"=:d', {"d": latest})
    params = []
    for row in rows:
        profile = profiles.get(row["customer_id"]) or {
            "averageDaysToPay": float(DEFAULT_DELAY_DAYS), "source": "default"
        }
        params.append({"id": row["id"], "avg": profile["averageDaysToPay"], "source": profile["source"]})
    if params:
        db.execute(text(f'UPDATE {LEDGER} SET "avgDays"=:avg, "avgDaysSource"=:source WHERE id=:id'), params)
    return len(params)
def _scope(db, user, alias: str):
    """Salesman logins see only invoices whose salesman is in their visible set."""
    names = _visible_salesman_names(db, user)
    if names is None:
        return "TRUE", {}
    if not names:
        return "FALSE", {}
    return f"lower(COALESCE({alias}.salesman,'')) = ANY(:names)", {"names": names}


def upload_days(db) -> list[date]:
    if not table_exists(db):
        return []
    return [r["d"] for r in _rows(db, f'SELECT DISTINCT "asOn" AS d FROM {LEDGER} ORDER BY 1')]


def _entries_exist(db) -> bool:
    return bool(_one(db, "SELECT to_regclass('public.\"CollectionsCollectedEntry\"') IS NOT NULL AS ok")["ok"])


def _collection_source(value: str | None) -> str:
    normalized = str(value or "OS").strip().upper().replace("-", "_").replace(" ", "_")
    return "BANK_STATEMENTS" if normalized in {"BANK", "BANK_STATEMENT", "BANK_STATEMENTS", "STATEMENT", "STATEMENTS"} else "OS"


def _bank_statement_collections(db, user, start: date, end: date) -> tuple[dict[date, float], set[date]]:
    """Actual customer credits from eligible bank-statement receipts plus statement-covered days."""
    receipt_exists = bool(_one(db, "SELECT to_regclass('recon.receipt') IS NOT NULL AS ok")["ok"])
    line_exists = bool(_one(db, "SELECT to_regclass('recon.statement_line') IS NOT NULL AS ok")["ok"])
    totals: dict[date, float] = {}
    statement_days: set[date] = set()
    if line_exists:
        statement_days = {r["day"] for r in _rows(db, '''SELECT DISTINCT "lineDate" AS day
            FROM recon.statement_line WHERE "lineDate" BETWEEN :start AND :end''', {"start": start, "end": end}) if r.get("day")}
    if receipt_exists:
        scope_r, params_r = _scope(db, user, "r")
        rows = _rows(db, f'''SELECT r."receiptDate" AS day, COALESCE(SUM(r.amount),0) AS amount
            FROM recon.receipt r
            WHERE r."receiptDate" BETWEEN :start AND :end
              AND r.excluded=false
              AND r.status <> 'REJECTED'
              AND COALESCE(r."salespersonStatus",'PENDING') <> 'REJECTED'
              AND r."customerKey" IS NOT NULL
              AND {scope_r}
            GROUP BY r."receiptDate"''', {**params_r, "start": start, "end": end})
        totals = {r["day"]: _num(r["amount"]) for r in rows if r.get("day")}
    if not statement_days:
        statement_days = set(totals)
    return totals, statement_days


def _adjust_rows_for_active_holds(db, rows: list[dict]) -> list[dict]:
    """Apply customer holds oldest-invoice-first to a set of OS-derived invoice rows."""
    for row in rows:
        row["chaseableAmount"] = _num(row.get("amount"))
    if not rows or not _one(db, "SELECT to_regclass('recon.payment_hold') IS NOT NULL AS ok")["ok"]:
        return rows
    from apps.reconciliation.store import active_holds_by_customer
    holds = active_holds_by_customer(db, list({str(r["cid"]) for r in rows if r.get("cid")}))
    grouped: dict[str, list[dict]] = {}
    for row in rows:
        grouped.setdefault(str(row.get("cid") or ""), []).append(row)
    for cid, items in grouped.items():
        left = Decimal(str(holds.get(cid, 0) or 0))
        items.sort(key=lambda r: (r.get("due_on") or date.max, str(r.get("num") or "")))
        for row in items:
            gross = Decimal(str(row.get("amount") or 0))
            applied = min(gross, left) if left > 0 else Decimal("0")
            row["heldAmount"] = float(applied)
            row["chaseableAmount"] = float(max(Decimal("0"), gross - applied))
            left -= applied
    return rows

def _ledger_series(db, user, start: date, end: date, today: date, collection_source: str = "OS") -> dict[date, dict]:
    """Due, Collected and Forecast for every day; collected may come from OS history or bank statements."""
    days = [start + timedelta(n) for n in range((end - start).days + 1)]
    empty = {d: {"due": None, "dueFrom": None, "collected": None, "forecast": None, "forecastFrom": None} for d in days}
    source = _collection_source(collection_source)
    has_ledger = table_exists(db)
    if source == "BANK_STATEMENTS":
        bank_totals, statement_days = _bank_statement_collections(db, user, start, end)
        for d in days:
            if d in statement_days:
                empty[d]["collected"] = bank_totals.get(d, 0.0)
        if not has_ledger:
            return empty
    elif not has_ledger:
        return empty

    uploads = upload_days(db)
    upload_set = set(uploads)
    latest_known = max((u for u in uploads if u <= today), default=None)

    due_source = {}
    for d in days:
        if d in upload_set:
            due_source[d] = d
        elif d > today and latest_known:
            due_source[d] = latest_known

    forecast_source = {}
    for d in days:
        index = bisect.bisect_left(uploads, d)
        forecast_source[d] = uploads[index - 1] if index > 0 else None

    scope_l, params_l = _scope(db, user, "l")
    due_totals = {}
    sources = sorted({s for s in due_source.values()})
    if sources:
        due_rows = _rows(db, f'''SELECT l."asOn" AS src,l."customerId" AS cid,l."dueDate" AS due_on,
                l."invoiceNumber" AS num,l.outstanding AS amount,l.salesman
            FROM {LEDGER} l WHERE l."asOn"=ANY(:srcs) AND l."dueDate" IS NOT NULL AND {scope_l}
            ORDER BY l."asOn",l."customerId",l."dueDate",l."invoiceNumber"''',
            {**params_l, "srcs": sources})
        for src in sources:
            subset = [r for r in due_rows if r["src"] == src]
            if src == latest_known:
                _adjust_rows_for_active_holds(db, subset)
            for r in subset:
                if start <= r["due_on"] <= end:
                    key = (r["src"], r["due_on"])
                    due_totals[key] = due_totals.get(key, 0.0) + _num(r.get("chaseableAmount", r["amount"]))

    scope_e, params_e = _scope(db, user, "e")
    collected_totals, manual_days = {}, set()
    if source == "OS" and _entries_exist(db):
        for r in _rows(db, f'''SELECT e."asOn" AS day, SUM(e.amount) AS amount,
                    COUNT(*) FILTER (WHERE e.kind='MANUAL') AS manual_n
                FROM {ENTRIES} e WHERE e.kind IN ('UPLOAD','MANUAL') AND e."asOn" BETWEEN :start AND :end AND {scope_e}
                GROUP BY 1''', {**params_e, "start": start, "end": end}):
            collected_totals[r["day"]] = _num(r["amount"])
            if int(r["manual_n"] or 0):
                manual_days.add(r["day"])
    include_baseline = baseline_overdue_included(db)

    fc_sources = sorted({s for s in forecast_source.values() if s})
    forecast_totals = {}
    if fc_sources:
        forecast_rows = _rows(db, f'''
                WITH dd AS (SELECT DISTINCT "asOn" AS a FROM {LEDGER}), ud AS (SELECT a, LAG(a) OVER (ORDER BY a) AS prev FROM dd)
                SELECT x.src,x.pdate,x.cid,x.due_on,x.num,x.amount,x.salesman FROM (
                    SELECT l."asOn" AS src,
                           CASE WHEN l."dueDate" + ROUND(l."avgDays")::int > l."asOn"
                                THEN l."dueDate" + ROUND(l."avgDays")::int ELSE l."asOn" + 1 END AS pdate,
                           l."customerId" AS cid,l."dueDate" AS due_on,l."invoiceNumber" AS num,l.outstanding AS amount,l.salesman
                    FROM {LEDGER} l
                    JOIN ud ON ud.a = l."asOn"
                    LEFT JOIN {LEDGER} pl ON pl."asOn" = ud.prev AND pl."customerId" = l."customerId"
                                         AND pl."invoiceKey" = l."invoiceKey"
                    WHERE l."asOn"=ANY(:srcs) AND l."avgDays" IS NOT NULL AND l."dueDate" IS NOT NULL
                      AND {scope_l}
                      AND (l."dueDate" + ROUND(l."avgDays")::int > l."asOn"
                           OR (ud.prev IS NULL AND :baseline)
                           OR (ud.prev IS NOT NULL AND (pl.id IS NULL OR pl."avgDays" IS NULL
                               OR pl."dueDate" + ROUND(pl."avgDays")::int > ud.prev)))) x
                WHERE (x.pdate BETWEEN :start AND :end OR x.src=:latest)
                ORDER BY x.src,x.cid,x.due_on,x.num''',
                {**params_l, "srcs": fc_sources, "start": start, "end": end, "latest": latest_known, "baseline": include_baseline})
        for src in fc_sources:
            subset = [r for r in forecast_rows if r["src"] == src]
            if src == latest_known:
                _adjust_rows_for_active_holds(db, subset)
            for r in subset:
                if start <= r["pdate"] <= end:
                    key = (r["src"], r["pdate"])
                    forecast_totals[key] = forecast_totals.get(key, 0.0) + _num(r.get("chaseableAmount", r["amount"]))

    collect_days = {u for i, u in enumerate(uploads) if i > 0 and start <= u <= end}
    result = {}
    for d in days:
        due_src = due_source.get(d)
        fc_src = forecast_source.get(d)
        collected = empty[d]["collected"] if source == "BANK_STATEMENTS" else (
            collected_totals.get(d, 0.0) if (d in collect_days or d in manual_days) else None)
        result[d] = {
            "due": due_totals.get((due_src, d), 0.0) if due_src else None,
            "dueFrom": due_src.isoformat() if due_src else None,
            "collected": collected,
            "forecast": forecast_totals.get((fc_src, d), 0.0) if fc_src else None,
            "forecastFrom": fc_src.isoformat() if fc_src else None,
        }
    return result

def daily_series(db, user, start: date, end: date, today: date, collection_source: str = "OS") -> dict[date, dict]:
    """Daily due / forecast from OS uploads, with collections sourced from OS or bank credits."""
    source = _collection_source(collection_source)
    series = _ledger_series(db, user, start, end, today, source)
    for v in series.values():
        v["dueEstimated"] = False
        v["collectedFrom"] = ("bank_statements" if source == "BANK_STATEMENTS" else "uploads") if v["collected"] is not None else None
        v["collected"] = round(v["collected"], 2) if v["collected"] is not None else None
        v["savedForecast"] = None
        v["savedRunDate"] = None
        v["forecastEstimated"] = False
    return series


def monthly_totals(series: dict[date, dict], months: list[dict]) -> dict[date, dict]:
    """Sum the daily values for each month. Blank days are skipped and counted."""
    totals = {}
    for month in months:
        t = {"due": 0.0, "collected": 0.0, "forecast": 0.0, "dueDays": 0, "collectedDays": 0, "forecastDays": 0}
        d = month["start"]
        while d <= month["end"]:
            v = series.get(d)
            if v:
                # Add the same whole-rupee values the Daily tab shows, so the month equals the sum of its cells.
                if v["due"] is not None:
                    t["due"] += round(v["due"]); t["dueDays"] += 1
                if v["collected"] is not None:
                    t["collected"] += round(v["collected"]); t["collectedDays"] += 1
                if v["forecast"] is not None:
                    t["forecast"] += round(v["forecast"]); t["forecastDays"] += 1
            d += timedelta(days=1)
        totals[month["start"]] = t
    return totals


def latest_upload_summary(db, user, today: date) -> dict:
    """Coverage and fallback exposure for the latest usable outstanding upload."""
    uploads = upload_days(db)
    latest = max((u for u in uploads if u <= today), default=None)
    empty = {
        "latestUpload": None, "invoices": 0, "amount": 0.0,
        "invoicesWithoutDelay": 0, "amountWithoutDelay": 0.0,
        "customersWithoutDelay": 0, "customersWithDelay": 0,
        "invoicesWithExcelDelay": 0, "invoicesUsingDefaultDelay": 0,
        "amountUsingDefaultDelay": 0.0, "customersWithExcel": 0,
        "customersUsingDefault": 0, "invoicesWithUnverifiedDelay": 0,
        "amountWithUnverifiedDelay": 0.0, "customersWithUnverifiedDelay": 0,
        "defaultDelayDays": DEFAULT_DELAY_DAYS,
    }
    if not latest:
        return empty
    scope, params = _scope(db, user, "l")
    source_expr = _delay_source_expr(db, "l")
    row = _one(db, f'''SELECT COUNT(*) AS invoices, COALESCE(SUM(l.outstanding),0) AS amount,
            COUNT(*) FILTER (WHERE {source_expr}='excel') AS excel_invoices,
            COUNT(*) FILTER (WHERE {source_expr}='default') AS default_invoices,
            COUNT(*) FILTER (WHERE {source_expr}='legacy_unmapped') AS legacy_unmapped_invoices,
            COUNT(*) FILTER (WHERE {source_expr}='legacy_unverified') AS legacy_unverified_invoices,
            COALESCE(SUM(l.outstanding) FILTER (WHERE {source_expr}='default'),0) AS default_amount,
            COALESCE(SUM(l.outstanding) FILTER (WHERE {source_expr}='legacy_unmapped'),0) AS legacy_unmapped_amount,
            COALESCE(SUM(l.outstanding) FILTER (WHERE {source_expr}='legacy_unverified'),0) AS legacy_unverified_amount,
            COUNT(DISTINCT l."customerId") FILTER (WHERE {source_expr}='excel') AS excel_customers,
            COUNT(DISTINCT l."customerId") FILTER (WHERE {source_expr}='default') AS default_customers,
            COUNT(DISTINCT l."customerId") FILTER (WHERE {source_expr}='legacy_unmapped') AS legacy_unmapped_customers,
            COUNT(DISTINCT l."customerId") FILTER (WHERE {source_expr}='legacy_unverified') AS legacy_unverified_customers
        FROM {LEDGER} l WHERE l."asOn"=:d AND {scope}''', {**params, "d": latest})
    return {
        "latestUpload": latest.isoformat(),
        "invoices": int(row["invoices"] or 0),
        "amount": _num(row["amount"]),
        "invoicesWithExcelDelay": int(row["excel_invoices"] or 0),
        "invoicesUsingDefaultDelay": int(row["default_invoices"] or 0),
        "amountUsingDefaultDelay": _num(row["default_amount"]),
        "customersWithExcel": int(row["excel_customers"] or 0),
        "customersUsingDefault": int(row["default_customers"] or 0),
        # Legacy rows can predate the explicit source column / 15-day fallback.
        "invoicesWithoutDelay": int(row["legacy_unmapped_invoices"] or 0),
        "amountWithoutDelay": _num(row["legacy_unmapped_amount"]),
        "customersWithoutDelay": int(row["legacy_unmapped_customers"] or 0),
        "customersWithDelay": int(row["excel_customers"] or 0),
        "invoicesWithUnverifiedDelay": int(row["legacy_unverified_invoices"] or 0),
        "amountWithUnverifiedDelay": _num(row["legacy_unverified_amount"]),
        "customersWithUnverifiedDelay": int(row["legacy_unverified_customers"] or 0),
        "defaultDelayDays": DEFAULT_DELAY_DAYS,
    }


def daily_calendar(db, user, year: int, month: int, settings: dict, today: date, collection_source: str = "OS") -> dict:
    """Shape used by the Daily tab. Field names are unchanged from the previous engine."""
    start = date(year, month, 1)
    end = date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)
    series = daily_series(db, user, start, end, today, collection_source)
    summary = latest_upload_summary(db, user, today)
    excel_row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key LIMIT 1', {"key": EXCEL_SETTING})
    excel_payload = _json(excel_row.get("value") if excel_row else None, {}) or {}
    raw_excel_meta = excel_payload.get("meta", {}) if isinstance(excel_payload, dict) else {}
    excel_meta = raw_excel_meta if isinstance(raw_excel_meta, dict) else {}
    days = []
    for d in sorted(series):
        v = series[d]
        days.append({
            "date": d.isoformat(),
            "dueAmount": round(v["due"]) if v["due"] is not None else None,
            "collectedAmount": round(v["collected"]) if v["collected"] is not None else None,
            "forecastAmount": round(v["forecast"]) if v["forecast"] is not None else None,
            "forecastRunDate": v["forecastFrom"],
            "savedForecastAmount": round(v["savedForecast"]) if v.get("savedForecast") is not None else None,
            "forecastEstimated": bool(v.get("forecastEstimated")),
            "savedForecastRunDate": v.get("savedRunDate"),
            "dueEstimated": bool(v.get("dueEstimated")),
            "collectedFrom": v.get("collectedFrom"),
            "slippedAmount": 0,
            "forecastReconstructed": False,
            "dueReconstructed": False,
            "isPast": d < today,
            "isToday": d == today,
        })
    meta = {
        "latestRunDate": summary["latestUpload"],
        "savedRuns": [],
        "quarantined": quarantined_entries(db, user, 50),
        "latestRunTrigger": "DAILY_OUTSTANDING_UPLOAD" if summary["latestUpload"] else None,
        "latestRunCreatedAt": None,
        "latestRunWindowEnd": None,
        "excelUploadedAt": excel_meta.get("uploadedAt"),
        "excelFilename": excel_meta.get("filename"),
        "customersWithExcel": summary["customersWithExcel"],
        "customersWithRecent": 0,
        "customersUsingDefault": summary["customersUsingDefault"],
        "invoicesUsingDefault": summary["invoicesUsingDefaultDelay"],
        "amountUsingDefault": round(summary["amountUsingDefaultDelay"]),
        "customersStillUnmapped": summary["customersWithoutDelay"],
        "customersWithUnverifiedDelay": summary["customersWithUnverifiedDelay"],
        "invoicesWithUnverifiedDelay": summary["invoicesWithUnverifiedDelay"],
        "amountWithUnverifiedDelay": round(summary["amountWithUnverifiedDelay"]),
        "defaultDelayDays": summary["defaultDelayDays"],
        "paymentPatternSource": f"Customer Average Payment Days Excel matched to a unique database customer by normalized full name (no fuzzy matching); conflicting Excel duplicates or ambiguous database names use the {DEFAULT_DELAY_DAYS}-day fallback. Each upload freezes the delay used for that upload.",
        "historicalFallback": "Due and Forecast always use Outstanding (OS) upload history. Collected uses the selected source: frozen upload reductions / manual payments from OS, or eligible customer credits from bank statements.",
        "collectionSource": _collection_source(collection_source),
    }
    return {"days": days, "settings": settings, "meta": meta}


def forecast_detail_for_day(db, user, day: date, today: date, collection_source: str = "OS") -> dict:
    """Invoice-wise forecast behind one calendar day, with the same source the calendar uses."""
    lines: list[dict] = []
    source = None
    estimated = False
    if table_exists(db):
        uploads = upload_days(db)
        index = bisect.bisect_left(uploads, day)
        src = uploads[index - 1] if index > 0 else None
        if src is not None:
            source = f"Upload dated {src.isoformat()}"
            scope_l, params_l = _scope(db, user, "l")
            delay_source_expr = _delay_source_expr(db, "l")
            rows = _rows(db, f'''
                WITH dd AS (SELECT DISTINCT "asOn" AS a FROM {LEDGER}), ud AS (SELECT a, LAG(a) OVER (ORDER BY a) AS prev FROM dd)
                SELECT l."customerId" AS cid,l."customerName" AS cname,l."invoiceNumber" AS num,l."dueDate" AS due,
                       l."dueDate" AS due_on,l.outstanding AS amount,ROUND(l."avgDays")::int AS delay,
                       {delay_source_expr} AS delay_source,
                       (l."dueDate" + ROUND(l."avgDays")::int) AS base
                FROM {LEDGER} l
                JOIN ud ON ud.a = l."asOn"
                LEFT JOIN {LEDGER} pl ON pl."asOn" = ud.prev AND pl."customerId" = l."customerId"
                                     AND pl."invoiceKey" = l."invoiceKey"
                WHERE l."asOn" = :src AND l."avgDays" IS NOT NULL AND l."dueDate" IS NOT NULL AND {scope_l}
                  AND (CASE WHEN l."dueDate" + ROUND(l."avgDays")::int > l."asOn"
                            THEN l."dueDate" + ROUND(l."avgDays")::int ELSE l."asOn" + 1 END) = :day
                  AND (l."dueDate" + ROUND(l."avgDays")::int > l."asOn"
                       OR (ud.prev IS NULL AND :baseline)
                       OR (ud.prev IS NOT NULL AND (pl.id IS NULL OR pl."avgDays" IS NULL
                           OR pl."dueDate" + ROUND(pl."avgDays")::int > ud.prev)))
                ORDER BY l.outstanding DESC''', {**params_l, "src": src, "day": day, "baseline": baseline_overdue_included(db)})
            if src == max((u for u in uploads if u <= today), default=None):
                _adjust_rows_for_active_holds(db, rows)
            for r in rows:
                delay_source = r.get("delay_source") or "legacy_unmapped"
                if delay_source == "excel":
                    basis = "Excel average days after due date"
                elif delay_source == "default":
                    basis = f"{DEFAULT_DELAY_DAYS}-day default after due date"
                elif delay_source == "legacy_unverified":
                    basis = "Previously stored delay (original source not recorded)"
                else:
                    basis = "Legacy forecast source"
                if not (r["base"] and r["base"] > src):
                    basis = "Late: first day late (predicted the day after)"
                lines.append({"customerName": r["cname"], "invoiceNumber": r["num"],
                              "dueDate": r["due"].isoformat() if r["due"] else None,
                              "outstanding": round(_num(r.get("chaseableAmount", r["amount"])), 2), "delayDays": int(r["delay"] or 0),
                              "predictedDate": day.isoformat(),
                              "delaySource": delay_source, "basis": basis})
    # Build the three invoice-level breakdowns shown when a calendar date is opened.
    # KPI totals come from daily_series so they match the calendar cells.
    due_lines: list[dict] = []
    collected_lines: list[dict] = []
    due_source = None
    collected_source = None
    uploads = upload_days(db) if table_exists(db) else []
    latest_known = max((u for u in uploads if u <= today), default=None)

    # Due: same upload-selection rule as _ledger_series.
    due_src = day if day in uploads else (latest_known if day > today else None)
    if due_src is not None:
        due_source = f"Outstanding upload dated {due_src.isoformat()}"
        scope_l, params_l = _scope(db, user, "l")
        due_rows = _rows(db, f'''SELECT l."customerId" AS cid,l."customerName" AS cname,l."invoiceNumber" AS num,
                    l."dueDate" AS due,l."dueDate" AS due_on,l.outstanding AS amount
                FROM {LEDGER} l WHERE l."asOn"=:src AND l."dueDate" IS NOT NULL AND {scope_l}
                ORDER BY l."customerId",l."dueDate",l."invoiceNumber"''', {**params_l, "src": due_src})
        if due_src == latest_known:
            _adjust_rows_for_active_holds(db, due_rows)
        for r in due_rows:
            if r["due"] != day:
                continue
            due_lines.append({"customerName": r["cname"], "invoiceNumber": r["num"],
                              "dueDate": r["due"].isoformat() if r["due"] else None,
                              "outstanding": round(_num(r.get("chaseableAmount", r["amount"]))),
                              "basis": "Outstanding at the daily upload, less active bank-backed payment holds"})

    selected_collection_source = _collection_source(collection_source)
    if selected_collection_source == "BANK_STATEMENTS":
        receipt_exists = bool(_one(db, "SELECT to_regclass('recon.receipt') IS NOT NULL AS ok")["ok"])
        if receipt_exists:
            scope_r, params_r = _scope(db, user, "r")
            for r in _rows(db, f'''SELECT r."customerName" AS cname, r.amount, r.utr, r.bank, r.particulars
                    FROM recon.receipt r WHERE r."receiptDate"=:day AND r.excluded=false
                      AND r.status <> 'REJECTED' AND COALESCE(r."salespersonStatus",'PENDING') <> 'REJECTED'
                      AND r."customerKey" IS NOT NULL AND {scope_r}
                    ORDER BY r.amount DESC, r."customerName"''', {**params_r, "day": day}):
                collected_lines.append({"customerName": r["cname"], "invoiceNumber": None, "dueDate": None,
                                        "outstanding": round(_num(r["amount"])), "utr": r["utr"], "bank": r["bank"],
                                        "basis": "Customer credit in bank statement", "narration": r["particulars"]})
            if collected_lines:
                collected_source = "Bank statement credits"
        quarantined = []
    else:
        if _entries_exist(db):
            scope_e, params_e = _scope(db, user, "e")
            for r in _rows(db, f'''SELECT e.kind, e."customerName" AS cname, e."invoiceNumber" AS num, e."dueDate" AS due,
                        e.amount, e.note
                    FROM {ENTRIES} e WHERE e."asOn"=:day AND e.kind IN ('UPLOAD','MANUAL') AND {scope_e}
                    ORDER BY e.amount DESC, e."customerName", e."invoiceNumber"''', {**params_e, "day": day}):
                collected_lines.append({"customerName": r["cname"], "invoiceNumber": r["num"],
                                        "dueDate": r["due"].isoformat() if r["due"] else None,
                                        "outstanding": round(_num(r["amount"])),
                                        "basis": "Manual payment entry" if r["kind"] == "MANUAL" else "Reduction between outstanding uploads"})
            if collected_lines:
                kinds = {l["basis"] for l in collected_lines}
                collected_source = "Frozen upload reductions" + (" + manual payments" if "Manual payment entry" in kinds else "") \
                    if "Reduction between outstanding uploads" in kinds else "Manual payments"
            quarantined = [r for r in quarantined_entries(db, user, 500) if r["asOn"] == day.isoformat()]
        else:
            quarantined = []

    daily_value = daily_series(db, user, day, day, today, selected_collection_source).get(day, {})
    due_total = round(daily_value["due"]) if daily_value.get("due") is not None else 0
    collected_total = round(daily_value["collected"]) if daily_value.get("collected") is not None else 0
    forecast_total = round(sum(x["outstanding"] for x in lines))
    return {
        "date": day.isoformat(), "source": source, "estimated": estimated,
        "total": forecast_total, "lines": lines,
        "kpis": {"due": due_total, "collected": collected_total, "forecast": forecast_total},
        "dueSource": due_source, "collectedSource": collected_source,
        "dueLines": due_lines, "collectedLines": collected_lines,
        "forecastLines": lines,
        "quarantinedLines": quarantined,
    }

