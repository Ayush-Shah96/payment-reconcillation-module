"""Implemented snapshots API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Snapshots'])

@router.get("/snapshots")
def list_snapshots(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    page=max(1,int(request.query_params.get("page","1"))); size=max(1,min(200,int(request.query_params.get("pageSize","50"))))
    total=_one(db,'SELECT COUNT(*) AS n FROM public."Snapshot"')["n"]
    rows=_rows(db,'''SELECT s.id,s.filename,s.label,s."asOn" AS "asOn",s."uploadedAt" AS "uploadedAt",s."rowCount" AS "rowCount",
        s."isActive" AS "isActive",s."uploadedById" AS "uploadedById",u.name AS "uploadedBy"
        FROM public."Snapshot" s LEFT JOIN public."User" u ON u.id=s."uploadedById"
        ORDER BY s."uploadedAt" DESC LIMIT :limit OFFSET :offset''',{"limit":size,"offset":(page-1)*size})
    for s in rows:
        s["invoiceCount"]=_one(db,'SELECT COUNT(*) AS n FROM public."Invoice" WHERE "snapshotId"=:id',{"id":s["id"]})["n"]
        s["paymentCount"]=_one(db,'SELECT COUNT(*) AS n FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId" WHERE i."snapshotId"=:id',{"id":s["id"]})["n"]
    return {"snapshots":rows,"total":int(total),"page":page,"pageSize":size,"totalPages":(int(total)+size-1)//size}

@router.patch("/snapshots")
def patch_snapshot(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    sid=body.get("id")
    if not sid: raise HTTPException(400,"Snapshot id required")
    sets=[]; params={"id":sid}
    for k,col in (("label","label"),("isActive","isActive")):
        if k in body: sets.append(f'"{col}"=:{k}'); params[k]=body[k]
    if sets:
        r=db.execute(text(f'UPDATE public."Snapshot" SET {",".join(sets)} WHERE id=:id'),params)
        if not r.rowcount: raise HTTPException(404,"Snapshot not found")
        db.commit()
    return _one(db,'SELECT id,filename,label,"asOn" AS "asOn","uploadedAt" AS "uploadedAt","rowCount" AS "rowCount","isActive" AS "isActive" FROM public."Snapshot" WHERE id=:id',{"id":sid})

@router.delete("/snapshots")
def delete_snapshots(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    ids=request.query_params.get("ids","").split(",")
    if request.query_params.get("id"): ids.append(request.query_params.get("id"))
    ids=[x for x in ids if x]
    if not ids: raise HTTPException(400,"Snapshot id(s) required")
    r=db.execute(text('DELETE FROM public."Snapshot" WHERE id=ANY(:ids)'),{"ids":ids})
    db.commit(); return {"ok":True,"deleted":r.rowcount}
