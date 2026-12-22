"""Implemented settings API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Settings'])

@router.get("/settings")
def get_settings(db: Session = Depends(get_db), credentials: HTTPAuthorizationCredentials | None = Depends(bearer)):
    rows = _rows(db, 'SELECT key,value FROM public."AppSetting" ORDER BY key')
    if not credentials:
        public_keys={"company_name","companyName","company_logo","companyLogo","logo_url","logoUrl","currency","timezone","business_timezone","date_format"}
        return {r["key"]:r["value"] for r in rows if r["key"] in public_keys}
    payload=decode_token(credentials.credentials)
    uid=str(payload.get("sub") or "")
    account=_one(db,'SELECT id,role::text AS role,"isActive" AS active FROM public."User" WHERE id=:id',{"id":uid})
    if not account or not account["active"]: raise HTTPException(401,"Unauthorized")
    # Integration credentials are only returned to administrators. The rest of
    # the authenticated application still receives the regular display settings.
    if account["role"] not in ("ADMIN", "SUPER_ADMIN", "SUPERADMIN"):
        secret_markers=("secret", "password", "token", "private_key", "client_secret", "api_key")
        rows=[r for r in rows if not any(marker in r["key"].lower() for marker in secret_markers)]
    private_app_keys = {"usage_daily_json", "usage_app_daily_json", "usage_last_counted_json", "customer_average_payment_days", "user_merge_map", "company_alias_map", "user_departments"}
    return {r["key"]:r["value"] for r in rows
            if not r["key"].startswith(("user_tab_access:", "discounting_option_preferences:"))
            and r["key"] not in private_app_keys}

@router.post("/settings")
def save_settings(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user)
    for key, value in body.items():
        k, v = str(key), str(value if value is not None else "")
        exists = _one(db, 'SELECT id FROM public."AppSetting" WHERE key=:k LIMIT 1', {"k": k})
        if exists:
            db.execute(text('UPDATE public."AppSetting" SET value=:v,"updatedAt"=now() WHERE key=:k'), {"v": v, "k": k})
        else:
            db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:k,:v,now())'), {"id": _id(), "k": k, "v": v})
    _audit(db, user, "SETTINGS_UPDATED", ", ".join(body.keys()))
    db.commit()
    return {"success": True}
