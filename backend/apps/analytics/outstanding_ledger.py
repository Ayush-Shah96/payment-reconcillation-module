"""Customer-delay-driven collections forecast built from outstanding uploads.

Inputs
- Daily outstanding uploads, persisted invoice-by-invoice in OutstandingLedger.
- Customer Average Payment Days Excel, resolved conservatively to Customer IDs.

Forecast assumptions
- Every upload freezes each invoice's payment-delay assumption. A valid,
  unambiguous Excel match is tagged ``excel``; missing, duplicate-conflicting,
  or ambiguous matches use the explicit 15-calendar-day default and are tagged
  ``default``. Replacing the workbook restamps only the latest upload; earlier
  upload assumptions remain unchanged.
- Due(d) groups the current outstanding from the upload dated d by contractual
  due date. For future dates it uses the latest upload. Historical days without
  an upload may be estimated from invoices and recorded payments.
- Forecast(d) uses the latest upload strictly before d. An invoice is assigned
  to due date + its frozen delay when that date is still ahead; if the expected
  date is already past at upload time, the remaining balance is forecast once
  on the day after the first upload that observes it overdue.
- Collected(d) on an upload date is the reduction in outstanding since the
  previous upload (a disappearing invoice counts in full; increases/new
  invoices do not offset reductions). Where upload comparisons are unavailable,
  recorded snapshot-inferred payments and approved reconciliation receipts can
  fill historical dates. This is a recorded/reconciled collections measure,
  not necessarily a bank-verified cash total.

The forecast timing model does not infer payment delays from Payment history.
Payment and reconciliation records are used only for historical Collected and
for rebuilding legacy dates that have no forecast upload. Read endpoints do not
write to the database.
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
]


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


def ensure_ledger(db) -> None:
    """Create/extend the upload ledger. Called only from explicit write paths."""
    for statement in _DDL:
        db.execute(text(statement))


def _profiles_for_ledger(db) -> tuple[dict[str, dict], dict]:
    return load_customer_delay_profiles(db, DEFAULT_DELAY_DAYS)


def record_day(db, as_on: date, lines: list[dict], snapshot_id: str | None) -> dict:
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
    rows = list(merged.values())
    db.execute(text(f'DELETE FROM {LEDGER} WHERE "asOn"=:d'), {"d": as_on})
    if rows:
        db.execute(text(f'''INSERT INTO {LEDGER} (id,"asOn","customerId","customerName","invoiceKey","invoiceNumber",
            "dueDate",outstanding,"avgDays","avgDaysSource",salesman,"snapshotId")
            VALUES (:id,:asOn,:customerId,:customerName,:invoiceKey,:invoiceNumber,:dueDate,:outstanding,
            :avgDays,:avgDaysSource,:salesman,:snapshotId)'''), rows)
    excel_rows = [r for r in rows if r["avgDaysSource"] == "excel"]
    default_rows = [r for r in rows if r["avgDaysSource"] == "default"]
    return {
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
    }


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


def _ledger_series(db, user, start: date, end: date, today: date) -> dict[date, dict]:
    """Due, Collected and Forecast for every day from start to end (inclusive)."""
    days = [start + timedelta(n) for n in range((end - start).days + 1)]
    empty = {d: {"due": None, "dueFrom": None, "collected": None, "forecast": None, "forecastFrom": None} for d in days}
    if not table_exists(db):
        return empty

    uploads = upload_days(db)
    upload_set = set(uploads)
    latest_known = max((u for u in uploads if u <= today), default=None)

    # Due source: the upload dated d, or the latest upload for future days.
    due_source = {}
    for d in days:
        if d in upload_set:
            due_source[d] = d
        elif d > today and latest_known:
            due_source[d] = latest_known

    # Forecast source: the latest upload strictly before d.
    forecast_source = {}
    for d in days:
        index = bisect.bisect_left(uploads, d)
        forecast_source[d] = uploads[index - 1] if index > 0 else None

    scope_l, params_l = _scope(db, user, "l")
    due_totals = {}
    sources = sorted({s for s in due_source.values()})
    if sources:
        for r in _rows(db, f'''SELECT l."asOn" AS src, l."dueDate" AS due_on, SUM(l.outstanding) AS amount
                FROM {LEDGER} l
                WHERE l."asOn"=ANY(:srcs) AND l."dueDate" BETWEEN :start AND :end AND {scope_l}
                GROUP BY 1,2''', {**params_l, "srcs": sources, "start": start, "end": end}):
            due_totals[(r["src"], r["due_on"])] = _num(r["amount"])

    scope_p, params_p = _scope(db, user, "p")
    collected_totals = {}
    for r in _rows(db, f'''
            WITH ordered AS (
                SELECT d, LAG(d) OVER (ORDER BY d) AS prev
                FROM (SELECT DISTINCT "asOn" AS d FROM {LEDGER}) s)
            SELECT o.d AS day, SUM(GREATEST(0, p.outstanding - COALESCE(c.outstanding, 0))) AS amount
            FROM ordered o
            JOIN {LEDGER} p ON p."asOn" = o.prev
            LEFT JOIN {LEDGER} c ON c."asOn" = o.d AND c."customerId" = p."customerId"
                                 AND c."invoiceKey" = p."invoiceKey"
            WHERE o.d BETWEEN :start AND :end AND o.prev IS NOT NULL AND {scope_p}
            GROUP BY o.d''', {**params_p, "start": start, "end": end}):
        collected_totals[r["day"]] = _num(r["amount"])

    fc_sources = sorted({s for s in forecast_source.values() if s})
    forecast_totals = {}
    if fc_sources:
        # Each invoice is forecast once. Predicted on its due date plus delay; if that is already past on the
        # upload date, it is predicted for the day after that upload, but only on the first upload where it is
        # late. Later uploads do not forecast it again, so one balance is not counted every day.
        for r in _rows(db, f'''
                WITH dd AS (SELECT DISTINCT "asOn" AS a FROM {LEDGER}), ud AS (SELECT a, LAG(a) OVER (ORDER BY a) AS prev FROM dd)
                SELECT x.src, x.pdate, SUM(x.amount) AS amount FROM (
                    SELECT l."asOn" AS src,
                           CASE WHEN l."dueDate" + ROUND(l."avgDays")::int > l."asOn"
                                THEN l."dueDate" + ROUND(l."avgDays")::int
                                ELSE l."asOn" + 1 END AS pdate,
                           l.outstanding AS amount
                    FROM {LEDGER} l
                    JOIN ud ON ud.a = l."asOn"
                    LEFT JOIN {LEDGER} pl ON pl."asOn" = ud.prev AND pl."customerId" = l."customerId"
                                         AND pl."invoiceKey" = l."invoiceKey"
                    WHERE l."asOn"=ANY(:srcs) AND l."avgDays" IS NOT NULL AND l."dueDate" IS NOT NULL
                      AND {scope_l}
                      AND (l."dueDate" + ROUND(l."avgDays")::int > l."asOn"
                           OR ud.prev IS NULL OR pl.id IS NULL OR pl."avgDays" IS NULL
                           OR pl."dueDate" + ROUND(pl."avgDays")::int > ud.prev)) x
                WHERE x.pdate BETWEEN :start AND :end
                GROUP BY 1,2''', {**params_l, "srcs": fc_sources, "start": start, "end": end}):
            forecast_totals[(r["src"], r["pdate"])] = _num(r["amount"])

    result = {}
    for d in days:
        due_src = due_source.get(d)
        fc_src = forecast_source.get(d)
        result[d] = {
            "due": due_totals.get((due_src, d), 0.0) if due_src else None,
            "dueFrom": due_src.isoformat() if due_src else None,
            "collected": (collected_totals.get(d, 0.0) if (d in upload_set and fc_src) else None),
            "forecast": forecast_totals.get((fc_src, d), 0.0) if fc_src else None,
            "forecastFrom": fc_src.isoformat() if fc_src else None,
        }
    return result


def _history_scope(db, user):
    names = _visible_salesman_names(db, user)
    if names is None:
        return "TRUE", {}
    if not names:
        return "FALSE", {}
    return "lower(COALESCE(i.\"extraFields\"->>'Salesman','')) = ANY(:hnames)", {"hnames": [n.lower() for n in names]}


def payments_collected_by_day(db, user, start: date, end: date):
    """Recorded collections per day: invoices that dropped out of an upload (SNAPSHOT_INFERRED).
    Manual 'marked paid' entries are not counted. Returns (per-day map, first recorded payment date)."""
    scope_sql, scope_params = _history_scope(db, user)
    first = _one(db, "SELECT MIN(p.\"paymentDate\")::date AS d FROM public.\"Payment\" p WHERE p.source='SNAPSHOT_INFERRED'")["d"]
    rows = _rows(db, f'''SELECT p."paymentDate"::date AS d, SUM(p.amount) AS amount
            FROM public."Payment" p JOIN public."Invoice" i ON i.id = p."invoiceId"
            WHERE p.source='SNAPSHOT_INFERRED' AND p."paymentDate"::date BETWEEN :start AND :end AND {scope_sql}
            GROUP BY 1''', {**scope_params, "start": start, "end": end})
    return {r["d"]: _num(r["amount"]) for r in rows}, first


def due_estimate_by_day(db, user, start: date, end: date):
    """Estimated Due per day: invoices whose due date is that day and that were still open then.
    A paid invoice counts as closed from its last dropped-out payment (or its last update if none).
    Set-based: Payment is aggregated once, so the query does not scan it per invoice."""
    scope_sql, scope_params = _history_scope(db, user)
    first_invoice = _one(db, 'SELECT MIN(i."invoiceDate")::date AS d FROM public."Invoice" i')["d"]
    rows = _rows(db, f'''WITH due_inv AS (
            SELECT i.id, i."dueDate"::date AS d, i."invoiceAmount" AS amt, i."isPaid" AS is_paid,
                   i."updatedAt"::date AS upd
            FROM public."Invoice" i
            WHERE i."dueDate"::date BETWEEN :start AND :end
              AND i."invoiceDate"::date <= i."dueDate"::date
              AND {scope_sql}
        ), pay AS (
            SELECT p."invoiceId" AS iid,
                   SUM(p.amount) FILTER (WHERE p."paymentDate"::date <= di.d) AS paid_by_due,
                   MAX(p."paymentDate"::date) FILTER (WHERE p.source='SNAPSHOT_INFERRED') AS last_drop
            FROM public."Payment" p JOIN due_inv di ON di.id = p."invoiceId"
            GROUP BY p."invoiceId"
        )
        SELECT di.d AS d, SUM(GREATEST(0, di.amt - COALESCE(pay.paid_by_due, 0))) AS amount
        FROM due_inv di LEFT JOIN pay ON pay.iid = di.id
        WHERE NOT (di.is_paid AND COALESCE(pay.last_drop, di.upd) <= di.d)
        GROUP BY di.d''', {**scope_params, "start": start, "end": end})
    return {r["d"]: _num(r["amount"]) for r in rows}, first_invoice


def _runs_table_exists(db) -> bool:
    """True only when both related saved-forecast extension tables exist."""
    return bool(_one(db, """SELECT
        to_regclass('public."CollectionsForecastRun"') IS NOT NULL
        AND to_regclass('public."CollectionsForecastLine"') IS NOT NULL AS ok""")["ok"])


def saved_forecast_by_day(db, user, start: date, end: date):
    """Forecast saved by earlier runs. Each day uses the latest run dated on or before it.
    Only administrators see saved runs (they are not split by salesman)."""
    if user.get("role") == "SALESMAN" or not _runs_table_exists(db):
        return {}
    runs = _rows(db, 'SELECT id, "runDate" AS run_date FROM public."CollectionsForecastRun" ORDER BY "runDate", "createdAt"')
    if not runs:
        return {}
    run_dates = [r["run_date"] for r in runs]
    cache, result = {}, {}
    for offset in range((end - start).days + 1):
        d = start + timedelta(days=offset)
        index = bisect.bisect_right(run_dates, d) - 1
        if index < 0:
            continue
        run = runs[index]
        if run["id"] not in cache:
            cache[run["id"]] = {r["d"]: _num(r["amount"]) for r in _rows(db,
                'SELECT "predictedDate"::date AS d, SUM(amount) AS amount FROM public."CollectionsForecastLine" '
                'WHERE "runId"=:rid AND kind=\'FORECAST\' AND "predictedDate" BETWEEN :start AND :end GROUP BY 1',
                {"rid": run["id"], "start": start, "end": end})}
        if d in cache[run["id"]]:
            result[d] = (cache[run["id"]][d], run["run_date"].isoformat())
    return result


def saved_runs(db, user) -> list[dict]:
    if user.get("role") == "SALESMAN" or not _runs_table_exists(db):
        return []
    return [{"runDate": r["run_date"].isoformat(), "trigger": r["trigger"], "invoiceCount": int(r["invoices"] or 0),
             "createdAt": r["created"].isoformat() if r["created"] else None}
            for r in _rows(db, 'SELECT "runDate" AS run_date, trigger, "invoiceCount" AS invoices, "createdAt" AS created FROM public."CollectionsForecastRun" ORDER BY "runDate", "createdAt"')]


def rebuilt_forecast_by_day(db, user, days: set[date]) -> dict[date, float]:
    lines = rebuilt_forecast_lines(db, user, days)
    return {d: round(sum(x["outstanding"] for x in items), 2) for d, items in lines.items()}


def rebuilt_forecast_lines(db, user, days: set[date]) -> dict[date, list[dict]]:
    """Forecast for past days that have no upload, rebuilt from invoices and recorded payments.

    Same rule as the upload forecast: an invoice open at the end of the previous day is predicted on its due
    date plus the customer's average delay. If that is already past, it is predicted once, on the day after
    the first day it became late. Customers without an unambiguous Excel match use the 15-day fallback.
    """
    if not days:
        return {}
    profiles, _ = _profiles_for_ledger(db)
    scope_sql, scope_params = _history_scope(db, user)
    end = max(days)
    invoices = _rows(db, f'''SELECT i.id, i."customerId" AS customer_id, i."invoiceNumber" AS num, i."invoiceAmount" AS amt, i."dueDate"::date AS due, i."invoiceDate"::date AS idate,
            i."isPaid" AS is_paid, i."updatedAt"::date AS upd, c.name AS cname
        FROM public."Invoice" i LEFT JOIN public."Customer" c ON c.id = i."customerId"
        WHERE i."dueDate" IS NOT NULL AND i."invoiceDate"::date <= :end AND {scope_sql}''', {**scope_params, "end": end})
    drops: dict = {}
    for r in _rows(db, '''SELECT p."invoiceId" AS iid, p."paymentDate"::date AS d, p.amount AS amount
            FROM public."Payment" p WHERE p.source='SNAPSHOT_INFERRED' AND p."paymentDate"::date <= :end''', {"end": end}):
        drops.setdefault(r["iid"], []).append((r["d"], _num(r["amount"])))

    result: dict[date, list[dict]] = {}
    for inv in invoices:
        amount = _num(inv["amt"])
        profile = profiles.get(str(inv["customer_id"])) or {
            "averageDaysToPay": float(DEFAULT_DELAY_DAYS), "source": "default"
        }
        delay = float(profile["averageDaysToPay"])
        delay_days = int(math.floor(delay + 0.5))
        if amount <= 0 or inv["due"] is None:
            continue
        due_base = inv["due"] + timedelta(days=delay_days)
        events = drops.get(inv["id"], [])
        closed_at = max((d for d, _ in events), default=None) or inv["upd"]
        for d in days:
            # Same rule as the upload forecast: predicted on its due base if that is after the day before,
            # otherwise (late) only on the first day it became late, i.e. the day after a base one day earlier.
            if d <= inv["idate"] or not (due_base == d or due_base == d - timedelta(days=1)):
                continue
            x = d - timedelta(days=1)
            if inv["is_paid"] and closed_at <= x:
                continue
            outstanding = amount - sum(a for dd, a in events if dd <= x)
            if outstanding <= 0.004:
                continue
            result.setdefault(d, []).append({
                "customerName": inv["cname"], "invoiceNumber": inv["num"], "dueDate": inv["due"].isoformat(),
                "outstanding": round(outstanding, 2), "delayDays": delay_days,
                "delaySource": profile.get("source", "default"),
                "predictedDate": d.isoformat(),
                "basis": "Due date plus delay" if due_base == d else "Late: first day late (predicted the day after)"})
    return result


def daily_series(db, user, start: date, end: date, today: date) -> dict[date, dict]:
    """Due, Collected and Forecast per day.

    Upload-based values come first. Where a day has no upload, database history fills the gap:
    Due is an estimate from invoice due dates, and Collected is the recorded payments for that day.
    Approved bank receipts from the Reconcillation tab are added to Collected on their receipt date.
    The forecast saved by the run in effect that day is returned as savedForecast.
    """
    from apps.reconciliation.store import approved_totals
    series = _ledger_series(db, user, start, end, today)
    scope_sql, scope_params = _scope(db, user, "r")
    approved = approved_totals(db, user, scope_sql, scope_params, start, end)
    paid_map, first_paid = payments_collected_by_day(db, user, start, end)
    due_map, first_invoice = due_estimate_by_day(db, user, start, end)
    saved = saved_forecast_by_day(db, user, start, end)
    for d, v in series.items():
        v["dueEstimated"] = False
        v["collectedFrom"] = "uploads" if v["collected"] is not None else None
        if v["due"] is None and d < today and (first_invoice is None or d >= first_invoice):
            v["due"] = due_map.get(d, 0.0)
            v["dueEstimated"] = True
        base = v["collected"]
        if base is None and d <= today and first_paid is not None and d >= first_paid:
            base = paid_map.get(d, 0.0)
            v["collectedFrom"] = "payments"
        extra = approved.get(d)
        if extra:
            base = (base or 0.0) + extra
            v["collectedFrom"] = f"{v['collectedFrom']}+receipts" if v["collectedFrom"] else "receipts"
        v["collected"] = round(base, 2) if base is not None else None
        amount, run_date = saved.get(d, (None, None))
        v["savedForecast"] = round(amount, 2) if amount is not None else None
        v["savedRunDate"] = run_date
        # Days before the first ledger upload have no upload-based forecast. Use the forecast the
        # saved run made for that day, so past days still show what was forecast at the time.
        if v["forecast"] is None and amount is not None:
            v["forecast"] = amount
            v["forecastFrom"] = f"saved run {run_date}"
        v["forecastEstimated"] = bool(v["forecastFrom"] and v["forecastFrom"].startswith("saved run"))
    # Still blank past days: rebuild the forecast from the database (an estimate, see rebuilt_forecast_by_day).
    missing = {d for d, v in series.items() if v["forecast"] is None and d <= today and (first_invoice is None or d >= first_invoice)}
    if missing:
        rebuilt = rebuilt_forecast_by_day(db, user, missing)
        for d in missing:
            series[d]["forecast"] = rebuilt.get(d, 0.0)
            series[d]["forecastFrom"] = "rebuilt from database"
            series[d]["forecastEstimated"] = True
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


def daily_calendar(db, user, year: int, month: int, settings: dict, today: date) -> dict:
    """Shape used by the Daily tab. Field names are unchanged from the previous engine."""
    start = date(year, month, 1)
    end = date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)
    series = daily_series(db, user, start, end, today)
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
        "savedRuns": saved_runs(db, user),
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
        "historicalFallback": "Due uses the matching outstanding upload (latest upload for future dates), with invoice/payment estimates for historical dates without uploads. Collected uses outstanding reductions on upload dates; recorded snapshot-inferred payments and approved bank receipts may fill historical gaps. Forecast uses the latest upload before each day, so stamped delay assumptions remain fixed.",
    }
    return {"days": days, "settings": settings, "meta": meta}


def forecast_detail_for_day(db, user, day: date, today: date) -> dict:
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
                SELECT l."customerName" AS cname, l."invoiceNumber" AS num, l."dueDate" AS due, l.outstanding AS amount,
                       ROUND(l."avgDays")::int AS delay,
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
                       OR ud.prev IS NULL OR pl.id IS NULL OR pl."avgDays" IS NULL
                       OR pl."dueDate" + ROUND(pl."avgDays")::int > ud.prev)
                ORDER BY l.outstanding DESC''', {**params_l, "src": src, "day": day})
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
                              "outstanding": round(_num(r["amount"]), 2), "delayDays": int(r["delay"] or 0),
                              "predictedDate": day.isoformat(),
                              "delaySource": delay_source, "basis": basis})
    if source is None and user.get("role") != "SALESMAN" and _runs_table_exists(db):
        runs = _rows(db, 'SELECT id, "runDate" AS run_date FROM public."CollectionsForecastRun" WHERE "runDate" <= :d ORDER BY "runDate" DESC, "createdAt" DESC LIMIT 1', {"d": day})
        if runs:
            source = f"Saved run {runs[0]['run_date'].isoformat()}"
            estimated = True
            for r in _rows(db, '''SELECT c.name AS cname, i."invoiceNumber" AS num, l."dueDate" AS due, l.amount AS amount
                    FROM public."CollectionsForecastLine" l
                    LEFT JOIN public."Invoice" i ON i.id = l."invoiceId"
                    LEFT JOIN public."Customer" c ON c.id = l."customerId"
                    WHERE l."runId"=:rid AND l.kind='FORECAST' AND l."predictedDate"::date=:d
                    ORDER BY l.amount DESC''', {"rid": runs[0]["id"], "d": day}):
                lines.append({"customerName": r["cname"], "invoiceNumber": r["num"],
                              "dueDate": r["due"].isoformat() if r["due"] else None,
                              "outstanding": round(_num(r["amount"]), 2), "delayDays": None,
                              "predictedDate": day.isoformat(), "basis": "Saved by an earlier run"})
    if source is None and day <= today:
        source = "Rebuilt from the database (no upload for earlier days)"
        estimated = True
        lines = rebuilt_forecast_lines(db, user, {day}).get(day, [])
        lines.sort(key=lambda x: -x["outstanding"])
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
        for r in _rows(db, f'''SELECT l."customerName" AS cname, l."invoiceNumber" AS num,
                    l."dueDate" AS due, l.outstanding AS amount
                FROM {LEDGER} l
                WHERE l."asOn"=:src AND l."dueDate"=:day AND {scope_l}
                ORDER BY l.outstanding DESC, l."customerName", l."invoiceNumber"''',
                {**params_l, "src": due_src, "day": day}):
            due_lines.append({"customerName": r["cname"], "invoiceNumber": r["num"],
                              "dueDate": r["due"].isoformat() if r["due"] else None,
                              "outstanding": round(_num(r["amount"])),
                              "basis": "Outstanding at the daily upload"})

    # Historical dates without an upload use the same invoice/payment estimate as Due in daily_series.
    if due_src is None and day <= today:
        due_source = "Estimated from invoices and recorded payments"
        history_scope, history_params = _history_scope(db, user)
        due_rows = _rows(db, f'''WITH due_inv AS (
                SELECT i.id, i."invoiceNumber" AS num, i."dueDate"::date AS due,
                       i."invoiceAmount" AS amt, i."isPaid" AS is_paid,
                       i."updatedAt"::date AS upd, c.name AS cname
                FROM public."Invoice" i
                LEFT JOIN public."Customer" c ON c.id=i."customerId"
                WHERE i."dueDate"::date=:day AND i."invoiceDate"::date<=i."dueDate"::date
                  AND {history_scope}
            ), pay AS (
                SELECT p."invoiceId" AS iid,
                       SUM(p.amount) FILTER (WHERE p."paymentDate"::date<=:day) AS paid_by_due,
                       MAX(p."paymentDate"::date) FILTER (WHERE p.source='SNAPSHOT_INFERRED') AS last_drop
                FROM public."Payment" p JOIN due_inv di ON di.id=p."invoiceId"
                GROUP BY p."invoiceId"
            )
            SELECT di.cname, di.num, di.due,
                   GREATEST(0, di.amt-COALESCE(pay.paid_by_due,0)) AS amount
            FROM due_inv di LEFT JOIN pay ON pay.iid=di.id
            WHERE NOT (di.is_paid AND COALESCE(pay.last_drop,di.upd)<=:day)
              AND GREATEST(0, di.amt-COALESCE(pay.paid_by_due,0))>0
            ORDER BY amount DESC, di.cname, di.num''',
            {**history_params, "day": day})
        for r in due_rows:
            due_lines.append({"customerName": r["cname"], "invoiceNumber": r["num"],
                              "dueDate": r["due"].isoformat() if r["due"] else None,
                              "outstanding": round(_num(r["amount"])),
                              "basis": "Estimated outstanding on due date"})

    # Collected: when there are two uploads, show the reduction invoice by invoice.
    if day in uploads:
        index = bisect.bisect_left(uploads, day)
        prev_day = uploads[index - 1] if index > 0 else None
        if prev_day:
            collected_source = f"Outstanding reduction since {prev_day.isoformat()} upload"
            scope_l, params_l = _scope(db, user, "l")
            rows = _rows(db, f'''SELECT p."customerName" AS cname, p."invoiceNumber" AS num,
                       p."dueDate" AS due,
                       GREATEST(0, p.outstanding-COALESCE(c.outstanding,0)) AS amount
                FROM {LEDGER} p
                LEFT JOIN {LEDGER} c ON c."asOn"=:day AND c."customerId"=p."customerId"
                                     AND c."invoiceKey"=p."invoiceKey"
                WHERE p."asOn"=:prev AND {scope_l}
                  AND GREATEST(0,p.outstanding-COALESCE(c.outstanding,0))>0
                ORDER BY amount DESC, p."customerName", p."invoiceNumber"''',
                {**params_l, "day": day, "prev": prev_day})
            for r in rows:
                collected_lines.append({"customerName": r["cname"], "invoiceNumber": r["num"],
                                        "dueDate": r["due"].isoformat() if r["due"] else None,
                                        "outstanding": round(_num(r["amount"])),
                                        "basis": "Reduction between outstanding uploads"})

    # On days whose collection KPI comes from recorded payments, expose those payment rows.
    if not collected_lines and day <= today:
        history_scope, history_params = _history_scope(db, user)
        payment_rows = _rows(db, f'''SELECT c.name AS cname, i."invoiceNumber" AS num,
                    i."dueDate"::date AS due, SUM(p.amount) AS amount
                FROM public."Payment" p
                JOIN public."Invoice" i ON i.id=p."invoiceId"
                LEFT JOIN public."Customer" c ON c.id=i."customerId"
                WHERE p.source='SNAPSHOT_INFERRED' AND p."paymentDate"::date=:day
                  AND {history_scope}
                GROUP BY c.name, i."invoiceNumber", i."dueDate"
                ORDER BY SUM(p.amount) DESC, c.name, i."invoiceNumber"''',
                {**history_params, "day": day})
        if payment_rows:
            collected_source = "Recorded invoice payments"
        for r in payment_rows:
            collected_lines.append({"customerName": r["cname"], "invoiceNumber": r["num"],
                                    "dueDate": r["due"].isoformat() if r["due"] else None,
                                    "outstanding": round(_num(r["amount"])),
                                    "basis": "Recorded collection"})
    # Approved bank receipts contribute to Collected regardless of whether the day also has
    # an upload-based invoice reduction.
    if day <= today:
        from apps.reconciliation.store import table_exists as receipts_table_exists
        if receipts_table_exists(db):
            receipt_scope, receipt_params = _scope(db, user, "r")
            receipt_rows = _rows(db, f'''SELECT r."companyName" AS cname,
                        COALESCE(r."allocatedInvoiceNumber",r."invoiceRefs") AS num,
                        r.amount, r."receiptDate" AS receipt_date
                    FROM public."PaymentReceipt" r
                    WHERE r.status='APPROVED' AND r."receiptDate"=:day AND {receipt_scope}
                    ORDER BY r.amount DESC''', {**receipt_params, "day": day})
            if receipt_rows and not collected_source:
                collected_source = "Approved bank receipts"
            for r in receipt_rows:
                collected_lines.append({"customerName": r["cname"], "invoiceNumber": r["num"],
                                        "dueDate": None,
                                        "outstanding": round(_num(r["amount"])),
                                        "basis": "Approved bank receipt"})

    daily_value = daily_series(db, user, day, day, today).get(day, {})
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
    }

