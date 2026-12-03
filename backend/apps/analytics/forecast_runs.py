"""Stored forecast runs for the daily calendar.

A run is a dated bulletin built from the open invoices, the customer payment
pattern and the Excel average as they stand on the run date. Runs are written
once and never edited. The calendar shows, for each day, the latest run dated
on or before that day, so a past day keeps the forecast it was first given.

Each run stores immutable invoice-level DUE, FORECAST and verified COLLECTED lines.
New uploads create new versions; the calendar uses the newest version applicable
on each date without changing earlier dates.
"""
from __future__ import annotations

from datetime import date, timedelta
from threading import Lock

from sqlalchemy import text

from apps.analytics.routes import _forecast_source_data, _forecast_invoice_predictions, _as_date
from apps.legacy_api.common import _id, _rows, _one, _json, _num, _customer_scope_sql, business_today

WINDOW_DAYS = 31      # a run covers its run date up to 31 days ahead
RETENTION_DAYS = 365  # preserve one year of immutable daily forecast history

_tables_ready = False
_tables_ready_lock = Lock()


_DDL_LOCK_KEY = 874215_1202  # arbitrary constant: serialises table creation across concurrent requests and workers


def _forecast_tables_exist(db):
    return bool(db.execute(text(
        "SELECT to_regclass('public.\"CollectionsForecastRun\"') IS NOT NULL "
        "AND to_regclass('public.\"CollectionsForecastLine\"') IS NOT NULL")).scalar())


def _ensure_forecast_tables_unlocked(db):
    """Create/upgrade immutable forecast storage safely on existing installations."""
    global _tables_ready
    if _tables_ready:
        return
    db.execute(text('''CREATE TABLE IF NOT EXISTS public."CollectionsForecastRun" (
        id text PRIMARY KEY,
        "runDate" date NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "createdById" text,
        "trigger" text NOT NULL,
        "snapshotId" text,
        "windowEnd" date NOT NULL,
        "invoiceCount" integer NOT NULL DEFAULT 0,
        "excelRecordCount" integer NOT NULL DEFAULT 0,
        "customersWithExcel" integer NOT NULL DEFAULT 0,
        "customersWithRecent" integer NOT NULL DEFAULT 0,
        "customersUsingDefault" integer NOT NULL DEFAULT 0,
        "excelUploadedAt" text,
        "collectionsCaptured" boolean NOT NULL DEFAULT false,
        "historicalCaptured" boolean NOT NULL DEFAULT false)'''))
    db.execute(text('''ALTER TABLE public."CollectionsForecastRun"
        ADD COLUMN IF NOT EXISTS "collectionsCaptured" boolean NOT NULL DEFAULT false'''))
    db.execute(text('''ALTER TABLE public.\"CollectionsForecastRun\" ADD COLUMN IF NOT EXISTS \"historicalCaptured\" boolean NOT NULL DEFAULT false'''))
    db.execute(text('CREATE INDEX IF NOT EXISTS "CollectionsForecastRun_runDate_idx" ON public."CollectionsForecastRun" ("runDate", "createdAt")'))
    db.execute(text('''CREATE TABLE IF NOT EXISTS public."CollectionsForecastLine" (
        id text PRIMARY KEY,
        "runId" text NOT NULL REFERENCES public."CollectionsForecastRun"(id) ON DELETE CASCADE,
        kind text NOT NULL,
        "invoiceId" text NOT NULL,
        "customerId" text NOT NULL,
        "dueDate" date NOT NULL,
        "predictedDate" date,
        amount numeric(14,2) NOT NULL,
        source text,
        slipped boolean NOT NULL DEFAULT false)'''))
    db.execute(text('CREATE INDEX IF NOT EXISTS "CollectionsForecastLine_run_idx" ON public."CollectionsForecastLine" ("runId", kind)'))
    db.execute(text('CREATE INDEX IF NOT EXISTS "CollectionsForecastLine_date_idx" ON public."CollectionsForecastLine" ("predictedDate", kind)'))
    db.execute(text('''CREATE TABLE IF NOT EXISTS public."CollectionsForecastMonth" (
        id text PRIMARY KEY,
        "runId" text NOT NULL REFERENCES public."CollectionsForecastRun"(id) ON DELETE CASCADE,
        "monthStart" date NOT NULL,
        label text NOT NULL,
        outstanding numeric(16,2) NOT NULL DEFAULT 0,
        collected numeric(16,2) NOT NULL DEFAULT 0,
        forecast numeric(16,2),
        projection numeric(16,2),
        "isFuture" boolean NOT NULL DEFAULT false,
        "forecastReconstructed" boolean NOT NULL DEFAULT false,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "scopeKey" text NOT NULL DEFAULT '')'''))
    db.execute(text("ALTER TABLE public.\"CollectionsForecastMonth\" ADD COLUMN IF NOT EXISTS \"scopeKey\" text NOT NULL DEFAULT ''"))
    db.execute(text('CREATE UNIQUE INDEX IF NOT EXISTS "CollectionsForecastMonth_run_month_scope_idx" ON public."CollectionsForecastMonth" ("runId", "monthStart", "scopeKey")'))
    db.execute(text('CREATE INDEX IF NOT EXISTS "CollectionsForecastMonth_month_idx" ON public."CollectionsForecastMonth" ("monthStart", "createdAt")'))
    # Durable copy of confirmed receipt rows. This is backfilled from Payment on
    # every manual calculation and never deletes old rows if Payment is edited.
    db.execute(text('''CREATE TABLE IF NOT EXISTS public."CollectionsCollectedSnapshot" (
        id text PRIMARY KEY,
        "paymentId" text NOT NULL UNIQUE,
        "invoiceId" text NOT NULL,
        "customerId" text NOT NULL,
        "paymentDate" date NOT NULL,
        amount numeric(14,2) NOT NULL,
        source text,
        "capturedAt" timestamptz NOT NULL DEFAULT now())'''))
    db.execute(text('CREATE INDEX IF NOT EXISTS "CollectionsCollectedSnapshot_date_idx" ON public."CollectionsCollectedSnapshot" ("paymentDate", "customerId")'))
    db.commit()
    _tables_ready = True


def ensure_forecast_tables(db):
    """Serialize first-time schema creation so concurrent GETs cannot deadlock."""
    global _tables_ready
    if _tables_ready:
        return
    with _tables_ready_lock:
        if _tables_ready:
            return
        # Release relation locks acquired earlier in this request before DDL.
        db.commit()
        db.execute(text("SELECT pg_advisory_lock(:key)"), {"key": _DDL_LOCK_KEY})
        try:
            _ensure_forecast_tables_unlocked(db)
        finally:
            # The inner routine commits its DDL; session locks survive commits.
            db.rollback()
            db.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": _DDL_LOCK_KEY})
            db.commit()


def sync_collected_snapshots(db, user=None):
    """Backfill confirmed historical receipts from Payment without overwriting prior captures."""
    scope_sql, scope_params = _customer_scope_sql(db, user, "c") if user else ("TRUE", {})
    db.execute(text(f'''INSERT INTO public."CollectionsCollectedSnapshot"
        (id,"paymentId","invoiceId","customerId","paymentDate",amount,source)
        SELECT md5(p.id),p.id,p."invoiceId",i."customerId",p."paymentDate"::date,p.amount,p.source::text
        FROM public."Payment" p
        JOIN public."Invoice" i ON i.id=p."invoiceId"
        JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql}
          AND COALESCE(p.source::text, '') <> 'SNAPSHOT_INFERRED'
          AND COALESCE(p.amount,0)>0
        ON CONFLICT ("paymentId") DO NOTHING'''), scope_params)
    db.commit()


def create_forecast_run(db, user, trigger, snapshot_id=None, today=None):
    """Write an immutable upload/payment version; existing versions are never edited."""
    ensure_forecast_tables(db)
    # Preserve all existing confirmed payment rows from the live Payment table.
    sync_collected_snapshots(db, None)
    today = today or business_today()
    # Serialize version creation so concurrent uploads receive a deterministic
    # creation order for the same business date.
    db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": 874215_1203})
    # Each upload creates an immutable version. The newest version is used for
    # today and future dates; runs for earlier dates remain untouched.
    window_end = today + timedelta(days=WINDOW_DAYS)
    # Scope "TRUE": a run is company-wide. Each viewer's calendar filters it by customer scope when read.
    data = _forecast_source_data(db, None, today, scope_sql="TRUE", scope_params={},
                                 payments_start=None, payments_end=None)
    predictions = _forecast_invoice_predictions(data, today)

    run_id = _id()
    lines = []
    for inv in data["invoices"]:
        due = _as_date(inv.get("dueDate"))
        if due and today <= due <= window_end:
            lines.append({"kind": "DUE", "invoiceId": inv["id"], "customerId": inv["customerId"], "dueDate": due,
                          "predictedDate": None, "amount": max(0.0, _num(inv.get("outstanding"))),
                          "source": None, "slipped": False})
    for pred in predictions:
        if today <= pred["predictedDate"] <= window_end:
            lines.append({"kind": "FORECAST", "invoiceId": pred["invoiceId"], "customerId": pred["customerId"],
                          "dueDate": pred["dueDate"], "predictedDate": pred["predictedDate"],
                          "amount": pred["predictedAmount"], "source": pred["source"],
                          "slipped": bool(pred.get("slipped"))})
    # Snapshot verified collections with this run. Later edits/imports cannot
    # rewrite Collected values already shown in the calendar.
    cutoff = today - timedelta(days=RETENTION_DAYS)
    collected_rows = _rows(db, '''SELECT "invoiceId","customerId","paymentDate" AS "paymentDate",amount,source
        FROM public."CollectionsCollectedSnapshot" WHERE "paymentDate" BETWEEN :cutoff AND :today''',
        {"cutoff": cutoff, "today": today})
    for payment in collected_rows:
        paid = _as_date(payment.get("paymentDate"))
        amount = max(0.0, _num(payment.get("amount")))
        if paid and amount > 0:
            lines.append({"kind": "COLLECTED", "invoiceId": payment["invoiceId"],
                          "customerId": payment["customerId"], "dueDate": paid,
                          "predictedDate": paid, "amount": amount,
                          "source": payment.get("source"), "slipped": False})
    # Freeze historical estimates at the first run after deployment.
    historical_invoices = _rows(db, '''SELECT i.id,i."customerId" AS "customerId", i."dueDate"::date AS "dueDate", i."invoiceAmount" AS "invoiceAmount" FROM public."Invoice" i''')
    payments_by_invoice = {}
    for payment in data.get("patternPayments", []):
        paid = _as_date(payment.get("paymentDate"))
        if paid:
            payments_by_invoice.setdefault(payment["invoiceId"], []).append((paid, _num(payment.get("amount"))))
    for inv in historical_invoices:
        due = _as_date(inv.get("dueDate"))
        if not due:
            continue
        invoice_amount = max(0.0, _num(inv.get("invoiceAmount")))
        invoice_payments = payments_by_invoice.get(inv["id"], [])
        if cutoff <= due < today:
            paid_before_due = sum(amount for paid, amount in invoice_payments if paid < due)
            due_amount = max(0.0, invoice_amount - paid_before_due)
            if due_amount > 0:
                lines.append({"kind": "DUE", "invoiceId": inv["id"], "customerId": inv["customerId"], "dueDate": due, "predictedDate": None, "amount": due_amount, "source": "historical_reconstruction", "slipped": False})
        pattern = data["patterns"].get(inv["customerId"], {})
        latency = round(float(pattern["averageDaysToPay"])) if pattern.get("averageDaysToPay") is not None else 15
        expected = due + timedelta(days=latency)
        if cutoff <= expected < today:
            paid_before_expected = sum(amount for paid, amount in invoice_payments if paid < expected)
            forecast_amount = max(0.0, invoice_amount - paid_before_expected)
            if forecast_amount > 0:
                lines.append({"kind": "FORECAST", "invoiceId": inv["id"], "customerId": inv["customerId"], "dueDate": due, "predictedDate": expected, "amount": forecast_amount, "source": "historical_reconstruction", "slipped": False})
    for line in lines:
        line["id"] = _id()
        line["runId"] = run_id

    excel_setting = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key LIMIT 1',
                         {"key": "customer_average_payment_days"})
    excel_meta = (_json(excel_setting.get("value") if excel_setting else None, {}) or {}).get("meta", {}) or {}
    patterns = data["patterns"].values()
    counts = {s: sum(1 for x in patterns if x["source"] == s) for s in ("payment_history", "excel", "system_default")}

    db.execute(text('''INSERT INTO public."CollectionsForecastRun" (id,"runDate","createdAt","createdById","trigger",
        "snapshotId","windowEnd","invoiceCount","excelRecordCount","customersWithExcel","customersWithRecent",
        "customersUsingDefault","excelUploadedAt","collectionsCaptured","historicalCaptured")
        VALUES (:id,:run_date,now(),:uid,:trigger,:snapshot_id,:window_end,:invoice_count,:excel_count,
        :with_excel,:with_recent,:with_default,:excel_uploaded_at,true,true)'''),
        {"id": run_id, "run_date": today, "uid": (user or {}).get("id"), "trigger": trigger,
         "snapshot_id": snapshot_id, "window_end": window_end, "invoice_count": len(data["invoices"]),
         "excel_count": data.get("excelRecordCount", 0), "with_excel": counts["excel"],
         "with_recent": counts["payment_history"], "with_default": counts["system_default"],
         "excel_uploaded_at": excel_meta.get("uploadedAt")})
    if lines:
        db.execute(text('''INSERT INTO public."CollectionsForecastLine" (id,"runId",kind,"invoiceId","customerId",
            "dueDate","predictedDate",amount,source,slipped)
            VALUES (:id,:runId,:kind,:invoiceId,:customerId,:dueDate,:predictedDate,:amount,:source,:slipped)'''), lines)
    db.execute(text('DELETE FROM public."CollectionsForecastRun" WHERE "runDate" < :cutoff'),
               {"cutoff": today - timedelta(days=RETENTION_DAYS)})
    db.commit()
    return {"runId": run_id, "runDate": today.isoformat(), "windowEnd": window_end.isoformat(),
            "invoiceCount": len(data["invoices"]),
            "dueLines": sum(1 for x in lines if x["kind"] == "DUE"),
            "forecastLines": sum(1 for x in lines if x["kind"] == "FORECAST"),
            "slippedLines": sum(1 for x in lines if x["slipped"]),
            "customersWithExcel": counts["excel"], "customersWithRecent": counts["payment_history"],
            "customersUsingDefault": counts["system_default"]}


def read_daily_forecast(db, user, year, month, settings):
    """Build calendar from immutable snapshots, with live fallback for uncovered dates.

    Legacy months without forecast runs still show Due and actual Collected values.
    Forecast is shown only for today/future dates, matching the Collections app.
    """
    ensure_forecast_tables(db)
    today = business_today()
    sync_collected_snapshots(db, None)
    # Backfill a baseline immutable run when upgrading an installation that had
    # old forecast runs created before Collected snapshots were introduced.
    captured = _one(db, 'SELECT id FROM public."CollectionsForecastRun" WHERE "collectionsCaptured"=true ORDER BY "runDate","createdAt" LIMIT 1')
    if not captured:
        create_forecast_run(db, user, trigger="COLLECTIONS_BACKFILL", today=today)
    month_start = date(year, month, 1)
    month_end = date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")

    runs = _rows(db, """SELECT id,"runDate" AS "runDate","createdAt" AS "createdAt","trigger" AS "trigger",
        "windowEnd" AS "windowEnd","invoiceCount" AS "invoiceCount","customersWithExcel" AS "customersWithExcel",
        "customersWithRecent" AS "customersWithRecent","customersUsingDefault" AS "customersUsingDefault",
        "excelUploadedAt" AS "excelUploadedAt", "collectionsCaptured" AS "collectionsCaptured",
        "historicalCaptured" AS "historicalCaptured"
        FROM public."CollectionsForecastRun" WHERE "runDate" <= :limit
        ORDER BY "runDate" ASC, "createdAt" ASC""", {"limit": max(month_end, today)})
    for run in runs:
        run["runDate"] = _as_date(run["runDate"])
        run["windowEnd"] = _as_date(run["windowEnd"])

    def run_for(day):
        chosen = None
        for run in runs:
            if run["runDate"] <= day:
                chosen = run
            else:
                break
        return chosen

    run_by_day = {date(year, month, n): run_for(date(year, month, n))
                  for n in range(1, month_end.day + 1)}
    due_by, forecast_by, slipped_by, collected_by = {}, {}, {}, {}
    baseline_collection_run = next((r for r in runs if r.get("collectionsCaptured")), None)
    baseline_historical_run = next((r for r in runs if r.get("historicalCaptured")), None)
    fallback_ids = {r["id"] for r in (baseline_collection_run, baseline_historical_run) if r}
    run_ids = sorted({run["id"] for run in run_by_day.values() if run} | fallback_ids)
    if run_ids:
        lines = _rows(db, f"""SELECT l."runId" AS "runId", l.kind, l."dueDate" AS "dueDate",
                l."predictedDate" AS "predictedDate", l.amount, l.slipped
            FROM public."CollectionsForecastLine" l JOIN public."Customer" c ON c.id=l."customerId"
            WHERE {scope_sql} AND l."runId"=ANY(:run_ids) AND (
                (l.kind='DUE' AND l."dueDate" BETWEEN :start AND :end)
                OR (l.kind IN ('FORECAST','COLLECTED') AND l."predictedDate" BETWEEN :start AND :end))""",
            {**scope_params, "run_ids": run_ids, "start": month_start, "end": month_end})
        for line in lines:
            amount = _num(line["amount"])
            if line["kind"] == "DUE":
                key = (line["runId"], _as_date(line["dueDate"]))
                due_by[key] = due_by.get(key, 0.0) + amount
            elif line.get("predictedDate"):
                key = (line["runId"], _as_date(line["predictedDate"]))
                if line["kind"] == "COLLECTED":
                    collected_by[key] = collected_by.get(key, 0.0) + amount
                elif line["kind"] == "FORECAST":
                    forecast_by[key] = forecast_by.get(key, 0.0) + amount
                    if line["slipped"]:
                        slipped_by[key] = slipped_by.get(key, 0.0) + amount

    # Collected is read from the durable payment snapshot, not from whichever
    # forecast run happens to be selected for a calendar date.
    collected_rows = _rows(db, f'''SELECT s."paymentDate" AS "paymentDate",SUM(s.amount) AS amount
        FROM public."CollectionsCollectedSnapshot" s
        JOIN public."Customer" c ON c.id=s."customerId"
        WHERE {scope_sql} AND s."paymentDate" BETWEEN :start AND :end
        GROUP BY s."paymentDate"''', {**scope_params, "start": month_start, "end": month_end})
    collected_by = {_as_date(row["paymentDate"]): _num(row["amount"]) for row in collected_rows}

    # Reconstruct historical daily Due/Forecast from invoice amounts and verified
    # payment history. Snapshot.invoice links are partial in this database and are
    # deliberately not treated as complete historical snapshots.
    live = _forecast_source_data(db, user, today, scope_sql=scope_sql, scope_params=scope_params,
                                 payments_start=month_start, payments_end=month_end + timedelta(days=1))
    historical_due, historical_forecast = {}, {}
    if month_start < today:
        all_invoices = _rows(db, f'''SELECT i.id, i."customerId" AS "customerId",
                i."dueDate"::date AS "dueDate", i."invoiceAmount" AS "invoiceAmount"
            FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId"
            WHERE {scope_sql} AND i."dueDate" IS NOT NULL''', scope_params)
        payments_by_invoice = {}
        for payment in live.get("patternPayments", []):
            paid = _as_date(payment.get("paymentDate"))
            if paid:
                payments_by_invoice.setdefault(payment["invoiceId"], []).append((paid, _num(payment.get("amount"))))
        for inv in all_invoices:
            due_date = _as_date(inv.get("dueDate"))
            if not due_date:
                continue
            invoice_amount = max(0.0, _num(inv.get("invoiceAmount")))
            invoice_payments = payments_by_invoice.get(inv["id"], [])
            if month_start <= due_date < today:
                paid_before_due = sum(amount for paid, amount in invoice_payments if paid < due_date)
                due_balance = max(0.0, invoice_amount - paid_before_due)
                historical_due[due_date] = historical_due.get(due_date, 0.0) + due_balance
            pattern = live["patterns"].get(inv["customerId"], {})
            latency = round(float(pattern["averageDaysToPay"])) if pattern.get("averageDaysToPay") is not None else 15
            expected = due_date + timedelta(days=latency)
            if expected < month_start:
                expected = month_start
            if month_start <= expected < today:
                paid_before = sum(amount for paid, amount in invoice_payments if paid < expected)
                predicted_amount = max(0.0, invoice_amount - paid_before)
                if predicted_amount > 0:
                    historical_forecast[expected] = historical_forecast.get(expected, 0.0) + predicted_amount
    live_due, live_forecast = {}, {}
    for inv in live["invoices"]:
        due_date = _as_date(inv.get("dueDate"))
        if due_date and month_start <= due_date <= month_end:
            live_due[due_date] = live_due.get(due_date, 0.0) + max(0.0, _num(inv.get("outstanding")))
    for pred in _forecast_invoice_predictions(live, today):
        predicted = _as_date(pred.get("predictedDate"))
        if predicted and today <= predicted <= month_end:
            live_forecast[predicted] = live_forecast.get(predicted, 0.0) + _num(pred.get("predictedAmount"))

    days = []
    for n in range(1, month_end.day + 1):
        current = date(year, month, n)
        run = run_by_day[current]
        covered = run is not None and current <= run["windowEnd"]
        run_id = run["id"] if covered else None
        if covered:
            due_value = due_by.get((run_id, current), 0.0)
        elif current < today and baseline_historical_run and current < baseline_historical_run["runDate"]:
            due_value = due_by.get((baseline_historical_run["id"], current), 0.0)
        else:
            due_value = historical_due.get(current, 0.0) if current < today else live_due.get(current, 0.0)
        forecast_value = None
        slipped_value = 0.0
        if covered:
            forecast_value = forecast_by.get((run_id, current), 0.0)
            slipped_value = slipped_by.get((run_id, current), 0.0)
        elif current < today and baseline_historical_run and current < baseline_historical_run["runDate"]:
            forecast_value = forecast_by.get((baseline_historical_run["id"], current), 0.0)
        elif current < today and current in historical_forecast:
            forecast_value = historical_forecast[current]
        elif current >= today:
            forecast_value = live_forecast.get(current, 0.0)
        days.append({
            "date": current.isoformat(),
            "dueAmount": round(due_value),
            # Future receipts have not happened yet; null keeps the UI blank.
            "collectedAmount": round(collected_by.get(current, 0.0)) if current <= today else None,
            "forecastAmount": round(forecast_value) if forecast_value is not None else None,
            "slippedAmount": round(slipped_value),
            "forecastRunDate": run["runDate"].isoformat() if covered else None,
            "forecastReconstructed": bool(current < today and not covered and ((baseline_historical_run and current < baseline_historical_run["runDate"]) or current in historical_forecast)),
            "dueReconstructed": bool(current < today and not covered and ((baseline_historical_run and current < baseline_historical_run["runDate"]) or current in historical_due)),
            "isPast": current < today, "isToday": current == today,
        })

    latest = run_for(today)
    meta = {
        "latestRunDate": latest["runDate"].isoformat() if latest else None,
        "latestRunTrigger": latest["trigger"] if latest else None,
        "latestRunCreatedAt": str(latest["createdAt"]) if latest else None,
        "latestRunWindowEnd": latest["windowEnd"].isoformat() if latest else None,
        "excelUploadedAt": latest["excelUploadedAt"] if latest else None,
        "customersWithExcel": latest["customersWithExcel"] if latest else live.get("customersWithExcel", 0),
        "customersWithRecent": latest["customersWithRecent"] if latest else sum(1 for x in live["patterns"].values() if x["source"] == "payment_history"),
        "customersUsingDefault": latest["customersUsingDefault"] if latest else sum(1 for x in live["patterns"].values() if x["source"] == "system_default"),
        "paymentPatternSource": "Excel delay is the minimum; verified payment history can increase but never shorten it; otherwise verified history, else 15 days after due",
        "historicalFallback": "Past dates before the first saved run use a one-time reconstruction from invoice amounts and verified receipts. That reconstruction is stored and is not recalculated by later uploads.",
    }
    return {"days": days, "settings": settings, "meta": meta}
