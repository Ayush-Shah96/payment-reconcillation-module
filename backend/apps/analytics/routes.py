"""Implemented analytics API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
import calendar
import re
from zoneinfo import ZoneInfo
from config.settings import settings as app_settings
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Analytics'])

@router.get("/stats")
def stats(db: Session = Depends(get_db), user=Depends(_require_user)):
    today = datetime.now(ZoneInfo(app_settings.business_timezone)).date()
    row = _one(db, '''SELECT COUNT(DISTINCT i."customerId") FILTER (WHERE i."isPaid"=false AND c."isPaid"=false AND c."isSnoozed"=false) AS customers,
        COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false AND c."isPaid"=false AND c."isSnoozed"=false),0) AS outstanding,
        COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false AND c."isPaid"=false AND c."isSnoozed"=false AND i."dueDate"::date<=CURRENT_DATE),0) AS overdue,
        COUNT(DISTINCT i."customerId") FILTER (WHERE i."isPaid"=false AND c."isPaid"=false AND c."isSnoozed"=false AND i."dueDate"::date<=CURRENT_DATE) AS overdue_customers,
        COUNT(*) FILTER (WHERE i."isPaid"=false AND i."dueDate"::date>CURRENT_DATE) AS not_due_count,
        COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false AND i."dueDate"::date>CURRENT_DATE),0) AS not_due,
        COUNT(*) FILTER (WHERE i."isPaid"=false AND i."dueDate"::date<=CURRENT_DATE AND i."dueDate"::date>=CURRENT_DATE-30) AS c1,
        COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false AND i."dueDate"::date<=CURRENT_DATE AND i."dueDate"::date>=CURRENT_DATE-30),0) AS b1,
        COUNT(*) FILTER (WHERE i."isPaid"=false AND i."dueDate"::date<CURRENT_DATE-30 AND i."dueDate"::date>=CURRENT_DATE-60) AS c2,
        COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false AND i."dueDate"::date<CURRENT_DATE-30 AND i."dueDate"::date>=CURRENT_DATE-60),0) AS b2,
        COUNT(*) FILTER (WHERE i."isPaid"=false AND i."dueDate"::date<CURRENT_DATE-60 AND i."dueDate"::date>=CURRENT_DATE-90) AS c3,
        COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false AND i."dueDate"::date<CURRENT_DATE-60 AND i."dueDate"::date>=CURRENT_DATE-90),0) AS b3,
        COUNT(*) FILTER (WHERE i."isPaid"=false AND i."dueDate"::date<CURRENT_DATE-90) AS c4,
        COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false AND i."dueDate"::date<CURRENT_DATE-90),0) AS b4
        FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId"''')
    commits = _one(db, '''SELECT COUNT(*) FILTER (WHERE status::text IN ('PENDING','PARTIAL')) AS pending,
        COUNT(*) FILTER (WHERE status::text='BROKEN') AS broken FROM public."Commitment"''')
    snoozed = _one(db, 'SELECT COUNT(*) AS n FROM public."Customer" WHERE "isSnoozed"=true')
    total = _num(row["outstanding"]); weighted = 0
    # DSO is amount-weighted days past due, as used in the original UI.
    weighted_row = _one(db, '''SELECT COALESCE(SUM("outstandingAmount"*GREATEST(0,CURRENT_DATE-"dueDate"::date)),0) AS w,
        COALESCE(SUM("outstandingAmount"),0) AS a FROM public."Invoice" WHERE "isPaid"=false''')
    dso = round(_num(weighted_row["w"])/_num(weighted_row["a"])) if _num(weighted_row["a"]) else 0
    return {"totalCustomers": int(row["customers"] or 0), "totalOutstanding": total,
        "totalOverdue": _num(row["overdue"]), "overdueCustomers": int(row["overdue_customers"] or 0), "dso": dso,
        "notYetDue": _num(row["not_due"]), "countNotYetDue": int(row["not_due_count"] or 0),
        "aging": {"bucket1_30":_num(row["b1"]),"count1_30":int(row["c1"] or 0),
                  "bucket31_60":_num(row["b2"]),"count31_60":int(row["c2"] or 0),
                  "bucket61_90":_num(row["b3"]),"count61_90":int(row["c3"] or 0),
                  "bucket90plus":_num(row["b4"]),"count90plus":int(row["c4"] or 0)},
        "snoozedCount":int(snoozed["n"] or 0),"pendingCommitments":int(commits["pending"] or 0),"brokenCommitments":int(commits["broken"] or 0)}

@router.get("/analytics/aging")
def analytics_aging(db: Session = Depends(get_db), user=Depends(_require_user)):
    snapshots = _rows(db, 'SELECT id,label,"asOn" AS "asOn" FROM public."Snapshot" ORDER BY "asOn"')
    results = []
    def point(as_on, snapshot_id, label):
        sql = '''SELECT
            COALESCE(SUM("outstandingAmount") FILTER (WHERE "isPaid"=false AND "dueDate"::date<:as_on AND "dueDate"::date>=:as_on-30),0) AS b1,
            COUNT(*) FILTER (WHERE "isPaid"=false AND "dueDate"::date<:as_on AND "dueDate"::date>=:as_on-30) AS c1,
            COALESCE(SUM("outstandingAmount") FILTER (WHERE "isPaid"=false AND "dueDate"::date<:as_on-30 AND "dueDate"::date>=:as_on-60),0) AS b2,
            COUNT(*) FILTER (WHERE "isPaid"=false AND "dueDate"::date<:as_on-30 AND "dueDate"::date>=:as_on-60) AS c2,
            COALESCE(SUM("outstandingAmount") FILTER (WHERE "isPaid"=false AND "dueDate"::date<:as_on-60 AND "dueDate"::date>=:as_on-90),0) AS b3,
            COUNT(*) FILTER (WHERE "isPaid"=false AND "dueDate"::date<:as_on-60 AND "dueDate"::date>=:as_on-90) AS c3,
            COALESCE(SUM("outstandingAmount") FILTER (WHERE "isPaid"=false AND "dueDate"::date<:as_on-90),0) AS b4,
            COUNT(*) FILTER (WHERE "isPaid"=false AND "dueDate"::date<:as_on-90) AS c4
            FROM public."Invoice" WHERE "snapshotId" IS NOT DISTINCT FROM :sid'''
        if snapshot_id is None:
            sql = sql.replace(' WHERE "snapshotId" IS NOT DISTINCT FROM :sid', '')
            row = _one(db, sql, {"as_on": as_on})
        else:
            row = _one(db, sql, {"as_on": as_on, "sid": snapshot_id})
        return {"label": label, "bucket1_30": _num(row["b1"]), "bucket31_60": _num(row["b2"]),
                "bucket61_90": _num(row["b3"]), "bucket90plus": _num(row["b4"]),
                "count1_30": int(row["c1"] or 0), "count31_60": int(row["c2"] or 0),
                "count61_90": int(row["c3"] or 0), "count90plus": int(row["c4"] or 0)}
    for snap in snapshots:
        results.append(point(snap["asOn"].date(), snap["id"], snap.get("label") or snap["asOn"].strftime("%d %b %y")))
    business_today = datetime.now(ZoneInfo(app_settings.business_timezone)).date()
    results.append(point(business_today, None, business_today.strftime("%d %b %Y")))
    return results

def _business_today():
    """Return today's date in the configured operating timezone (normally Asia/Kolkata)."""
    return datetime.now(ZoneInfo(app_settings.business_timezone)).date()


def _as_date(value):
    if value is None:
        return None
    return value.date() if isinstance(value, datetime) else value


def _forecast_defaults():
    return [
        {"key": "per_customer", "enabled": True, "weight": 1.0},
        {"key": "due_flat", "enabled": False, "weight": 0.70},
        {"key": "overdue_flat", "enabled": False, "weight": 0.25},
        {"key": "commitments_flat", "enabled": False, "weight": 0.85},
    ]


FORECAST_DEFAULT_DELAY_DAYS = 15
FORECAST_RECENT_DAYS = 90
FORECAST_ENGINE_VERSION = "2026-12-03-due-date-weighted-v2"


def _month_shift(value, months):
    index = value.year * 12 + value.month - 1 + months
    year, month0 = divmod(index, 12)
    return date(year, month0 + 1, 1)


@router.get("/analytics/forecast")
def analytics_forecast(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Monthly view: the monthly sums of the same daily values the Daily tab shows."""
    from apps.analytics.outstanding_ledger import daily_series, monthly_totals, latest_upload_summary
    today = _business_today()
    try:
        past_count = max(1, min(36, int(request.query_params.get("past", "18"))))
        future_count = max(1, min(24, int(request.query_params.get("future", "12"))))
    except (TypeError, ValueError):
        raise HTTPException(400, "past and future must be valid integers")

    months = []
    for offset in range(-past_count, future_count + 1):
        first = _month_shift(date(today.year, today.month, 1), offset)
        next_start = _month_shift(first, 1)
        months.append({"label": first.strftime("%b %y"), "start": first,
                       "end": next_start - timedelta(days=1), "isFuture": first > date(today.year, today.month, 1)})

    series = daily_series(db, user, months[0]["start"], months[-1]["end"], today)
    totals = monthly_totals(series, months)

    setting_rows = _rows(db, 'SELECT key,value FROM public."AppSetting" WHERE key=\'analytics_projections\'')
    setting_map = {r["key"]: _json(r.get("value"), {}) for r in setting_rows}
    projections = setting_map.get("analytics_projections") if isinstance(setting_map.get("analytics_projections"), dict) else {}
    if user.get("role") == "SALESMAN":
        user_row = _one(db, 'SELECT projections FROM public."User" WHERE id=:id', {"id": user["id"]})
        projections = _json(user_row.get("projections") if user_row else None, {}) or {}
        if not projections:
            per_user = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key', {"key": "analytics_projections:" + str(user["id"])})
            projections = _json(per_user.get("value") if per_user else None, {}) or {}

    rows = []
    for month in months:
        t = totals[month["start"]]
        rows.append({"month": month["label"], "outstanding": round(t["due"]), "collected": round(t["collected"]),
                     "forecast": round(t["forecast"]) if t["forecastDays"] else None,
                     "forecastReconstructed": False, "slipped": 0,
                     "projection": projections.get(month["label"]), "isFuture": month["isFuture"]})

    summary = latest_upload_summary(db, user, today)
    return {"rows": rows, "formulaCfg": {"components": []},
            "formula": {"summary": "Forecast = each open invoice on its due date plus its customer's Average Payment Days from the Excel (or the day after the upload if already late)",
                        "components": [], "warning": None},
            "meta": {"businessDate": today.isoformat(), "latestUpload": summary["latestUpload"],
                     "invoicesWithoutDelay": summary["invoicesWithoutDelay"],
                     "amountWithoutDelay": round(summary["amountWithoutDelay"]),
                     "customersWithoutDelay": summary["customersWithoutDelay"],
                     "paymentPatternSource": "Customer Average Payment Days Excel only",
                     "historicalDataMethod": "Each month is the sum of its daily values. Due and Collected come from the daily outstanding uploads. Each day's forecast comes from the latest upload before that day, so past forecasts are not recalculated."}}


@router.post("/analytics/forecast")
def save_analytics_forecast(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    if "projections" in body:
        projections = body.get("projections")
        if not isinstance(projections, dict):
            raise HTTPException(400, "projections must be an object keyed by month")
        clean = {}
        for key, value in projections.items():
            try:
                number = float(value)
                if number == number and abs(number) != float("inf"):
                    clean[str(key)] = number
            except (TypeError, ValueError):
                continue
        value = json.dumps(clean)
        if user.get("role") == "SALESMAN":
            db.execute(text('UPDATE public."User" SET projections=CAST(:value AS jsonb),"updatedAt"=now() WHERE id=:id'),
                       {"value": value, "id": user["id"]})
            key = "analytics_projections:" + str(user["id"])
        else:
            key = "analytics_projections"
        row = _one(db, 'SELECT id FROM public."AppSetting" WHERE key=:key', {"key": key})
        if row:
            db.execute(text('UPDATE public."AppSetting" SET value=:value,"updatedAt"=now() WHERE id=:id'), {"value": value, "id": row["id"]})
        else:
            db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:key,:value,now())'), {"id": _id(), "key": key, "value": value})
    if "formulaCfg" in body:
        incoming = body.get("formulaCfg")
        if not isinstance(incoming, dict) or not isinstance(incoming.get("components"), list):
            raise HTTPException(400, "formulaCfg.components must be an array")
        allowed = {x["key"] for x in _forecast_defaults()}
        normalized, seen = [], set()
        for item in incoming["components"]:
            if not isinstance(item, dict) or item.get("key") not in allowed or item["key"] in seen:
                continue
            seen.add(item["key"])
            try: component_weight = max(0.0, min(1.0, float(item.get("weight", 0))))
            except (TypeError, ValueError): component_weight = 0.0
            normalized.append({"key": item["key"], "enabled": bool(item.get("enabled")), "weight": component_weight})
        normalized_map = {x["key"]: x for x in normalized}
        components = [normalized_map.get(x["key"], x) for x in _forecast_defaults()]
        value = json.dumps({"components": components})
        row = _one(db, 'SELECT id FROM public."AppSetting" WHERE key=\'forecast_formula\'')
        if row:
            db.execute(text('UPDATE public."AppSetting" SET value=:value,"updatedAt"=now() WHERE id=:id'), {"value": value, "id": row["id"]})
        else:
            db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,\'forecast_formula\',:value,now())'), {"id": _id(), "value": value})
    db.commit()
    return {"success": True}


@router.get("/analytics/discounting-option")
def analytics_discounting_option(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Customer-level outstanding by due month for the latest three calendar months.

    Month buckets use the CURRENT outstanding amount of unpaid invoices whose
    due date falls in each month. They are not historical month-end balances;
    the legacy schema does not preserve immutable invoice balances per month.
    Average pay days is an amount-weighted average of payment date minus due
    date across all visible invoices with positive payment amounts.
    """
    today = _business_today()
    current_month = date(today.year, today.month, 1)
    month_defs = []
    for offset in (-2, -1, 0):
        index = current_month.year * 12 + current_month.month - 1 + offset
        year, month0 = divmod(index, 12)
        month = month0 + 1
        start = date(year, month, 1)
        next_index = year * 12 + month
        next_year, next_month0 = divmod(next_index, 12)
        end_exclusive = date(next_year, next_month0 + 1, 1)
        month_defs.append({
            "key": f"{year:04d}-{month:02d}",
            "label": start.strftime("%b %Y"),
            "start": start,
            "endExclusive": end_exclusive,
        })

    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    if scope_sql == "FALSE":
        return {"months": [{"key": m["key"], "label": m["label"]} for m in month_defs], "rows": [],
                "totals": {m["key"]: 0 for m in month_defs},
                "definitions": {
                    "outstanding": "Current unpaid invoice balances grouped by invoice due month.",
                    "momGrowth": "Latest month outstanding compared with the previous month.",
                    "averagePayDays": "Customer-specific minimum payment delay imported from Master Data → Customer Avg Payment Date Excel. Blank when no Excel value is available.",
                }}

    first_month = month_defs[0]["start"]
    last_month_end = month_defs[-1]["endExclusive"]
    outstanding_rows = _rows(db, f'''SELECT c.id AS "customerId", c.name AS "customerName",
            to_char(date_trunc('month', i."dueDate")::date, 'YYYY-MM') AS "monthKey",
            COALESCE(SUM(i."outstandingAmount"), 0) AS outstanding
        FROM public."Customer" c
        JOIN public."Invoice" i ON i."customerId"=c.id
        WHERE {scope_sql}
          AND i."isPaid"=false
          AND i."dueDate">=:month_start AND i."dueDate"<:month_end
          AND i."outstandingAmount">0
        GROUP BY c.id, c.name, date_trunc('month', i."dueDate")''',
        {**scope_params, "month_start": first_month, "month_end": last_month_end})

    # Average Pay Days in this screen must reflect the uploaded Customer Avg
    # Payment Date workbook (Master Data), not a newly inferred payment-history
    # average. Match customer names case/punctuation-insensitively.
    excel_setting = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key LIMIT 1',
                         {"key": "customer_average_payment_days"})
    excel_payload = _json(excel_setting.get("value") if excel_setting else None, {}) or {}
    excel_days_by_name = {}
    for excel_row in (excel_payload.get("rows") or []):
        excel_name = re.sub(r"[^a-z0-9]", "", str(excel_row.get("customerName") or "").lower())
        try:
            excel_days = float(excel_row.get("averageDaysToPay"))
        except (TypeError, ValueError):
            continue
        if excel_name and excel_days >= 0:
            excel_days_by_name[excel_name] = excel_days

    # Populate the selector from all customers visible to this user, not only
    # customers who happen to have an invoice due in the three displayed months.
    customer_rows = _rows(db, f'SELECT c.id AS "customerId", c.name AS "customerName" FROM public."Customer" c WHERE {scope_sql} ORDER BY c.name', scope_params)
    by_customer = {}
    for customer_row in customer_rows:
        cid = customer_row["customerId"]
        normalized_name = re.sub(r"[^a-z0-9]", "", str(customer_row["customerName"] or "").lower())
        by_customer[cid] = {
            "customerId": cid,
            "customerName": customer_row["customerName"],
            "outstandingByMonth": {m["key"]: 0.0 for m in month_defs},
            "averagePayDays": excel_days_by_name.get(normalized_name),
            "averagePayDaysSource": "customer_avg_payment_excel" if normalized_name in excel_days_by_name else None,
        }

    for row in outstanding_rows:
        entry = by_customer.get(row["customerId"])
        if entry is None:
            continue
        key = row.get("monthKey")
        if key in entry["outstandingByMonth"]:
            entry["outstandingByMonth"][key] += _num(row.get("outstanding"))

    month_keys = [m["key"] for m in month_defs]
    previous_key, latest_key = month_keys[-2], month_keys[-1]
    rows = []
    for entry in by_customer.values():
        month_values = entry["outstandingByMonth"]
        previous_amount = month_values[previous_key]
        latest_amount = month_values[latest_key]
        if previous_amount > 0:
            mom_growth = round(((latest_amount - previous_amount) / previous_amount) * 100, 2)
        elif latest_amount > 0:
            mom_growth = None  # Growth from a zero base is undefined.
        else:
            mom_growth = 0.0
        entry["last3MonthsTotal"] = round(sum(month_values.values()), 2)
        entry["momGrowthPct"] = mom_growth
        entry["outstandingByMonth"] = {k: round(v, 2) for k, v in month_values.items()}
        rows.append(entry)

    rows.sort(key=lambda x: (-x["last3MonthsTotal"], str(x["customerName"]).lower()))
    totals = {key: round(sum(r["outstandingByMonth"][key] for r in rows), 2) for key in month_keys}
    return {
        "months": [{"key": m["key"], "label": m["label"]} for m in month_defs],
        "rows": rows,
        "totals": totals,
        "definitions": {
            "outstanding": "Current outstanding on unpaid invoices, grouped by invoice due month. These are not historical month-end balances.",
            "momGrowth": f"(Latest month outstanding - previous month outstanding) / previous month outstanding × 100; latest month is {month_defs[-1]['label']}.",
            "averagePayDays": "Customer-specific minimum payment delay imported from Master Data → Customer Avg Payment Date Excel. Blank when no Excel value is available.",
        },
        "meta": {"businessDate": today.isoformat(), "customerCount": len(rows)},
    }


@router.get("/analytics/snapshots")
def analytics_snapshots(db: Session = Depends(get_db), user=Depends(_require_user)):
    snapshots = _rows(db, 'SELECT id,label,"asOn" AS "asOn" FROM public."Snapshot" ORDER BY "asOn"')
    results = []
    for snap in snapshots:
        vals = _one(db, '''SELECT COALESCE(SUM("outstandingAmount"),0) AS total,
            COALESCE(SUM("outstandingAmount"*GREATEST(0,CAST(:as_on AS date)-"dueDate"::date)) FILTER (WHERE "dueDate" IS NOT NULL),0) AS weighted,
            COALESCE(SUM("outstandingAmount") FILTER (WHERE "dueDate" IS NOT NULL),0) AS weight
            FROM public."Invoice" WHERE "snapshotId"=:id AND "isPaid"=false''', {"as_on": snap["asOn"].date(), "id": snap["id"]})
        dso = round(_num(vals["weighted"]) / _num(vals["weight"])) if _num(vals["weight"]) else 0
        results.append({"dso": dso, "totalOutstanding": _num(vals["total"]),
                        "uploadedAt": _iso(snap["asOn"]),
                        "label": snap.get("label") or snap["asOn"].strftime("%d %b %y")})
    return results

@router.post("/forecast/recalculate")
def recalculate_forecast(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Apply the current Customer Avg Payment Days Excel to the latest upload only."""
    from apps.analytics.outstanding_ledger import restamp_latest_avg_days
    try:
        count = restamp_latest_avg_days(db)
        db.commit()
    except Exception as exc:
        db.rollback()
        raise HTTPException(500, f"Forecast recalculation failed: {exc}") from exc
    return {"success": True, "restampedInvoices": count,
            "message": "The latest upload now uses the current Customer Avg Payment Days Excel. Earlier days keep the forecasts they were made with."}


@router.get("/forecast/daily")
def forecast_daily(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Daily calendar: Due from each day's upload, Collected from the fall in outstanding, Forecast from the Excel delays."""
    from apps.analytics.outstanding_ledger import daily_calendar
    month_param = request.query_params.get("month") or _business_today().strftime("%Y-%m")
    try:
        year, month = map(int, month_param.split("-"))
        if month < 1 or month > 12:
            raise ValueError()
        date(year, month, 1)
    except Exception:
        raise HTTPException(400, "month must be YYYY-MM")
    settings = {"prepayTreatment": _setting(db, "forecast_prepay_treatment", "zero"),
                "displayUnit": _setting(db, "forecast_display_unit", "lakh"),
                "weekStartDay": _setting(db, "forecast_week_start_day", "sunday")}
    return daily_calendar(db, user, year, month, settings, _business_today())


@router.get("/forecast/day")
def forecast_day(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Invoice-wise forecast for one calendar day: what is expected to be received that day."""
    from apps.analytics.outstanding_ledger import forecast_detail_for_day
    raw = request.query_params.get("date")
    try:
        day = date.fromisoformat(raw or "")
    except ValueError:
        raise HTTPException(400, "date must be YYYY-MM-DD")
    return forecast_detail_for_day(db, user, day, _business_today())


@router.post("/forecast/daily")
def forecast_daily_update(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    key, value = str(body.get("key") or ""), body.get("value")
    allowed = {"forecast_prepay_treatment", "forecast_display_unit", "forecast_week_start_day"}
    if key not in allowed or value is None: raise HTTPException(400, "Invalid forecast setting")
    if key == "forecast_prepay_treatment" and value not in ("zero", "negative"): raise HTTPException(400, "Invalid prepayment treatment")
    if key == "forecast_display_unit" and value not in ("full", "lakh", "crore"): raise HTTPException(400, "Invalid display unit")
    if key == "forecast_week_start_day" and value not in ("sunday", "monday"): raise HTTPException(400, "Invalid week start day")
    row = _one(db, 'SELECT id FROM public."AppSetting" WHERE key=:key', {"key": key})
    if row:
        db.execute(text('UPDATE public."AppSetting" SET value=:value,"updatedAt"=now() WHERE id=:id'), {"value": str(value), "id": row["id"]})
    else:
        db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:key,:value,now())'), {"id": _id(), "key": key, "value": str(value)})
    db.commit(); return {"ok": True}

@router.get("/forecast/accuracy")
def forecast_accuracy(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Historical accuracy is unavailable because forecasts are not persisted."""
    return {"days": 0, "settledInvoicePredictions": 0, "bySource": [],
            "available": False,
            "note": "Forecast snapshots are disabled to keep this implementation compatible with the existing database schema."}


@router.post("/usage/heartbeat")
def usage_heartbeat(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    seconds=max(0,min(3600,int(body.get("seconds") or body.get("activeSeconds") or 0)))
    if not seconds: return {"ok":True,"added":0}
    row=_one(db,'SELECT id,value FROM public."AppSetting" WHERE key=\'usage_daily_json\' LIMIT 1')
    usage=_json(row.get("value") if row else None,{}) or {}
    key=f"{user['id']}|{_business_today().isoformat()}"
    usage[key]=int(usage.get(key,0) or 0)+seconds
    cutoff=(_business_today()-timedelta(days=365)).isoformat()
    usage={k:v for k,v in usage.items() if len(k.split('|',1))==2 and k.split('|',1)[1]>=cutoff}
    value=json.dumps(usage)
    if row:
        db.execute(text('UPDATE public."AppSetting" SET value=:v,"updatedAt"=now() WHERE id=:id'),{"v":value,"id":row["id"]})
    else:
        db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,\'usage_daily_json\',:v,now())'),{"id":_id(),"v":value})
    db.commit(); return {"ok":True,"added":seconds}
