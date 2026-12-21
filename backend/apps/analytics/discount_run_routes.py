"""Discounting v2 API: upload the bill files, get Sheet 8.

Mounted under /analytics/discounting-option/v2 so the existing "discounting-option" tab access rule covers it.

    GET  /state            settings + rate master (seed rates with the person's edits) + recent runs
    POST /run              {asOn, lines:[...], files:[...], save}  ->  Sheet 8 (rows, totals, warnings). Nothing else has to be set up first.
    POST /settings         {loanRate, roiRate, profitThreshold, lcRate, defaultDelay}
    POST /rates            {name, programme: "LC"|"REG", rate, delayDays, aliases}  (rate null + reset true = back to the seed value)
    GET  /runs/{id}        a saved run, calculated again with today's rates

The calculation lives in discount_engine.py (pure functions). The ERP is used only to put the right customer name on a bill
(by invoice number); a bill that is not in the ERP outstanding is still costed from the file.
"""
import json
from datetime import datetime

from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _rows, _one, _json, _require_user, _customer_scope_sql

router = APIRouter(tags=['Discounting'])
STATE_KEY = "discounting_option_preferences:v2"        # the "discounting_option_preferences:" prefix keeps it out of GET /settings
MAX_RUNS = 15
MAX_LINES = 5000


def _state(db) -> dict:
    row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key', {"key": STATE_KEY})
    state = _json(row.get("value") if row else None, {}) or {}
    if not isinstance(state, dict):
        state = {}
    state.setdefault("settings", {})
    state.setdefault("rates", {})
    state.setdefault("runs", [])
    return state


def _update_state(db, change) -> dict:
    """Read-modify-write the shared state under a row lock; change(state) edits it in place."""
    db.execute(text("""INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:key,'{}',now())
        ON CONFLICT (key) DO NOTHING"""), {"id": _id(), "key": STATE_KEY})
    row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key FOR UPDATE', {"key": STATE_KEY})
    state = _json(row.get("value") if row else None, {}) or {}
    for key, default in (("settings", {}), ("rates", {}), ("runs", [])):
        state.setdefault(key, default)
    change(state)
    db.execute(text('UPDATE public."AppSetting" SET value=:value, "updatedAt"=now() WHERE key=:key'),
               {"key": STATE_KEY, "value": json.dumps(state)})
    db.commit()
    return state


def _erp_lookup(db, user, numbers: list[str]):
    """{INVOICE NO: {customerId, customerName}} for the numbers that belong to exactly one customer, and {customerId: delay days}."""
    numbers = sorted({n.strip() for n in numbers if n and n.strip()})
    if not numbers:
        return {}, {}
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    if scope_sql == "FALSE":
        return {}, {}
    rows = _rows(db, f"""SELECT DISTINCT UPPER(i."invoiceNumber") AS number, c.id AS "customerId", c.name AS "customerName"
        FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId"
        WHERE {scope_sql} AND UPPER(i."invoiceNumber")=ANY(:numbers)""", {**scope_params, "numbers": [n.upper() for n in numbers]})
    by_number: dict[str, list] = {}
    for r in rows:
        by_number.setdefault(r["number"], []).append(r)
    erp = {n: {"customerId": str(v[0]["customerId"]), "customerName": v[0]["customerName"]}
           for n, v in by_number.items() if len({str(x["customerId"]) for x in v}) == 1}
    delay: dict[str, int] = {}
    try:
        from apps.analytics.payment_days import load_customer_delay_profiles
        profiles, _diagnostics = load_customer_delay_profiles(db)
        for info in erp.values():
            profile = profiles.get(info["customerId"]) or {}
            if profile.get("source") == "excel":
                delay[info["customerId"]] = int(round(float(profile.get("averageDaysToPay", 15))))
    except Exception:                                  # the payment-days master is only a fallback
        delay = {}
    return erp, delay


def _calculate(db, user, state: dict, as_on, lines: list[dict]) -> dict:
    from apps.analytics import discount_engine as engine
    settings = engine.clean_settings(state.get("settings"))
    entries = engine.merge_rate_master(state.get("rates"))
    erp, erp_delay = _erp_lookup(db, user, [line["invoiceNumber"] for line in lines])
    result = engine.build_run(lines, as_on, settings, entries, erp, erp_delay)
    result["erpChecked"] = bool(erp) or not lines
    return result


def _parse_as_on(raw):
    from apps.analytics import discounting as disc
    if not raw:
        return business_today()
    parsed = disc.to_date(raw)
    if parsed is None:
        raise HTTPException(400, "asOn must be a date in YYYY-MM-DD format")
    return parsed


def _public_state(state: dict) -> dict:
    from apps.analytics import discount_engine as engine
    return {
        "settings": engine.clean_settings(state.get("settings")),
        "rates": engine.merge_rate_master(state.get("rates")),
        "runs": [{k: r.get(k) for k in ("id", "at", "asOn", "files", "bills", "amount", "by")} for r in reversed(state.get("runs") or [])],
    }


@router.get("/analytics/discounting-option/v2/state")
def discounting_state(db: Session = Depends(get_db), user=Depends(_require_user)):
    return {**_public_state(_state(db)), "today": business_today().isoformat()}


@router.post("/analytics/discounting-option/v2/run")
def discounting_run(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    from apps.analytics import discount_engine as engine
    raw_lines = body.get("lines") if isinstance(body, dict) else None
    if not isinstance(raw_lines, list) or len(raw_lines) > MAX_LINES:
        raise HTTPException(400, f"lines must be a list of at most {MAX_LINES} bills")
    as_on = _parse_as_on(body.get("asOn"))
    lines = engine.clean_lines(raw_lines)
    state = _state(db)
    result = _calculate(db, user, state, as_on, lines)
    run_id = None
    if body.get("save") and lines:
        run_id = _id()
        files = [str(f)[:120] for f in (body.get("files") or [])][:12]
        entry = {"id": run_id, "at": datetime.utcnow().isoformat() + "Z", "asOn": as_on.isoformat(), "files": files,
                 "bills": result["totals"]["bills"], "amount": result["totals"]["amount"] + result["totals"]["unratedAmount"],
                 "by": user.get("name") or user.get("email"),
                 "lines": [{"source": l["source"], "kind": l["kind"], "customer": l["customer"], "invoiceNumber": l["invoiceNumber"],
                            "amount": l["amount"], "dueDate": l["dueDate"].isoformat() if l["dueDate"] else None,
                            "discDate": l["payoutDate"].isoformat() if l["payoutDate"] else None} for l in lines]}
        def keep(s):
            s["runs"] = (s.get("runs") or []) + [entry]
            s["runs"] = s["runs"][-MAX_RUNS:]
        _update_state(db, keep)
    return {**result, "runId": run_id, "uploadedBy": user.get("name") or user.get("email")}


@router.get("/analytics/discounting-option/v2/runs/{run_id}")
def discounting_saved_run(run_id: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    from apps.analytics import discount_engine as engine
    state = _state(db)
    saved = next((r for r in state.get("runs", []) if r.get("id") == run_id), None)
    if not saved:
        raise HTTPException(404, "Run not found")
    lines = engine.clean_lines(saved.get("lines"))
    result = _calculate(db, user, state, _parse_as_on(saved.get("asOn")), lines)
    return {**result, "runId": run_id, "files": saved.get("files") or [], "lines": saved.get("lines") or [], "by": saved.get("by"), "asOn": saved.get("asOn")}


@router.post("/analytics/discounting-option/v2/settings")
def discounting_save_settings(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    from apps.analytics import discounting as disc
    updates = {}
    try:
        for key, label, allow_zero in (("loanRate", "Loan rate", False), ("roiRate", "ROI", True), ("lcRate", "LC rate", False)):
            if key in body:
                value = disc.validate_rate(body[key], allow_zero=allow_zero, label=label)
                if value is None:
                    raise ValueError(f"{label} is required")
                updates[key] = value
        if "profitThreshold" in body:
            value = float(str(body["profitThreshold"]).replace(",", ""))
            if not (0 <= value <= 1e9):
                raise ValueError("Profit threshold must be between 0 and 1,000,000,000")
            updates["profitThreshold"] = value
        if "defaultDelay" in body:
            value = disc.validate_delay(body["defaultDelay"])
            if value is None:
                raise ValueError("Default delay days is required")
            updates["defaultDelay"] = value
    except (TypeError, ValueError) as exc:
        raise HTTPException(400, str(exc))
    state = _update_state(db, lambda s: s["settings"].update(updates))
    return _public_state(state)


@router.post("/analytics/discounting-option/v2/rates")
def discounting_save_rate(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Create or change one company's rate / delay days. {reset: true} drops the person's edit and goes back to the seed value."""
    from apps.analytics import discount_engine as engine
    from apps.analytics import discounting as disc
    name = str(body.get("name") or "").strip()[:200]
    if not name or not engine.tokens(name):
        raise HTTPException(400, "Company name is required")
    programme = "LC" if body.get("programme") == "LC" else "REG"
    key = f"{programme}|{engine.name_key(name)}"
    try:
        rate = disc.validate_rate(body.get("rate"), label="Rate of discount")
        delay = disc.validate_delay(body.get("delayDays"))
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    aliases = [str(a).strip()[:200] for a in (body.get("aliases") or []) if str(a).strip()][:10]

    def change(state):
        nonlocal rate, delay
        if not body.get("reset"):                      # a field left empty keeps its current value; "reset" is the way back to the seed
            current = next((e for e in engine.merge_rate_master(state["rates"]) if f"{e['programme']}|{engine.name_key(e['name'])}" == key), None) or {}
            rate = current.get("rate") if rate is None else rate
            delay = current.get("delayDays") if delay is None else delay
        if body.get("reset"):
            state["rates"].pop(key, None)
        else:
            state["rates"][key] = {"name": name, "programme": programme, "rate": rate, "delayDays": delay, "aliases": aliases}
    state = _update_state(db, change)
    return _public_state(state)
