"""Implemented customers API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Customers'])

@router.get("/customers/directory")
def customer_directory(db: Session = Depends(get_db), user=Depends(_require_user)):
    customers = _rows(db, '''SELECT id,name,key,email1,email2,email3,phone,phone2,note,"creditLimit" AS "creditLimit",
        "isPaid" AS "isPaid","parentId" AS "parentId",emails,"toMails" AS "toMails","ccMails" AS "ccMails","locationTags" AS "locationTags"
        FROM public."Customer" ORDER BY name''')
    result=[]
    for c in customers:
        cid=c["id"]
        staff=_rows(db, '''SELECT cs.role::text AS role,s.id,s.name,s.email FROM public."CustomerStaff" cs
            JOIN public."Staff" s ON s.id=cs."staffId" WHERE cs."customerId"=:id''', {"id":cid})
        groups=_rows(db, 'SELECT id,name,"locationTags" AS "locationTags" FROM public."Customer" WHERE "parentId"=:id ORDER BY name', {"id":cid})
        locations=_rows(db, '''SELECT DISTINCT location FROM public."Invoice" WHERE "customerId"=:id AND COALESCE(location,'')<>'' ORDER BY location''', {"id":cid})
        c["emails"]=_json(c.get("emails"),[]); c["toMails"]=_json(c.get("toMails"),[]); c["ccMails"]=_json(c.get("ccMails"),[])
        c["locationTags"]=_json(c.get("locationTags"),[]); c["locations"]=[x["location"] for x in locations]
        c["groups"]=[{**g,"locationTags":_json(g.get("locationTags"),[])} for g in groups]
        c["staffLinks"]=staff
        for role,key in (("SREP1","srep1"),("SREP2","srep2"),("SREP3","srep3")):
            c[key]=next((x for x in staff if x["role"]==role),None)
        result.append(c)
    return result

@router.get("/customers/credit-limits")
def customer_credit_limits(db: Session = Depends(get_db), user=Depends(_require_user)):
    has_holds = bool(_one(db, "SELECT to_regclass('recon.payment_hold') IS NOT NULL AS ok")["ok"])
    hold_join = ('LEFT JOIN (SELECT \"customerKey\",SUM(\"activeAmount\") AS hold FROM recon.payment_hold WHERE \"activeAmount\">0 GROUP BY \"customerKey\") h ON h.\"customerKey\"=c.id') if has_holds else ''
    hold_expr = 'COALESCE(h.hold,0)' if has_holds else '0'
    rows = _rows(db, f"""SELECT c.id,c.name,c.\"creditLimit\" AS \"creditLimit\",c.\"originalCreditLimit\" AS \"originalCreditLimit\",
        COALESCE(SUM(i.\"outstandingAmount\") FILTER (WHERE i.\"isPaid\"=false),0) AS \"totalOutstanding\", {hold_expr} AS \"activeHold\"
        FROM public.\"Customer\" c LEFT JOIN public.\"Invoice\" i ON i.\"customerId\"=c.id {hold_join}
        GROUP BY c.id,{hold_expr} ORDER BY c.name""")
    result = []
    for row in rows:
        total_outstanding = _num(row.get("totalOutstanding"))
        active_hold = _num(row.get("activeHold"))
        chaseable = max(0.0, total_outstanding - active_hold)
        result.append({
            **row,
            "creditLimit": None if row.get("creditLimit") is None else _num(row["creditLimit"]),
            "originalCreditLimit": None if row.get("originalCreditLimit") is None else _num(row["originalCreditLimit"]),
            "totalOutstanding": total_outstanding,
            "activeHold": active_hold,
            "chaseableOutstanding": chaseable,
            "outstanding": total_outstanding,
        })
    return result


@router.get("/customers/staff")
def customer_staff_links(db: Session = Depends(get_db), user=Depends(_require_user)):
    return _rows(db, '''SELECT cs.id,cs."customerId" AS "customerId",cs."staffId" AS "staffId",cs.role::text AS role,
        s.name AS "staffName",s.email AS "staffEmail" FROM public."CustomerStaff" cs
        JOIN public."Staff" s ON s.id=cs."staffId" ORDER BY s.name''')

@router.get("/customers")
def list_customers(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    q = request.query_params
    search = (q.get("search") or "").strip()
    show_paid = q.get("showPaid") == "true"
    show_snoozed = q.get("snoozed") == "true"
    page = max(1, int(q.get("page", "1") or 1)); size=max(1,min(1000,int(q.get("pageSize", "100") or 100)))
    where = ["(:show_paid=true OR (c.\"isPaid\"=false AND EXISTS (SELECT 1 FROM public.\"Invoice\" open_i WHERE open_i.\"customerId\"=c.id AND open_i.\"isPaid\"=false)))", "(:show_snoozed=true OR c.\"isSnoozed\"=false)"]
    params={"show_paid":show_paid,"show_snoozed":show_snoozed,"search":f"%{search}%","limit":size,"offset":(page-1)*size}
    if search: where.append('(c.name ILIKE :search OR EXISTS (SELECT 1 FROM public."Invoice" ix WHERE ix."customerId"=c.id AND ix."invoiceNumber" ILIKE :search))')
    aging=q.get("aging")
    if q.get("overdue")=="true": where.append('EXISTS (SELECT 1 FROM public."Invoice" ix WHERE ix."customerId"=c.id AND ix."isPaid"=false AND ix."dueDate"::date<=CURRENT_DATE)')
    if q.get("critical")=="true": where.append('EXISTS (SELECT 1 FROM public."Invoice" ix WHERE ix."customerId"=c.id AND ix."isPaid"=false AND ix."dueDate"::date<CURRENT_DATE-90)')
    if aging:
        ranges={"1-30":"ix.\"dueDate\"::date BETWEEN CURRENT_DATE-30 AND CURRENT_DATE-1","31-60":"ix.\"dueDate\"::date BETWEEN CURRENT_DATE-60 AND CURRENT_DATE-31","61-90":"ix.\"dueDate\"::date BETWEEN CURRENT_DATE-90 AND CURRENT_DATE-61","90+":"ix.\"dueDate\"::date<CURRENT_DATE-90","not-due":"(ix.\"dueDate\" IS NULL OR ix.\"dueDate\"::date>CURRENT_DATE)"}
        if aging in ranges: where.append(f'EXISTS (SELECT 1 FROM public."Invoice" ix WHERE ix."customerId"=c.id AND ix."isPaid"=false AND {ranges[aging]})')
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    where.append(scope_sql)
    params.update(scope_params)
    w=" AND ".join(where)
    total=_one(db,f'SELECT COUNT(*) AS n FROM public."Customer" c WHERE {w}',params)["n"]
    sort=q.get("sortKey","name"); direction="DESC" if q.get("sortDir")=="desc" else "ASC"
    sort_expr={'name':'c.name','outstanding':'outstanding','overdue':'overdue','days':'max_days','invoices':'invoice_count'}.get(sort,'c.name')
    rows=_rows(db,f'''SELECT c.id,c.name,c.key,c.email1,c.email2,c.email3,c.phone,c.phone2,c.note,
        c."isSnoozed" AS "isSnoozed",c."snoozedUntil" AS "snoozedUntil",c."isPaid" AS "isPaid",
        c."creditLimit" AS "creditLimit",c."originalCreditLimit" AS "originalCreditLimit",c."isPinned" AS "isPinned",
        c.emails,c."toMails" AS "toMails",c."ccMails" AS "ccMails",c."parentId" AS "parentId",c."locationTags" AS "locationTags",
        COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false),0) AS outstanding,
        COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false AND i."dueDate"::date<=CURRENT_DATE),0) AS overdue,
        COUNT(i.id) AS invoice_count,COALESCE(MAX(i."daysOverdue"),0) AS max_days
        FROM public."Customer" c LEFT JOIN public."Invoice" i ON i."customerId"=c.id
        WHERE {w} GROUP BY c.id ORDER BY {sort_expr} {direction},c.name ASC LIMIT :limit OFFSET :offset''',params)
    enriched=[]
    for c in rows:
        c["outstanding"]=_num(c["outstanding"]); c["totalOutstanding"]=c["outstanding"]; c["overdue"]=_num(c["overdue"])
        c["invoiceCount"]=int(c.pop("invoice_count") or 0); c["totalInvoices"]=c["invoiceCount"]
        c["daysOverdue"]=int(c.pop("max_days") or 0); c["email"]=c.get("email1")
        c["locationTags"]=_json(c.get("locationTags"),[]); c["toMails"]=_json(c.get("toMails"),[]); c["ccMails"]=_json(c.get("ccMails"),[]); c["emails"]=_json(c.get("emails"),[])
        enriched.append(c)
    # Portfolio-wide summary, matching the original Collections API (not just this page).
    portfolio = _one(db, 'SELECT COUNT(*) AS total_customers, COUNT(*) FILTER (WHERE COALESCE("isSnoozed",false)=false) AS active_count, COUNT(*) FILTER (WHERE COALESCE("isSnoozed",false)=true) AS snoozed_count FROM public."Customer"')
    invoice_totals = _one(db, 'SELECT COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false AND c."isPaid"=false),0) AS outstanding, COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false AND c."isPaid"=false AND i."dueDate"::date<=CURRENT_DATE),0) AS overdue FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId"')
    summary={"totalCustomers":int(portfolio["total_customers"] or 0),"customerCount":int(total),"activeCount":int(portfolio["active_count"] or 0),"snoozedCount":int(portfolio["snoozed_count"] or 0),"totalOutstanding":_num(invoice_totals["outstanding"]),"totalOverdue":_num(invoice_totals["overdue"])}
    return {"customers":enriched,"data":enriched,"total":int(total),"page":page,"pageSize":size,"totalPages":(int(total)+size-1)//size,"summary":summary}

@router.get("/customers/merge")
def find_customer_merges(db: Session = Depends(get_db), user=Depends(_require_user)):
    rows=_rows(db,'SELECT id,name,note FROM public."Customer" WHERE "isPaid"=false ORDER BY name')
    def norm(v): return re.sub(r'[^a-z0-9]','',re.sub(r'\\b(ltd|limited|pvt|private|co|company)\\b','',str(v or '').lower()))
    groups=[]; used=set()
    for i,a in enumerate(rows):
        if a['id'] in used: continue
        group=[a]
        for b in rows[i+1:]:
            x,y=norm(a['name']),norm(b['name'])
            if x and y and (x==y or (min(len(x),len(y))>=5 and (x in y or y in x))): group.append(b)
        if len(group)>1:
            groups.append({"ids":[x['id'] for x in group],"names":[x['name'] for x in group]}); used.update(x['id'] for x in group)
    existing=[{"id":r['id'],"name":r['name'],"note":r['note']} for r in rows if str(r.get('note') or '').startswith('Merged into: ')]
    return {"groups":groups,"existingMerges":existing}

@router.get("/customers/groups")
def get_customer_groups(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    parent_id=request.query_params.get("id")
    if not parent_id: raise HTTPException(400,"Missing customer id")
    parent=_one(db,'SELECT id,name FROM public."Customer" WHERE id=:id',{"id":parent_id})
    if not parent: raise HTTPException(404,"Customer not found")
    groups=_rows(db,'SELECT id,name,"locationTags" AS "locationTags" FROM public."Customer" WHERE "parentId"=:id ORDER BY name',{"id":parent_id})
    family=[parent_id]+[g['id'] for g in groups]
    locations=_rows(db,'SELECT DISTINCT location FROM public."Invoice" WHERE "customerId"=ANY(:ids) AND COALESCE(location,\'\')<>\'\' ORDER BY location',{"ids":family})
    blank=_one(db,'SELECT COUNT(*) AS n FROM public."Invoice" WHERE "customerId"=ANY(:ids) AND COALESCE(location,\'\')=\'\'',{"ids":family})['n']
    return {"parent":parent,"groups":[{**g,"locationTags":_json(g.get("locationTags"),[])} for g in groups],"locations":[r['location'] for r in locations]+(["__BLANK_LOCATION__"] if blank else []),"hasBlank":bool(blank)}

@router.put("/customers/groups")
def save_customer_groups(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    parent_id=body.get('parentId'); incoming=body.get('groups')
    if not parent_id or not isinstance(incoming,list): raise HTTPException(400,"parentId and groups[] are required")
    parent=_one(db,'SELECT id,name FROM public."Customer" WHERE id=:id',{"id":parent_id})
    if not parent: raise HTTPException(404,"Customer not found")
    seen=set()
    for group in incoming:
        for loc in group.get('locations') or []:
            if loc in seen: raise HTTPException(400,f'Location "{loc}" is assigned to more than one group')
            seen.add(loc)
    existing=_rows(db,'SELECT id,name,key FROM public."Customer" WHERE "parentId"=:id',{"id":parent_id})
    kept=[]; assigned={}
    for group in incoming:
        tags=[str(x) for x in (group.get('locations') or [])]
        name=str(group.get('name') or '').strip() or parent['name']+' group'
        if group.get('id') and any(x['id']==group['id'] for x in existing):
            gid=group['id']
            db.execute(text('UPDATE public."Customer" SET name=:name,"locationTags"=CAST(:tags AS jsonb),"updatedAt"=now() WHERE id=:id'),{"name":name,"tags":json.dumps(tags),"id":gid})
        else:
            gid=_id(); key=re.sub(r'[^a-z0-9]+','-',name.lower()).strip('-')+'-'+gid[-5:]
            db.execute(text('INSERT INTO public."Customer" (id,name,key,"parentId","locationTags","createdAt","updatedAt") VALUES (:id,:name,:key,:parent,CAST(:tags AS jsonb),now(),now())'),{"id":gid,"name":name,"key":key,"parent":parent_id,"tags":json.dumps(tags)})
        kept.append(gid)
        for tag in tags: assigned[tag]=gid
    reassigned=0
    for group in existing:
        if group['id'] not in kept:
            result=db.execute(text('UPDATE public."Invoice" SET "customerId"=:parent,"updatedAt"=now() WHERE "customerId"=:id'),{"parent":parent_id,"id":group['id']})
            reassigned+=result.rowcount or 0
            db.execute(text('DELETE FROM public."Customer" WHERE id=:id'),{"id":group['id']})
    family=[parent_id]+kept
    invoices=_rows(db,'SELECT id,location,"customerId" AS "customerId","invoiceNumber" AS "invoiceNumber" FROM public."Invoice" WHERE "customerId"=ANY(:ids)',{"ids":family})
    for invoice in invoices:
        loc=invoice.get('location') or '__BLANK_LOCATION__'
        target=assigned.get(loc,parent_id)
        if target==invoice['customerId']: continue
        conflict=_one(db,'SELECT id FROM public."Invoice" WHERE "customerId"=:target AND "invoiceNumber"=:number AND id<>:id LIMIT 1',{"target":target,"number":invoice['invoiceNumber'],"id":invoice['id']})
        if conflict: db.execute(text('DELETE FROM public."Invoice" WHERE id=:id'),{"id":conflict['id']})
        db.execute(text('UPDATE public."Invoice" SET "customerId"=:target,"updatedAt"=now() WHERE id=:id'),{"target":target,"id":invoice['id']})
        reassigned+=1
    for cid in family:
        unpaid=_one(db,'SELECT COUNT(*) AS n FROM public."Invoice" WHERE "customerId"=:id AND "isPaid"=false',{"id":cid})['n']
        db.execute(text('UPDATE public."Customer" SET "isPaid"=:paid,"updatedAt"=now() WHERE id=:id'),{"paid":int(unpaid or 0)==0,"id":cid})
    result=_rows(db,'SELECT id,name,"locationTags" AS "locationTags" FROM public."Customer" WHERE "parentId"=:id ORDER BY name',{"id":parent_id})
    for group in result: group['locationTags']=_json(group.get('locationTags'),[])
    db.commit()
    return {"success":True,"groups":result,"reassigned":reassigned}

@router.post("/customers/directory")
def add_directory_customer(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    if user["role"] == "SALESMAN": raise HTTPException(403,"Only administrators can add directory entries")
    name=str(body.get("name") or "").strip()
    if not name: raise HTTPException(400,"Name required")
    cid=_id(); key=re.sub(r"[^a-z0-9]+","-",name.lower()).strip("-") or cid
    to_list=body.get("toMails") if isinstance(body.get("toMails"),list) else body.get("emails") if isinstance(body.get("emails"),list) else ([body.get("email1")] if body.get("email1") else [])
    cc_list=body.get("ccMails") if isinstance(body.get("ccMails"),list) else []
    email1=next((str(x).strip() for x in to_list if str(x).strip()),None)
    db.execute(text('''INSERT INTO public."Customer" (id,name,key,email1,phone,"isPaid",emails,"toMails","ccMails","createdAt","updatedAt")
        VALUES (:id,:name,:key,:email,:phone,true,CAST(:emails AS jsonb),CAST(:to AS jsonb),CAST(:cc AS jsonb),now(),now())'''),
        {"id":cid,"name":name,"key":key,"email":email1,"phone":body.get("phone"),"emails":json.dumps(to_list),"to":json.dumps(to_list),"cc":json.dumps(cc_list)})
    db.commit(); return _customer(db,cid)

@router.patch("/customers/directory")
def patch_directory_customer(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    cid=body.get("id")
    if not cid or not _customer(db,cid): raise HTTPException(404,"Customer not found")
    sets=[]; params={"id":cid}
    for key in ("phone","phone2"):
        if key in body: sets.append(f'"{key}"=:{key}'); params[key]=body[key]
    if any(k in body for k in ("toMails","ccMails","emails")):
        to_list=body.get("toMails") if isinstance(body.get("toMails"),list) else body.get("emails") if isinstance(body.get("emails"),list) else []
        cc_list=body.get("ccMails") if isinstance(body.get("ccMails"),list) else []
        sets += ['emails=CAST(:emails AS jsonb)','"toMails"=CAST(:to AS jsonb)','"ccMails"=CAST(:cc AS jsonb)','email1=:email1']
        params.update({"emails":json.dumps(to_list),"to":json.dumps(to_list),"cc":json.dumps(cc_list),"email1":next((str(x).strip() for x in to_list if str(x).strip()),None)})
    if sets:
        sets.append('"updatedAt"=now()'); db.execute(text(f'UPDATE public."Customer" SET {",".join(sets)} WHERE id=:id'),params)
    # Replace the SRep1/2/3 assignments as one atomic legacy CustomerStaff update.
    if any(k in body for k in ("srep1Id","srep2Id","srep3Id")):
        db.execute(text('DELETE FROM public."CustomerStaff" WHERE "customerId"=:id AND role::text IN (\'SREP1\',\'SREP2\',\'SREP3\',\'SALES_TEAM\')'),{"id":cid})
        for role,key in (("SREP1","srep1Id"),("SREP2","srep2Id"),("SREP3","srep3Id")):
            if body.get(key):
                db.execute(text('INSERT INTO public."CustomerStaff" (id,role,"customerId","staffId") VALUES (:id,CAST(:role AS public."StaffRole"),:cid,:sid)'),{"id":_id(),"role":role,"cid":cid,"sid":body[key]})
    db.commit(); return {"success":True}

@router.delete("/customers/directory")
def delete_directory_customer(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    cid=request.query_params.get("id")
    if not cid: raise HTTPException(400,"Missing id")
    cust=_customer(db,cid)
    if not cust: raise HTTPException(404,"Customer not found")
    if cust.get("parent_id"): raise HTTPException(400,"Remove this location group from the Split modal instead")
    count=_one(db,'SELECT COUNT(*) AS n FROM public."Invoice" WHERE "customerId"=:id',{"id":cid})["n"]
    if count:
        db.execute(text('''UPDATE public."Customer" SET email1=NULL,email2=NULL,email3=NULL,emails='[]'::jsonb,"toMails"='[]'::jsonb,"ccMails"='[]'::jsonb,phone=NULL,phone2=NULL,"updatedAt"=now() WHERE id=:id'''),{"id":cid})
        db.execute(text('DELETE FROM public."CustomerStaff" WHERE "customerId"=:id'),{"id":cid})
        db.commit(); return {"success":True,"action":"cleared"}
    db.execute(text('DELETE FROM public."CustomerStaff" WHERE "customerId"=:id'),{"id":cid})
    db.execute(text('DELETE FROM public."Customer" WHERE id=:id'),{"id":cid})
    db.commit(); return {"success":True,"action":"deleted"}

@router.delete("/customers/staff")
def remove_customer_staff(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    sid=request.query_params.get('id')
    if not sid: raise HTTPException(400,"Missing id")
    db.execute(text('DELETE FROM public."CustomerStaff" WHERE id=:id'),{"id":sid}); db.commit(); return {"ok":True}

@router.delete("/customers/{cid}")
def delete_customer(cid: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    if not _customer(db,cid) or not _customer_visible(db,user,cid): raise HTTPException(404,"Customer not found")
    # The original Prisma foreign keys cascade customer deletion to invoices,
    # payments, audit rows, commitments, reminders and staff links.
    db.execute(text('DELETE FROM public."Customer" WHERE id=:id'),{"id":cid})
    _audit(db,user,"CUSTOMER_DELETED",f"Deleted customer {cid}")
    db.commit(); return {"success":True}

@router.get("/customers/{cid}")
def get_customer(cid: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    c=_customer(db,cid)
    if not c or not _customer_visible(db,user,cid): raise HTTPException(404,"Customer not found")
    return _customer_payload(db,c)

@router.put("/customers/merge")
def unmerge_customer(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    merged_id=body.get("mergedId")
    if not merged_id: raise HTTPException(400,"Missing mergedId")
    merged=_customer(db,merged_id)
    if not merged or not str(merged.get("note") or "").startswith("Merged into: "):
        raise HTTPException(400,"Not a valid merged customer")
    keep_id=str(merged["note"]).replace("Merged into: ","",1).strip()
    for table in ("Invoice","Commitment","Action","Reminder","CustomerStaff"):
        db.execute(text(f'UPDATE public."{table}" SET "customerId"=:merged WHERE "customerId"=:keep'),{"merged":merged_id,"keep":keep_id})
    db.execute(text('UPDATE public."Customer" SET "isPaid"=false,note=\'\',"updatedAt"=now() WHERE id=:id'),{"id":merged_id})
    keep=_customer(db,keep_id)
    if keep and keep.get("note"):
        block=f"[Merged from: {merged['name']}]"
        parts=[x.strip() for x in str(keep["note"]).split("\n---\n") if x.strip() and x.strip()!=block]
        db.execute(text('UPDATE public."Customer" SET note=:note,"updatedAt"=now() WHERE id=:id'),{"note":"\n---\n".join(parts),"id":keep_id})
    db.execute(text('''INSERT INTO public."Action" (id,type,status,description,"createdAt","updatedAt","customerId","performedById")
        VALUES (:id,'CUSTOMER_MERGED','DONE',:description,now(),now(),:customer,:uid)'''),{"id":_id(),"description":f"Unmerged from {keep_id}. All data moved back.","customer":merged_id,"uid":user["id"]})
    db.commit(); return {"success":True}

@router.put("/customers/{cid}")
@router.patch("/customers/{cid}")
def update_customer(cid: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    if not _customer(db,cid) or not _customer_visible(db,user,cid): raise HTTPException(404,"Customer not found")
    mapping={"name":"name","email1":"email1","email2":"email2","email3":"email3","phone":"phone","phone2":"phone2","note":"note","isSnoozed":"isSnoozed","snoozedUntil":"snoozedUntil","isPaid":"isPaid","creditLimit":"creditLimit","originalCreditLimit":"originalCreditLimit","isPinned":"isPinned","parentId":"parentId"}
    sets=[]; params={"id":cid}
    for key,col in mapping.items():
        if key in body: sets.append(f'"{col}"=:{key}'); params[key]=body[key]
    for key,col in (("emails","emails"),("toMails","toMails"),("ccMails","ccMails"),("locationTags","locationTags")):
        if key in body: sets.append(f'"{col}"=CAST(:{key} AS jsonb)'); params[key]=json.dumps(body[key])
    if sets:
        sets.append('"updatedAt"=now()')
        db.execute(text(f'UPDATE public."Customer" SET {",".join(sets)} WHERE id=:id'),params)
        _audit(db,user,"CUSTOMER_UPDATED",f"Updated customer {cid}"); db.commit()
    return get_customer(cid,db,user)

@router.post("/customers")
def create_customer(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    name=str(body.get("name") or "").strip()
    if not name: raise HTTPException(400,"Customer name is required")
    key=re.sub(r"[^a-z0-9]+","-",name.lower()).strip("-") or _id()
    to_list=body.get("toMails") if isinstance(body.get("toMails"),list) else body.get("emails") if isinstance(body.get("emails"),list) else [x for x in (body.get("email1"),body.get("email2"),body.get("email3")) if x]
    cc_list=body.get("ccMails") if isinstance(body.get("ccMails"),list) else []
    emails=[str(x).strip() for x in to_list if str(x).strip()]
    ccs=[str(x).strip() for x in cc_list if str(x).strip()]
    existing=_one(db,'SELECT id FROM public."Customer" WHERE key=:key LIMIT 1',{"key":key})
    if existing:
        cid=existing["id"]
        db.execute(text('UPDATE public."Customer" SET phone=:phone,note=:note,email1=:email1,emails=CAST(:emails AS jsonb),"toMails"=CAST(:to AS jsonb),"ccMails"=CAST(:cc AS jsonb),"updatedAt"=now() WHERE id=:id'),
                   {"phone":body.get("phone"),"note":body.get("note"),"email1":emails[0] if emails else None,"emails":json.dumps(emails),"to":json.dumps(emails),"cc":json.dumps(ccs),"id":cid})
    else:
        cid=_id()
        db.execute(text('''INSERT INTO public."Customer" (id,name,key,"createdAt","updatedAt",email1,phone,note,emails,"toMails","ccMails")
            VALUES (:id,:name,:key,now(),now(),:email,:phone,:note,CAST(:emails AS jsonb),CAST(:to AS jsonb),CAST(:cc AS jsonb))'''),
            {"id":cid,"name":name,"key":key,"email":emails[0] if emails else None,"phone":body.get("phone"),"note":body.get("note"),"emails":json.dumps(emails),"to":json.dumps(emails),"cc":json.dumps(ccs)})
    _audit(db,user,"CUSTOMER_CREATED",name); db.commit()
    return _customer_payload(db,_customer(db,cid))

@router.put("/customers/credit-limits")
@router.patch("/customers/credit-limits")
def update_credit_limits(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user)
    updates=body.get("updates") or [body]
    for x in updates:
        cid=x.get("id") or x.get("customerId")
        if cid: db.execute(text('UPDATE public."Customer" SET "creditLimit"=:v,"updatedAt"=now() WHERE id=:id'),{"v":x.get("creditLimit"),"id":cid})
    db.commit(); return {"success":True,"updated":len(updates)}

@router.post("/customers/merge")
def merge_customers(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _admin(user)
    target=body.get("keepId") or body.get("targetId") or body.get("targetCustomerId")
    sources=body.get("mergeIds") or [body.get("sourceId") or body.get("sourceCustomerId")]
    sources=[str(x) for x in sources if x]
    if not target or not sources or target in sources: raise HTTPException(400,"Keep customer and merge customer ids are required")
    keep=_customer(db,target)
    if not keep: raise HTTPException(404,"Target customer not found")
    for source in sources:
        src=_customer(db,source)
        if not src: raise HTTPException(404,f"Customer not found: {source}")
        for table in ("Invoice","Reminder","Commitment","Action"):
            db.execute(text(f'UPDATE public."{table}" SET "customerId"=:target' + (',"updatedAt"=now()' if table!="InvoiceAudit" else '') + ' WHERE "customerId"=:source'),{"target":target,"source":source})
        # Avoid duplicate unique (customerId, staffId, role) assignments.
        db.execute(text('''DELETE FROM public."CustomerStaff" src WHERE src."customerId"=:source AND EXISTS
            (SELECT 1 FROM public."CustomerStaff" dst WHERE dst."customerId"=:target AND dst."staffId"=src."staffId" AND dst.role=src.role)'''),{"source":source,"target":target})
        db.execute(text('UPDATE public."CustomerStaff" SET "customerId"=:target WHERE "customerId"=:source'),{"target":target,"source":source})
        keep_emails=_json(keep.get("emails"),[]) or []; src_emails=_json(src.get("emails"),[]) or []
        keep_to=_json(keep.get("to_mails"),[]) or []; src_to=_json(src.get("to_mails"),[]) or []
        keep_cc=_json(keep.get("cc_mails"),[]) or []; src_cc=_json(src.get("cc_mails"),[]) or []
        merged_note=(keep.get("note") or "") + ("\n---\n" if keep.get("note") else "") + f"[Merged from: {src['name']}]"
        db.execute(text('''UPDATE public."Customer" SET email1=COALESCE(email1,:email1),email2=COALESCE(email2,:email2),email3=COALESCE(email3,:email3),
            emails=CAST(:emails AS jsonb),"toMails"=CAST(:to AS jsonb),"ccMails"=CAST(:cc AS jsonb),phone=COALESCE(phone,:phone),phone2=COALESCE(phone2,:phone2),
            note=:note,"creditLimit"=COALESCE("creditLimit",:credit),"updatedAt"=now() WHERE id=:id'''),
            {"email1":src.get("email1"),"email2":src.get("email2"),"email3":src.get("email3"),"emails":json.dumps(keep_emails or src_emails),"to":json.dumps(keep_to or src_to),"cc":json.dumps((keep_cc+src_cc)[:100]),"phone":src.get("phone"),"phone2":src.get("phone2"),"note":merged_note,"credit":src.get("credit_limit"),"id":target})
        keep["note"]=merged_note; keep["emails"]=keep_emails or src_emails; keep["to_mails"]=keep_to or src_to; keep["cc_mails"]=keep_cc+src_cc
        for field in ("email1","email2","email3","phone","phone2","credit_limit"):
            if not keep.get(field): keep[field]=src.get(field)
        db.execute(text('''UPDATE public."Customer" SET "isPaid"=true,email1=NULL,email2=NULL,email3=NULL,emails='[]'::jsonb,"toMails"='[]'::jsonb,"ccMails"='[]'::jsonb,phone=NULL,phone2=NULL,note=:note,"updatedAt"=now() WHERE id=:id'''),{"note":f"Merged into: {target}","id":source})
    db.execute(text('UPDATE public."Customer" SET "isPaid"=false,"updatedAt"=now() WHERE id=:id'),{"id":target})
    db.execute(text('''INSERT INTO public."Action" (id,type,status,description,"createdAt","updatedAt","customerId","performedById")
        VALUES (:id,'CUSTOMER_MERGED','DONE',:description,now(),now(),:customer,:uid)'''),{"id":_id(),"description":f"Merged {len(sources)} duplicate customer(s) into this record","customer":target,"uid":user["id"]})
    _audit(db,user,"CUSTOMERS_MERGED",f"{sources} -> {target}"); db.commit()
    return {"success":True,"keepId":target}

@router.post("/customers/staff")
def toggle_customer_staff(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    cid=body.get('customerId'); sid=body.get('staffId'); role=body.get('role')
    if not cid or not sid or not role: raise HTTPException(400,"Missing fields: customerId, staffId, role")
    old=_one(db,'SELECT id FROM public."CustomerStaff" WHERE "customerId"=:c AND "staffId"=:s AND role=CAST(:r AS public."StaffRole")',{"c":cid,"s":sid,"r":role})
    if old:
        db.execute(text('DELETE FROM public."CustomerStaff" WHERE id=:id'),{"id":old['id']}); db.commit(); return {"action":"removed"}
    link=_id(); db.execute(text('INSERT INTO public."CustomerStaff" (id,role,"customerId","staffId") VALUES (:id,CAST(:r AS public."StaffRole"),:c,:s)'),{"id":link,"r":role,"c":cid,"s":sid}); db.commit()
    return {"action":"added","link":{"id":link,"customerId":cid,"staffId":sid,"role":role}}
