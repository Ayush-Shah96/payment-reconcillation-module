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


def _forecast_customer_name_key(value):
    """Normalize Excel and database customer names, ignoring punctuation and spacing."""
    value = str(value or "").replace("\\u00a0", " ").casefold()
    return re.sub(r"[^a-z0-9]", "", value)


def _forecast_source_data(db, user, today, scope_sql=None, scope_params=None, payments_start=None, payments_end=None):
    '''Load open invoices, actual collections, commitments and imported Excel averages.

    The imported customer Excel is the minimum promised delay after due date.
    Verified payment history may increase that delay, but can never shorten the
    Excel minimum. Customers missing from Excel use verified payment history;
    customers missing both use the system default.
    The optional payment date window applies only to actual Collected values.
    '''
    if scope_sql is None:
        scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    scope_params = scope_params or {}
    if scope_sql == "FALSE":
        return {"customers": [], "invoices": [], "payments": [], "commitments": [],
                "patterns": {}, "portfolioDays": FORECAST_DEFAULT_DELAY_DAYS,
                "customersWithExcel": 0, "customersUsingFallback": 0,
                "excelRecordCount": 0, "unlinkedCommitments": []}

    customers = _rows(db, f'''SELECT c.id,c.name FROM public."Customer" c WHERE {scope_sql}''', scope_params)
    customer_ids = [r["id"] for r in customers]
    if not customer_ids:
        return {"customers": [], "invoices": [], "payments": [], "commitments": [],
                "patterns": {}, "portfolioDays": FORECAST_DEFAULT_DELAY_DAYS,
                "customersWithExcel": 0, "customersUsingFallback": 0,
                "excelRecordCount": 0, "unlinkedCommitments": []}

    invoices = _rows(db, f'''SELECT i.id,i."customerId" AS "customerId",i."invoiceNumber" AS "invoiceNumber",
            i."invoiceDate" AS "invoiceDate",i."dueDate" AS "dueDate",i."creditPeriod" AS "creditPeriod",
            i."invoiceAmount" AS "invoiceAmount",i."outstandingAmount" AS outstanding,
            i."isPaid" AS "isPaid",c.name AS "customerName"
        FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql} AND i."isPaid"=false AND COALESCE(i."outstandingAmount",0)>0
          AND i."dueDate" IS NOT NULL''', scope_params)

    payment_window_sql = ""
    payment_window_params = dict(scope_params)
    if payments_start is not None:
        payment_window_sql += ' AND p."paymentDate">=:payments_start'
        payment_window_params["payments_start"] = payments_start
    if payments_end is not None:
        payment_window_sql += ' AND p."paymentDate"<:payments_end'
        payment_window_params["payments_end"] = payments_end
    payments = _rows(db, f'''SELECT p.amount,p."paymentDate" AS "paymentDate",p.source::text AS source,
            i."customerId" AS "customerId",p."invoiceId" AS "invoiceId",i."invoiceDate" AS "invoiceDate"
        FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId"
        JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql} AND COALESCE(p.source::text, '') <> 'SNAPSHOT_INFERRED'{payment_window_sql}''', payment_window_params)
    # Full history is independent of current open invoices and the reporting window.
    # Fully paid invoices are essential evidence of customer payment behaviour.
    pattern_payments = _rows(db, f'''SELECT p.amount,p."paymentDate" AS "paymentDate", p."invoiceId" AS "invoiceId",
            i."customerId" AS "customerId",i."dueDate" AS "dueDate"
        FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId"
        JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql} AND i."dueDate" IS NOT NULL
          AND COALESCE(p.source::text, '') <> 'SNAPSHOT_INFERRED'
          AND COALESCE(p.amount,0)>0 AND p."paymentDate" IS NOT NULL''', scope_params)

    commitments = _rows(db, f'''SELECT cm.id,cm."customerId" AS "customerId",
            cm."invoiceId" AS "invoiceId",cm.amount,cm."promisedDate" AS "promisedDate",
            cm.status::text AS status
        FROM public."Commitment" cm JOIN public."Customer" c ON c.id=cm."customerId"
        WHERE {scope_sql} AND cm.status::text IN ('PENDING','PARTIAL')
          AND cm."promisedDate" IS NOT NULL''', scope_params)

    avg_days_setting = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key LIMIT 1',
                             {"key": "customer_average_payment_days"})
    avg_days_payload = _json(avg_days_setting.get("value") if avg_days_setting else None, {}) or {}
    imported_by_name = {}
    excel_record_count = 0
    for row in avg_days_payload.get("rows", []) if isinstance(avg_days_payload, dict) else []:
        name = _forecast_customer_name_key(row.get("customerName"))
        try:
            value = float(row.get("averageDaysToPay")) if row.get("averageDaysToPay") not in (None, "") else None
        except (TypeError, ValueError):
            value = None
        if name and value is not None:
            imported_by_name.setdefault(name, []).append(value)
            excel_record_count += 1
    # Duplicate Excel customer rows are averaged rather than silently selecting one.
    imported_by_name = {name: sum(values) / len(values) for name, values in imported_by_name.items() if values}

    # Amount-weighted customer latency: Due Date -> Payment Date.
    weighted_history = {}
    for pay in pattern_payments:
        paid = _as_date(pay.get("paymentDate"))
        due = _as_date(pay.get("dueDate"))
        amount = max(0.0, _num(pay.get("amount")))
        if paid and due and amount > 0:
            bucket = weighted_history.setdefault(pay["customerId"], [0.0, 0.0])
            bucket[0] += (paid - due).days * amount
            bucket[1] += amount

    patterns = {}
    for customer in customers:
        cid = customer["id"]
        history = weighted_history.get(cid)
        history_days = (history[0] / history[1]) if history and history[1] > 0 else None
        excel_days = imported_by_name.get(_forecast_customer_name_key(customer.get("name")))
        if excel_days is not None:
            # Excel is the source-of-truth minimum: payment behaviour may prove
            # the customer takes longer, but must never pull the forecast earlier.
            effective_days = max(float(excel_days), float(history_days)) if history_days is not None else float(excel_days)
            patterns[cid] = {"averageDaysToPay": effective_days,
                             "source": "excel_minimum" if history_days is not None else "excel"}
        elif history_days is not None:
            patterns[cid] = {"averageDaysToPay": history_days, "source": "payment_history"}
        else:
            patterns[cid] = {"averageDaysToPay": None, "source": "system_default"}

    return {"customers": customers, "invoices": invoices, "payments": payments,
            "commitments": commitments, "patterns": patterns, "patternPayments": pattern_payments,
            "portfolioDays": FORECAST_DEFAULT_DELAY_DAYS,
            "customersWithExcel": sum(1 for x in patterns.values() if x["source"] == "excel"),
            "customersUsingFallback": sum(1 for x in patterns.values() if x["source"] != "excel"),
            "excelRecordCount": excel_record_count,
            "unlinkedCommitments": [c for c in commitments if not c.get("invoiceId")]}


def _forecast_invoice_predictions(data, today):
    # Create invoice-level prediction slices; commitments take priority.
    commitments_by_invoice = {}
    for cm in data["commitments"]:
        if cm.get("invoiceId") and _as_date(cm.get("promisedDate")):
            commitments_by_invoice.setdefault(cm["invoiceId"], []).append(cm)
    predictions = []
    for inv in data["invoices"]:
        due = _as_date(inv.get("dueDate"))
        if not due:
            continue
        outstanding = max(0.0, _num(inv.get("outstanding")))
        if outstanding <= 0:
            continue
        info = data["patterns"].get(inv["customerId"], {})
        payment_days = info.get("averageDaysToPay")
        if payment_days is not None:
            # Common business definition: expected payment date = due date + latency.
            latency = round(float(payment_days))
            normal_date = due + timedelta(days=latency)
            source = info.get("source", "payment_history")
        else:
            latency = FORECAST_DEFAULT_DELAY_DAYS
            normal_date = due + timedelta(days=latency)
            source = "system_default"
        # Overdue: the expected date has already passed, so the amount is expected today.
        slipped = normal_date < today
        if slipped:
            normal_date = today
        allocated = 0.0
        active = sorted(commitments_by_invoice.get(inv["id"], []), key=lambda x: _as_date(x.get("promisedDate")) or date.max)
        for cm in active:
            promised = _as_date(cm.get("promisedDate"))
            amount = min(max(0.0, _num(cm.get("amount"))), max(0.0, outstanding - allocated))
            if amount <= 0 or not promised or promised < today:
                continue
            predictions.append({"invoiceId": inv["id"], "customerId": inv["customerId"],
                "dueDate": due, "predictedDate": promised, "predictedAmount": amount,
                "source": "commitment", "delayDays": (promised - due).days, "commitmentId": cm["id"], "slipped": False})
            allocated += amount
            if allocated >= outstanding:
                break
        remainder = max(0.0, outstanding - allocated)
        if remainder > 0:
            predictions.append({"invoiceId": inv["id"], "customerId": inv["customerId"],
                "dueDate": due, "predictedDate": normal_date, "predictedAmount": remainder,
                "source": source, "delayDays": latency, "commitmentId": None, "slipped": slipped})
    return predictions


def _historical_outstanding_by_month(db, user, months):
    """Reconstruct month-end exposure with batched invoice/payment reads."""
    if not months:
        return {}
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    last = max(m["end"] for m in months)
    invoices = _rows(db, f'''SELECT i.id,i."invoiceAmount" AS "invoiceAmount",
            i."dueDate"::date AS "dueDate"
        FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql} AND i."dueDate" IS NOT NULL''', scope_params)
    payments = _rows(db, f'''SELECT p."invoiceId" AS "invoiceId",
            p."paymentDate"::date AS "paymentDate",p.amount
        FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId"
        JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql} AND COALESCE(p.source::text, '') <> 'SNAPSHOT_INFERRED'
          AND p."paymentDate"::date <= :last_end''', {**scope_params, "last_end": last})
    paid_by_invoice = {}
    for payment in payments:
        paid_by_invoice.setdefault(payment["invoiceId"], []).append(
            (_as_date(payment["paymentDate"]), max(0.0, _num(payment["amount"]))))
    result = {}
    for month in months:
        month_end = month["end"]
        total = 0.0
        for inv in invoices:
            due = _as_date(inv.get("dueDate"))
            if not due or due > month_end:
                continue
            paid = sum(amount for paid_date, amount in paid_by_invoice.get(inv["id"], [])
                       if paid_date and paid_date <= month_end)
            total += max(0.0, _num(inv.get("invoiceAmount")) - paid)
        result[month["start"]] = total
    return result


def _historical_month_forecast(db, user, months, data):
    """Reconstruct historical expected collections with a single batched read."""
    historical = [m for m in months if not m["isFuture"] and not (m["start"] <= _business_today() <= m["end"])]
    if not historical:
        return {}
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    last_end = max(m["end"] for m in historical)
    invoices = _rows(db, f'''SELECT i.id,i."customerId" AS "customerId",
            i."dueDate"::date AS "dueDate",i."invoiceAmount" AS "invoiceAmount"
        FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql} AND i."dueDate" IS NOT NULL''', scope_params)
    payments = _rows(db, f'''SELECT p."invoiceId" AS "invoiceId",
            p."paymentDate"::date AS "paymentDate",p.amount
        FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId"
        JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql} AND COALESCE(p.source::text, '') <> 'SNAPSHOT_INFERRED'
          AND p."paymentDate"::date <= :last_end''', {**scope_params, "last_end": last_end})
    paid_by_invoice = {}
    for payment in payments:
        paid_by_invoice.setdefault(payment["invoiceId"], []).append(
            (_as_date(payment["paymentDate"]), max(0.0, _num(payment["amount"]))))
    result = {}
    for month in historical:
        total = 0.0
        for inv in invoices:
            due = _as_date(inv.get("dueDate"))
            if not due:
                continue
            paid_before = sum(amount for paid_date, amount in paid_by_invoice.get(inv["id"], [])
                              if paid_date and paid_date < month["start"])
            balance = max(0.0, _num(inv.get("invoiceAmount")) - paid_before)
            if balance <= 0:
                continue
            pattern = data["patterns"].get(inv["customerId"], {})
            latency = round(float(pattern["averageDaysToPay"])) if pattern.get("averageDaysToPay") is not None else FORECAST_DEFAULT_DELAY_DAYS
            expected = due + timedelta(days=latency)
            if expected < month["start"]:
                expected = month["start"]
            if month["start"] <= expected <= month["end"]:
                total += balance
        result[month["start"]] = total
    return result


@router.get("/analytics/forecast")
def analytics_forecast(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Monthly forecast built from the same invoice-level prediction engine as Daily."""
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

    from apps.analytics.forecast_runs import ensure_forecast_tables, sync_collected_snapshots
    ensure_forecast_tables(db)
    sync_collected_snapshots(db, user)
    data = _forecast_source_data(db, user, today, payments_start=months[0]["start"],
                                 payments_end=months[-1]["end"] + timedelta(days=1))
    predictions = _forecast_invoice_predictions(data, today)

    setting_rows = _rows(db, 'SELECT key,value FROM public."AppSetting" WHERE key IN (\'analytics_projections\',\'forecast_formula\')')
    setting_map = {r["key"]: _json(r.get("value"), {}) for r in setting_rows}
    saved_cfg = setting_map.get("forecast_formula")
    saved_components = saved_cfg.get("components") if isinstance(saved_cfg, dict) else None
    cfg = {str(c.get("key")): c for c in saved_components if isinstance(c, dict)} if isinstance(saved_components, list) else {}
    for default in _forecast_defaults():
        cfg.setdefault(default["key"], default)

    def enabled(key):
        return bool(cfg.get(key, {}).get("enabled", False))

    def weight(key):
        try:
            return max(0.0, min(1.0, float(cfg.get(key, {}).get("weight", 0) or 0)))
        except (TypeError, ValueError):
            return 0.0

    smart_forecast = {}
    future_months = [m for m in months if m["isFuture"]]
    if future_months and enabled("per_customer"):
        first_future, last_future = future_months[0], future_months[-1]
        for pred in predictions:
            expected = pred["predictedDate"]
            target = first_future if expected < first_future["start"] else last_future if expected > last_future["end"] else next(
                (m for m in future_months if m["start"] <= expected <= m["end"]), first_future)
            smart_forecast[target["label"]] = smart_forecast.get(target["label"], 0.0) + pred["predictedAmount"]
        for cm in data["unlinkedCommitments"]:
            promised = _as_date(cm.get("promisedDate"))
            if not promised:
                continue
            target = next((m for m in future_months if m["start"] <= promised <= m["end"]), None)
            if target:
                smart_forecast[target["label"]] = smart_forecast.get(target["label"], 0.0) + _num(cm.get("amount"))

    payments_by_month = {}
    scope_sql_collected, scope_params_collected = _customer_scope_sql(db, user, "c")
    collected_month_rows = _rows(db, f'''SELECT date_trunc('month',s."paymentDate")::date AS month_start,
            COALESCE(SUM(s.amount),0) AS amount
        FROM public."CollectionsCollectedSnapshot" s
        JOIN public."Customer" c ON c.id=s."customerId"
        WHERE {scope_sql_collected} AND s."paymentDate">=:start AND s."paymentDate"<:end
        GROUP BY date_trunc('month',s."paymentDate")''',
        {**scope_params_collected, "start": months[0]["start"], "end": months[-1]["end"] + timedelta(days=1)})
    payments_by_month = {_as_date(row["month_start"]): _num(row["amount"]) for row in collected_month_rows}

    projections = setting_map.get("analytics_projections") if isinstance(setting_map.get("analytics_projections"), dict) else {}
    if user.get("role") == "SALESMAN":
        user_row = _one(db, 'SELECT projections FROM public."User" WHERE id=:id', {"id": user["id"]})
        projections = _json(user_row.get("projections") if user_row else None, {}) or {}
        if not projections:
            per_user = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key', {"key": "analytics_projections:" + str(user["id"])})
            projections = _json(per_user.get("value") if per_user else None, {}) or {}

    historical_outstanding = _historical_outstanding_by_month(db, user, [m for m in months if m["end"] < today])
    historical_forecast = _historical_month_forecast(db, user, months, data)

    rows = []
    for month in months:
        collected = payments_by_month.get(month["start"], 0.0) if not month["isFuture"] else 0.0
        # Historical exposure is reconstructed from original invoice amounts and verified receipts.
        is_current_month = month["start"] <= today <= month["end"]
        if month["isFuture"]:
            # Future Due is the exposure due in that month only; overdue balances
            # must not be repeated in every future month.
            outstanding = sum(_num(i.get("outstanding")) for i in data["invoices"]
                if _as_date(i.get("dueDate")) and month["start"] <= _as_date(i["dueDate"]) <= month["end"])
        elif is_current_month:
            # Current month includes overdue plus invoices due through month-end.
            outstanding = sum(_num(i.get("outstanding")) for i in data["invoices"]
                if _as_date(i.get("dueDate")) and _as_date(i["dueDate"]) <= month["end"])
        else:
            outstanding = historical_outstanding.get(month["start"], 0.0)
        forecast = historical_forecast.get(month["start"]) if not month["isFuture"] else 0.0
        slipped = 0.0
        is_current_month = month["start"] <= today <= month["end"]
        if is_current_month:
            base = sum(p["predictedAmount"] for p in predictions
                if month["start"] <= p["predictedDate"] <= month["end"]) * weight("per_customer") if enabled("per_customer") else 0.0
            if enabled("due_flat"):
                due_total = sum(_num(i["outstanding"]) for i in data["invoices"] if i.get("dueDate") and month["start"] <= _as_date(i["dueDate"]) <= month["end"])
                base += due_total * weight("due_flat")
            if enabled("overdue_flat"):
                overdue_total = sum(_num(i["outstanding"]) for i in data["invoices"] if i.get("dueDate") and _as_date(i["dueDate"]) < month["start"])
                base += overdue_total * weight("overdue_flat")
            if enabled("commitments_flat"):
                committed = sum(_num(c["amount"]) for c in data["commitments"] if month["start"] <= _as_date(c["promisedDate"]) <= month["end"])
                base = max(base, committed * weight("commitments_flat"))
            forecast = collected + round(base)
        if month["isFuture"]:
            base = smart_forecast.get(month["label"], 0.0) * weight("per_customer") if enabled("per_customer") else 0.0
            if enabled("due_flat"):
                due_total = sum(_num(i["outstanding"]) for i in data["invoices"] if i.get("dueDate") and month["start"] <= _as_date(i["dueDate"]) <= month["end"])
                base += due_total * weight("due_flat")
            if enabled("overdue_flat"):
                overdue_total = sum(_num(i["outstanding"]) for i in data["invoices"] if i.get("dueDate") and _as_date(i["dueDate"]) < month["start"])
                base += overdue_total * weight("overdue_flat")
            if enabled("commitments_flat"):
                committed = sum(_num(c["amount"]) for c in data["commitments"] if month["start"] <= _as_date(c["promisedDate"]) <= month["end"])
                base = max(base, committed * weight("commitments_flat"))
            forecast = round(base)
            if future_months and month is future_months[0]:
                slipped = sum(p["predictedAmount"] for p in predictions if p["predictedDate"] < future_months[0]["start"])
        rows.append({"month": month["label"], "outstanding": round(outstanding), "collected": round(collected),
                     "forecast": round(forecast) if forecast is not None else None,
                     "forecastReconstructed": bool(not month["isFuture"] and not (month["start"] <= today <= month["end"]) and historical_forecast.get(month["start"]) is not None), "slipped": round(slipped),
                     "projection": projections.get(month["label"]), "isFuture": month["isFuture"]})

    labels = {"per_customer": "Smart Per-Customer", "due_flat": "Due This Month (Flat)",
              "overdue_flat": "Overdue Balance (Flat)", "commitments_flat": "Commitments (Flat)"}
    components = [cfg[d["key"]] for d in _forecast_defaults()]
    active = [c for c in components if isinstance(c, dict) and c.get("enabled")]
    formula_parts = [f"{labels.get(c.get('key'), c.get('key'))} ×{round(weight(c.get('key')) * 100)}%" for c in active]
    warning = "Smart Per-Customer and Flat components are both ON — this may double-count outstanding amounts." if enabled("per_customer") and (enabled("due_flat") or enabled("overdue_flat")) else None
    # Persist monthly values against the immutable upload forecast version.
    # Historical months keep their first saved reconstruction; current/future
    # months are versioned on every new upload.
    from apps.analytics.forecast_runs import ensure_forecast_tables, create_forecast_run
    ensure_forecast_tables(db)
    latest_run = _one(db, '''SELECT id, "runDate" FROM public."CollectionsForecastRun"
        WHERE "runDate" <= :today ORDER BY "runDate" DESC, "createdAt" DESC LIMIT 1''', {"today": today})
    if not latest_run:
        created = create_forecast_run(db, user, trigger="INITIAL_FORECAST", today=today)
        latest_run = _one(db, '''SELECT id, "runDate" FROM public."CollectionsForecastRun" WHERE id=:id''',
                           {"id": created["runId"]})
    run_id = latest_run["id"] if latest_run else None
    scope_key = str(user.get("id") or "anonymous")
    if run_id:
        for month, row in zip(months, rows):
            params = {"id": _id(), "run_id": run_id, "scope_key": scope_key, "month_start": month["start"],
                      "label": row["month"], "outstanding": row["outstanding"],
                      "collected": row["collected"], "forecast": row["forecast"],
                      "projection": row["projection"], "reconstructed": row["forecastReconstructed"]}
            if month["isFuture"] or (month["start"] <= today <= month["end"]):
                db.execute(text('''INSERT INTO public."CollectionsForecastMonth"
                    (id,"runId","monthStart",label,outstanding,collected,forecast,projection,"isFuture","forecastReconstructed","scopeKey")
                    VALUES (:id,:run_id,:month_start,:label,:outstanding,:collected,:forecast,:projection,:is_future,:reconstructed,:scope_key)
                    ON CONFLICT ("runId","monthStart","scopeKey") DO NOTHING'''), {**params, "is_future": month["isFuture"]})
            else:
                # Freeze the first historical reconstruction only once.
                db.execute(text('''INSERT INTO public."CollectionsForecastMonth"
                    (id,"runId","monthStart",label,outstanding,collected,forecast,projection,"isFuture","forecastReconstructed","scopeKey")
                    SELECT :id,:run_id,:month_start,:label,:outstanding,:collected,:forecast,:projection,false,:reconstructed,:scope_key
                    WHERE NOT EXISTS (SELECT 1 FROM public."CollectionsForecastMonth" WHERE "monthStart"=:month_start AND "scopeKey"=:scope_key)
                    ON CONFLICT ("runId","monthStart","scopeKey") DO NOTHING'''), params)
        # Collected is an actual-receipt ledger, not a forecast estimate. Refresh
        # this one column from the durable Payment snapshot while leaving stored
        # historical Due/Forecast values untouched.
        for month, row in zip(months, rows):
            db.execute(text('''UPDATE public."CollectionsForecastMonth"
                SET collected=:collected
                WHERE "monthStart"=:month_start AND "scopeKey"=:scope_key'''),
                {"collected": row["collected"], "month_start": month["start"], "scope_key": scope_key})
        db.commit()
        for idx, month in enumerate(months):
            if month["isFuture"] or (month["start"] <= today <= month["end"]):
                saved = _one(db, '''SELECT label,outstanding,collected,forecast,projection,"forecastReconstructed"
                    FROM public."CollectionsForecastMonth" WHERE "runId"=:run_id AND "monthStart"=:month_start AND "scopeKey"=:scope_key''',
                    {"run_id": run_id, "month_start": month["start"], "scope_key": scope_key})
            else:
                saved = _one(db, '''SELECT label,outstanding,collected,forecast,projection,"forecastReconstructed"
                    FROM public."CollectionsForecastMonth" WHERE "monthStart"=:month_start AND "scopeKey"=:scope_key
                    ORDER BY "createdAt" ASC LIMIT 1''', {"month_start": month["start"], "scope_key": scope_key})
            if saved:
                rows[idx].update({"month": saved["label"], "outstanding": round(_num(saved["outstanding"])),
                    "collected": round(_num(saved["collected"])),
                    "forecast": round(_num(saved["forecast"])) if saved["forecast"] is not None else None,
                    "projection": projections.get(rows[idx]["month"]),
                    "forecastReconstructed": bool(saved["forecastReconstructed"])})

    return {"rows": rows, "formulaCfg": {"components": components},
            "formula": {"summary": "Forecast = " + " + ".join(formula_parts) if formula_parts else "No components enabled",
                        "components": formula_parts, "warning": warning},
            "meta": {"businessDate": today.isoformat(), "portfolioPatternDays": data["portfolioDays"],
                     "customersWithExcel": data["customersWithExcel"],
                     "customersUsingFallback": data["customersUsingFallback"],
                     "excelRecordCount": data.get("excelRecordCount", 0),
                     "paymentPatternSource": "Excel delay is the minimum; verified payment history can increase but never shorten it; otherwise verified history, else 15 days after due",
                     "historicalDataMethod": "Past month-end exposure is reconstructed as invoice amount less verified payments through month-end; past forecast is reconstructed from the invoice balance at month start and customer payment patterns. These are estimates, not saved historical forecasts."}}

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
    """Manually recalculate today's and future forecast using the latest Excel master data."""
    from apps.analytics.forecast_runs import ensure_forecast_tables, create_forecast_run, sync_collected_snapshots
    try:
        ensure_forecast_tables(db)
        sync_collected_snapshots(db, user)
        result = create_forecast_run(db, user, trigger="MANUAL_FORECAST_RECALCULATION")
        return {"success": True, "forecastRun": result,
                "message": "Forecast recalculated using the latest Customer Avg Payment Date Excel and current outstanding data. Historical collected receipts were retained."}
    except Exception as exc:
        db.rollback()
        raise HTTPException(500, f"Forecast recalculation failed: {exc}") from exc


@router.get("/forecast/daily")
def forecast_daily(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Daily calendar read from stored forecast runs: each day shows the latest run dated on or before it."""
    from apps.analytics.forecast_runs import read_daily_forecast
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
    return read_daily_forecast(db, user, year, month, settings)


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
