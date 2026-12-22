"""Implemented reminders API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Reminders'])


def _chaseable_invoice_map(db, customer_id):
    """Apply the customer's active bank-backed hold to oldest OS invoices for reminder amounts."""
    has_holds = _one(db, "SELECT to_regclass('recon.payment_hold') IS NOT NULL AS ok")["ok"]
    if not has_holds:
        return {}
    hold = _one(db, 'SELECT COALESCE(SUM("activeAmount"),0) AS amount FROM recon.payment_hold WHERE "customerKey"=:cid AND "activeAmount">0', {"cid": str(customer_id)})
    left = float(hold["amount"] or 0)
    invoices = _rows(db, '''SELECT id,"outstandingAmount" AS amount,"dueDate" AS due,"invoiceNumber" AS number
        FROM public."Invoice" WHERE "customerId"=:cid AND "isPaid"=false ORDER BY "dueDate" NULLS LAST,"invoiceDate" NULLS LAST,"invoiceNumber"''', {"cid": customer_id})
    result = {}
    for invoice in invoices:
        gross = float(invoice["amount"] or 0)
        applied = min(gross, left) if left > 0 else 0.0
        result[invoice["id"]] = max(0.0, gross - applied)
        left -= applied
    return result

@router.get("/reminders/unresolved-count")
def unresolved_reminders(db: Session = Depends(get_db), user=Depends(_require_user)):
    r=_one(db,"SELECT COUNT(*) AS n FROM public.\"Reminder\" WHERE \"createdById\"=:uid AND (\"isDone\"=false OR \"triggerType\"='relative_to_due_date')",{"uid":user["id"]})
    return {"count":int(r["n"] or 0)}

@router.get("/reminders")
def list_reminders(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    q=request.query_params; clauses=['r."createdById"=:uid']; params={"uid":user["id"]}
    if q.get("customerId"): clauses.append('r."customerId"=:cid'); params["cid"]=q.get("customerId")
    if q.get("showDone")!="true": clauses.append('(r."isDone"=false OR r."triggerType"=\'relative_to_due_date\')')
    rows=_rows(db,f'''SELECT r.id,r.title,r.note,r."dueAt" AS "dueAt",r."isDone" AS "isDone",r."customerId" AS "customerId",
        r."createdById" AS "createdById",r."parentId" AS "parentId",r.recurrence,r."triggerOffset" AS "triggerOffset",r."triggerType" AS "triggerType",c.name AS "customerName"
        FROM public."Reminder" r JOIN public."Customer" c ON c.id=r."customerId" WHERE {' AND '.join(clauses)} ORDER BY r."dueAt" ASC''',params)
    today=business_today(); enriched=[]
    for reminder in rows:
        recurrence=_json(reminder.get("recurrence"),{}) or {}; matching=[]
        if reminder.get("triggerType")=="relative_to_due_date" and reminder.get("triggerOffset"):
            end_date=recurrence.get("endDate")
            if end_date:
                try:
                    if date.fromisoformat(str(end_date)[:10])<today:
                        db.execute(text('UPDATE public."Reminder" SET "isDone"=true,"updatedAt"=now() WHERE id=:id'),{"id":reminder["id"]})
                        continue
                except ValueError: pass
            target_due=today-timedelta(days=int(reminder["triggerOffset"]))
            matching=_rows(db,'''SELECT id,"invoiceNumber" AS "invoiceNumber","dueDate" AS "dueDate","invoiceAmount" AS "invoiceAmount","outstandingAmount" AS "outstandingAmount"
                FROM public."Invoice" WHERE "customerId"=:cid AND "isPaid"=false AND "dueDate"::date=:target ORDER BY "dueDate"''',{"cid":reminder["customerId"],"target":target_due})
            seen=recurrence.get("seenInvoiceIds") or []; new_ids=[x["id"] for x in matching if x["id"] not in seen]
            mode=recurrence.get("mode") or "ongoing"
            if mode=="one_time" and reminder["isDone"]: continue
            if mode=="ongoing" and reminder["isDone"] and new_ids:
                recurrence["seenInvoiceIds"]=new_ids
                db.execute(text('UPDATE public."Reminder" SET "isDone"=false,recurrence=CAST(:rec AS jsonb),"updatedAt"=now() WHERE id=:id'),{"rec":json.dumps(recurrence),"id":reminder["id"]})
                reminder["isDone"]=False
            elif new_ids:
                recurrence["seenInvoiceIds"]=list(dict.fromkeys(seen+[x["id"] for x in matching]))
                db.execute(text('UPDATE public."Reminder" SET recurrence=CAST(:rec AS jsonb),"updatedAt"=now() WHERE id=:id'),{"rec":json.dumps(recurrence),"id":reminder["id"]})
            if mode=="one_time":
                ids=recurrence.get("seenInvoiceIds") or []
                matching=_rows(db,'SELECT id,"invoiceNumber" AS "invoiceNumber","dueDate" AS "dueDate","invoiceAmount" AS "invoiceAmount","outstandingAmount" AS "outstandingAmount" FROM public."Invoice" WHERE id=ANY(:ids) AND "isPaid"=false ORDER BY "dueDate"',{"ids":ids}) if ids else []
            elif mode=="ongoing":
                ids=recurrence.get("seenInvoiceIds") or []
                matching=_rows(db,'SELECT id,"invoiceNumber" AS "invoiceNumber","dueDate" AS "dueDate","invoiceAmount" AS "invoiceAmount","outstandingAmount" AS "outstandingAmount" FROM public."Invoice" WHERE id=ANY(:ids) AND "isPaid"=false ORDER BY "dueDate"',{"ids":ids}) if ids else []
            for inv in matching:
                inv["invoiceAmount"]=_num(inv["invoiceAmount"]); inv["outstandingAmount"]=_num(inv["outstandingAmount"])
            nearest=_one(db,'SELECT MIN("dueDate") AS due FROM public."Invoice" WHERE "customerId"=:cid AND "isPaid"=false AND "dueDate" IS NOT NULL',{"cid":reminder["customerId"]})
            if nearest and nearest.get("due"):
                next_due=nearest["due"]+timedelta(days=int(reminder["triggerOffset"]))
                if reminder.get("dueAt")!=next_due:
                    db.execute(text('UPDATE public."Reminder" SET "dueAt"=:due,"updatedAt"=now() WHERE id=:id'),{"due":next_due,"id":reminder["id"]})
                    reminder["dueAt"]=next_due
        chaseable = _chaseable_invoice_map(db, reminder["customerId"])
        for invoice in matching:
            invoice["invoiceAmount"] = _num(invoice.get("invoiceAmount"))
            invoice["outstandingAmount"] = round(chaseable.get(invoice["id"], _num(invoice.get("outstandingAmount"))), 2)
        reminder["recurrence"]=recurrence or None
        reminder["matchingInvoices"]=matching
        reminder["dueAt"]=_iso(reminder.get("dueAt"))
        enriched.append(reminder)
    db.commit()
    return enriched

@router.post("/reminders")
def create_reminder(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    cid=body.get("customerId"); title=str(body.get("title") or "").strip(); due=body.get("dueAt")
    if not cid or not title: raise HTTPException(400,"customerId and title are required")
    if not _customer(db,cid): raise HTTPException(404,"Customer not found")
    trigger=body.get("triggerType") or "fixed_date"; offset=int(body.get("triggerOffset") or 0)
    recurrence=body.get("recurrence")
    if trigger=="relative_to_due_date":
        nearest=_one(db,'SELECT MIN("dueDate") AS due FROM public."Invoice" WHERE "customerId"=:cid AND "isPaid"=false AND "dueDate" IS NOT NULL',{"cid":cid})
        if not nearest or not nearest.get("due"): raise HTTPException(400,"Customer has no unpaid invoices with a due date")
        due=nearest["due"]+timedelta(days=offset)
        rec=recurrence if isinstance(recurrence,dict) else {}
        recurrence={"mode":rec.get("mode") or "ongoing","seenInvoiceIds":[]}
        if rec.get("endDate"): recurrence["endDate"]=rec["endDate"]
        rid=_id()
        db.execute(text('''INSERT INTO public."Reminder" (id,title,note,"dueAt","isDone","createdAt","updatedAt","customerId","createdById",recurrence,"triggerOffset","triggerType")
            VALUES (:id,:title,:note,:due,false,now(),now(),:cid,:uid,CAST(:recurrence AS jsonb),:offset,:trigger)'''),
            {"id":rid,"title":title,"note":body.get("note"),"due":due,"cid":cid,"uid":user["id"],"recurrence":json.dumps(recurrence),"offset":offset,"trigger":trigger})
    else:
        if not due: raise HTTPException(400,"dueAt is required for fixed-date reminders")
        try: current=datetime.fromisoformat(str(due).replace("Z","+00:00"))
        except ValueError: raise HTTPException(400,"Invalid dueAt date")
        rid=_id()
        db.execute(text('''INSERT INTO public."Reminder" (id,title,note,"dueAt","isDone","createdAt","updatedAt","customerId","createdById",recurrence,"triggerOffset","triggerType")
            VALUES (:id,:title,:note,:due,false,now(),now(),:cid,:uid,CAST(:recurrence AS jsonb),:offset,:trigger)'''),
            {"id":rid,"title":title,"note":body.get("note"),"due":current,"cid":cid,"uid":user["id"],"recurrence":json.dumps(recurrence) if recurrence is not None else None,"offset":body.get("triggerOffset"),"trigger":"fixed_date"})
        # The original UI creates a parent reminder plus up to 11 child instances.
        if isinstance(recurrence,dict) and recurrence.get("type"):
            next_due=current
            for index in range(1,12):
                next_due=_next_reminder_date(next_due,recurrence)
                child_id=_id(); child_recurrence={**recurrence,"_instanceIndex":index}
                db.execute(text('''INSERT INTO public."Reminder" (id,title,note,"dueAt","isDone","createdAt","updatedAt","customerId","createdById",parentId,recurrence,"triggerOffset","triggerType")
                    VALUES (:id,:title,:note,:due,false,now(),now(),:cid,:uid,:parent,CAST(:recurrence AS jsonb),:offset,'fixed_date')'''),
                    {"id":child_id,"title":title,"note":body.get("note"),"due":next_due,"cid":cid,"uid":user["id"],"parent":rid,"recurrence":json.dumps(child_recurrence),"offset":body.get("triggerOffset")})
    db.commit()
    return _one(db,'SELECT r.id,r.title,r.note,r."dueAt" AS "dueAt",r."isDone" AS "isDone",r."customerId" AS "customerId",r."createdById" AS "createdById",r.recurrence,r."triggerOffset" AS "triggerOffset",r."triggerType" AS "triggerType",c.name AS "customerName" FROM public."Reminder" r JOIN public."Customer" c ON c.id=r."customerId" WHERE r.id=:id',{"id":rid})

@router.patch("/reminders")
def update_reminder(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    rid=body.get("id")
    if not rid: raise HTTPException(400,"Reminder id is required")
    existing=_one(db,'SELECT id,"customerId" AS "customerId","createdById" AS "createdById","triggerType" AS "triggerType","triggerOffset" AS "triggerOffset",recurrence FROM public."Reminder" WHERE id=:id',{"id":rid})
    if not existing: raise HTTPException(404,"Reminder not found")
    if existing["createdById"]!=user["id"]: raise HTTPException(403,"Forbidden")
    sets=[]; params={"id":rid}
    for k,col in (("title","title"),("note","note"),("dueAt","dueAt"),("isDone","isDone")):
        if k in body: sets.append(f'"{col}"=:{k}'); params[k]=body[k]
    if body.get("isDone") is True and existing["triggerType"]=="relative_to_due_date" and existing.get("triggerOffset"):
        target=business_today()-timedelta(days=int(existing["triggerOffset"]))
        ids=[r["id"] for r in _rows(db,'SELECT id FROM public."Invoice" WHERE "customerId"=:cid AND "isPaid"=false AND "dueDate"::date=:target',{"cid":existing["customerId"],"target":target})]
        recurrence=_json(existing.get("recurrence"),{}) or {}
        if recurrence.get("mode")=="ongoing":
            recurrence["seenInvoiceIds"]=list(dict.fromkeys((recurrence.get("seenInvoiceIds") or [])+ids))
            sets.append('recurrence=CAST(:recurrence AS jsonb)'); params["recurrence"]=json.dumps(recurrence)
    if sets:
        sets.append('"updatedAt"=now()'); db.execute(text(f'UPDATE public."Reminder" SET {",".join(sets)} WHERE id=:id'),params); db.commit()
    return _one(db,'SELECT id,title,note,"dueAt" AS "dueAt","isDone" AS "isDone","customerId" AS "customerId",recurrence FROM public."Reminder" WHERE id=:id',{"id":rid})

@router.delete("/reminders")
def delete_reminder(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    rid=request.query_params.get("id")
    if not rid: raise HTTPException(400,"Missing id")
    existing=_one(db,'SELECT id,"createdById" AS "createdById" FROM public."Reminder" WHERE id=:id',{"id":rid})
    if not existing: raise HTTPException(404,"Reminder not found")
    if existing["createdById"]!=user["id"]: raise HTTPException(403,"Forbidden")
    r=db.execute(text('DELETE FROM public."Reminder" WHERE id=:id'),{"id":rid})
    db.commit(); return {"success":True}
