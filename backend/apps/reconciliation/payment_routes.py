"""Implemented payments API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from core.common import *
from core.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
from apps.reconciliation.document_types import invoice_document_type_sql
router = APIRouter(tags=['Payments'])

@router.get("/payments")
def list_payments(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    q=request.query_params
    page=max(1,int(q.get("page","1") or 1)); page_size=max(1,min(100000,int(q.get("pageSize","200") or 200)))
    clauses=[]; params={"limit":page_size,"offset":(page-1)*page_size}
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    if scope_sql != "TRUE":
        clauses.append(scope_sql)
        params.update(scope_params)
    if q.get("invoiceId"): clauses.append('p."invoiceId"=:iid'); params["iid"]=q.get("invoiceId")
    if q.get("customerId"): clauses.append('i."customerId"=:cid'); params["cid"]=q.get("customerId")
    if q.get("source"): clauses.append('p.source::text=:source'); params["source"]=q.get("source")
    search=(q.get("search") or "").strip()
    if search: clauses.append('(i."invoiceNumber" ILIKE :search OR c.name ILIKE :search)'); params["search"]=f"%{search}%"
    where=('WHERE '+' AND '.join(clauses)) if clauses else ''
    sort=q.get("sortKey","paymentDate"); direction="ASC" if q.get("sortDir")=="asc" else "DESC"
    sort_expr={"customer":"c.name","invoiceNumber":"i.\"invoiceNumber\"","amount":"p.amount","paymentDate":"p.\"paymentDate\""}.get(sort,'p."paymentDate"')
    rows=_rows(db,f'''SELECT p.id,p.amount,p."paymentDate" AS "paymentDate",p.source::text AS source,p.note,p."createdAt" AS "createdAt",
        p."invoiceId" AS "invoiceId",i."invoiceNumber" AS "invoiceNumber",i."customerId" AS "customerId",c.name AS "customerName"
        FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId" JOIN public."Customer" c ON c.id=i."customerId"
        {where} ORDER BY {sort_expr} {direction},p."paymentDate" DESC LIMIT :limit OFFSET :offset''',params)
    for r in rows:
        r["amount"]=_num(r["amount"])
        r["invoice"]={"id":r["invoiceId"],"invoiceNumber":r["invoiceNumber"],"customer":{"id":r["customerId"],"name":r["customerName"]}}
    total=int(_one(db,f'''SELECT COUNT(*) AS n FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId" JOIN public."Customer" c ON c.id=i."customerId" {where}''',params)["n"])
    summary_clauses=[]; summary_params={}
    if q.get("invoiceId"): summary_clauses.append('p."invoiceId"=:iid'); summary_params["iid"]=q.get("invoiceId")
    if q.get("customerId"): summary_clauses.append('i."customerId"=:cid'); summary_params["cid"]=q.get("customerId")
    if scope_sql != "TRUE":
        summary_clauses.append(scope_sql)
        summary_params.update(scope_params)
    summary_where=('WHERE '+' AND '.join(summary_clauses)) if summary_clauses else ''
    summary=_one(db,f'''SELECT COALESCE(SUM(p.amount),0) AS total,
        COUNT(*) FILTER (WHERE p.source::text='MANUAL') AS manual,
        COUNT(*) FILTER (WHERE p.source::text='SNAPSHOT_INFERRED') AS inferred,
        COUNT(*) FILTER (WHERE p.source::text='FILE_UPLOAD') AS imported
        FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId" JOIN public."Customer" c ON c.id=i."customerId" {summary_where}''',summary_params)
    meta={"total":total,"page":page,"pageSize":page_size,"totalPages":(total+page_size-1)//page_size,
          "summary":{"totalReceived":_num(summary["total"]),"manualCount":int(summary["manual"] or 0),
                     "inferredCount":int(summary["inferred"] or 0),"importedCount":int(summary["imported"] or 0)}}
    # The page asks for up to 50,000 rows. Encoding them through FastAPI's generic encoder (and twice, for the legacy "data" copy) took ~2 s;
    # encode the rows once and reuse the text. The output is identical to the previous response.
    rows_json=json.dumps(rows,default=_json_default,separators=(",",":"))
    meta_json=json.dumps(meta,default=_json_default,separators=(",",":"))
    return Response(content=f'{{"payments":{rows_json},"data":{rows_json},{meta_json[1:]}'.encode(),media_type="application/json")

def _json_default(value):
    if hasattr(value,"isoformat"): return value.isoformat()
    if isinstance(value,Decimal): return float(value)
    raise TypeError(f"Cannot encode {type(value).__name__}")

@router.post("/payments")
def create_payment(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    iid=body.get("invoiceId") or body.get("invoice_id"); amount=Decimal(str(body.get("amount") or 0))
    if not iid or amount<=0: raise HTTPException(400,"invoiceId and a positive amount are required")
    inv=_invoice(db,str(iid))
    invoice_type = _one(db, f'SELECT {invoice_document_type_sql("i")} AS is_sales_invoice FROM public."Invoice" i WHERE i.id=:id', {"id": str(iid)})
    if not inv or not invoice_type or not invoice_type["is_sales_invoice"] or not _invoice_visible(db, user, str(iid)): raise HTTPException(404,"Invoice not found")
    pid=_id(); payment_date=body.get("paymentDate") or business_today().isoformat()
    db.execute(text('''INSERT INTO public."Payment" (id,amount,"paymentDate",source,note,"createdAt","invoiceId")
        VALUES (:id,:amount,:date,CAST(:source AS public."PaymentSource"),:note,now(),:iid)'''),
        {"id":pid,"amount":amount,"date":payment_date,"source":body.get("source") or "MANUAL","note":body.get("note"),"iid":iid})
    # Outstanding Excel is primary: reduce the CURRENT outstanding by the manual amount (do not rebuild it
    # from invoiceAmount - payments, which would undo earlier upload corrections).
    remaining=max(Decimal("0"),Decimal(str(inv["outstandingAmount"] or 0))-amount)
    if (body.get("source") or "MANUAL")=="MANUAL":
        # Freeze this manual collection on the date entered; the next upload nets it off (no double count).
        from datetime import date as _date
        from apps.reports.outstanding_ledger import book_manual_collection
        booked_on=payment_date if isinstance(payment_date,_date) else _date.fromisoformat(str(payment_date)[:10])
        book_manual_collection(db,pid,str(iid),min(amount,Decimal(str(inv["outstandingAmount"] or 0))),booked_on)
    db.execute(text('UPDATE public."Invoice" SET "outstandingAmount"=:v,"isPaid"=:paid,"updatedAt"=now() WHERE id=:id'),{"v":remaining,"paid":remaining<=0,"id":iid})
    db.execute(text('INSERT INTO public."InvoiceAudit" (id,event,description,"createdAt","invoiceId") VALUES (:id,\'PAYMENT_RECORDED\',:d,now(),:iid)'),{"id":_id(),"d":f"Payment {amount} recorded","iid":iid})
    db.execute(text('INSERT INTO public."Action" (id,type,status,description,"createdAt","updatedAt","customerId","performedById") VALUES (:id,\'PAYMENT_RECORDED\',\'DONE\',:description,now(),now(),:cid,:uid)'),{"id":_id(),"description":f"Payment of {amount} recorded for invoice {inv['invoiceNumber']}","cid":inv["customerId"],"uid":user["id"]})
    open_rows = _one(db, 'SELECT COUNT(*) AS n FROM public."Invoice" WHERE "customerId"=:cid AND "isPaid"=false', {"cid": inv["customerId"]})
    db.execute(text('UPDATE public."Customer" SET "isPaid"=:paid,"updatedAt"=now() WHERE id=:cid'), {"paid": int(open_rows["n"] or 0) == 0, "cid": inv["customerId"]})
    _audit(db,user,"PAYMENT_RECORDED",f"Invoice {iid}, amount {amount}"); db.commit()
    return {"id":pid,"invoiceId":iid,"amount":float(amount),"paymentDate":payment_date,"source":body.get("source") or "MANUAL","note":body.get("note")}

@router.delete("/payments")
async def delete_payments(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    ids=request.query_params.getlist("id") or request.query_params.get("ids","").split(",")
    if not [x for x in ids if x]:
        try:
            body=await request.json(); ids=body.get("ids") or []
        except Exception:
            ids=[]
    ids=[str(x) for x in ids if x]
    if not ids: raise HTTPException(400,"Missing ids")
    rows=_rows(db,'SELECT p.id,p.amount,p."invoiceId" AS iid,i."customerId" AS cid,i."invoiceAmount" AS inv_amount,i."outstandingAmount" AS inv_out FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId" WHERE p.id=ANY(:ids)',{"ids":ids})
    if not rows: raise HTTPException(404,"No payments found")
    if any(not _invoice_visible(db, user, str(p["iid"])) for p in rows): raise HTTPException(404,"Payment not found")
    for p in rows:
        db.execute(text('DELETE FROM public."Payment" WHERE id=:id'),{"id":p["id"]})
        from apps.reports.outstanding_ledger import remove_manual_collection
        remove_manual_collection(db,str(p["id"]))
        cur=_one(db,'SELECT "invoiceAmount" AS amount,"outstandingAmount" AS out FROM public."Invoice" WHERE id=:iid',{"iid":p["iid"]})
        outstanding=min(Decimal(str(cur["amount"] or 0)),Decimal(str(cur["out"] or 0))+Decimal(str(p["amount"] or 0)))
        db.execute(text('UPDATE public."Invoice" SET "outstandingAmount"=:v,"isPaid"=:paid,"updatedAt"=now() WHERE id=:id'),{"v":outstanding,"paid":outstanding<=0,"id":p["iid"]})
        remaining_customer = _one(db, 'SELECT COUNT(*) FILTER (WHERE "isPaid"=false) AS n FROM public."Invoice" WHERE "customerId"=:cid', {"cid": p["cid"]})
        db.execute(text('UPDATE public."Customer" SET "isPaid"=:paid,"updatedAt"=now() WHERE id=:id'), {"paid": int(remaining_customer["n"] or 0) == 0, "id": p["cid"]})
    db.commit()
    return {"success":True,"deleted":len(rows)}
