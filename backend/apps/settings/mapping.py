"""Settings -> Mapping, and departments for the Usage Logs.

Three small lists, kept as JSON in AppSetting (no schema change):
  * user_merge_map     {"<duplicate user id>": "<main user id>"}: two logins that are the same person.
  * company_alias_map  [{"alias": "ABC LTD.", "customerId": "..."}]: a name that appears in Excel files
                       and should be read as that customer.
  * user_departments   {"<user id>": "Sales"}
"""
from __future__ import annotations

import json
import re
from collections import defaultdict

from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _rows, _one, _json, _require_user, _admin, _audit

router = APIRouter(tags=["Settings mapping"])

USER_MERGE_KEY = "user_merge_map"
COMPANY_ALIAS_KEY = "company_alias_map"
DEPARTMENT_KEY = "user_departments"

ROLE_DEPARTMENT = {
    "SALESMAN": "Sales", "SALES_REP": "Sales",
    "COLLECTION_HEAD": "Collections", "COLLECTION_AGENT": "Collections",
    "OPS_HEAD": "Operations", "ACCOUNTANT": "Accounts", "ADMIN": "Admin", "SUPER_ADMIN": "Admin", "SUPERADMIN": "Admin", "USER": "General",
}
_LEGAL = {"limited", "ltd", "private", "pvt", "p", "llp", "company", "co", "india", "the", "and", "corporation", "corp", "inc"}


def _get(db, key, default):
    row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:k LIMIT 1', {"k": key})
    value = _json(row.get("value") if row else None, default)
    return value if isinstance(value, type(default)) else default


def _put(db, key, obj):
    value = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    row = _one(db, 'SELECT id FROM public."AppSetting" WHERE key=:k LIMIT 1', {"k": key})
    if row:
        db.execute(text('UPDATE public."AppSetting" SET value=:v,"updatedAt"=now() WHERE id=:id'), {"v": value, "id": row["id"]})
    else:
        db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:k,:v,now())'), {"id": _id(), "k": key, "v": value})


def name_key(value) -> str:
    """Same canonical form the payment-days matching uses (Ltd = Limited, Pvt = Private ...)."""
    from apps.analytics.payment_days import normalize_customer_name
    return normalize_customer_name(value)


def loose_key(value) -> str:
    text_ = str(value or "").casefold().replace("&", " and ")
    return "".join(t for t in re.findall(r"[a-z0-9]+", text_) if t not in _LEGAL)


# ---- readers used by other modules ----
def user_merges(db) -> dict:
    return {str(k): str(v) for k, v in _get(db, USER_MERGE_KEY, {}).items()}


def company_aliases(db) -> dict:
    """normalised alias -> customer id"""
    out = {}
    for item in _get(db, COMPANY_ALIAS_KEY, []):
        if isinstance(item, dict) and item.get("alias") and item.get("customerId"):
            out[name_key(item["alias"])] = str(item["customerId"])
    return out


def user_departments(db) -> dict:
    return {str(k): str(v) for k, v in _get(db, DEPARTMENT_KEY, {}).items() if v}


def department_for(role, explicit):
    return explicit or ROLE_DEPARTMENT.get(str(role or "").upper(), "General")


# ---- routes ----
@router.get("/settings/mapping")
def get_mapping(db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user)
    users = _rows(db, 'SELECT id,name,username,alias,email,role::text AS role,"isActive" AS active FROM public."User" ORDER BY lower(coalesce(name,username,email))')
    by_id = {u["id"]: u for u in users}
    label = lambda u: u.get("name") or u.get("username") or u.get("alias") or u.get("email") or u["id"]

    merges = user_merges(db)
    grouped = defaultdict(list)
    for dup, main in merges.items():
        if dup in by_id and main in by_id:
            grouped[main].append({"id": dup, "name": label(by_id[dup]), "email": by_id[dup].get("email") or ""})
    user_groups = [{"primaryId": m, "primaryName": label(by_id[m]), "primaryEmail": by_id[m].get("email") or "", "duplicates": d} for m, d in grouped.items()]

    customers = _rows(db, 'SELECT id,name FROM public."Customer"')
    cust_by_id = {c["id"]: c["name"] for c in customers}
    by_customer = defaultdict(list)
    for item in _get(db, COMPANY_ALIAS_KEY, []):
        if isinstance(item, dict) and item.get("customerId") in cust_by_id and item.get("alias"):
            by_customer[item["customerId"]].append(item["alias"])
    company_groups = [{"customerId": cid, "customerName": cust_by_id[cid], "aliases": a} for cid, a in by_customer.items()]

    # Suggestions: names that look like the same thing.
    mapped_users = set(merges) | set(merges.values())
    ub = defaultdict(list)
    for u in users:
        k = loose_key(re.sub(r"\bbulk\b", " ", label(u), flags=re.I))
        if k and u["id"] not in mapped_users:
            ub[k].append({"id": u["id"], "name": label(u), "email": u.get("email") or "", "active": bool(u["active"])})
    cb = defaultdict(list)
    aliased = {c for c in by_customer}
    for c in customers:
        k = loose_key(c["name"])
        if len(k) >= 4 and c["id"] not in aliased:
            cb[k].append({"id": c["id"], "name": c["name"]})
    return {
        "users": user_groups, "companies": company_groups,
        "departments": user_departments(db),
        "userChoices": [{"id": u["id"], "name": label(u), "email": u.get("email") or "", "role": u["role"], "active": bool(u["active"])} for u in users],
        "suggestions": {"users": [v for v in ub.values() if len(v) > 1][:40], "companies": [v for v in cb.values() if len(v) > 1][:40]},
    }


@router.get("/settings/mapping/customers")
def search_customers(q: str = "", db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user)
    q = q.strip()
    if len(q) < 2:
        return {"customers": []}
    rows = _rows(db, 'SELECT id,name FROM public."Customer" WHERE name ILIKE :q ORDER BY name LIMIT 25', {"q": f"%{q}%"})
    return {"customers": rows}


@router.get("/settings/mapping/unmatched")
def unmatched_excel_names(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Names in the Customer Average Payment Days list that match no customer and have no mapping yet."""
    _admin(user)
    payload = _get(db, "customer_average_payment_days", {})
    rows = payload.get("rows", []) if isinstance(payload, dict) else []
    known = {name_key(r["name"]) for r in _rows(db, 'SELECT name FROM public."Customer"')} | set(company_aliases(db))
    seen, out = set(), []
    for r in rows:
        n = str(r.get("customerName") or "").strip() if isinstance(r, dict) else ""
        k = name_key(n)
        if n and k not in known and k not in seen:
            seen.add(k)
            out.append(n)
    return {"names": out[:300], "total": len(out)}


@router.put("/settings/mapping/companies")
def save_company_aliases(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Replace the alias list of one customer. An empty list removes the mapping."""
    _admin(user)
    cid = str(body.get("customerId") or "")
    cust = _one(db, 'SELECT id,name FROM public."Customer" WHERE id=:id', {"id": cid})
    if not cust:
        raise HTTPException(404, "Customer not found")
    aliases, seen = [], set()
    for a in body.get("aliases") or []:
        a = str(a or "").strip()
        k = name_key(a)
        if not a or k in seen or k == name_key(cust["name"]):
            continue
        seen.add(k)
        aliases.append(a)
    current = _get(db, COMPANY_ALIAS_KEY, [])
    taken = {name_key(i["alias"]): i["customerId"] for i in current if isinstance(i, dict) and i.get("customerId") != cid}
    clash = [a for a in aliases if name_key(a) in taken]
    if clash:
        raise HTTPException(400, f"Already mapped to another customer: {', '.join(clash)}")
    kept = [i for i in current if isinstance(i, dict) and i.get("customerId") != cid]
    kept += [{"alias": a, "customerId": cid} for a in aliases]
    _put(db, COMPANY_ALIAS_KEY, kept)
    _audit(db, user, "COMPANY_MAPPING_SAVED", f"{cust['name']}: {len(aliases)} alias(es)")
    db.commit()
    return {"success": True}


@router.put("/settings/mapping/users")
def save_user_merge(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Treat the listed logins as the same person as primaryId. An empty list removes the group."""
    _admin(user)
    primary = str(body.get("primaryId") or "")
    dups = [str(x) for x in (body.get("duplicateIds") or []) if str(x)]
    ids = {r["id"] for r in _rows(db, 'SELECT id FROM public."User" WHERE id=ANY(:ids)', {"ids": [primary] + dups})}
    if primary not in ids or any(d not in ids for d in dups):
        raise HTTPException(404, "User not found")
    if primary in dups:
        raise HTTPException(400, "A user cannot be mapped to itself")
    merges = user_merges(db)
    if primary in merges:
        raise HTTPException(400, "That user is itself mapped to another one. Choose the main user.")
    bad = [d for d in dups if d in set(merges.values())]
    if bad:
        raise HTTPException(400, "A user that other users are mapped to cannot be mapped itself.")
    merges = {d: m for d, m in merges.items() if m != primary}
    for d in dups:
        merges[d] = primary
    _put(db, USER_MERGE_KEY, merges)
    _audit(db, user, "USER_MAPPING_SAVED", f"{primary}: {len(dups)} duplicate(s)")
    db.commit()
    return {"success": True}


@router.put("/settings/user-departments")
def save_department(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user)
    uid = str(body.get("userId") or "")
    dept = re.sub(r"\s+", " ", str(body.get("department") or "")).strip()[:40]
    if not _one(db, 'SELECT id FROM public."User" WHERE id=:id', {"id": uid}):
        raise HTTPException(404, "User not found")
    data = user_departments(db)
    if dept:
        data[uid] = dept
    else:
        data.pop(uid, None)
    _put(db, DEPARTMENT_KEY, data)
    db.commit()
    return {"success": True}
