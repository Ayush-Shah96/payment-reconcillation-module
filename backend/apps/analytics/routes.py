"""Implemented analytics API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Analytics'])

@router.get("/stats")
def stats(db: Session = Depends(get_db), user=Depends(_require_user)):
    today = date.today()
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
    results.append(point(date.today(), None, date.today().strftime("%d %b %Y")))
    return results

@router.get("/analytics/forecast")
def analytics_forecast(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Smart monthly forecast: customer payment latency, commitments, history and formula weights."""
    now = date.today(); months = []
    for offset in range(-18, 13):
        index = now.year * 12 + now.month - 1 + offset
        year, month0 = divmod(index, 12); month = month0 + 1
        first = date(year, month, 1)
        next_index = year * 12 + month
        next_year, next_month0 = divmod(next_index, 12)
        next_start = date(next_year, next_month0 + 1, 1)
        months.append({"label": first.strftime("%b %y"), "start": first,
                       "end": next_start - timedelta(days=1), "isFuture": first > now.replace(day=1)})

    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    if scope_sql == "FALSE":
        customer_ids, invoices, payments, commitments = [], [], [], []
    else:
        customer_ids = [r["id"] for r in _rows(db, f'SELECT c.id FROM public."Customer" c WHERE c."isPaid"=false AND {scope_sql}', scope_params)]
        if customer_ids:
            invoices = _rows(db, 'SELECT i.id,i."customerId" AS "customerId",i."dueDate" AS "dueDate",i."outstandingAmount" AS outstanding FROM public."Invoice" i WHERE i."isPaid"=false AND i."customerId"=ANY(:ids)', {"ids": customer_ids})
            payments = _rows(db, 'SELECT p.amount,p."paymentDate" AS "paymentDate",i."customerId" AS "customerId",p."invoiceId" AS "invoiceId" FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId" WHERE i."customerId"=ANY(:ids)', {"ids": customer_ids})
            commitments = _rows(db, 'SELECT "customerId" AS "customerId","invoiceId" AS "invoiceId",amount,"promisedDate" AS "promisedDate" FROM public."Commitment" WHERE "customerId"=ANY(:ids) AND status::text IN (\'PENDING\',\'PARTIAL\',\'FULFILLED\')', {"ids": customer_ids})
        else: invoices, payments, commitments = [], [], []

    setting_rows = _rows(db, 'SELECT key,value FROM public."AppSetting" WHERE key IN (\'analytics_projections\',\'forecast_formula\')')
    setting_map = {r["key"]: _json(r.get("value"), {}) for r in setting_rows}
    metadata = [
        ("per_customer", "Smart Per-Customer", True, 1.0),
        ("hist_blend", "Historical Blend", True, 0.25),
        ("due_flat", "Due This Month (Flat)", False, 0.70),
        ("overdue_flat", "Overdue Balance (Flat)", False, 0.25),
        ("commitments_flat", "Commitments (Flat)", False, 0.85),
    ]
    default_components = [{"key": k, "enabled": e, "weight": w} for k, _label, e, w in metadata]
    saved_cfg = setting_map.get("forecast_formula")
    components = saved_cfg.get("components") if isinstance(saved_cfg, dict) else None
    if not isinstance(components, list): components = default_components
    cfg = {str(c.get("key")): c for c in components if isinstance(c, dict)}
    enabled = lambda key: bool(cfg.get(key, {}).get("enabled", False))
    weight = lambda key: max(0.0, float(cfg.get(key, {}).get("weight", 0) or 0))

    by_customer = {cid: [] for cid in customer_ids}
    for inv in invoices: by_customer.setdefault(inv["customerId"], []).append(inv)
    payment_by_invoice = {}
    for payment in payments: payment_by_invoice.setdefault(payment["invoiceId"], []).append(payment)
    patterns, customers_with_history = {}, []
    for cid, cinvs in by_customer.items():
        weighted = paid_total = 0.0
        for inv in cinvs:
            due = inv.get("dueDate")
            if not due: continue
            due = due.date() if isinstance(due, datetime) else due
            for payment in payment_by_invoice.get(inv["id"], []):
                amount = _num(payment["amount"])
                if amount <= 0: continue
                paid = payment["paymentDate"].date() if isinstance(payment["paymentDate"], datetime) else payment["paymentDate"]
                weighted += (paid - due).days * amount; paid_total += amount
        pattern = round(weighted / paid_total) if paid_total else None
        balance = sum(_num(i["outstanding"]) for i in cinvs)
        patterns[cid] = {"days": pattern, "balance": balance, "hasHistory": pattern is not None}
        if pattern is not None: customers_with_history.append((pattern, balance))
    history_balance = sum(balance for _days, balance in customers_with_history)
    portfolio_days = (round(sum(days * balance for days, balance in customers_with_history) / history_balance)
                      if history_balance else (round(sum(days for days, _balance in customers_with_history) / len(customers_with_history)) if customers_with_history else 15))

    commitments_by_customer = {}
    for cm in commitments: commitments_by_customer.setdefault(cm["customerId"], []).append(cm)
    history_rows = []
    for month in months:
        if month["isFuture"]: continue
        collected = sum(_num(p["amount"]) for p in payments if month["start"] <= (p["paymentDate"].date() if isinstance(p["paymentDate"], datetime) else p["paymentDate"]) <= month["end"])
        exposure = sum(_num(i["outstanding"]) for i in invoices if i.get("dueDate") and (i["dueDate"].date() if isinstance(i["dueDate"], datetime) else i["dueDate"]) <= month["end"])
        history_rows.append((collected, exposure))
    total_exposure = sum(x[1] for x in history_rows)
    historical_average = (sum(collected * (exposure / total_exposure) for collected, exposure in history_rows)
                          if total_exposure else sum(x[0] for x in history_rows) / max(len(history_rows), 1))

    future_months = [m for m in months if m["isFuture"]]
    smart_forecast = {}
    if enabled("per_customer") and future_months:
        first_future, last_future = future_months[0], future_months[-1]
        for cid, cinvs in by_customer.items():
            info = patterns[cid]; latency = info["days"] if info["hasHistory"] else portfolio_days
            cust_commitments = commitments_by_customer.get(cid, [])
            invoice_commitments = {}
            for cm in cust_commitments:
                promised = cm["promisedDate"].date() if isinstance(cm["promisedDate"], datetime) else cm["promisedDate"]
                target = next((m for m in future_months if m["start"] <= promised <= m["end"]), None)
                if target and cm.get("invoiceId"):
                    entry = invoice_commitments.setdefault(cm["invoiceId"], {"month": target["label"], "amount": 0.0})
                    entry["amount"] += _num(cm["amount"])
            for inv in cinvs:
                if not inv.get("dueDate"): continue
                due = inv["dueDate"].date() if isinstance(inv["dueDate"], datetime) else inv["dueDate"]
                if inv["id"] in invoice_commitments:
                    entry = invoice_commitments[inv["id"]]
                    smart_forecast[entry["month"]] = smart_forecast.get(entry["month"], 0) + min(entry["amount"], _num(inv["outstanding"]))
                    continue
                expected = due + timedelta(days=latency)
                target = first_future if expected < first_future["start"] else last_future if expected > last_future["end"] else next((m for m in future_months if m["start"] <= expected <= m["end"]), first_future)
                smart_forecast[target["label"]] = smart_forecast.get(target["label"], 0) + _num(inv["outstanding"])
            for cm in cust_commitments:
                if cm.get("invoiceId"): continue
                promised = cm["promisedDate"].date() if isinstance(cm["promisedDate"], datetime) else cm["promisedDate"]
                target = next((m for m in future_months if m["start"] <= promised <= m["end"]), None)
                if target: smart_forecast[target["label"]] = smart_forecast.get(target["label"], 0) + _num(cm["amount"])

    projections = setting_map.get("analytics_projections") if isinstance(setting_map.get("analytics_projections"), dict) else {}
    if user.get("role") == "SALESMAN":
        per_user = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key', {"key": "analytics_projections:" + str(user["id"])})
        if per_user: projections = _json(per_user.get("value"), {}) or {}

    rows = []
    for month in months:
        def day_value(value): return value.date() if isinstance(value, datetime) else value
        collected = 0 if month["isFuture"] else sum(_num(p["amount"]) for p in payments if month["start"] <= day_value(p["paymentDate"]) <= month["end"])
        outstanding = sum(_num(i["outstanding"]) for i in invoices if i.get("dueDate") and ((month["start"] <= day_value(i["dueDate"]) <= month["end"]) if month["isFuture"] else day_value(i["dueDate"]) <= month["end"]))
        forecast = collected
        if month["isFuture"]:
            base = smart_forecast.get(month["label"], 0) * weight("per_customer") if enabled("per_customer") else 0
            if enabled("due_flat"):
                due_total = sum(_num(i["outstanding"]) for i in invoices if i.get("dueDate") and month["start"] <= day_value(i["dueDate"]) <= month["end"])
                base += due_total * weight("due_flat")
            if enabled("overdue_flat"):
                overdue_total = sum(_num(i["outstanding"]) for i in invoices if i.get("dueDate") and day_value(i["dueDate"]) < month["start"])
                base += overdue_total * weight("overdue_flat")
            if enabled("commitments_flat"):
                committed = sum(_num(c["amount"]) for c in commitments if month["start"] <= day_value(c["promisedDate"]) <= month["end"])
                base = max(base, committed * weight("commitments_flat"))
            if enabled("hist_blend") and historical_average > 0:
                blend = min(1.0, weight("hist_blend")); base = base * (1 - blend) + historical_average * blend
            forecast = round(base)
        rows.append({"month": month["label"], "outstanding": round(outstanding), "collected": round(collected),
                     "forecast": round(forecast), "projection": projections.get(month["label"]), "isFuture": month["isFuture"]})

    active = [c for c in components if isinstance(c, dict) and c.get("enabled")]
    labels = {k: label for k, label, _enabled, _weight in metadata}
    formula_parts = [(f"blend {round(float(c.get('weight', 0))*100)}% historical" if c.get("key") == "hist_blend" else f"{labels.get(c.get('key'), c.get('key'))} ×{round(float(c.get('weight', 0))*100)}%") for c in active]
    no_history = sum(1 for v in patterns.values() if not v["hasHistory"])
    fallback = None if not no_history else (f"{no_history} customer(s) with no pay history use portfolio average pattern (+{portfolio_days}d latency)" if customers_with_history else f"{no_history} customer(s) use default fallback (+{portfolio_days}d latency)")
    warning = "Smart Per-Customer and Flat components are both ON — this may double-count outstanding amounts." if enabled("per_customer") and (enabled("due_flat") or enabled("overdue_flat")) else None
    formula = {"summary": "Forecast = " + " + ".join(formula_parts) if formula_parts else "No components enabled",
               "components": formula_parts + (["Fallback: " + fallback] if fallback else []), "warning": warning}
    return {"rows": rows, "formulaCfg": {"components": components}, "formula": formula}

@router.post("/analytics/forecast")
def save_analytics_forecast(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    if "projections" in body:
        key = "analytics_projections:" + str(user["id"]) if user.get("role") == "SALESMAN" else "analytics_projections"
        value = json.dumps(body["projections"])
        row = _one(db, 'SELECT id FROM public."AppSetting" WHERE key=:key', {"key": key})
        if row: db.execute(text('UPDATE public."AppSetting" SET value=:value,"updatedAt"=now() WHERE id=:id'), {"value": value, "id": row["id"]})
        else: db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:key,:value,now())'), {"id": _id(), "key": key, "value": value})
    if "formulaCfg" in body:
        value = json.dumps(body["formulaCfg"])
        row = _one(db, 'SELECT id FROM public."AppSetting" WHERE key=\'forecast_formula\'')
        if row: db.execute(text('UPDATE public."AppSetting" SET value=:value,"updatedAt"=now() WHERE id=:id'), {"value": value, "id": row["id"]})
        else: db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,\'forecast_formula\',:value,now())'), {"id": _id(), "value": value})
    db.commit(); return {"success": True}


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
    month_param = request.query_params.get("month") or date.today().strftime("%Y-%m")
    try:
        year, month = map(int, month_param.split("-"))
        if month < 1 or month > 12: raise ValueError()
        month_start = date(year, month, 1)
    except Exception:
        raise HTTPException(400, "month must be YYYY-MM")
    next_start = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    month_end = next_start - timedelta(days=1)
    today = date.today()
    settings = {
        "prepayTreatment": _setting(db, "forecast_prepay_treatment", "zero"),
        "avgFactor": int(_setting(db, "forecast_avg_factor", "50") or 50),
        "displayUnit": _setting(db, "forecast_display_unit", "lakh"),
        "weekStartDay": _setting(db, "forecast_week_start_day", "sunday"),
    }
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
            WHERE i."isPaid"=false AND {scope_sql}''', scope_params)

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
                if month_start <= expected <= month_end:
                    key = expected.isoformat(); forecast_map[key] = forecast_map.get(key, 0) + amount
            else:
                key = due.isoformat(); forecast_map[key] = forecast_map.get(key, 0) + amount * (settings["avgFactor"] / 100)

    days = []
    for day_num in range(1, month_end.day + 1):
        current = date(year, month, day_num); key = current.isoformat()
        is_past, is_today = current < today, current == today
        days.append({"date": key, "dueAmount": round(due_map.get(key, 0)),
            "collectedAmount": round(collected_map[key]) if key in collected_map else None,
            "forecastAmount": round(forecast_map.get(key, 0)) if not is_past and not is_today else None,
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
    if not seconds: return {"ok":True,"added":0}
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
