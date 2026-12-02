"""Implemented analytics API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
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
        {"key": "hist_blend", "enabled": True, "weight": 0.25},
        {"key": "due_flat", "enabled": False, "weight": 0.70},
        {"key": "overdue_flat", "enabled": False, "weight": 0.25},
        {"key": "commitments_flat", "enabled": False, "weight": 0.85},
    ]


@router.get("/analytics/forecast")
def analytics_forecast(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Monthly collections forecast ported from Collections' customer-latency model."""
    today = _business_today()
    try:
        past_count = max(1, min(36, int(request.query_params.get("past", "18"))))
        future_count = max(1, min(24, int(request.query_params.get("future", "12"))))
    except (TypeError, ValueError):
        raise HTTPException(400, "past and future must be valid integers")
    months = []
    for offset in range(-past_count, future_count + 1):
        index = today.year * 12 + today.month - 1 + offset
        year, month0 = divmod(index, 12)
        month = month0 + 1
        first = date(year, month, 1)
        next_index = year * 12 + month
        next_year, next_month0 = divmod(next_index, 12)
        next_start = date(next_year, next_month0 + 1, 1)
        months.append({"label": first.strftime("%b %y"), "start": first,
                       "end": next_start - timedelta(days=1), "isFuture": first > today.replace(day=1)})

    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    customer_ids, invoices, payments, commitments = [], [], [], []
    if scope_sql != "FALSE":
        customer_ids = [r["id"] for r in _rows(db,
            f'SELECT c.id FROM public."Customer" c WHERE c."isPaid"=false AND {scope_sql}', scope_params)]
        if customer_ids:
            invoices = _rows(db, '''SELECT i.id,i."customerId" AS "customerId",i."dueDate" AS "dueDate",
                i."outstandingAmount" AS outstanding FROM public."Invoice" i
                WHERE i."customerId"=ANY(:ids) AND i."isPaid"=false''', {"ids": customer_ids})
            commitments = _rows(db, '''SELECT "customerId" AS "customerId","invoiceId" AS "invoiceId",
                amount,"promisedDate" AS "promisedDate" FROM public."Commitment"
                WHERE "customerId"=ANY(:ids) AND status::text IN ('PENDING','PARTIAL','FULFILLED')''', {"ids": customer_ids})
        # Historical collections must include every payment in the caller's
        # visible customer scope, including customers now marked fully paid.
        # Do not nest this under `if customer_ids`: a portfolio with no currently
        # unpaid customers can still have valid collected history.
        payments = _rows(db, f'''SELECT p.amount,p."paymentDate" AS "paymentDate",
            i."customerId" AS "customerId",p."invoiceId" AS "invoiceId"
            FROM public."Payment" p
            JOIN public."Invoice" i ON i.id=p."invoiceId"
            JOIN public."Customer" c ON c.id=i."customerId"
            WHERE {scope_sql}''', scope_params)

    setting_rows = _rows(db, 'SELECT key,value FROM public."AppSetting" WHERE key IN (\'analytics_projections\',\'forecast_formula\')')
    setting_map = {r["key"]: _json(r.get("value"), {}) for r in setting_rows}
    saved_cfg = setting_map.get("forecast_formula")
    saved_components = saved_cfg.get("components") if isinstance(saved_cfg, dict) else None
    cfg = {str(c.get("key")): c for c in saved_components if isinstance(c, dict)} if isinstance(saved_components, list) else {}
    for default in _forecast_defaults():
        cfg.setdefault(default["key"], default)
    components = [cfg[d["key"]] for d in _forecast_defaults()]

    def enabled(key):
        return bool(cfg.get(key, {}).get("enabled", False))

    def weight(key):
        try:
            return max(0.0, min(1.0, float(cfg.get(key, {}).get("weight", 0) or 0)))
        except (TypeError, ValueError):
            return 0.0

    by_customer = {cid: [] for cid in customer_ids}
    for inv in invoices:
        by_customer.setdefault(inv["customerId"], []).append(inv)
    payment_by_invoice = {}
    for payment in payments:
        payment_by_invoice.setdefault(payment["invoiceId"], []).append(payment)

    patterns, customers_with_history = {}, []
    for cid, customer_invoices in by_customer.items():
        weighted_days = paid_total = 0.0
        for inv in customer_invoices:
            due = _as_date(inv.get("dueDate"))
            if not due:
                continue
            for payment in payment_by_invoice.get(inv["id"], []):
                amount = _num(payment.get("amount"))
                paid = _as_date(payment.get("paymentDate"))
                if amount <= 0 or not paid:
                    continue
                weighted_days += (paid - due).days * amount
                paid_total += amount
        pattern = round(weighted_days / paid_total) if paid_total else None
        balance = sum(_num(i.get("outstanding")) for i in customer_invoices)
        patterns[cid] = {"days": pattern, "balance": balance, "hasHistory": pattern is not None}
        if pattern is not None:
            customers_with_history.append((pattern, balance))

    history_balance = sum(balance for _days, balance in customers_with_history)
    if history_balance > 0:
        portfolio_days = round(sum(days * balance for days, balance in customers_with_history) / history_balance)
    elif customers_with_history:
        portfolio_days = round(sum(days for days, _balance in customers_with_history) / len(customers_with_history))
    else:
        portfolio_days = 15

    commitments_by_customer = {}
    for cm in commitments:
        commitments_by_customer.setdefault(cm["customerId"], []).append(cm)

    historical_rows = []
    for month in months:
        if month["isFuture"]:
            continue
        collected = sum(_num(p["amount"]) for p in payments
                        if month["start"] <= _as_date(p.get("paymentDate")) <= month["end"])
        exposure = sum(_num(i["outstanding"]) for i in invoices
                       if _as_date(i.get("dueDate")) and _as_date(i.get("dueDate")) <= month["end"])
        historical_rows.append((collected, exposure))
    total_exposure = sum(x[1] for x in historical_rows)
    historical_average = (sum(collected * (exposure / total_exposure) for collected, exposure in historical_rows)
                          if total_exposure else sum(x[0] for x in historical_rows) / max(len(historical_rows), 1))

    future_months = [m for m in months if m["isFuture"]]
    smart_forecast = {}
    if enabled("per_customer") and future_months:
        first_future, last_future = future_months[0], future_months[-1]
        for cid, customer_invoices in by_customer.items():
            info = patterns[cid]
            latency = info["days"] if info["hasHistory"] else portfolio_days
            cust_commitments = commitments_by_customer.get(cid, [])
            invoice_commitments = {}
            for cm in cust_commitments:
                promised = _as_date(cm.get("promisedDate"))
                target = next((m for m in future_months if promised and m["start"] <= promised <= m["end"]), None)
                if target and cm.get("invoiceId"):
                    entry = invoice_commitments.setdefault(cm["invoiceId"], {"month": target["label"], "amount": 0.0})
                    entry["amount"] += _num(cm.get("amount"))
            for inv in customer_invoices:
                due = _as_date(inv.get("dueDate"))
                if not due:
                    continue
                if inv["id"] in invoice_commitments:
                    entry = invoice_commitments[inv["id"]]
                    smart_forecast[entry["month"]] = smart_forecast.get(entry["month"], 0) + min(entry["amount"], _num(inv["outstanding"]))
                    continue
                expected = due + timedelta(days=latency)
                target = first_future if expected < first_future["start"] else last_future if expected > last_future["end"] else next(
                    (m for m in future_months if m["start"] <= expected <= m["end"]), first_future)
                smart_forecast[target["label"]] = smart_forecast.get(target["label"], 0) + _num(inv["outstanding"])
            for cm in cust_commitments:
                if cm.get("invoiceId"):
                    continue
                promised = _as_date(cm.get("promisedDate"))
                target = next((m for m in future_months if promised and m["start"] <= promised <= m["end"]), None)
                if target:
                    smart_forecast[target["label"]] = smart_forecast.get(target["label"], 0) + _num(cm["amount"])

    projections = setting_map.get("analytics_projections") if isinstance(setting_map.get("analytics_projections"), dict) else {}
    if user.get("role") == "SALESMAN":
        user_row = _one(db, 'SELECT projections FROM public."User" WHERE id=:id', {"id": user["id"]})
        projections = _json(user_row.get("projections") if user_row else None, {}) or {}
        if not projections:
            per_user = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key', {"key": "analytics_projections:" + str(user["id"])})
            projections = _json(per_user.get("value") if per_user else None, {}) or {}

    rows = []
    for month in months:
        collected = 0 if month["isFuture"] else sum(_num(p["amount"]) for p in payments
            if month["start"] <= _as_date(p.get("paymentDate")) <= month["end"])
        outstanding = sum(_num(i["outstanding"]) for i in invoices if i.get("dueDate") and (
            month["start"] <= _as_date(i["dueDate"]) <= month["end"] if month["isFuture"]
            else _as_date(i["dueDate"]) <= month["end"]))
        forecast = collected
        if month["isFuture"]:
            base = smart_forecast.get(month["label"], 0) * weight("per_customer") if enabled("per_customer") else 0
            if enabled("due_flat"):
                due_total = sum(_num(i["outstanding"]) for i in invoices if i.get("dueDate") and month["start"] <= _as_date(i["dueDate"]) <= month["end"])
                base += due_total * weight("due_flat")
            if enabled("overdue_flat"):
                overdue_total = sum(_num(i["outstanding"]) for i in invoices if i.get("dueDate") and _as_date(i["dueDate"]) < month["start"])
                base += overdue_total * weight("overdue_flat")
            if enabled("commitments_flat"):
                committed = sum(_num(c["amount"]) for c in commitments if month["start"] <= _as_date(c["promisedDate"]) <= month["end"])
                base = max(base, committed * weight("commitments_flat"))
            if enabled("hist_blend") and historical_average > 0:
                blend = weight("hist_blend")
                base = base * (1 - blend) + historical_average * blend
            forecast = round(base)
        rows.append({"month": month["label"], "outstanding": round(outstanding), "collected": round(collected),
                     "forecast": round(forecast), "projection": projections.get(month["label"]), "isFuture": month["isFuture"]})

    labels = {"per_customer": "Smart Per-Customer", "hist_blend": "Historical Blend", "due_flat": "Due This Month (Flat)",
              "overdue_flat": "Overdue Balance (Flat)", "commitments_flat": "Commitments (Flat)"}
    active = [c for c in components if isinstance(c, dict) and c.get("enabled")]
    formula_parts = [(f"blend {round(weight(c.get('key')) * 100)}% historical" if c.get("key") == "hist_blend"
                      else f"{labels.get(c.get('key'), c.get('key'))} ×{round(weight(c.get('key')) * 100)}%") for c in active]
    no_history = sum(1 for v in patterns.values() if not v["hasHistory"])
    fallback = None if not no_history else (
        f"{no_history} customer(s) with no pay history use portfolio average pattern (+{portfolio_days}d latency)"
        if customers_with_history else f"{no_history} customer(s) use default fallback (+{portfolio_days}d latency)")
    warning = "Smart Per-Customer and Flat components are both ON — this may double-count outstanding amounts." if enabled("per_customer") and (enabled("due_flat") or enabled("overdue_flat")) else None
    return {"rows": rows, "formulaCfg": {"components": components},
            "formula": {"summary": "Forecast = " + " + ".join(formula_parts) if formula_parts else "No components enabled",
                        "components": formula_parts + (["Fallback: " + fallback] if fallback else []), "warning": warning},
            "meta": {"businessDate": today.isoformat(), "portfolioPatternDays": portfolio_days,
                     "customersWithHistory": len(customers_with_history), "customersUsingFallback": no_history}}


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


@router.get("/analytics/discounting-option/preferences")
def get_discounting_option_preferences(db: Session = Depends(get_db), user=Depends(_require_user)):
    key = f"discounting_option_preferences:{user['id']}"
    row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key LIMIT 1', {"key": key})
    value = _json(row.get("value") if row else None, {}) or {}
    return {"selectedCustomerIds": value.get("selectedCustomerIds", []),
            "discounts": value.get("discounts", {})}


@router.put("/analytics/discounting-option/preferences")
def save_discounting_option_preferences(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    selected = body.get("selectedCustomerIds", [])
    discounts = body.get("discounts", {})
    if not isinstance(selected, list) or not isinstance(discounts, dict):
        raise HTTPException(400, "Selected customers and discount options must be valid lists and objects.")
    selected = list(dict.fromkeys(str(x) for x in selected if x))
    discounts = {str(k): str(v)[:500] for k, v in discounts.items() if k}
    key = f"discounting_option_preferences:{user['id']}"
    value = json.dumps({"selectedCustomerIds": selected, "discounts": discounts}, separators=(",", ":"))
    existing = _one(db, 'SELECT id FROM public."AppSetting" WHERE key=:key LIMIT 1', {"key": key})
    if existing:
        db.execute(text('UPDATE public."AppSetting" SET value=:value,"updatedAt"=now() WHERE id=:id'),
                   {"value": value, "id": existing["id"]})
    else:
        db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:key,:value,now())'),
                   {"id": _id(), "key": key, "value": value})
    db.commit()
    return {"success": True, "selectedCustomerIds": selected, "discounts": discounts}


@router.get("/analytics/discounting-option")
def analytics_discounting_option(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Customer-level outstanding by due month for the current month and the next three calendar months.

    Month buckets use the CURRENT outstanding amount of unpaid invoices whose
    due date falls in each month. They are not historical month-end balances;
    the legacy schema does not preserve immutable invoice balances per month.
    Average pay days is an amount-weighted average of payment date minus due
    date across all visible invoices with positive payment amounts.
    """
    today = _business_today()
    current_month = date(today.year, today.month, 1)
    month_defs = []
    for offset in (0, 1, 2, 3):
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
                    "averagePayDays": "Amount-weighted average days from invoice due date to payment date; negative means early payment.",
                }}

    first_month = month_defs[0]["start"]
    last_month_end = month_defs[-1]["endExclusive"]
    outstanding_rows = _rows(db, f'''SELECT c.id AS "customerId", c.name AS "customerName",
            to_char(date_trunc('month', i."dueDate")::date, 'YYYY-MM') AS "monthKey",
            COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false), 0) AS outstanding
        FROM public."Customer" c
        LEFT JOIN public."Invoice" i ON i."customerId"=c.id
          AND i."dueDate">=:month_start AND i."dueDate"<:month_end
          AND i."outstandingAmount">0
        WHERE {scope_sql}
        GROUP BY c.id, c.name, date_trunc('month', i."dueDate")''',
        {**scope_params, "month_start": first_month, "month_end": last_month_end})

    payday_rows = _rows(db, f'''SELECT i."customerId" AS "customerId",
            SUM((p."paymentDate"::date - i."dueDate"::date) * p.amount) AS weighted_days,
            SUM(p.amount) AS paid_amount
        FROM public."Payment" p
        JOIN public."Invoice" i ON i.id=p."invoiceId"
        JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql}
          AND i."dueDate" IS NOT NULL
          AND p.amount>0
        GROUP BY i."customerId"''', scope_params)

    by_customer = {}
    for row in outstanding_rows:
        cid = row["customerId"]
        entry = by_customer.setdefault(cid, {
            "customerId": cid,
            "customerName": row["customerName"],
            "outstandingByMonth": {m["key"]: 0.0 for m in month_defs},
            "averagePayDays": None,
        })
        key = row.get("monthKey")
        if key in entry["outstandingByMonth"]:
            entry["outstandingByMonth"][key] += _num(row.get("outstanding"))

    for row in payday_rows:
        entry = by_customer.get(row["customerId"])
        # Keep the report focused on customers with outstanding in the three
        # displayed months, while using the full visible payment history.
        if entry is None:
            continue
        paid_amount = _num(row.get("paid_amount"))
        if paid_amount > 0:
            entry["averagePayDays"] = round(_num(row.get("weighted_days")) / paid_amount)

    # Imported Customer Avg Payment Date values are the preferred delay-days
    # source for the Discount Option view; calculated payment history remains
    # the fallback for customers not present in the uploaded master data.
    avg_days_setting = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key LIMIT 1',
                             {"key": "customer_average_payment_days"})
    avg_days_payload = _json(avg_days_setting.get("value") if avg_days_setting else None, {}) or {}
    imported_days = {str(r.get("customerName") or "").strip().casefold(): r.get("averageDaysToPay")
                     for r in avg_days_payload.get("rows", []) if r.get("customerName")}
    for entry in by_customer.values():
        imported = imported_days.get(str(entry.get("customerName") or "").strip().casefold())
        if imported is not None:
            entry["averagePayDays"] = round(_num(imported), 2)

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
            "averagePayDays": "Amount-weighted average of payment date minus invoice due date across all visible payment history; negative values indicate early payment.",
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

@router.get("/forecast/daily")
def forecast_daily(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Daily collections forecast, preserving the original page's response contract."""
    month_param = request.query_params.get("month") or datetime.now(ZoneInfo(app_settings.business_timezone)).date().strftime("%Y-%m")
    try:
        year, month = map(int, month_param.split("-"))
        if month < 1 or month > 12: raise ValueError()
        month_start = date(year, month, 1)
    except Exception:
        raise HTTPException(400, "month must be YYYY-MM")
    next_start = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    month_end = next_start - timedelta(days=1)
    today = datetime.now(ZoneInfo(app_settings.business_timezone)).date()
    try:
        avg_factor = max(0, min(100, int(_setting(db, "forecast_avg_factor", "50") or 0)))
    except (TypeError, ValueError):
        avg_factor = 50
    settings = {
        "prepayTreatment": _setting(db, "forecast_prepay_treatment", "zero"),
        "avgFactor": avg_factor,
        "displayUnit": _setting(db, "forecast_display_unit", "lakh"),
        "weekStartDay": _setting(db, "forecast_week_start_day", "sunday"),
    }
    hide_negative = str(_setting(db, "hide_negative_invoices", "true")).lower() != "false"
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    if scope_sql == "FALSE":
        invoices, customer_ids, payments, history = [], [], [], []
    else:
        invoices = _rows(db, f'''SELECT i.id,i."customerId" AS "customerId",i."dueDate" AS "dueDate",
            i."outstandingAmount" AS outstanding,i."isPaid" AS "isPaid"
            FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId" WHERE {scope_sql}''', scope_params)
        customer_ids = [x["id"] for x in _rows(db, f'''SELECT c.id FROM public."Customer" c
            WHERE c."isPaid"=false AND {scope_sql}''', scope_params)]
        payments = _rows(db, f'''SELECT p.amount,p."paymentDate" AS "paymentDate"
            FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId"
            JOIN public."Customer" c ON c.id=i."customerId"
            WHERE p."paymentDate">=:start AND p."paymentDate"<:end AND {scope_sql}''',
            {**scope_params, "start": month_start, "end": next_start})
        history = _rows(db, f'''SELECT p.amount,p."paymentDate" AS "paymentDate",i."customerId" AS "customerId",
            i."dueDate" AS "dueDate" FROM public."Payment" p
            JOIN public."Invoice" i ON i.id=p."invoiceId" JOIN public."Customer" c ON c.id=i."customerId"
            WHERE (:hide_negative=false OR i."outstandingAmount">=0) AND {scope_sql}''',
            {**scope_params, "hide_negative": hide_negative})

    if hide_negative:
        invoices = [i for i in invoices if _num(i.get("outstanding")) >= 0]

    invoices_by_customer = {cid: [] for cid in customer_ids}
    for inv in invoices:
        if not inv["isPaid"]: invoices_by_customer.setdefault(inv["customerId"], []).append(inv)
    history_by_customer = {}
    for payment in history: history_by_customer.setdefault(payment["customerId"], []).append(payment)
    pattern_info = {}; weighted_pattern = outstanding_weight = 0.0
    for cid, customer_invoices in invoices_by_customer.items():
        weighted = total_paid = 0.0
        for payment in history_by_customer.get(cid, []):
            due, paid = payment.get("dueDate"), payment.get("paymentDate")
            if not due or not paid: continue
            due = due.date() if isinstance(due, datetime) else due
            paid = paid.date() if isinstance(paid, datetime) else paid
            amount = _num(payment["amount"])
            if amount <= 0: continue
            latency = (paid - due).days
            if settings["prepayTreatment"] == "zero" and latency < 0: latency = 0
            weighted += latency * amount; total_paid += amount
        pattern = round(weighted / total_paid) if total_paid else None
        balance = sum(_num(i["outstanding"]) for i in customer_invoices)
        if pattern is not None: weighted_pattern += pattern * balance; outstanding_weight += balance
        pattern_info[cid] = (pattern, balance, customer_invoices)
    portfolio_pattern = round(weighted_pattern / outstanding_weight) if outstanding_weight else 15

    due_map, collected_map, forecast_map = {}, {}, {}
    for inv in invoices:
        due = inv.get("dueDate")
        if not due: continue
        due = due.date() if isinstance(due, datetime) else due
        if month_start <= due <= month_end and not inv["isPaid"]:
            key = due.isoformat(); due_map[key] = due_map.get(key, 0) + _num(inv["outstanding"])
    for payment in payments:
        paid = payment["paymentDate"].date() if isinstance(payment["paymentDate"], datetime) else payment["paymentDate"]
        key = paid.isoformat(); collected_map[key] = collected_map.get(key, 0) + _num(payment["amount"])
    for pattern, _balance, customer_invoices in pattern_info.values():
        effective_pattern = pattern if pattern is not None else portfolio_pattern
        for inv in customer_invoices:
            due = inv.get("dueDate")
            if not due: continue
            due = due.date() if isinstance(due, datetime) else due
            if due > month_end: continue
            amount = _num(inv["outstanding"])
            if pattern is not None:
                expected = due + timedelta(days=effective_pattern)
                # Carry an expected payment date that has already passed into
                # the first day of the selected calendar month. Otherwise an
                # overdue invoice silently disappears from the daily forecast.
                if expected < month_start:
                    expected = month_start
                if expected <= month_end:
                    key = expected.isoformat(); forecast_map[key] = forecast_map.get(key, 0) + amount
            else:
                # No customer payment pattern: use the configured fallback
                # factor, but do not leave overdue balances on dates outside
                # the selected month.
                forecast_date = max(due, month_start)
                if forecast_date <= month_end:
                    key = forecast_date.isoformat()
                    forecast_map[key] = forecast_map.get(key, 0) + amount * (settings["avgFactor"] / 100)

    days = []
    for day_num in range(1, month_end.day + 1):
        current = date(year, month, day_num); key = current.isoformat()
        is_past, is_today = current < today, current == today
        days.append({"date": key, "dueAmount": round(due_map.get(key, 0)),
            "collectedAmount": round(collected_map[key]) if key in collected_map else None,
            "forecastAmount": round(forecast_map.get(key, 0)),
            "isPast": is_past, "isToday": is_today})
    return {"days": days, "settings": settings}

@router.post("/forecast/daily")
def forecast_daily_update(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    key, value = str(body.get("key") or ""), body.get("value")
    allowed = {"forecast_prepay_treatment", "forecast_avg_factor", "forecast_display_unit", "forecast_week_start_day"}
    if key not in allowed or value is None: raise HTTPException(400, "Invalid forecast setting")
    if key == "forecast_prepay_treatment" and value not in ("zero", "negative"): raise HTTPException(400, "Invalid prepayment treatment")
    if key == "forecast_display_unit" and value not in ("full", "lakh", "crore"): raise HTTPException(400, "Invalid display unit")
    if key == "forecast_week_start_day" and value not in ("sunday", "monday"): raise HTTPException(400, "Invalid week start day")
    if key == "forecast_avg_factor":
        try: value = max(0, min(100, int(value)))
        except Exception: raise HTTPException(400, "Average factor must be between 0 and 100")
    row = _one(db, 'SELECT id FROM public."AppSetting" WHERE key=:key', {"key": key})
    if row:
        db.execute(text('UPDATE public."AppSetting" SET value=:value,"updatedAt"=now() WHERE id=:id'), {"value": str(value), "id": row["id"]})
    else:
        db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:key,:value,now())'), {"id": _id(), "key": key, "value": str(value)})
    db.commit(); return {"ok": True}

@router.post("/usage/heartbeat")
def usage_heartbeat(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    seconds=max(0,min(3600,int(body.get("seconds") or body.get("activeSeconds") or 0)))
    app_path=str(body.get("app") or "/dashboard")
    app_key=next((key for prefix,key in [
        ("/follow-up","Follow-ups"),("/commitments","Follow-ups"),("/reminders","Follow-ups"),
        ("/forecast","Forecast"),("/reports","Forecast"),("/analytics","Forecast"),
        ("/discounting-option","Discount Option"),("/payments","Payments"),("/invoices","Invoices"),
        ("/customers","Invoices"),("/credit-limit","Credit Limit"),("/upload","Master Data"),
        ("/settings","Settings"),("/automation","Settings"),("/monitoring","Dashboard"),("/dashboard","Dashboard")
    ] if app_path == prefix or app_path.startswith(prefix + "/")), "Other")
    app_row=_one(db,'SELECT id,value FROM public."AppSetting" WHERE key=\'usage_app_daily_json\' LIMIT 1')
    app_usage=_json(app_row.get("value") if app_row else None,{}) or {}
    app_usage_key=f"{user['id']}|{date.today().isoformat()}|{app_key}"
    app_usage[app_usage_key]=int(app_usage.get(app_usage_key,0) or 0)+1
    app_cutoff=(date.today()-timedelta(days=365)).isoformat()
    app_usage={k:v for k,v in app_usage.items() if len(k.split('|',2))==3 and k.split('|',2)[1]>=app_cutoff}
    app_value=json.dumps(app_usage)
    if app_row:
        db.execute(text('UPDATE public."AppSetting" SET value=:v,"updatedAt"=now() WHERE id=:id'),{"v":app_value,"id":app_row["id"]})
    else:
        db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,\'usage_app_daily_json\',:v,now())'),{"id":_id(),"v":app_value})
    if not seconds:
        db.commit()
        return {"ok":True,"added":0}
    row=_one(db,'SELECT id,value FROM public."AppSetting" WHERE key=\'usage_daily_json\' LIMIT 1')
    usage=_json(row.get("value") if row else None,{}) or {}
    key=f"{user['id']}|{date.today().isoformat()}"
    usage[key]=int(usage.get(key,0) or 0)+seconds
    cutoff=(date.today()-timedelta(days=365)).isoformat()
    usage={k:v for k,v in usage.items() if len(k.split('|',1))==2 and k.split('|',1)[1]>=cutoff}
    value=json.dumps(usage)
    if row:
        db.execute(text('UPDATE public."AppSetting" SET value=:v,"updatedAt"=now() WHERE id=:id'),{"v":value,"id":row["id"]})
    else:
        db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,\'usage_daily_json\',:v,now())'),{"id":_id(),"v":value})
    db.commit(); return {"ok":True,"added":seconds}
