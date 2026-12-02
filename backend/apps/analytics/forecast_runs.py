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

from apps.analytics.routes import _forecast_source_data, _forecast_invoice_predictions, _as_date, FORECAST_RECENT_DAYS
from apps.legacy_api.common import _id, _rows, _one, _json, _num, _customer_scope_sql, business_today

WINDOW_DAYS = 31      # a run covers its run date up to 31 days ahead
RETENTION_DAYS = 60   # runs older than two months are deleted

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
    window_end = today + timedelta(days=WINDOW_DAYS)
    # Scope "TRUE": a run is company-wide. Each viewer's calendar filters it by customer scope when read.
    data = _forecast_source_data(db, None, today, scope_sql="TRUE", scope_params={},
                                 payments_start=today - timedelta(days=FORECAST_RECENT_DAYS), payments_end=today)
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
    counts = {s: sum(1 for x in patterns if x["source"] == s) for s in ("excel", "recent_3m", "system_default")}

    db.execute(text('''INSERT INTO public."CollectionsForecastRun" (id,"runDate","createdAt","createdById","trigger",
        "snapshotId","windowEnd","invoiceCount","excelRecordCount","customersWithExcel","customersWithRecent",
        "customersUsingDefault","excelUploadedAt")
        VALUES (:id,:run_date,now(),:uid,:trigger,:snapshot_id,:window_end,:invoice_count,:excel_count,
        :with_excel,:with_recent,:with_default,:excel_uploaded_at)'''),
        {"id": run_id, "run_date": today, "uid": (user or {}).get("id"), "trigger": trigger,
         "snapshot_id": snapshot_id, "window_end": window_end, "invoice_count": len(data["invoices"]),
         "excel_count": data.get("excelRecordCount", 0), "with_excel": counts["excel"],
         "with_recent": counts["recent_3m"], "with_default": counts["system_default"],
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
            "customersWithExcel": counts["excel"], "customersWithRecent": counts["recent_3m"],
            "customersUsingDefault": counts["system_default"]}


def read_daily_forecast(db, user, year, month, settings):
    """Build the calendar for one month. Each day uses the latest run dated on or before that day."""
    ensure_forecast_tables(db)
    today = business_today()
    month_start = date(year, month, 1)
    month_end = date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")

    runs = _rows(db, '''SELECT id,"runDate" AS "runDate","createdAt" AS "createdAt","trigger" AS "trigger",
        "windowEnd" AS "windowEnd","invoiceCount" AS "invoiceCount","customersWithExcel" AS "customersWithExcel",
        "customersWithRecent" AS "customersWithRecent","customersUsingDefault" AS "customersUsingDefault",
        "excelUploadedAt" AS "excelUploadedAt"
        FROM public."CollectionsForecastRun" WHERE "runDate" <= :limit
        ORDER BY "runDate" ASC, "createdAt" ASC''', {"limit": max(month_end, today)})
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

    run_by_day = {}
    for n in range(1, month_end.day + 1):
        current = date(year, month, n)
        run_by_day[current] = run_for(current)

    due_by, forecast_by, slipped_by = {}, {}, {}
    run_ids = sorted({run["id"] for run in run_by_day.values() if run})
    if run_ids:
        lines = _rows(db, f'''SELECT l."runId" AS "runId", l.kind, l."dueDate" AS "dueDate",
                l."predictedDate" AS "predictedDate", l.amount, l.slipped
            FROM public."CollectionsForecastLine" l JOIN public."Customer" c ON c.id=l."customerId"
            WHERE {scope_sql} AND l."runId"=ANY(:run_ids) AND (
                (l.kind='DUE' AND l."dueDate" BETWEEN :start AND :end)
                OR (l.kind='FORECAST' AND l."predictedDate" BETWEEN :start AND :end))''',
            {**scope_params, "run_ids": run_ids, "start": month_start, "end": month_end})
        for line in lines:
            amount = _num(line["amount"])
            if line["kind"] == "DUE":
                key = (line["runId"], _as_date(line["dueDate"]))
                due_by[key] = due_by.get(key, 0.0) + amount
            else:
                key = (line["runId"], _as_date(line["predictedDate"]))
                forecast_by[key] = forecast_by.get(key, 0.0) + amount
                if line["slipped"]:
                    slipped_by[key] = slipped_by.get(key, 0.0) + amount

    collected = {}
    for pay in _rows(db, f'''SELECT p.amount, p."paymentDate" AS "paymentDate"
        FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId"
        JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql} AND p."paymentDate">=:start AND p."paymentDate"<:next_start''',
        {**scope_params, "start": month_start, "next_start": month_end + timedelta(days=1)}):
        paid = _as_date(pay["paymentDate"])
        if paid:
            collected[paid] = collected.get(paid, 0.0) + _num(pay["amount"])

    days = []
    for n in range(1, month_end.day + 1):
        current = date(year, month, n)
        run = run_by_day[current]
        covered = run is not None and current <= run["windowEnd"]
        run_id = run["id"] if covered else None
        days.append({
            "date": current.isoformat(),
            "dueAmount": round(due_by.get((run_id, current), 0.0)) if covered else None,
            "collectedAmount": round(collected[current]) if current in collected else None,
            "forecastAmount": round(forecast_by.get((run_id, current), 0.0)) if covered else None,
            "slippedAmount": round(slipped_by.get((run_id, current), 0.0)) if covered else 0,
            "forecastRunDate": run["runDate"].isoformat() if covered else None,
            "isPast": current < today, "isToday": current == today,
        })

    latest = run_for(today)
    meta = {
        "latestRunDate": latest["runDate"].isoformat() if latest else None,
        "latestRunTrigger": latest["trigger"] if latest else None,
        "latestRunCreatedAt": str(latest["createdAt"]) if latest else None,
        "latestRunWindowEnd": latest["windowEnd"].isoformat() if latest else None,
        "excelUploadedAt": latest["excelUploadedAt"] if latest else None,
        "customersWithExcel": latest["customersWithExcel"] if latest else 0,
        "customersWithRecent": latest["customersWithRecent"] if latest else 0,
        "customersUsingDefault": latest["customersUsingDefault"] if latest else 0,
        "paymentPatternSource": "Excel average (days from invoice date), else last 90 days of receipts, else 15 days after due",
    }
    return {"days": days, "settings": settings, "meta": meta}
