"""Implemented users API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
import json
import re
import bcrypt
from core.tab_access import FULL_ACCESS_ROLES, TAB_ACCESS_ITEMS, TAB_ACCESS_SETTING_PREFIX, normalize_tab_access
from core import response_cache
from core.common import *
from core.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Users'])
CREATABLE_ROLES = {"SUPER_ADMIN","ADMIN","USER","COLLECTION_HEAD","COLLECTION_AGENT","SALES_REP","SALESMAN","OPS_HEAD","ACCOUNTANT"}


def _may_manage_tab_access(db, actor, target_id):
    """Enforce the same ownership boundary as user editing."""
    if actor["role"] not in ("ADMIN", "SUPER_ADMIN", "SUPERADMIN"):
        raise HTTPException(403, "Administrator access required")
    target = _one(db, '''SELECT id,role::text AS role,"createdById" AS creator
        FROM public."User" WHERE id=:id''', {"id": target_id})
    if not target:
        raise HTTPException(404, "User not found")
    if target["role"] in FULL_ACCESS_ROLES:
        raise HTTPException(403, "Administrator accounts always have full access")
    if actor["role"] == "ADMIN" and target.get("creator") != actor["id"]:
        raise HTTPException(403, "You can only manage access for users you created")
    if target["id"] == actor["id"]:
        raise HTTPException(403, "You cannot change your own tab access")
    return target


def _get_tab_access(db, target_id, target_role=None):
    if target_role in FULL_ACCESS_ROLES:
        return normalize_tab_access({})
    tabs = normalize_tab_access(_setting(db, TAB_ACCESS_SETTING_PREFIX + str(target_id)))
    return tabs


@router.get("/users/app-access")
def list_users_for_app_access(db: Session = Depends(get_db), user=Depends(_require_user)):
    if user["role"] in ("SUPER_ADMIN", "SUPERADMIN"):
        clause = 'role::text NOT IN (\'SUPER_ADMIN\',\'SUPERADMIN\') AND COALESCE("isActive",true)=true'
        params = {}
    elif user["role"] == "ADMIN":
        clause = '"createdById"=:uid AND role::text NOT IN (\'ADMIN\',\'SUPER_ADMIN\',\'SUPERADMIN\') AND COALESCE("isActive",true)=true'
        params = {"uid": user["id"]}
    else:
        raise HTTPException(403, "Administrator access required")
    users = _rows(db, f'''SELECT id,name,username,email,role::text AS role,"isActive" AS active
        FROM public."User" WHERE {clause} ORDER BY name''', params)
    # App Access groups users by their actual department. The previous endpoint
    # omitted this field, so the UI treated everyone as "General" and showed
    # zero members for departments such as Accounts or Sales.
    from apps.users.mapping import user_departments, department_for
    explicit = user_departments(db)
    for item in users:
        item["department"] = department_for(item.get("role"), explicit.get(str(item["id"])))
    return users


@router.get("/users/me/tab-access")
def get_my_tab_access(db: Session = Depends(get_db), user=Depends(_require_user)):
    tabs = _get_tab_access(db, user["id"], user["role"])
    return {"userId": user["id"], "tabs": tabs, "items": list(TAB_ACCESS_ITEMS),
            "isSuperAdmin": user["role"] in ("SUPER_ADMIN", "SUPERADMIN")}


@router.get("/users/{target_id}/tab-access")
def get_user_tab_access(target_id: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    target = _may_manage_tab_access(db, user, target_id)
    return {"userId": target["id"], "tabs": _get_tab_access(db, target["id"], target["role"]),
            "items": list(TAB_ACCESS_ITEMS)}


@router.put("/users/{target_id}/tab-access")
def update_user_tab_access(target_id: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    target = _may_manage_tab_access(db, user, target_id)
    submitted = body.get("tabs")
    if not isinstance(submitted, dict):
        raise HTTPException(400, "A tabs permission object is required")
    tabs = normalize_tab_access(submitted)
    key = TAB_ACCESS_SETTING_PREFIX + str(target["id"])
    value = json.dumps(tabs, separators=(",", ":"))
    existing = _one(db, 'SELECT id FROM public."AppSetting" WHERE key=:key LIMIT 1', {"key": key})
    if existing:
        db.execute(text('UPDATE public."AppSetting" SET value=:value,"updatedAt"=now() WHERE id=:id'),
                   {"value": value, "id": existing["id"]})
    else:
        db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:key,:value,now())'),
                   {"id": _id(), "key": key, "value": value})
    enabled = [item["label"] for item in TAB_ACCESS_ITEMS if tabs[item["key"]]]
    _audit(db, user, "USER_TAB_ACCESS_UPDATED", f"Updated tab access for {target['id']}: {', '.join(enabled) or 'no tabs'}")
    db.commit()
    response_cache.clear_access(target["id"])
    return {"success": True, "userId": target["id"], "tabs": tabs}


@router.get("/users")
def list_users(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    tab=request.query_params.get("tab","system")
    if tab=="all" and user["role"] in ("SUPER_ADMIN","SUPERADMIN"): clause="TRUE"; params={}
    elif tab=="all" and user["role"]=="ADMIN": clause="role::text<>'SUPER_ADMIN'"; params={}
    elif user["role"] in ("SUPER_ADMIN","SUPERADMIN"): clause="TRUE"; params={}
    elif user["role"]=="ADMIN" and tab=="staff": clause="role::text='SALESMAN'"; params={}
    elif user["role"]=="ADMIN": clause='("createdById"=:uid OR "createdById" IS NULL) AND role::text NOT IN (\'SUPER_ADMIN\',\'SALESMAN\')'; params={"uid":user["id"]}
    else: clause='"createdById"=:uid'; params={"uid":user["id"]}
    return _rows(db,f'''SELECT id,name,username,alias,email,role::text AS role,"isActive" AS "isActive","createdAt" AS "createdAt","createdById" AS "createdById" FROM public."User" WHERE {clause} ORDER BY "createdAt"''',params)

@router.post("/users")
def create_user(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    if user["role"] not in ("ADMIN","SUPER_ADMIN","SUPERADMIN"): raise HTTPException(403,"Forbidden")
    # Same role set the Users tab offers and the edit endpoint accepts.
    role=str(body.get("role") or "COLLECTION_AGENT").upper()
    if role not in CREATABLE_ROLES: raise HTTPException(400,"Unsupported user role")
    if role in ("SUPER_ADMIN","ADMIN") and user["role"] not in ("SUPER_ADMIN","SUPERADMIN"): raise HTTPException(403,"Only SUPER_ADMIN can create SUPER_ADMIN or ADMIN users")
    username=str(body.get("username") or "").strip() or None
    email=str(body.get("email") or "").strip().lower() or None
    if not username and not email: raise HTTPException(400,"Enter a username or email for login")
    if username and _one(db,'SELECT id FROM public."User" WHERE lower(username)=lower(:u) LIMIT 1',{"u":username}):
        raise HTTPException(409,f"Username '{username}' is already taken")
    if email and _one(db,'SELECT id FROM public."User" WHERE lower(email)=lower(:e) LIMIT 1',{"e":email}):
        raise HTTPException(409,f"Email '{email}' is already in use")
    password=str(body.get("password") or "")
    if len(password)<6: raise HTTPException(400,"Password must be at least 6 characters")
    uid=_id(); hashed=bcrypt.hashpw(password.encode(),bcrypt.gensalt(12)).decode()
    db.execute(text('''INSERT INTO public."User" (id,name,email,username,alias,password,role,"isActive","createdAt","updatedAt","createdById")
        VALUES (:id,:name,:email,:username,:alias,:password,CAST(:role AS public."UserRole"),true,now(),now(),:creator)'''),
        {"id":uid,"name":body.get("name"),"email":email,"username":username,"alias":body.get("alias") or None,"password":hashed,"role":role,"creator":user["id"]})
    _audit(db,user,"USER_CREATED",f"Created user {username or email}"); db.commit()
    created=_one(db,'SELECT id,name,username,alias,email,role::text AS role,"isActive" AS "isActive" FROM public."User" WHERE id=:id',{"id":uid})
    return {"user":created,"clipboardMessage":f"Login: {body.get('username') or body.get('email')}\nPassword: {password}"}

@router.patch("/users")
def update_profile(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    mapping={"name":"name","email":"email","username":"username","image":"image"}; sets=[]; params={"id":user["id"]}
    for k,col in mapping.items():
        if k in body: sets.append(f'"{col}"=:{k}'); params[k]=body[k]
    if sets: sets.append('"updatedAt"=now()'); db.execute(text(f'UPDATE public."User" SET {",".join(sets)} WHERE id=:id'),params); db.commit()
    row=_one(db,'SELECT id,name,username,email,image FROM public."User" WHERE id=:id',{"id":user["id"]})
    return {"user":row,"clipboardMessage":"Profile updated successfully" if sets else ""}

@router.put("/users")
def edit_user(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user); uid=body.get("id")
    if not uid: raise HTTPException(400,"User id required")
    target=_one(db,'SELECT role::text AS role,"createdById" AS creator FROM public."User" WHERE id=:id',{"id":uid})
    if not target: raise HTTPException(404,"User not found")
    if user["role"]=="ADMIN" and target["creator"]!=user["id"]: raise HTTPException(403,"Cannot edit users you did not create")
    sets=[]; params={"id":uid}
    for k in ("name","email","username","isActive"):
        if k in body: sets.append(f'"{k}"=:{k}'); params[k]=body[k]
    final_role=body.get("role") or target["role"]
    if "alias" in body and final_role!="SALESMAN": sets.append('alias=:alias'); params["alias"]=body["alias"] or None
    if "role" in body:
        valid_roles={"ADMIN","COLLECTION_HEAD","COLLECTION_AGENT","SALES_REP","OPS_HEAD","SUPER_ADMIN","SALESMAN","USER","ACCOUNTANT"}
        if body["role"] not in valid_roles: raise HTTPException(400,"Unsupported user role")
        if body["role"] in ("SUPER_ADMIN","ADMIN") and user["role"]!="SUPER_ADMIN": raise HTTPException(403,"Cannot assign administrator role")
        sets.append('role=CAST(:role AS public."UserRole")'); params["role"]=body["role"]
    if body.get("newPassword"):
        sets.append('password=:password'); params["password"]=bcrypt.hashpw(str(body["newPassword"]).encode(),bcrypt.gensalt(12)).decode()
    if sets: sets.append('"updatedAt"=now()'); db.execute(text(f'UPDATE public."User" SET {",".join(sets)} WHERE id=:id'),params); _audit(db,user,"USER_EDITED",f"Edited user {uid}"); db.commit(); response_cache.clear_access(uid)
    return {"user":_one(db,'SELECT id,name,username,alias,email,role::text AS role,"isActive" AS "isActive" FROM public."User" WHERE id=:id',{"id":uid}),"clipboardMessage":"Password reset" if body.get("newPassword") else ""}

def _purge_user(db, uid):
    """Remove a user from the whole system: the login, everything that points at it, and their settings.

    Foreign keys are read from the database, so tables added later are covered. A link that may be empty is
    cleared; a link that must have a user (for example a sales offer's salesperson) has its rows removed.
    """
    fks = db.execute(text("""
        SELECT n.nspname AS sch, c.relname AS tbl, a.attname AS col, k.confdeltype AS rule, a.attnotnull AS notnull
        FROM pg_constraint k
        JOIN pg_class c ON c.oid = k.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY(k.conkey)
        WHERE k.contype = 'f' AND k.confrelid = 'public."User"'::regclass AND array_length(k.conkey, 1) = 1""")).mappings().all()
    cleared = {}
    for f in fks:
        if f["rule"] in ("c", "n"):
            continue  # the database handles these itself
        ref = f'"{f["sch"]}"."{f["tbl"]}"'
        if f["notnull"]:
            n = db.execute(text(f'DELETE FROM {ref} WHERE "{f["col"]}" = :u'), {"u": uid}).rowcount
        else:
            n = db.execute(text(f'UPDATE {ref} SET "{f["col"]}" = NULL WHERE "{f["col"]}" = :u'), {"u": uid}).rowcount
        if n:
            cleared[f["tbl"]] = cleared.get(f["tbl"], 0) + n
    # Settings kept outside the user's own row.
    db.execute(text('DELETE FROM public."AppSetting" WHERE key LIKE :a OR key LIKE :b OR key LIKE :c'),
               {"a": TAB_ACCESS_SETTING_PREFIX + uid, "b": f"analytics_projections:{uid}", "c": f"discounting_option_preferences:%{uid}"})
    for key in ("usage_daily_json", "usage_app_daily_json", "usage_last_counted_json", "user_merge_map", "user_departments"):
        row = _one(db, 'SELECT id,value FROM public."AppSetting" WHERE key=:k LIMIT 1', {"k": key})
        data = _json(row.get("value") if row else None, {}) or {}
        if not isinstance(data, dict):
            continue
        left = {k: v for k, v in data.items() if k.split("|")[0] != uid and k != uid and v != uid}
        if len(left) != len(data):
            db.execute(text('UPDATE public."AppSetting" SET value=:v,"updatedAt"=now() WHERE id=:id'), {"v": json.dumps(left), "id": row["id"]})
    if _one(db, """SELECT 1 AS ok FROM information_schema.columns WHERE table_schema='public'
            AND table_name='sales_offer_format' AND column_name='owner_id'"""):
        db.execute(text("DELETE FROM public.sales_offer_format WHERE owner_id=:u"), {"u": uid})
    db.execute(text('DELETE FROM public."User" WHERE id=:id'), {"id": uid})
    return cleared


@router.delete("/users")
def deactivate_user(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user); uid=request.query_params.get("id")
    if not uid: raise HTTPException(400,"Missing id")
    if uid==user["id"]: raise HTTPException(400,"Cannot deactivate yourself")
    if str(request.query_params.get("permanent") or "").lower() in ("1","true","yes"):
        if user["role"] not in ("SUPER_ADMIN","SUPERADMIN"): raise HTTPException(403,"Only a Super Admin can delete a user permanently")
        target=_one(db,'SELECT id,name,email,role::text AS role FROM public."User" WHERE id=:id',{"id":uid})
        if not target: raise HTTPException(404,"User not found")
        if target["role"] in ("SUPER_ADMIN","SUPERADMIN"): raise HTTPException(403,"A Super Admin account cannot be deleted here. Use scripts/delete_users.py with --include-super-admin.")
        try:
            cleared=_purge_user(db,uid)
            _audit(db,user,"PROFILE_UPDATE",f"Permanently deleted user {target.get('name') or target.get('email') or uid}")
            db.commit()
        except HTTPException: raise
        except Exception as exc:
            db.rollback()
            raise HTTPException(409,f"Could not delete this user without breaking other records, so nothing was changed: {str(exc.__cause__ or exc)[:200]}")
        response_cache.clear_access(uid)
        return {"ok":True,"deleted":True,"removedFrom":cleared}
    r=db.execute(text('UPDATE public."User" SET "isActive"=false,"updatedAt"=now() WHERE id=:id'),{"id":uid})
    if not r.rowcount: raise HTTPException(404,"User not found")
    _audit(db,user,"PROFILE_UPDATE",f"Deactivated user {uid}"); db.commit(); response_cache.clear_access(uid); return {"ok":True,"deactivated":True}

@router.get("/users/os-salesmen")
def get_os_salesmen(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Map OS: every OS Salesman entry, and which entries each login has been given."""
    _admin(user)
    from apps.users import osmap
    return {"labels": osmap.os_labels(db), "map": osmap.get_map(db)}

@router.put("/users/os-salesmen")
def put_os_salesmen(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user)
    from apps.users import osmap
    uid=str(body.get("userId") or "")
    labels=body.get("labels") if isinstance(body.get("labels"),list) else []
    target=_one(db,'SELECT id,role::text AS role FROM public."User" WHERE id=:id',{"id":uid})
    if not target or target["role"] in ("SUPER_ADMIN","SUPERADMIN"): raise HTTPException(404,"User not found")
    known={x["label"].lower() for x in osmap.os_labels(db)}
    unknown=[x for x in labels if str(x).strip().lower() not in known]
    if unknown: raise HTTPException(400,"Not an OS salesman entry: "+", ".join(str(x) for x in unknown[:5]))
    saved=osmap.set_labels(db,uid,labels)
    _audit(db,user,"OS_SALESMAN_MAP_UPDATED",f"User {uid}: {len(saved)} OS salesman entr{'y' if len(saved)==1 else 'ies'}")
    db.commit(); response_cache.clear_access(uid)
    return {"ok":True,"userId":uid,"labels":saved}

@router.get("/users/mappings")
def get_mappings(db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user)
    users=_rows(db,'''SELECT id AS "userId","reportingToId" AS "reportingToId" FROM public."User"
        WHERE role::text<>'SUPER_ADMIN' ORDER BY "createdAt"''')
    mappings=_rows(db,'SELECT "handlerId" AS "handlerId","salesmanId" AS "salesmanId" FROM public."SalesmanMapping"')
    by_handler={}
    for row in mappings: by_handler.setdefault(row["handlerId"],[]).append(row["salesmanId"])
    return [{**u,"mappedSalesmenIds":by_handler.get(u["userId"],[])} for u in users]

@router.post("/users/mappings")
def replace_mappings(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user)
    user_id=str(body.get("userId") or "")
    reporting_to=str(body.get("reportingToId") or "") or None
    requested=body.get("mappedSalesmenIds") if isinstance(body.get("mappedSalesmenIds"),list) else []
    requested=list(dict.fromkeys(str(x) for x in requested if x))
    if not user_id: raise HTTPException(400,"userId is required")
    target=_one(db,'SELECT id,role::text AS role FROM public."User" WHERE id=:id',{"id":user_id})
    if not target or target["role"]=="SUPER_ADMIN": raise HTTPException(404,"User not found")
    salesmen=_rows(db,'SELECT id,"reportingToId" AS "reportingToId" FROM public."User" WHERE role::text IN (\'SALESMAN\',\'SALES_REP\')')
    by_id={x["id"]:x for x in salesmen}
    if reporting_to:
        if target["role"] not in ("SALESMAN","SALES_REP"): raise HTTPException(400,"Only salesman logins can have a reporting line")
        if reporting_to==user_id or reporting_to not in by_id: raise HTTPException(400,"Senior must be another salesman login")
        cursor=reporting_to; seen=set()
        while cursor and cursor not in seen:
            if cursor==user_id: raise HTTPException(400,"That senior already reports to this salesman")
            seen.add(cursor); cursor=by_id.get(cursor,{}).get("reportingToId")
    mapped=[x for x in requested if x!=user_id]
    if any(x not in by_id for x in mapped): raise HTTPException(400,"Mapped salesmen must be salesman logins")
    db.execute(text('UPDATE public."User" SET "reportingToId"=:reporting,"updatedAt"=now() WHERE id=:id'),{"reporting":reporting_to if target["role"] in ("SALESMAN","SALES_REP") else None,"id":user_id})
    db.execute(text('DELETE FROM public."SalesmanMapping" WHERE "handlerId"=:id'),{"id":user_id})
    for salesman_id in mapped:
        db.execute(text('INSERT INTO public."SalesmanMapping" (id,"handlerId","salesmanId","createdAt") VALUES (:id,:handler,:salesman,now())'),{"id":_id(),"handler":user_id,"salesman":salesman_id})
    _audit(db,user,"SALESMAN_MAPPING_UPDATED",f"User {user_id}: reportingTo={reporting_to or 'none'}, mapped={len(mapped)}")
    db.commit()
    return {"ok":True,"userId":user_id,"reportingToId":reporting_to if target["role"] in ("SALESMAN","SALES_REP") else None,"mappedSalesmenIds":mapped}

@router.delete("/users/mappings")
def remove_mapping(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user); mid=request.query_params.get("id")
    if not mid: raise HTTPException(400,"Missing id")
    db.execute(text('DELETE FROM public."SalesmanMapping" WHERE id=:id'),{"id":mid}); db.commit(); return {"ok":True}

def _staff_identity_key(value):
    """Case/punctuation-insensitive key for matching Staff and User identities."""
    return re.sub(r"[^a-z0-9]+", "", str(value or "").casefold())


@router.post("/users/sync-staff")
def sync_staff(db: Session = Depends(get_db), user=Depends(_require_user)):
    '''Idempotently reconcile Staff salespeople with existing SALESMAN logins.

    Match priority is username, alias, email, then display name. Username is
    deliberately checked before display name because older accounts can have
    shortened display names that collide with another salesperson's name.
    The Staff name is always written back as the canonical User.alias.
    '''
    _admin(user)
    staff_rows = _rows(db, '''SELECT id,name,email,role::text AS role
        FROM public."Staff"
        WHERE role::text IN ('SALES_TEAM','SREP1','SREP2','SREP3')
        ORDER BY name''')
    salesman_users = _rows(db, '''SELECT id,name,email,alias,username
        FROM public."User" WHERE role::text='SALESMAN' ''')
    all_usernames = {
        str(row.get("username") or "").strip().casefold()
        for row in _rows(db, """SELECT username FROM public."User" WHERE COALESCE(username, '')<>''""")
    }
    claimed_user_ids = set()
    results = []

    for staff in staff_rows:
        name = str(staff.get("name") or "").strip()
        if not name:
            results.append({"name": name, "role": staff["role"], "status": "skipped (missing name)"})
            continue

        staff_key = _staff_identity_key(name)
        if not staff_key:
            results.append({"name": name, "role": staff["role"], "status": "skipped (name has no letters or digits)"})
            continue

        candidates = [row for row in salesman_users if str(row["id"]) not in claimed_user_ids]
        existing = None
        ambiguous_field = None
        for field in ("username", "alias"):
            matches = [row for row in candidates if _staff_identity_key(row.get(field)) == staff_key]
            if matches:
                if len(matches) == 1:
                    existing = matches[0]
                else:
                    ambiguous_field = field
                break

        if existing is None and ambiguous_field is None and staff.get("email"):
            staff_email = str(staff["email"]).strip().casefold()
            matches = [row for row in candidates
                       if str(row.get("email") or "").strip().casefold() == staff_email]
            if matches:
                if len(matches) == 1:
                    existing = matches[0]
                else:
                    ambiguous_field = "email"

        if existing is None and ambiguous_field is None:
            matches = [row for row in candidates if _staff_identity_key(row.get("name")) == staff_key]
            if matches:
                if len(matches) == 1:
                    existing = matches[0]
                else:
                    ambiguous_field = "name"

        if ambiguous_field:
            results.append({
                "name": name,
                "role": staff["role"],
                "status": f"ambiguous ({ambiguous_field} matches multiple salesman logins)",
            })
            continue

        if existing:
            changed = str(existing.get("alias") or "").strip() != name
            if changed:
                db.execute(text('''UPDATE public."User"
                    SET alias=:alias,"updatedAt"=now() WHERE id=:id'''),
                    {"alias": name, "id": existing["id"]})
                existing["alias"] = name
            claimed_user_ids.add(str(existing["id"]))
            results.append({
                "name": name,
                "role": staff["role"],
                "userId": existing["id"],
                "status": "matched and alias corrected" if changed else "already matched",
                "username": existing.get("username"),
            })
            continue

        username = re.sub(r"[^a-z0-9.]+", "", re.sub(r"\s+", ".", name.lower())).strip(".")
        username = username or "salesman"
        base_username = username
        suffix = 2
        while username.casefold() in all_usernames:
            username = f"{base_username}.{suffix}"
            suffix += 1
        all_usernames.add(username.casefold())

        password = __import__("secrets").token_urlsafe(10)
        hashed = bcrypt.hashpw(password.encode(), bcrypt.gensalt(rounds=12)).decode()
        uid = _id()
        db.execute(text('''INSERT INTO public."User"
            (id,name,username,email,password,role,alias,"isActive","createdAt","updatedAt","createdById")
            VALUES (:id,:name,:username,NULL,:password,'SALESMAN',:alias,true,now(),now(),:creator)'''),
            {"id": uid, "name": name, "username": username, "password": hashed,
             "alias": name, "creator": user["id"]})
        claimed_user_ids.add(uid)
        results.append({"name": name, "role": staff["role"], "status": "created",
                        "userId": uid, "username": username, "password": password})

    db.commit()
    created = [row for row in results if row["status"] == "created"]
    skipped = [row for row in results if row["status"].startswith("skipped") or row["status"].startswith("ambiguous")]
    corrected = [row for row in results if row["status"] == "matched and alias corrected"]
    return {"created": len(created), "corrected": len(corrected), "skipped": len(skipped), "results": results}

@router.get("/users/activity")
def user_activity(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user); uid=request.query_params.get("userId")
    params={"limit":max(1,min(2000,int(request.query_params.get("limit","500"))))}
    clause='WHERE l."userId"=:uid' if uid else ''; params["uid"]=uid
    return _rows(db,f'''SELECT l.id,l."userId" AS "userId",l.action,l.details,l."createdAt" AS "createdAt",u.name AS "userName" FROM public."UserActionLog" l LEFT JOIN public."User" u ON u.id=l."userId" {clause} ORDER BY l."createdAt" DESC LIMIT :limit''',params)
