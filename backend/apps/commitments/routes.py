"""Implemented commitments API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Commitments'])

@router.get("/commitments")
def list_commitments(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    db.execute(text('''UPDATE public."Commitment" SET status='BROKEN',"updatedAt"=now()
        WHERE status::text IN ('PENDING','PARTIAL') AND "promisedDate"<now()'''))
    q=request.query_params; clauses=[]; params={}
    if q.get("status"): clauses.append('c.status::text=:status'); params["status"]=q.get("status").upper()
    if q.get("customerId"): clauses.append('c."customerId"=:cid'); params["cid"]=q.get("customerId")
    where=('WHERE '+' AND '.join(clauses)) if clauses else ''
    sort=q.get("sortKey","promisedDate"); direction="DESC" if q.get("sortDir")=="desc" else "ASC"
    sort_expr={"customer":"cu.name","invoice":"i.\"invoiceNumber\"","promisedDate":"c.\"promisedDate\""}.get(sort,'c."promisedDate"')
    rows=_rows(db,f'''SELECT c.id,c.amount,c."promisedDate" AS "promisedDate",c."committedBy" AS "committedBy",c.status::text AS status,
        c."fulfilledAmount" AS "fulfilledAmount",c.note,c."createdAt" AS "createdAt",c."customerId" AS "customerId",c."invoiceId" AS "invoiceId",cu.name AS "customerName",i."invoiceNumber" AS "invoiceNumber"
        FROM public."Commitment" c JOIN public."Customer" cu ON cu.id=c."customerId" LEFT JOIN public."Invoice" i ON i.id=c."invoiceId" {where}
        ORDER BY {sort_expr} {direction}''',params)
    for r in rows: r["amount"]=_num(r["amount"]); r["fulfilledAmount"]=_num(r["fulfilledAmount"])
    db.commit()
    return rows

@router.post("/commitments")
def create_commitment(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    cid=body.get("customerId"); amount=body.get("amount"); promised=body.get("promisedDate")
    if not cid or not amount or not promised: raise HTTPException(400,"customerId, amount and promisedDate are required")
    if not _customer(db,cid): raise HTTPException(404,"Customer not found")
    rid=_id()
    db.execute(text('''INSERT INTO public."Commitment" (id,amount,"promisedDate","committedBy",status,"fulfilledAmount",note,"createdAt","updatedAt","customerId","invoiceId")
        VALUES (:id,:amount,:date,:by,CAST(:status AS public."CommitmentStatus"),0,:note,now(),now(),:cid,:iid)'''),
        {"id":rid,"amount":amount,"date":promised,"by":body.get("committedBy") or user.get("username"),"status":body.get("status") or "PENDING","note":body.get("note"),"cid":cid,"iid":body.get("invoiceId")})
    db.execute(text('''INSERT INTO public."Action" (id,type,status,description,"createdAt","updatedAt","customerId","performedById")
        VALUES (:id,'COMMITMENT_RECORDED','DONE',:description,now(),now(),:cid,:uid)'''),{"id":_id(),"description":f"Payment commitment of {amount} on {promised}","cid":cid,"uid":user["id"]})
    _audit(db,user,"COMMITMENT_CREATED",f"Customer {cid}: {amount}"); db.commit()
    return _one(db,'''SELECT id,amount,"promisedDate" AS "promisedDate",status::text AS status,"fulfilledAmount" AS "fulfilledAmount",note,"customerId" AS "customerId","invoiceId" AS "invoiceId" FROM public."Commitment" WHERE id=:id''',{"id":rid})

@router.patch("/commitments")
def update_commitment(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    cid=body.get("id")
    if not cid: raise HTTPException(400,"Commitment id is required")
    sets=[]; params={"id":cid}
    if "status" in body: sets.append('status=CAST(:status AS public."CommitmentStatus")'); params["status"]=body["status"]
    if "fulfilledAmount" in body: sets.append('"fulfilledAmount"=:amount'); params["amount"]=body["fulfilledAmount"]
    if "note" in body: sets.append('note=:note'); params["note"]=body["note"]
    if sets:
        sets.append('"updatedAt"=now()'); res=db.execute(text(f'UPDATE public."Commitment" SET {",".join(sets)} WHERE id=:id'),params)
        if not res.rowcount: raise HTTPException(404,"Commitment not found")
        db.commit()
    return _one(db,'SELECT id,amount,"promisedDate" AS "promisedDate",status::text AS status,"fulfilledAmount" AS "fulfilledAmount",note,"customerId" AS "customerId","invoiceId" AS "invoiceId" FROM public."Commitment" WHERE id=:id',{"id":cid})
