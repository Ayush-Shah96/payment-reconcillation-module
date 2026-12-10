"""Implemented invoices API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Invoices'])

@router.get("/invoices/extra-fields")
def invoice_extra_fields(db: Session = Depends(get_db), user=Depends(_require_user)):
    rows=_rows(db,'''SELECT DISTINCT jsonb_object_keys("extraFields") AS k FROM public."Invoice" WHERE "extraFields" IS NOT NULL''')
    return sorted({r["k"] for r in rows})

@router.get("/invoices/salesmen")
def invoice_salesmen(db: Session = Depends(get_db), user=Depends(_require_user)):
    rows=_rows(db,'''SELECT DISTINCT "extraFields"->>'Salesman' AS name FROM public."Invoice"
        WHERE COALESCE("extraFields"->>'Salesman','')<>'' ORDER BY name''')
    visible = _visible_salesman_names(db, user)
    return [r["name"] for r in rows if visible is None or str(r["name"] or "").lower() in visible]

@router.get("/invoices")
def list_invoices(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    q=request.query_params; page=max(1,int(q.get("page","1") or 1)); size=max(1,min(5000,int(q.get("pageSize","1000") or 1000)))
    search=(q.get("search") or "").strip(); show_paid=q.get("showPaid")=="true"
    include_payments=q.get("includePayments", "true").lower() != "false"
    clauses=["(:show_paid OR i.\"isPaid\"=false)"]; params={"show_paid":show_paid,"search":f"%{search}%","limit":size,"offset":(page-1)*size}
    if search: clauses.append('(i."invoiceNumber" ILIKE :search OR c.name ILIKE :search)')
    if q.get("customerId"): clauses.append('i."customerId"=:cid'); params["cid"]=q.get("customerId")
    if q.get("status")=="overdue": clauses.append('i."isPaid"=false AND i."dueDate"::date<CURRENT_DATE')
    if q.get("status")=="paid": clauses.append('i."isPaid"=true')
    salesman_names = _visible_salesman_names(db, user)
    if salesman_names is not None:
        if salesman_names:
            clauses.append("lower(COALESCE(i.\"extraFields\"->>'Salesman',''))=ANY(:salesman_names)")
            params["salesman_names"] = salesman_names
        else:
            clauses.append("FALSE")
    calculated_days_expr = 'CASE WHEN i."dueDate" IS NOT NULL THEN CAST(:business_today AS date) - i."dueDate"::date ELSE COALESCE(i."daysOverdue",0) END'
    params["business_today"] = business_today()
    # summary=true: totals for the whole filtered result (not just this page), taken before the card filter below.
    summary = None
    if q.get("summary") == "true":
        row = _one(db, f'''SELECT COUNT(*) AS n,
                COUNT(*) FILTER (WHERE i."isPaid"=false AND {calculated_days_expr} >= 0) AS overdue,
                COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false),0) AS outstanding
            FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId" WHERE {" AND ".join(clauses)}''', params)
        summary = {"count": int(row["n"]), "overdueCount": int(row["overdue"] or 0), "outstanding": _num(row["outstanding"])}
    # card=overdue|outstanding: the Invoices page's summary cards, applied across all pages.
    if q.get("card") == "overdue": clauses.append(f'i."isPaid"=false AND {calculated_days_expr} >= 0')
    if q.get("card") == "outstanding": clauses.append('i."isPaid"=false')
    where=" AND ".join(clauses)
    total=_one(db,f'SELECT COUNT(*) AS n FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId" WHERE {where}',params)["n"]
    sort_key=q.get("sortKey","dueDate")
    sort_expr={"customer":"c.name","customerName":"c.name","invoiceNumber":"i.\"invoiceNumber\"","invoiceDate":"i.\"invoiceDate\"","dueDate":"i.\"dueDate\"","invoiceAmount":"i.\"invoiceAmount\"","outstandingAmount":"i.\"outstandingAmount\"","daysOverdue":calculated_days_expr,"isPaid":"i.\"isPaid\""}.get(sort_key,'i."dueDate"')
    direction="ASC" if q.get("sortDir")=="asc" else "DESC"
    rows=_rows(db,f'''SELECT i.id,i."invoiceNumber" AS "invoiceNumber",i."invoiceDate" AS "invoiceDate",i."dueDate" AS "dueDate",
        i."creditPeriod" AS "creditPeriod",i."invoiceAmount" AS "invoiceAmount",i."outstandingAmount" AS "outstandingAmount",
        {calculated_days_expr} AS "daysOverdue",i."isPaid" AS "isPaid",i.note,i."extraFields" AS "extraFields",i."snapshotId" AS "snapshotId",
        i."customerId" AS "customerId",i."prevOutstanding" AS "prevOutstanding",i.location,c.name AS "customerName"
        FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId" WHERE {where}
        ORDER BY {sort_expr} {direction} NULLS LAST,i."invoiceDate" DESC,i.id LIMIT :limit OFFSET :offset''',params)
    for r in rows:
        r["invoiceAmount"]=_num(r["invoiceAmount"]); r["outstandingAmount"]=_num(r["outstandingAmount"]); r["extraFields"]=_json(r.get("extraFields"),{})
        r["customer"]={"id":r["customerId"],"name":r["customerName"]}
        if include_payments:
            r["payments"]=_rows(db,'SELECT id,amount,"paymentDate" AS "paymentDate",source::text AS source,note FROM public."Payment" WHERE "invoiceId"=:id ORDER BY "paymentDate" DESC',{"id":r["id"]})
    return {"invoices":rows,"data":rows,"total":int(total),"page":page,"pageSize":size,"totalPages":(int(total)+size-1)//size,**({"summary":summary} if summary else {})}

@router.patch("/invoices")
def patch_invoices(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    ids=body.get("ids") or ([body.get("id")] if body.get("id") else [])
    if ids and body.get("isPaid") is not None:
        for iid in ids:
            inv=_invoice(db,str(iid))
            if not inv: continue
            if not _invoice_visible(db, user, iid): raise HTTPException(404,"Invoice not found")
            if body["isPaid"]:
                outstanding = Decimal(str(inv.get("outstandingAmount") or 0))
                placeholder = _one(db, 'SELECT id FROM public."Payment" WHERE "invoiceId"=:iid AND source::text=\'MANUAL\' AND note=\'Marked as paid manually\' LIMIT 1', {"iid": iid})
                if outstanding > Decimal("0.01") and not placeholder:
                    db.execute(text('''INSERT INTO public."Payment" (id,amount,"paymentDate",source,note,"createdAt","invoiceId")
                        VALUES (:id,:amount,:paid_at,CAST('MANUAL' AS public."PaymentSource"),'Marked as paid manually',now(),:iid)'''), {"id": _id(), "amount": outstanding, "paid_at": business_today(), "iid": iid})
                db.execute(text('UPDATE public."Invoice" SET "outstandingAmount"=0,"isPaid"=true,"updatedAt"=now() WHERE id=:id'),{"id":iid})
                db.execute(text('UPDATE public."Customer" SET "isPaid"=true,"updatedAt"=now() WHERE id=:id AND NOT EXISTS (SELECT 1 FROM public."Invoice" WHERE "customerId"=:id AND id<>:iid AND "isPaid"=false)'), {"id": inv["customerId"], "iid": iid})
            else:
                db.execute(text("""DELETE FROM public.\"Payment\" WHERE \"invoiceId\"=:iid AND source::text='MANUAL' AND note='Marked as paid manually'"""), {"iid": iid})
                paid = _one(db,'SELECT COALESCE(SUM(amount),0) AS total FROM public."Payment" WHERE "invoiceId"=:iid',{"iid":iid})
                remaining = max(Decimal("0"), Decimal(str(inv["invoiceAmount"] or 0)) - Decimal(str(paid["total"] or 0)))
                db.execute(text('UPDATE public."Invoice" SET "outstandingAmount"=:out,"isPaid"=:paid,"updatedAt"=now() WHERE id=:id'),{"out":remaining,"paid":remaining<=Decimal("0.004"),"id":iid})
                db.execute(text('UPDATE public."Customer" SET "isPaid"=false,"updatedAt"=now() WHERE id=:id'), {"id": inv["customerId"]})
            db.execute(text('INSERT INTO public."InvoiceAudit" (id,event,description,"createdAt","invoiceId") VALUES (:id,:event,:desc,now(),:iid)'),{"id":_id(),"event":"STATUS_UPDATED","desc":f"Marked paid={body['isPaid']} by {user['username'] or user['id']}","iid":iid})
        db.commit(); return {"ok":True,"count":len(ids)}
    iid=body.get("id")
    if not iid: raise HTTPException(400,"Invoice id is required")
    inv=_invoice(db,str(iid))
    if not inv or not _invoice_visible(db, user, iid): raise HTTPException(404,"Invoice not found")
    if body.get("isPaid") is True:
        outstanding = Decimal(str(inv.get("outstandingAmount") or 0))
        placeholder = _one(db, 'SELECT id FROM public."Payment" WHERE "invoiceId"=:iid AND source::text=\'MANUAL\' AND note=\'Marked as paid manually\' LIMIT 1', {"iid": iid})
        if outstanding > Decimal("0.01") and not placeholder:
            db.execute(text('''INSERT INTO public."Payment" (id,amount,"paymentDate",source,note,"createdAt","invoiceId")
                VALUES (:id,:amount,:paid_at,CAST('MANUAL' AS public."PaymentSource"),'Marked as paid manually',now(),:iid)'''), {"id": _id(), "amount": outstanding, "paid_at": business_today(), "iid": iid})
        db.execute(text('UPDATE public."Invoice" SET "outstandingAmount"=0,"isPaid"=true,"updatedAt"=now() WHERE id=:id'), {"id": iid})
        db.execute(text('UPDATE public."Customer" SET "isPaid"=true,"updatedAt"=now() WHERE id=:id AND NOT EXISTS (SELECT 1 FROM public."Invoice" WHERE "customerId"=:id AND id<>:iid AND "isPaid"=false)'), {"id": inv["customerId"], "iid": iid})
    elif body.get("isPaid") is False:
        db.execute(text("""DELETE FROM public.\"Payment\" WHERE \"invoiceId\"=:iid AND source::text='MANUAL' AND note='Marked as paid manually'"""), {"iid": iid})
        paid = _one(db,'SELECT COALESCE(SUM(amount),0) AS total FROM public."Payment" WHERE "invoiceId"=:iid',{"iid":iid})
        remaining = max(Decimal("0"), Decimal(str(inv["invoiceAmount"] or 0)) - Decimal(str(paid["total"] or 0)))
        db.execute(text('UPDATE public."Invoice" SET "outstandingAmount"=:out,"isPaid"=:paid,"updatedAt"=now() WHERE id=:id'), {"out": remaining,"paid":remaining<=Decimal("0.004"),"id":iid})
        db.execute(text('UPDATE public."Customer" SET "isPaid"=false,"updatedAt"=now() WHERE id=:id'), {"id": inv["customerId"]})
    fields={"invoiceNumber":"invoiceNumber","invoiceDate":"invoiceDate","dueDate":"dueDate","creditPeriod":"creditPeriod","invoiceAmount":"invoiceAmount","outstandingAmount":"outstandingAmount","daysOverdue":"daysOverdue","note":"note","location":"location"}
    sets=[]; params={"id":iid}
    for k,col in fields.items():
        if k in body: sets.append(f'"{col}"=:{k}'); params[k]=body[k]
    if "extraFields" in body: sets.append('"extraFields"=CAST(:extraFields AS jsonb)'); params["extraFields"]=json.dumps(body["extraFields"])
    if sets:
        sets.append('"updatedAt"=now()'); db.execute(text(f'UPDATE public."Invoice" SET {",".join(sets)} WHERE id=:id'),params)
        db.execute(text('INSERT INTO public."InvoiceAudit" (id,event,description,"createdAt","invoiceId") VALUES (:id,\'UPDATED\',:d,now(),:iid)'),{"id":_id(),"d":"Invoice updated","iid":iid})
        db.commit()
    return _invoice(db,str(iid))

@router.post("/invoices")
def create_invoice(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    cid=body.get("customerId") or body.get("customer_id")
    number=body.get("invoiceNumber") or body.get("invoice_number")
    if not cid or not number: raise HTTPException(400,"customerId and invoiceNumber are required")
    if not _customer(db,cid) or not _customer_visible(db, user, cid): raise HTTPException(404,"Customer not found")
    iid=_id(); amount=body.get("invoiceAmount",body.get("amount",0)); outstanding=body.get("outstandingAmount",amount)
    db.execute(text('''INSERT INTO public."Invoice" (id,"invoiceNumber","invoiceDate","dueDate","creditPeriod","invoiceAmount","outstandingAmount","daysOverdue","isPaid",note,"extraFields","createdAt","updatedAt","customerId",location)
        VALUES (:id,:number,:invdate,:duedate,:period,:amount,:outstanding,:days,:paid,:note,CAST(:extra AS jsonb),now(),now(),:cid,:location)'''),
        {"id":iid,"number":number,"invdate":body.get("invoiceDate"),"duedate":body.get("dueDate"),"period":int(body.get("creditPeriod") or 0),"amount":amount,"outstanding":outstanding,"days":int(body.get("daysOverdue") or 0),"paid":bool(body.get("isPaid",False)),"note":body.get("note"),"extra":json.dumps(body.get("extraFields") or {}),"cid":cid,"location":body.get("location")})
    _audit(db,user,"INVOICE_CREATED",str(number)); db.commit(); return _invoice(db,iid)

@router.post("/invoices/reassign")
def reassign_salesman_invoices(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user)
    source_id=str(body.get("sourceUserId") or ""); target_id=str(body.get("targetUserId") or "")
    if not source_id or not target_id: raise HTTPException(400,"Source and target salesman are required")
    if source_id==target_id: raise HTTPException(400,"Source and target salesman must be different")
    source=_one(db,'SELECT id,name,alias,role::text AS role FROM public."User" WHERE id=:id',{"id":source_id})
    target=_one(db,'SELECT id,name,alias,role::text AS role,"isActive" AS active FROM public."User" WHERE id=:id',{"id":target_id})
    if not source or source["role"] not in ("SALESMAN","SALES_REP"): raise HTTPException(400,"Source user is not a salesman account")
    if not target or target["role"] not in ("SALESMAN","SALES_REP"): raise HTTPException(400,"Target user is not a salesman account")
    if not target["active"]: raise HTTPException(400,"Target salesman is inactive")
    source_name=(source.get("alias") or source.get("name") or "").strip(); target_name=(target.get("alias") or target.get("name") or "").strip()
    if not source_name or not target_name: raise HTTPException(400,"Both salesman accounts must have a name/alias")
    result=db.execute(text('''UPDATE public."Invoice" SET "extraFields"=jsonb_set(COALESCE("extraFields",'{}'::jsonb),'{Salesman}',to_jsonb(CAST(:target AS text)),true),"updatedAt"=now()
        WHERE lower(COALESCE("extraFields"->>'Salesman',''))=lower(:source)'''),{"target":target_name,"source":source_name})
    _audit(db,user,"SALESMAN_REASSIGNED",f"{source_name} -> {target_name}: {result.rowcount} invoices"); db.commit()
    return {"ok":True,"moved":result.rowcount,"source":source_name,"target":target_name}
