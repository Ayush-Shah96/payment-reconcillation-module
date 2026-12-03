"""Stored forecast runs for the daily calendar.

A run is a dated bulletin built from the open invoices, the customer payment
pattern and the Excel average as they stand on the run date. Runs are written
once and never edited. The calendar shows, for each day, the latest run dated
on or before that day, so a past day keeps the forecast it was first given.

Each run stores, per invoice:
  DUE       outstanding amount on its due date (days from run date to window end)
  FORECAST  expected payment date and amount (days from run date to window end)
Collected is not stored. It is read live from the Payment table.
"""
from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy import text

from apps.analytics.routes import _forecast_source_data, _forecast_invoice_predictions, _as_date
from apps.legacy_api.common import _id, _rows, _one, _json, _num, _customer_scope_sql, business_today

WINDOW_DAYS = 31      # a run covers its run date up to 31 days ahead
RETENTION_DAYS = 365  # preserve one year of immutable daily forecast history

_tables_ready = False


_DDL_LOCK_KEY = 874215_1202  # arbitrary constant: serialises table creation across concurrent requests and workers


def _forecast_tables_exist(db):
    return bool(db.execute(text(
        "SELECT to_regclass('public.\"CollectionsForecastRun\"') IS NOT NULL "
        "AND to_regclass('public.\"CollectionsForecastLine\"') IS NOT NULL")).scalar())


def ensure_forecast_tables(db):
    """Create the run tables once. Safe under concurrent requests: check, lock, re-check, then create."""
    global _tables_ready
    if _tables_ready:
        return
    if _forecast_tables_exist(db):
        _tables_ready = True
        return
    # Transaction-scoped advisory lock: released automatically at commit or rollback.
    db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": _DDL_LOCK_KEY})
    if not _forecast_tables_exist(db):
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
            "excelUploadedAt" text)'''))
        db.execute(text('CREATE INDEX IF NOT EXISTS "CollectionsForecastRun_runDate_idx" ON public."CollectionsForecastRun" ("runDate")'))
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
    db.commit()
    _tables_ready = True


def create_forecast_run(db, user, trigger, snapshot_id=None, today=None):
    """Write one run covering today to today + WINDOW_DAYS for all customers. Past runs are untouched."""
    ensure_forecast_tables(db)
    today = today or business_today()
    # Serialize daily baseline creation so concurrent upload requests cannot create
    # competing official runs for the same business date.
    db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": 874215_1203})
    # One official baseline per business day. Repeated uploads on the same day
    # must not rewrite that day's Due/Forecast snapshot.
    existing = _one(db, """SELECT id, "runDate", "windowEnd", "invoiceCount"
        FROM public."CollectionsForecastRun" WHERE "runDate"=:run_date
        ORDER BY "createdAt" ASC LIMIT 1""", {"run_date": today})
    if existing:
        return {"runId": existing["id"], "runDate": _as_date(existing["runDate"]).isoformat(),
                "windowEnd": _as_date(existing["windowEnd"]).isoformat(),
                "invoiceCount": int(existing.get("invoiceCount") or 0),
                "alreadyExisted": True, "message": "Today's forecast baseline is already locked."}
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
        "customersUsingDefault","excelUploadedAt")
        VALUES (:id,:run_date,now(),:uid,:trigger,:snapshot_id,:window_end,:invoice_count,:excel_count,
        :with_excel,:with_recent,:with_default,:excel_uploaded_at)'''),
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
    month_start = date(year, month, 1)
    month_end = date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")

    runs = _rows(db, """SELECT id,"runDate" AS "runDate","createdAt" AS "createdAt","trigger" AS "trigger",
        "windowEnd" AS "windowEnd","invoiceCount" AS "invoiceCount","customersWithExcel" AS "customersWithExcel",
        "customersWithRecent" AS "customersWithRecent","customersUsingDefault" AS "customersUsingDefault",
        "excelUploadedAt" AS "excelUploadedAt"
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
    due_by, forecast_by, slipped_by = {}, {}, {}
    run_ids = sorted({run["id"] for run in run_by_day.values() if run})
    if run_ids:
        lines = _rows(db, f"""SELECT l."runId" AS "runId", l.kind, l."dueDate" AS "dueDate",
                l."predictedDate" AS "predictedDate", l.amount, l.slipped
            FROM public."CollectionsForecastLine" l JOIN public."Customer" c ON c.id=l."customerId"
            WHERE {scope_sql} AND l."runId"=ANY(:run_ids) AND (
                (l.kind='DUE' AND l."dueDate" BETWEEN :start AND :end)
                OR (l.kind='FORECAST' AND l."predictedDate" BETWEEN :start AND :end))""",
            {**scope_params, "run_ids": run_ids, "start": month_start, "end": month_end})
        for line in lines:
            amount = _num(line["amount"])
            if line["kind"] == "DUE":
                key = (line["runId"], _as_date(line["dueDate"]))
                due_by[key] = due_by.get(key, 0.0) + amount
            elif line.get("predictedDate"):
                key = (line["runId"], _as_date(line["predictedDate"]))
                forecast_by[key] = forecast_by.get(key, 0.0) + amount
                if line["slipped"]:
                    slipped_by[key] = slipped_by.get(key, 0.0) + amount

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

    collected = {}
    for pay in live.get("payments", []):
        paid = _as_date(pay.get("paymentDate"))
        if paid and month_start <= paid <= month_end:
            collected[paid] = collected.get(paid, 0.0) + _num(pay.get("amount"))

    days = []
    for n in range(1, month_end.day + 1):
        current = date(year, month, n)
        run = run_by_day[current]
        covered = run is not None and current <= run["windowEnd"]
        run_id = run["id"] if covered else None
        due_value = (due_by.get((run_id, current), 0.0) if covered else
                     (historical_due.get(current, 0.0) if current < today else live_due.get(current, 0.0)))
        forecast_value = None
        slipped_value = 0.0
        if covered:
            forecast_value = forecast_by.get((run_id, current), 0.0)
            slipped_value = slipped_by.get((run_id, current), 0.0)
        elif current < today and current in historical_forecast:
            forecast_value = historical_forecast[current]
        elif current >= today:
            forecast_value = live_forecast.get(current, 0.0)
        days.append({
            "date": current.isoformat(),
            "dueAmount": round(due_value),
            "collectedAmount": round(collected[current]) if current in collected else None,
            "forecastAmount": round(forecast_value) if forecast_value is not None else None,
            "slippedAmount": round(slipped_value),
            "forecastRunDate": run["runDate"].isoformat() if covered else None,
            "forecastReconstructed": bool(current < today and not covered and current in historical_forecast),
            "dueReconstructed": bool(current < today and not covered and current in historical_due),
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
        "paymentPatternSource": "Amount-weighted verified payment history (payment date minus due date), Excel average as fallback, else 15 days after due",
        "historicalFallback": "When no saved daily forecast run exists, past Due is reconstructed from invoice amounts and past Forecast from invoice balances less verified receipts before the predicted date, using customer payment patterns. These are estimates, not original predictions.",
    }
    return {"days": days, "settings": settings, "meta": meta}
