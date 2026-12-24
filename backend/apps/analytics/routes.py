"""Implemented analytics API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
import calendar
import time
from fastapi.security import HTTPAuthorizationCredentials
from zoneinfo import ZoneInfo
from config.security import decode_token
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
    collection_source = str(request.query_params.get("collectionSource", "OS")).upper().replace("-", "_")
    if collection_source not in ("OS", "BANK", "BANK_STATEMENT", "BANK_STATEMENTS", "STATEMENTS"):
        raise HTTPException(400, "collectionSource must be OS or BANK_STATEMENTS")
    collection_source = "BANK_STATEMENTS" if collection_source != "OS" else "OS"

    months = []
    for offset in range(-past_count, future_count + 1):
        first = _month_shift(date(today.year, today.month, 1), offset)
        next_start = _month_shift(first, 1)
        months.append({"label": first.strftime("%b %y"), "start": first,
                       "end": next_start - timedelta(days=1), "isFuture": first > date(today.year, today.month, 1)})

    series = daily_series(db, user, months[0]["start"], months[-1]["end"], today, collection_source)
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
        # Compare only matching elapsed dates where a collected value is available.
        # This avoids comparing month-to-date receipts with the entire month's forecast.
        comparison_days = [
            values for day, values in series.items()
            if month["start"] <= day <= min(month["end"], today)
            and values.get("collected") is not None
            and values.get("forecast") is not None
        ]
        comparison_collected = round(sum(round(values["collected"]) for values in comparison_days))
        comparison_forecast = round(sum(round(values["forecast"]) for values in comparison_days))
        comparison_variance = comparison_collected - comparison_forecast
        comparison_pct = round((comparison_variance / comparison_forecast) * 100, 2) if comparison_forecast else None
        attainment_pct = round((comparison_collected / comparison_forecast) * 100, 2) if comparison_forecast else None
        rows.append({"month": month["label"], "outstanding": round(t["due"]), "collected": round(t["collected"]),
                     "forecast": round(t["forecast"]) if t["forecastDays"] else None,
                     "comparisonCollected": comparison_collected,
                     "comparisonForecast": comparison_forecast,
                     "varianceAmount": comparison_variance,
                     "variancePct": comparison_pct,
                     "attainmentPct": attainment_pct,
                     "comparisonDays": len(comparison_days),
                     "forecastReconstructed": False, "slipped": 0,
                     "projection": projections.get(month["label"]), "isFuture": month["isFuture"]})

    summary = latest_upload_summary(db, user, today)
    return {"rows": rows,
            "model": {"name": "Customer average payment days",
                      "expectedDateRule": "Invoice due date + customer average days after due date",
                      "lateInvoiceRule": "If the expected date has already passed at upload time, forecast once on the day after the first upload where it is overdue.",
                      "defaultDelayDays": summary["defaultDelayDays"]},
            "meta": {"businessDate": today.isoformat(), "latestUpload": summary["latestUpload"],
                     "invoicesWithExcelDelay": summary["invoicesWithExcelDelay"],
                     "invoicesUsingDefaultDelay": summary["invoicesUsingDefaultDelay"],
                     "amountUsingDefaultDelay": round(summary["amountUsingDefaultDelay"]),
                     "customersWithExcel": summary["customersWithExcel"],
                     "customersUsingDefault": summary["customersUsingDefault"],
                     "customersStillUnmapped": summary["customersWithoutDelay"],
                     "customersWithUnverifiedDelay": summary["customersWithUnverifiedDelay"],
                     "invoicesWithUnverifiedDelay": summary["invoicesWithUnverifiedDelay"],
                     "amountWithUnverifiedDelay": round(summary["amountWithUnverifiedDelay"]),
                     "defaultDelayDays": summary["defaultDelayDays"],
                     "paymentPatternSource": "Customer Average Payment Days Excel, resolved to Customer IDs; missing or ambiguous matches use the 15-day default.",
                     "historicalDataMethod": "Each month is the sum of its daily values. Due and Forecast always use Outstanding (OS) uploads. Collected uses the selected source: outstanding reductions / manual payments from OS, or eligible bank-statement customer credits.",
                     "collectionSource": collection_source}}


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
        raise HTTPException(400, "Formula weights are no longer used. Forecast dates are determined by each customer's average payment days.")
    db.commit()
    return {"success": True}


@router.get("/analytics/discounting-option")
def analytics_discounting_option(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Customer-level outstanding by due month for this month and the next two months.

    Month buckets use the CURRENT outstanding amount of unpaid invoices whose
    due date falls in this month, next month, and the month after. They are not historical month-end balances;
    the legacy schema does not preserve immutable invoice balances per month.
    Average delay days comes from the shared Excel-to-Customer-ID resolver. Missing
    or ambiguous matches use the same 15-day fallback as the forecast ledger.
    """
    today = _business_today()
    preference_key = "discounting_option_preferences:" + str(user["id"])
    preference_row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key', {"key": preference_key})
    saved_preferences = _json(preference_row.get("value") if preference_row else None, []) or []
    if isinstance(saved_preferences, dict):
        saved_preferences = saved_preferences.get("customerIds", [])
    selected_customer_ids = [str(value) for value in saved_preferences if value]
    current_month = date(today.year, today.month, 1)
    month_defs = []
    for offset in (0, 1, 2):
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
            "periodLabel": ("This month" if offset == 0 else "Next month" if offset == 1 else "Next to next month"),
            "start": start,
            "endExclusive": end_exclusive,
        })

    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    if scope_sql == "FALSE":
        return {"months": [{"key": m["key"], "label": m["label"], "periodLabel": m["periodLabel"]} for m in month_defs], "rows": [],
                "totals": {m["key"]: 0 for m in month_defs},
                "selectedCustomerIds": [],
                "definitions": {
                    "outstanding": "Current unpaid invoice balances grouped by invoice due month.",
                    "averageDelayDays": "Customer-specific average calendar days after invoice due date from Master Data → Customer Average Payment Days. Missing or ambiguous matches use the 15-day default.",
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

    # Reuse the exact resolver used by the invoice ledger and forecast detail.
    # This prevents this screen from selecting a different duplicate workbook row.
    from apps.analytics.payment_days import load_customer_delay_profiles
    delay_profiles, delay_diagnostics = load_customer_delay_profiles(db)

    # Populate the selector from all customers visible to this user, not only
    # customers who happen to have an invoice due in the three displayed months.
    customer_rows = _rows(db, f'SELECT c.id AS "customerId", c.name AS "customerName" FROM public."Customer" c WHERE {scope_sql} ORDER BY c.name', scope_params)
    by_customer = {}
    for customer_row in customer_rows:
        cid = customer_row["customerId"]
        profile = delay_profiles.get(str(cid), {})
        delay_source = profile.get("source", "default")
        by_customer[cid] = {
            "customerId": cid,
            "customerName": customer_row["customerName"],
            "outstandingByMonth": {m["key"]: 0.0 for m in month_defs},
            "averageDelayDays": profile.get("averageDaysToPay", 15),
            "averageDelayDaysSource": "customer_avg_payment_excel" if delay_source == "excel" else "default_15_days",
            "averageDelayDaysMatchReason": profile.get("matchReason", "missing_excel_match"),
            # Backward-compatible aliases for callers from earlier builds.
            "averagePayDays": profile.get("averageDaysToPay", 15),
            "averagePayDaysSource": "customer_avg_payment_excel" if delay_source == "excel" else "default_15_days",
        }

    for row in outstanding_rows:
        entry = by_customer.get(row["customerId"])
        if entry is None:
            continue
        key = row.get("monthKey")
        if key in entry["outstandingByMonth"]:
            entry["outstandingByMonth"][key] += _num(row.get("outstanding"))

    month_keys = [m["key"] for m in month_defs]
    rows = []
    for entry in by_customer.values():
        month_values = entry["outstandingByMonth"]
        entry["last3MonthsTotal"] = round(sum(month_values.values()), 2)
        entry["outstandingByMonth"] = {k: round(v, 2) for k, v in month_values.items()}
        rows.append(entry)

    rows.sort(key=lambda x: (-x["last3MonthsTotal"], str(x["customerName"]).lower()))
    totals = {key: round(sum(r["outstandingByMonth"][key] for r in rows), 2) for key in month_keys}
    return {
        "months": [{"key": m["key"], "label": m["label"], "periodLabel": m["periodLabel"]} for m in month_defs],
        "rows": rows,
        "totals": totals,
        "selectedCustomerIds": selected_customer_ids,
        "definitions": {
            "outstanding": "Current outstanding on unpaid invoices, grouped by invoice due month. These are not historical month-end balances.",
            "averageDelayDays": "Customer-specific average calendar days after invoice due date from Master Data → Customer Average Payment Days. Missing or ambiguous matches use the 15-day default.",
        },
        "meta": {"businessDate": today.isoformat(), "customerCount": len(rows), "paymentDaysMapping": delay_diagnostics},
    }


@router.post("/analytics/discounting-option/preferences")
def save_discounting_option_preferences(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Persist a user's selected customer rows for the Discounting screen."""
    raw_ids = body.get("selectedCustomerIds", [])
    if not isinstance(raw_ids, list) or len(raw_ids) > 5000:
        raise HTTPException(400, "selectedCustomerIds must be a list of at most 5,000 customer IDs")
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    allowed = set()
    if scope_sql != "FALSE":
        allowed = {str(row["id"]) for row in _rows(db, f'SELECT c.id FROM public."Customer" c WHERE {scope_sql}', scope_params)}
    selected = list(dict.fromkeys(str(value) for value in raw_ids if value and str(value) in allowed))
    key = "discounting_option_preferences:" + str(user["id"])
    value = json.dumps(selected)
    db.execute(text("""INSERT INTO public."AppSetting" (id,key,value,"updatedAt")
        VALUES (:id,:key,:value,now())
        ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, "updatedAt"=now()"""),
        {"id": _id(), "key": key, "value": value})
    db.commit()
    return {"success": True, "selectedCustomerIds": selected}


SHEET8_SETTING_KEY = "discounting_option_preferences:sheet8"   # "discounting_option_preferences:" keeps it out of GET /settings


def _sheet8_config(db):
    row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key', {"key": SHEET8_SETTING_KEY})
    cfg = _json(row.get("value") if row else None, {}) or {}
    if not isinstance(cfg, dict):
        cfg = {}
    cfg.setdefault("settings", {})
    cfg.setdefault("customers", {})
    cfg.setdefault("picked", [])
    cfg.setdefault("billDueDates", {})
    cfg.setdefault("view", {})
    return cfg


@router.get("/analytics/discounting-option/sheet")
def discounting_sheet(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Sheet 8 (bill discounting summary): customer rows costed bill by bill.

    Query: asOn=YYYY-MM-DD (discount / pay-out date, default today),
           profit=all|yes (only bills whose profit on OD reaches the threshold),
           group=all|under30|31-60|over60 (days group of the bills); both default to the saved view,
           bills=<customerId>,<customerId> (also send the bill list of these customers).
    Only bills that are ticked ("picked") are costed. Rates etc. are saved with POST .../sheet/config.
    """
    from apps.analytics import discounting as disc
    today = _business_today()
    as_on_raw = request.query_params.get("asOn")
    as_on = disc.to_date(as_on_raw) if as_on_raw else today
    if as_on is None:
        raise HTTPException(400, "asOn must be a date in YYYY-MM-DD format")
    cfg = _sheet8_config(db)
    view = cfg.get("view") or {}
    profit_filter = request.query_params.get("profit") or view.get("profit") or "all"
    group_filter = request.query_params.get("group") or view.get("group") or "all"
    if profit_filter not in ("all", "yes") or group_filter not in disc.GROUP_FILTERS:
        raise HTTPException(400, "Invalid profit or group filter")
    want_bills = {v for v in (request.query_params.get("bills") or "").split(",") if v}

    settings = {**disc.DEFAULT_SETTINGS, **(cfg.get("settings") or {})}
    meta = {"asOn": as_on.isoformat(), "today": today.isoformat(), "profitFilter": profit_filter, "groupFilter": group_filter}
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    if scope_sql == "FALSE":
        return {"rows": [], "settings": settings, "selectedCustomerIds": [], "meta": meta}

    customer_rows = _rows(db, f'SELECT c.id, c.name FROM public."Customer" c WHERE {scope_sql} ORDER BY c.name', scope_params)
    override_ids = list((cfg.get("billDueDates") or {}).keys()) + list((cfg.get("billDiscDates") or {}).keys())
    invoice_rows = _rows(db, f"""SELECT i.id, i."customerId" AS "customerId", i."invoiceNumber" AS "invoiceNumber",
            i."dueDate" AS "dueDate", i."outstandingAmount" AS amount
        FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql} AND i."isPaid"=false AND i."outstandingAmount">0 AND i."dueDate" IS NOT NULL
          AND (i."dueDate"::date > :as_on OR i.id=ANY(:override_ids))""",
        {**scope_params, "as_on": as_on, "override_ids": override_ids})

    from apps.analytics.payment_days import load_customer_delay_profiles
    delay_profiles, _diagnostics = load_customer_delay_profiles(db)
    customers = []
    for row in customer_rows:
        profile = delay_profiles.get(str(row["id"]), {})
        customers.append({
            "id": str(row["id"]), "name": row["name"],
            "delayDays": int(round(float(profile.get("averageDaysToPay", 15)))),
            "delaySource": "master" if profile.get("source") == "excel" else "default",
        })
    invoices = [{"id": str(r["id"]), "customerId": str(r["customerId"]), "invoiceNumber": r["invoiceNumber"],
                 "dueDate": r["dueDate"], "amount": _num(r["amount"])} for r in invoice_rows]

    sheet = disc.build_sheet(customers, invoices, cfg, as_on, profit_filter, group_filter)

    preference_row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key',
                          {"key": "discounting_option_preferences:" + str(user["id"])})
    saved_preferences = _json(preference_row.get("value") if preference_row else None, []) or []
    if isinstance(saved_preferences, dict):
        saved_preferences = saved_preferences.get("customerIds", [])
    visible_ids = {c["id"] for c in customers}
    selected_ids = [str(v) for v in saved_preferences if v and str(v) in visible_ids]

    # The bill list is only sent for customers that are on the sheet, have a rate or a ticked bill, or were asked for.
    active = set(selected_ids) | want_bills | {r["customerId"] for r in sheet["rows"] if r["rate"] is not None or r["pickedCount"]}
    for r in sheet["rows"]:
        if r["customerId"] not in active:
            r["bills"] = []
    meta["customerCount"] = len(customers)
    return {"rows": sheet["rows"], "settings": sheet["settings"], "selectedCustomerIds": selected_ids, "meta": meta}


@router.post("/analytics/discounting-option/sheet/config")
def save_discounting_sheet_config(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Save Sheet 8 inputs in one go. Partial updates are merged into the shared configuration.

    body = {
      "settings": {"loanRate": 10.8, "roiRate": 7, "profitThreshold": 1000},
      "customers": {"<customerId>": {"rate": 9.1|null, "delayDays": 3|null, "payoutDate": "YYYY-MM-DD"|null}},
      "picked": {"add": [invoiceId], "remove": [invoiceId]},
      "billDueDates": {"<invoiceId>": "YYYY-MM-DD"|null},
      "billDiscDates": {"<invoiceId>": "YYYY-MM-DD"|null},
      "clearPicked": true|false   (untick every bill and drop per-bill dates before applying "picked" / "billDiscDates"),
      "view": {"profit": "all"|"yes", "group": "all"|"under30"|"31-60"|"over60"}
    }
    A key that is present with null clears that value; a key that is absent is left alone.
    """
    from apps.analytics import discounting as disc
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid request body")
    new_settings, new_customers, pick_add, pick_remove, new_due, new_view, new_disc = {}, {}, [], [], {}, {}, {}
    try:
        settings_in = body.get("settings") or {}
        if "loanRate" in settings_in:
            value = disc.validate_rate(settings_in["loanRate"], label="Loan rate")
            if value is None:
                raise ValueError("Loan rate is required")
            new_settings["loanRate"] = value
        if "roiRate" in settings_in:
            value = disc.validate_rate(settings_in["roiRate"], allow_zero=True, label="ROI")
            if value is None:
                raise ValueError("ROI is required")
            new_settings["roiRate"] = value
        if "profitThreshold" in settings_in:
            try:
                threshold = float(str(settings_in["profitThreshold"]).replace(",", ""))
            except (TypeError, ValueError):
                raise ValueError("Profit threshold must be a number")
            if not (0 <= threshold <= 1e9) or threshold != threshold:
                raise ValueError("Profit threshold must be between 0 and 1,000,000,000")
            new_settings["profitThreshold"] = threshold

        customers_in = body.get("customers") or {}
        if not isinstance(customers_in, dict) or len(customers_in) > 5000:
            raise ValueError("customers must be an object with at most 5,000 entries")
        for cid, fields in customers_in.items():
            if not isinstance(fields, dict):
                raise ValueError("Each customer entry must be an object")
            parsed = {}
            if "rate" in fields:
                parsed["rate"] = disc.validate_rate(fields["rate"], label="Rate of discount")
            if "delayDays" in fields:
                parsed["delayDays"] = disc.validate_delay(fields["delayDays"])
            for key, label in (("discDate", "Discount date"), ("benefitFrom", "Benefit-from date")):
                if key in fields:
                    parsed[key] = disc.validate_iso_date(fields[key], label)
            if "overrides" in fields:
                if not isinstance(fields["overrides"], dict):
                    raise ValueError("overrides must be an object")
                parsed["overrides"] = {k: disc.validate_override(k, v) for k, v in fields["overrides"].items()}
            new_customers[str(cid)] = parsed

        picked_in = body.get("picked") or {}
        pick_add = [str(v) for v in (picked_in.get("add") or [])]
        pick_remove = [str(v) for v in (picked_in.get("remove") or [])]
        if len(pick_add) > 20000 or len(pick_remove) > 20000:
            raise ValueError("Too many invoices in one request")

        due_in = body.get("billDueDates") or {}
        if not isinstance(due_in, dict) or len(due_in) > 20000:
            raise ValueError("billDueDates must be an object with at most 20,000 entries")
        for invoice_id, raw in due_in.items():
            new_due[str(invoice_id)] = disc.validate_iso_date(raw, "Due date")

        disc_in = body.get("billDiscDates") or {}
        if not isinstance(disc_in, dict) or len(disc_in) > 20000:
            raise ValueError("billDiscDates must be an object with at most 20,000 entries")
        for invoice_id, raw in disc_in.items():
            new_disc[str(invoice_id)] = disc.validate_iso_date(raw, "Pay-out date")

        view_in = body.get("view") or {}
        if "profit" in view_in:
            if view_in["profit"] not in ("all", "yes"):
                raise ValueError("Invalid profit filter")
            new_view["profit"] = view_in["profit"]
        if "group" in view_in:
            if view_in["group"] not in disc.GROUP_FILTERS:
                raise ValueError("Invalid days group filter")
            new_view["group"] = view_in["group"]
    except ValueError as exc:
        raise HTTPException(400, str(exc))

    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    allowed_customers, allowed_invoices = set(), set()
    if scope_sql != "FALSE":
        if new_customers:
            allowed_customers = {str(r["id"]) for r in _rows(
                db, f'SELECT c.id FROM public."Customer" c WHERE c.id=ANY(:ids) AND {scope_sql}',
                {"ids": list(new_customers), **scope_params})}
        invoice_ids = list(dict.fromkeys(pick_add + pick_remove + list(new_due) + list(new_disc)))
        if invoice_ids:
            allowed_invoices = {str(r["id"]) for r in _rows(
                db, f'SELECT i.id FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId" '
                    f'WHERE i.id=ANY(:ids) AND {scope_sql}', {"ids": invoice_ids, **scope_params})}

    # The configuration is shared, so read-modify-write under a row lock.
    db.execute(text("""INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:key,'{}',now())
        ON CONFLICT (key) DO NOTHING"""), {"id": _id(), "key": SHEET8_SETTING_KEY})
    row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key FOR UPDATE', {"key": SHEET8_SETTING_KEY})
    cfg = _json(row.get("value") if row else None, {}) or {}
    for key, default in (("settings", {}), ("customers", {}), ("picked", []), ("billDueDates", {}), ("billDiscDates", {}), ("view", {})):
        cfg.setdefault(key, default)
    cfg.pop("excluded", None)                      # earlier build: bills were all counted unless excluded
    if body.get("clearPicked") is True:             # a new weekly run: only the bills of this upload stay ticked
        cfg["picked"], cfg["billDiscDates"] = [], {}
        for entry in cfg["customers"].values():     # per-customer costing dates belonged to the previous run
            entry.pop("discDate", None); entry.pop("benefitFrom", None); entry.pop("overrides", None)
    cfg["settings"].update(new_settings)
    cfg["view"].update(new_view)
    for cid, parsed in new_customers.items():
        if cid not in allowed_customers:
            continue
        entry = cfg["customers"].setdefault(cid, {})
        for key, value in parsed.items():
            if key == "overrides":
                merged = dict(entry.get("overrides") or {})
                for field, number in value.items():
                    if number is None:
                        merged.pop(field, None)
                    else:
                        merged[field] = number
                if merged:
                    entry["overrides"] = merged
                else:
                    entry.pop("overrides", None)
            elif value is None:
                entry.pop(key, None)
            else:
                entry[key] = value
        if not entry:
            cfg["customers"].pop(cid, None)
    drop = {x for x in pick_remove if x in allowed_invoices}
    picked = [v for v in dict.fromkeys(str(v) for v in cfg["picked"]) if v not in drop]
    picked += [v for v in dict.fromkeys(pick_add) if v in allowed_invoices and v not in picked]
    cfg["picked"] = picked[-50000:]
    for invoice_id, value in new_due.items():
        if invoice_id not in allowed_invoices:
            continue
        if value is None:
            cfg["billDueDates"].pop(invoice_id, None)
        else:
            cfg["billDueDates"][invoice_id] = value
    for invoice_id, value in new_disc.items():
        if invoice_id not in allowed_invoices:
            continue
        if value is None:
            cfg["billDiscDates"].pop(invoice_id, None)
        else:
            cfg["billDiscDates"][invoice_id] = value
    db.execute(text('UPDATE public."AppSetting" SET value=:value, "updatedAt"=now() WHERE key=:key'),
               {"key": SHEET8_SETTING_KEY, "value": json.dumps(cfg)})
    db.commit()
    return {"success": True, "settings": {**disc.DEFAULT_SETTINGS, **cfg["settings"]}}


@router.post("/analytics/discounting-option/sheet/match")
def match_discounting_rows(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Match rows of an uploaded list (the workbook's `eligible` sheet, a C2FO export, an LC register ...)
    to unpaid bills. Nothing is saved: the page applies the matches as unsaved changes.

    body = {"rows": [{"customer": str|null, "invoiceNumber": str|null, "amount": number|null, "dueDate": "YYYY-MM-DD"|null}]}
    """
    from apps.analytics import discounting as disc
    rows_in = body.get("rows") if isinstance(body, dict) else None
    if not isinstance(rows_in, list) or len(rows_in) > 5000:
        raise HTTPException(400, "rows must be a list of at most 5,000 lines")
    file_rows = []
    for item in rows_in:
        if not isinstance(item, dict):
            raise HTTPException(400, "Each line must be an object")
        try:
            amount = float(item["amount"]) if item.get("amount") not in (None, "") else None
        except (TypeError, ValueError):
            amount = None
        file_rows.append({"customer": str(item.get("customer") or "")[:200] or None,
                          "invoiceNumber": str(item.get("invoiceNumber") or "")[:200] or None,
                          "amount": amount, "dueDate": disc.to_date(item.get("dueDate"))})
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    if scope_sql == "FALSE":
        return {"results": [{"index": i, "status": "not_found", "reason": "no access"} for i in range(len(file_rows))]}
    universe_rows = _rows(db, f"""SELECT i.id, i."customerId" AS "customerId", c.name AS "customerName",
            i."invoiceNumber" AS "invoiceNumber", i."dueDate" AS "dueDate", i."outstandingAmount" AS amount
        FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql} AND i."isPaid"=false AND i."outstandingAmount">0 AND i."dueDate" IS NOT NULL""", scope_params)
    universe = [{**r, "id": str(r["id"]), "customerId": str(r["customerId"]), "amount": _num(r["amount"])} for r in universe_rows]
    return {"results": disc.match_rows(file_rows, universe)}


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
    collection_source = str(request.query_params.get("collectionSource", "OS")).upper().replace("-", "_")
    if collection_source not in ("OS", "BANK", "BANK_STATEMENT", "BANK_STATEMENTS", "STATEMENTS"):
        raise HTTPException(400, "collectionSource must be OS or BANK_STATEMENTS")
    collection_source = "BANK_STATEMENTS" if collection_source != "OS" else "OS"
    return daily_calendar(db, user, year, month, settings, _business_today(), collection_source)


@router.get("/forecast/day")
def forecast_day(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Invoice-wise forecast for one calendar day: what is expected to be received that day."""
    from apps.analytics.outstanding_ledger import forecast_detail_for_day
    raw = request.query_params.get("date")
    try:
        day = date.fromisoformat(raw or "")
    except ValueError:
        raise HTTPException(400, "date must be YYYY-MM-DD")
    collection_source = str(request.query_params.get("collectionSource", "OS")).upper().replace("-", "_")
    if collection_source not in ("OS", "BANK", "BANK_STATEMENT", "BANK_STATEMENTS", "STATEMENTS"):
        raise HTTPException(400, "collectionSource must be OS or BANK_STATEMENTS")
    collection_source = "BANK_STATEMENTS" if collection_source != "OS" else "OS"
    return forecast_detail_for_day(db, user, day, _business_today(), collection_source)


@router.get("/forecast/month-export")
def forecast_month_export(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    """One month of Due, Forecast and Collected, invoice by invoice, with the bank statement lines (for the Excel download)."""
    from apps.analytics.month_export import forecast_month
    try:
        year, month = map(int, str(request.query_params.get("month", "")).split("-"))
        date(year, month, 1)
    except ValueError:
        raise HTTPException(400, "month must be YYYY-MM")
    collection_source = str(request.query_params.get("collectionSource", "OS")).upper().replace("-", "_")
    if collection_source not in ("OS", "BANK", "BANK_STATEMENT", "BANK_STATEMENTS", "STATEMENTS"):
        raise HTTPException(400, "collectionSource must be OS or BANK_STATEMENTS")
    collection_source = "BANK_STATEMENTS" if collection_source != "OS" else "OS"
    return forecast_month(db, user, year, month, _business_today(), collection_source)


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


# The browser reports about once a minute, so one beat never legitimately carries much more than that.
USAGE_MAX_BEAT_SECONDS = 90


def _usage_user(credentials: HTTPAuthorizationCredentials | None = Depends(bearer), db: Session = Depends(get_db)):
    """The person really signed in. Deliberately ignores the impersonation cookie: time an administrator spends
    viewing as someone else must not be credited to that other person."""
    if not credentials:
        raise HTTPException(401, "Unauthorized")
    uid = str(decode_token(credentials.credentials).get("sub") or "")
    user = _one(db, 'SELECT id,"isActive" AS active FROM public."User" WHERE id=:id', {"id": uid})
    if not user or not user["active"]:
        raise HTTPException(401, "Unauthorized")
    return user


def _creditable_seconds(claimed: int, last_counted: float | None, now: float) -> int:
    """A person cannot use the app for longer than the time that has passed since it was last counted,
    however many tabs, windows, browsers or computers report it."""
    claimed = max(0, min(USAGE_MAX_BEAT_SECONDS, claimed))
    if last_counted is None:
        return claimed
    return max(0, min(claimed, int(now - last_counted + 1)))


@router.post("/usage/heartbeat")
def usage_heartbeat(body: dict, db: Session = Depends(get_db), user=Depends(_usage_user)):
    # Tabs still running the old tracker (no "v") also count time spent in other programs: ignore them until reloaded.
    seconds=int(body.get("seconds") or 0) if body.get("v")==2 else 0
    if seconds<=0: return {"ok":True,"added":0}
    # One writer at a time: the counters are single JSON values, so two people's beats used to overwrite each other.
    db.execute(text("SELECT pg_advisory_xact_lock(hashtext('usage_heartbeat'))"))
    from apps.settings.mapping import user_merges
    person=user_merges(db).get(user['id'],user['id'])  # logins mapped to one person share one clock
    seen_row=_one(db,'SELECT id,value FROM public."AppSetting" WHERE key=:k LIMIT 1',{"k":"usage_last_counted_json"})
    seen=_json(seen_row.get("value") if seen_row else None,{}) or {}
    now=time.time()
    seconds=_creditable_seconds(seconds,seen.get(person),now)
    if not seconds:
        db.commit(); return {"ok":True,"added":0}
    seen[person]=now
    if seen_row:
        db.execute(text('UPDATE public."AppSetting" SET value=:v,"updatedAt"=now() WHERE id=:id'),{"v":json.dumps(seen),"id":seen_row["id"]})
    else:
        db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:k,:v,now())'),{"id":_id(),"k":"usage_last_counted_json","v":json.dumps(seen)})
    today=_business_today()
    cutoff=(today-timedelta(days=365)).isoformat()
    def bump(setting_key, item_key, amount):
        row=_one(db,'SELECT id,value FROM public."AppSetting" WHERE key=:k LIMIT 1',{"k":setting_key})
        data=_json(row.get("value") if row else None,{}) or {}
        data[item_key]=int(data.get(item_key,0) or 0)+amount
        data={k:v for k,v in data.items() if k.split('|')[1:2] and k.split('|')[1]>=cutoff}
        value=json.dumps(data)
        if row:
            db.execute(text('UPDATE public."AppSetting" SET value=:v,"updatedAt"=now() WHERE id=:id'),{"v":value,"id":row["id"]})
        else:
            db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:k,:v,now())'),{"id":_id(),"k":setting_key,"v":value})
    bump('usage_daily_json',f"{user['id']}|{today.isoformat()}",seconds)
    # The page the time was spent on, by its first path segment (/sales/..., /forecast ...).
    page=re.sub(r"[^a-z0-9_-]","",(str(body.get("app") or "").strip("/").split("/")[0] or "home").lower())[:30] or "home"
    bump('usage_app_daily_json',f"{user['id']}|{today.isoformat()}|{page}",seconds)
    db.commit(); return {"ok":True,"added":seconds}
