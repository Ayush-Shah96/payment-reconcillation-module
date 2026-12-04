"""Implemented authentication API handlers using the original 23-table PostgreSQL schema."""
import logging

from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Authentication'])
logger = logging.getLogger(__name__)

@router.post("/auth/login")
def login(body: LoginBody, db: Session = Depends(get_db)):
    identifier = (body.username or body.login or body.email or "").strip()
    if not identifier:
        raise HTTPException(422, "Email or username is required")
    row = _one(db, '''SELECT id,name,email,username,role::text AS role,"isActive" AS is_active,password
        FROM public."User" WHERE lower(username)=lower(:v) OR lower(email)=lower(:v)
        ORDER BY CASE WHEN lower(username)=lower(:v) THEN 0 ELSE 1 END LIMIT 1''', {"v": identifier})
    valid = False
    if row and row.get("is_active") and row.get("password"):
        try:
            valid = bcrypt.checkpw(body.password.encode("utf-8"), row["password"].encode("ascii"))
        except (ValueError, TypeError, UnicodeError):
            valid = False
        if not valid and str(row["password"]).startswith("pbkdf2_sha256$"):
            from config.security import verify_password
            valid = verify_password(body.password, row["password"])
    if not row or not row.get("is_active"):
        # Keep the HTTP response generic so the endpoint does not disclose
        # whether a username/email is registered or an account is disabled.
        logger.warning("Login rejected: account_not_found_or_inactive")
        raise HTTPException(401, "Email/username or password is incorrect")
    if not valid:
        # Never log the submitted password or raw login identifier.
        logger.warning("Login rejected: password_mismatch")
        raise HTTPException(401, "Email/username or password is incorrect")
    db.execute(text("INSERT INTO public.\"UserActionLog\" (id,\"userId\",action,details,\"createdAt\") VALUES (:id,:uid,'LOGIN',NULL,now())"),{"id":_id(),"uid":row["id"]})
    db.commit()
    token = create_token(str(row["id"]), str(row["role"]), 0)
    user = {"id": row["id"], "name": row["name"], "email": row["email"],
            "username": row["username"], "role": row["role"]}
    return {"access_token": token, "token_type": "bearer", "user": user}

@router.get("/auth/me")
def auth_me(user=Depends(_require_user)):
    return {k: user.get(k) for k in ("id", "name", "email", "username", "role")}

@router.post("/auth/impersonate")
def impersonate(body: dict, response: Response, db: Session = Depends(get_db), user=Depends(_require_user)):
    if body.get("action") == "exit":
        response.delete_cookie("impersonate", path="/")
        response.delete_cookie("impersonate_name", path="/")
        response.delete_cookie("impersonate_role", path="/")
        response.delete_cookie("impersonate_token", path="/")
        return {"ok": True, "impersonating": False}
    _admin(user)
    target = _one(db, '''SELECT id,name,email,username,role::text AS role,"isActive" AS active
        FROM public."User" WHERE id=:id''', {"id": str(body.get("userId") or body.get("id") or "")})
    if not target or not target["active"]:
        raise HTTPException(404, "Active user not found")
    token = create_token(str(target["id"]), str(target["role"]), 0)
    response.set_cookie("impersonate", str(target["id"]), httponly=False, samesite="lax", path="/")
    response.set_cookie("impersonate_name", str(target.get("name") or target.get("username") or "User"), httponly=False, samesite="lax", path="/")
    response.set_cookie("impersonate_role", str(target["role"]), httponly=False, samesite="lax", path="/")
    response.set_cookie("impersonate_token", token, httponly=True, samesite="lax", path="/")
    return {"ok": True, "impersonating": True, "user": {k: target.get(k) for k in ("id", "name", "email", "username", "role")}}

@router.post("/users/change-password")
@router.post("/auth/change-password")
def change_password(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    old = body.get("currentPassword") or body.get("current_password") or ""
    new = body.get("newPassword") or body.get("new_password") or ""
    if not old or not new:
        raise HTTPException(400, "Both current and new password are required")
    if len(new) < 6:
        raise HTTPException(400, "New password must be at least 6 characters")
    row = _one(db, 'SELECT password FROM public."User" WHERE id=:id', {"id": user["id"]})
    try:
        ok = bool(row and row["password"] and bcrypt.checkpw(old.encode(), row["password"].encode()))
    except Exception:
        ok = False
    if not ok:
        from config.security import verify_password
        ok = bool(row and row["password"] and verify_password(old, row["password"]))
    if not ok:
        raise HTTPException(400, "Current password is incorrect")
    hashed = bcrypt.hashpw(new.encode(), bcrypt.gensalt(rounds=12)).decode()
    db.execute(text('UPDATE public."User" SET password=:p,"updatedAt"=now() WHERE id=:id'), {"p": hashed, "id": user["id"]})
    _audit(db, user, "PASSWORD_CHANGE", "Password changed")
    db.commit()
    return {"success": True, "ok": True}
