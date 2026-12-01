"""Implemented reports API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Reports'])

@router.get("/reports")
def reports(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    kind=request.query_params.get("type","overdue").lower()
    base='''SELECT i.id,i."invoiceNumber" AS "invoiceNumber",i."invoiceDate" AS "invoiceDate",i."dueDate" AS "dueDate",
        i."invoiceAmount" AS "invoiceAmount",i."outstandingAmount" AS "outstandingAmount",i."daysOverdue" AS "daysOverdue",
        i."isPaid" AS "isPaid",i."customerId" AS "customerId",c.name AS "customerName",i."extraFields" AS "extraFields"
        FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId"'''
    if kind in ("overdue","aging","outstanding","not_due","customer_summary","customer-wise","customer_wise"):
        cond="i.\"isPaid\"=false"
        if kind=="overdue": cond+=' AND i."dueDate"::date<CURRENT_DATE'
        elif kind=="not_due": cond+=' AND (i."dueDate" IS NULL OR i."dueDate"::date>=CURRENT_DATE)'
        rows=_rows(db,base+f' WHERE {cond} ORDER BY i."dueDate" NULLS LAST,c.name')
        for r in rows: r["invoiceAmount"]=_num(r["invoiceAmount"]); r["outstandingAmount"]=_num(r["outstandingAmount"]); r["extraFields"]=_json(r.get("extraFields"),{})
        return {"rows":rows}
    if kind in ("commitments",):
        rows=_rows(db,'''SELECT c.id,c.amount,c."promisedDate" AS "promisedDate",c.status::text AS status,c."fulfilledAmount" AS "fulfilledAmount",c.note,c."customerId" AS "customerId",cu.name AS "customerName",c."invoiceId" AS "invoiceId" FROM public."Commitment" c JOIN public."Customer" cu ON cu.id=c."customerId" ORDER BY c."promisedDate"''')
        return {"rows":rows}
    if kind in ("payments","realisations"):
        rows=_rows(db,'''SELECT p.id,p.amount,p."paymentDate" AS "paymentDate",p.source::text AS source,p.note,p."invoiceId" AS "invoiceId",i."invoiceNumber" AS "invoiceNumber",c.name AS "customerName" FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId" JOIN public."Customer" c ON c.id=i."customerId" ORDER BY p."paymentDate" DESC''')
        return {"rows":rows}
    if kind in ("disputes","refunds","adjustments","reconciliation"):
        return {"rows":[]}
    if kind in ("audit","activity"):
        rows=_rows(db,'''SELECT l.id,l.action,l.details,l."createdAt" AS "createdAt",u.name AS "userName" FROM public."UserActionLog" l LEFT JOIN public."User" u ON u.id=l."userId" ORDER BY l."createdAt" DESC LIMIT 2000''')
        return {"rows":rows}
    return {"rows":[]}

@router.get("/report-configs")
def report_configs(db: Session = Depends(get_db), user=Depends(_require_user)):
    return _rows(db,'''SELECT id,name,config,"userId" AS "userId","createdAt" AS "createdAt" FROM public."ReportConfig" WHERE "userId" IN ('',:uid) ORDER BY "createdAt" DESC''',{"uid":user["id"]})

@router.post("/report-configs")
def save_report_config(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    rid=_id(); db.execute(text('INSERT INTO public."ReportConfig" (id,name,config,"userId","createdAt") VALUES (:id,:name,CAST(:config AS jsonb),:uid,now())'),{"id":rid,"name":body.get("name") or "Saved report","config":json.dumps(body.get("config") or {}),"uid":user["id"]})
    db.commit(); return _one(db,'SELECT id,name,config,"userId" AS "userId","createdAt" AS "createdAt" FROM public."ReportConfig" WHERE id=:id',{"id":rid})

@router.delete("/report-configs")
def delete_report_config(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    rid=request.query_params.get("id")
    if not rid: raise HTTPException(400,"Missing id")
    r=db.execute(text('DELETE FROM public."ReportConfig" WHERE id=:id AND "userId"=:uid'),{"id":rid,"uid":user["id"]})
    if not r.rowcount: raise HTTPException(404,"Report config not found")
    db.commit(); return {"ok":True}
