"""Implemented staff API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Staff'])

@router.get("/staff")
def list_staff(db: Session = Depends(get_db), user=Depends(_require_user)):
    return _rows(db,'SELECT id,name,email,phone,role::text AS role,"createdAt" AS "createdAt" FROM public."Staff" ORDER BY role,name')

@router.post("/staff")
def create_staff(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user); sid=_id()
    db.execute(text('INSERT INTO public."Staff" (id,name,email,phone,role,"createdAt") VALUES (:id,:name,:email,:phone,CAST(:role AS public."StaffRole"),now())'),{"id":sid,"name":body.get("name") or "","email":body.get("email"),"phone":body.get("phone"),"role":body.get("role") or "SALES_TEAM"})
    db.commit(); return _one(db,'SELECT id,name,email,phone,role::text AS role,"createdAt" AS "createdAt" FROM public."Staff" WHERE id=:id',{"id":sid})

@router.patch("/staff")
def update_staff(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user); sid=body.get("id"); sets=[]; params={"id":sid}
    for k in ("name","email","phone"):
        if k in body: sets.append(f'"{k}"=:{k}'); params[k]=body[k]
    if "role" in body: sets.append('role=CAST(:role AS public."StaffRole")'); params["role"]=body["role"] or "SALES_TEAM"
    if sets: db.execute(text(f'UPDATE public."Staff" SET {",".join(sets)} WHERE id=:id'),params); db.commit()
    return _one(db,'SELECT id,name,email,phone,role::text AS role FROM public."Staff" WHERE id=:id',{"id":sid})

@router.delete("/staff")
def delete_staff(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user); sid=request.query_params.get("id")
    if not sid: raise HTTPException(400,"Missing id")
    db.execute(text('DELETE FROM public."CustomerStaff" WHERE "staffId"=:id'),{"id":sid}); db.execute(text('DELETE FROM public."Staff" WHERE id=:id'),{"id":sid}); db.commit(); return {"ok":True}
