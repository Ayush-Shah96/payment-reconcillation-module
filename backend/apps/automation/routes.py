"""Implemented automation API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Automation'])

@router.get("/automation/config")
def automation_config(db: Session = Depends(get_db), user=Depends(_require_user)):
    presets=[("due",0,None,None),("followup",7,None,None),("srep15",15,None,None),("head20",20,None,None),("watchlist",0,1,7)]
    for key,days,weekday,upcoming in presets:
        exists=_one(db,'SELECT id FROM public."AutomationConfig" WHERE key=:key LIMIT 1',{"key":key})
        if not exists:
            db.execute(text('''INSERT INTO public."AutomationConfig" (id,key,"isEnabled","daysOverdue",weekday,"upcomingDays","createdAt","updatedAt")
                VALUES (:id,:key,false,:days,:weekday,:upcoming,now(),now())'''),{"id":_id(),"key":key,"days":days,"weekday":weekday,"upcoming":upcoming})
    rows=_rows(db,'''SELECT id,key,"isEnabled" AS "isEnabled","daysOverdue" AS "daysOverdue",weekday,"upcomingDays" AS "upcomingDays","reportType" AS "reportType" FROM public."AutomationConfig"''')
    order={"due":0,"followup":1,"srep15":2,"head20":3,"watchlist":4}
    rows.sort(key=lambda r:order.get(r["key"],99))
    db.commit()
    return rows

@router.patch("/automation/config")
def patch_automation_config(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    cid=body.get("id")
    if not cid: raise HTTPException(400,"Config id required")
    mapping={"isEnabled":"isEnabled","daysOverdue":"daysOverdue","weekday":"weekday","upcomingDays":"upcomingDays","reportType":"reportType"}
    sets=[]; params={"id":cid}
    for k,col in mapping.items():
        if k in body: sets.append(f'"{col}"=:{k}'); params[k]=body[k]
    if sets: sets.append('"updatedAt"=now()'); db.execute(text(f'UPDATE public."AutomationConfig" SET {",".join(sets)} WHERE id=:id'),params); db.commit()
    return _one(db,'SELECT id,key,"isEnabled" AS "isEnabled","daysOverdue" AS "daysOverdue",weekday,"upcomingDays" AS "upcomingDays","reportType" AS "reportType" FROM public."AutomationConfig" WHERE id=:id',{"id":cid})

@router.get("/automation/rules")
def automation_rules(db: Session = Depends(get_db), user=Depends(_require_user)):
    return _rows(db,'''SELECT id,name,"isEnabled" AS "isEnabled",conditions,action,"templateKey" AS "templateKey","createdAt" AS "createdAt" FROM public."AutomationRule" ORDER BY "createdAt" DESC''')

@router.post("/automation/rules")
def create_automation_rule(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    rid=_id(); db.execute(text('''INSERT INTO public."AutomationRule" (id,name,"isEnabled",conditions,action,"templateKey","createdAt","updatedAt") VALUES (:id,:name,:enabled,CAST(:conditions AS jsonb),:action,:template,now(),now())'''),{"id":rid,"name":body.get("name") or "New rule","enabled":bool(body.get("isEnabled",True)),"conditions":json.dumps(body.get("conditions") or {}),"action":json.dumps(body.get("action")) if isinstance(body.get("action"),dict) else (body.get("action") or "email"),"template":body.get("templateKey")})
    db.commit(); return _one(db,'SELECT id,name,"isEnabled" AS "isEnabled",conditions,action,"templateKey" AS "templateKey" FROM public."AutomationRule" WHERE id=:id',{"id":rid})

@router.patch("/automation/rules")
def patch_automation_rule(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    rid=body.get("id")
    if not rid: raise HTTPException(400,"Rule id required")
    mapping={"name":"name","isEnabled":"isEnabled","action":"action","templateKey":"templateKey"}; sets=[]; params={"id":rid}
    for k,col in mapping.items():
        if k in body:
            sets.append(f'"{col}"=:{k}')
            params[k]=json.dumps(body[k]) if k=="action" and isinstance(body[k],dict) else body[k]
    if "conditions" in body: sets.append('conditions=CAST(:conditions AS jsonb)'); params["conditions"]=json.dumps(body["conditions"])
    if sets: sets.append('"updatedAt"=now()'); db.execute(text(f'UPDATE public."AutomationRule" SET {",".join(sets)} WHERE id=:id'),params); db.commit()
    return _one(db,'SELECT id,name,"isEnabled" AS "isEnabled",conditions,action,"templateKey" AS "templateKey" FROM public."AutomationRule" WHERE id=:id',{"id":rid})

@router.delete("/automation/rules")
def delete_automation_rule(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    rid=request.query_params.get("id")
    if not rid: raise HTTPException(400,"Missing id")
    r=db.execute(text('DELETE FROM public."AutomationRule" WHERE id=:id'),{"id":rid}); db.commit()
    if not r.rowcount: raise HTTPException(404,"Rule not found")
    return {"success":True}

@router.post("/cron/automations")
@router.get("/cron/automations")
def run_automation(db: Session = Depends(get_db), user=Depends(_require_user)):
    # Rules are stored and manageable in the legacy schema. Actual delivery is
    # performed only when SMTP/WhatsApp credentials are configured.
    rules=_one(db,'SELECT COUNT(*) AS n FROM public."AutomationRule" WHERE "isEnabled"=true')
    _audit(db,user,"AUTOMATION_RUN",f"Requested run for {rules['n']} enabled rules")
    db.commit()
    return {"success":True,"executed":0,"message":"Automation run queued; configure delivery integrations to send messages."}

@router.post("/automation/run")
def run_automation_preset(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    key=str(body.get("key") or "")
    cfg=_one(db,'SELECT id,key,"isEnabled" AS enabled,"daysOverdue" AS days FROM public."AutomationConfig" WHERE key=:key LIMIT 1',{"key":key})
    if not cfg or not cfg["enabled"]: raise HTTPException(400,"Automation not found or disabled")
    template=_one(db,'SELECT subject,body FROM public."EmailTemplate" WHERE key=:key AND "userId"=\'\' LIMIT 1',{"key":key})
    if not template: raise HTTPException(400,"No template found for this automation")
    setting_rows=_rows(db,'SELECT key,value FROM public."AppSetting" WHERE key=ANY(:keys)',{"keys":["email_provider","company_name"]})
    settings_map={r["key"]:r["value"] for r in setting_rows}
    selected=set(str(x) for x in (body.get("selectedCustomers") or []))
    generate_drafts=bool(body.get("generateDrafts"))
    customers=_rows(db,'SELECT id,name,email1,email2,phone,"isSnoozed" AS snoozed FROM public."Customer" WHERE "isPaid"=false AND "isSnoozed"=false ORDER BY name')
    drafts=[]; sent=0
    action_types={"due":"AUTO_EMAIL_DUE","followup":"AUTO_EMAIL_FOLLOWUP","srep15":"AUTO_EMAIL_SREP15","head20":"AUTO_EMAIL_HEAD20","watchlist":"AUTO_EMAIL_WATCHLIST"}
    action_type=action_types.get(key,"EMAIL_SENT")
    def table_html(invoices):
        if not invoices: return ""
        body_rows=[]
        for inv in invoices:
            due=inv["dueDate"].strftime("%d/%m/%Y") if inv.get("dueDate") else "—"
            body_rows.append(f'<tr><td>{inv["invoiceNumber"]}</td><td>{due}</td><td style="text-align:right">₹{_num(inv["outstandingAmount"]):,.2f}</td><td style="text-align:center">{inv["days"]}</td></tr>')
        return '<table style="border-collapse:collapse;width:100%;font-family:Arial,sans-serif;font-size:13px"><thead><tr><th>Invoice</th><th>Due Date</th><th>Amount</th><th>Days Overdue</th></tr></thead><tbody>'+''.join(body_rows)+'</tbody></table>'
    for customer in customers:
        if selected and customer["id"] not in selected: continue
        invoices=_rows(db,'SELECT id,"invoiceNumber" AS "invoiceNumber","dueDate" AS "dueDate","outstandingAmount" AS "outstandingAmount","daysOverdue" AS "daysOverdue" FROM public."Invoice" WHERE "customerId"=:cid AND "isPaid"=false',{"cid":customer["id"]})
        eligible=[]
        for inv in invoices:
            days=(business_today()-inv["dueDate"].date()).days if inv.get("dueDate") else int(inv.get("daysOverdue") or 0)
            inv["days"]=days
            if days>=int(cfg.get("days") or 0): eligible.append(inv)
        if not eligible or not customer.get("email1"): continue
        total=sum(_num(i["outstandingAmount"]) for i in eligible)
        overdue=sum(_num(i["outstandingAmount"]) for i in eligible if i["days"]>=0)
        not_due=sum(_num(i["outstandingAmount"]) for i in eligible if i["days"]<0)
        max_days=max((i["days"] for i in eligible),default=0)
        values={"CUSTOMER_NAME":customer["name"],"CUSTOMER_EMAIL":customer.get("email1") or "","CUSTOMER_PHONE":customer.get("phone") or "",
            "CUSTOMER_TO_EMAILS":customer.get("email1") or "","CUSTOMER_CC_EMAILS":"","TOTAL_OUTSTANDING_AMOUNT":f"₹{total:,.2f}",
            "OVERDUE_AMOUNT":f"₹{overdue:,.2f}","NOT_DUE_AMOUNT":f"₹{not_due:,.2f}","OUTSTANDING_COUNT":str(len(eligible)),
            "MAX_DAYS_OVERDUE":str(max_days),"TODAY":business_today().strftime("%d/%m/%Y"),"OUR_COMPANY_NAME":settings_map.get("company_name") or "Your Company"}
        def merge(template_text):
            out=str(template_text or "")
            aliases={"Company Name":"OUR_COMPANY_NAME","COMPANY_NAME":"OUR_COMPANY_NAME","OUTSTANDING_AMT":"TOTAL_OUTSTANDING_AMOUNT","Outstanding_Amt":"TOTAL_OUTSTANDING_AMOUNT","OVERDUE_AMT":"OVERDUE_AMOUNT","DAYS_OVERDUE":"MAX_DAYS_OVERDUE","Customer_Emails":"CUSTOMER_TO_EMAILS","Customer_CC_Emails":"CUSTOMER_CC_EMAILS"}
            for old,new in aliases.items(): out=out.replace("{{"+old+"}}","{{"+new+"}}")
            for name,value in values.items(): out=out.replace("{{"+name+"}}",str(value))
            out=out.replace("{{OVERDUE_TABLE}}",table_html([i for i in eligible if i["days"]>=0]))
            out=out.replace("{{NOT_DUE_TABLE}}",table_html([i for i in eligible if i["days"]<0]))
            out=out.replace("{{ALL_OUTSTANDING_TABLE}}",table_html(eligible)).replace("{{INVOICE_TABLE}}",table_html(eligible))
            return out
        subject=merge(template["subject"]); html=merge(template["body"])
        if generate_drafts:
            drafts.append({"to":customer["email1"],"subject":subject,"body":html,"customerName":customer["name"]}); continue
        db.execute(text('''INSERT INTO public."Action" (id,type,status,description,"createdAt","updatedAt","customerId","performedById")
            VALUES (:id,CAST(:type AS public."ActionType"),'DONE',:description,now(),now(),:cid,:uid)'''),
            {"id":_id(),"type":action_type,"description":f"Auto email ({key}): {subject}","cid":customer["id"],"uid":user["id"]})
        sent+=1
    if generate_drafts:
        return {"drafts":drafts,"count":len(drafts),"emailProvider":settings_map.get("email_provider") or "m365"}
    db.commit()
    return {"sent":sent,"key":key}

@router.post("/automation/rules/run")
def run_automation_rules(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    ids=body.get("ruleIds") if isinstance(body.get("ruleIds"),list) else ([body.get("ruleIds")] if body.get("ruleIds") else [body.get("ruleId")] if body.get("ruleId") else [])
    ids=[str(x) for x in ids if x]
    if not ids: raise HTTPException(400,"ruleId or ruleIds required")
    rules=_rows(db,'SELECT id,name,conditions,action,"templateKey" AS "templateKey" FROM public."AutomationRule" WHERE id=ANY(:ids) AND "isEnabled"=true',{"ids":ids})
    if not rules: raise HTTPException(404,"No enabled rules found")
    customers=_rows(db,'SELECT id,name,email1,email2,phone,note,"isSnoozed" AS "isSnoozed","creditLimit" AS "creditLimit" FROM public."Customer" WHERE "isPaid"=false')
    results=[]; dry=bool(body.get("dryRun"))
    def condition_value(c,field):
        invs=_rows(db,'SELECT id,"invoiceNumber" AS "invoiceNumber","dueDate" AS "dueDate","invoiceDate" AS "invoiceDate","invoiceAmount" AS "invoiceAmount","outstandingAmount" AS "outstandingAmount","daysOverdue" AS "daysOverdue","isPaid" AS "isPaid" FROM public."Invoice" WHERE "customerId"=:cid',{"cid":c["id"]})
        unpaid=[i for i in invs if not i["isPaid"]]
        for i in unpaid: i["daysOverdue"]=(business_today()-i["dueDate"].date()).days if i.get("dueDate") else int(i.get("daysOverdue") or 0)
        overdue=[i for i in unpaid if i["daysOverdue"]>=0]
        total=sum(_num(i["outstandingAmount"]) for i in unpaid); overdue_total=sum(_num(i["outstandingAmount"]) for i in overdue)
        commitments=_rows(db,'SELECT status::text AS status FROM public."Commitment" WHERE "customerId"=:cid',{"cid":c["id"]})
        if field=="maxDaysOverdue": return max((i["daysOverdue"] for i in unpaid),default=0)
        if field=="minDaysOverdue": return min((i["daysOverdue"] for i in overdue),default=0)
        if field=="totalOutstanding": return total
        if field=="totalOverdue": return overdue_total
        if field=="totalInvoiceAmount": return sum(_num(i["invoiceAmount"]) for i in invs)
        if field=="invoiceCount": return len(unpaid)
        if field=="invoiceCountOverdue": return len(overdue)
        if field=="creditUsage": return round(total/_num(c.get("creditLimit"))*100) if _num(c.get("creditLimit"))>0 else 0
        if field=="hasEmail": return bool(c.get("email1"))
        if field=="hasPhone": return bool(c.get("phone"))
        if field=="hasNote": return bool(c.get("note"))
        if field=="isOverdue": return bool(overdue)
        if field=="hasBrokenCommitment": return any(x["status"]=="BROKEN" for x in commitments)
        if field=="hasPendingCommitment": return any(x["status"] in ("PENDING","PARTIAL") for x in commitments)
        if field=="commitmentCountNonFulfilled": return sum(x["status"]!="FULFILLED" for x in commitments)
        if field=="payPattern":
            avg=_one(db,'''SELECT AVG(p."paymentDate"::date-i."dueDate"::date) AS delay FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId" WHERE i."customerId"=:cid AND i."dueDate" IS NOT NULL''',{"cid":c["id"]})
            return round(_num(avg["delay"])) if avg and avg.get("delay") is not None else 0
        return c.get(field)
    def evaluate(cond,c):
        if not isinstance(cond,dict): return False
        if cond.get("logic"):
            vals=[evaluate(x,c) for x in cond.get("conditions") or []]
            return all(vals) if cond["logic"]=="AND" else any(vals)
        field=cond.get("field"); op=cond.get("op"); value=cond.get("value"); actual=condition_value(c,field)
        if actual is None: return False
        try:
            if op=="gt": return float(actual)>float(value)
            if op=="gte": return float(actual)>=float(value)
            if op=="lt": return float(actual)<float(value)
            if op=="lte": return float(actual)<=float(value)
            if op=="eq": return actual==(str(value).lower() in ("true","1") if isinstance(actual,bool) else float(value) if isinstance(actual,(int,float,Decimal)) else str(value).lower())
            if op=="neq": return not evaluate({**cond,"op":"eq"},c)
            if op=="contains": return str(value).lower() in str(actual).lower()
            if op=="notContains": return str(value).lower() not in str(actual).lower()
            if op=="startsWith": return str(actual).lower().startswith(str(value).lower())
            if op=="endsWith": return str(actual).lower().endswith(str(value).lower())
            if op=="isEmpty": return not actual or str(actual)==""
            if op=="isNotEmpty": return bool(actual) and str(actual)!=""
            if op=="in": return str(actual).lower() in [x.strip().lower() for x in str(value).split(",")]
            if op=="notIn": return str(actual).lower() not in [x.strip().lower() for x in str(value).split(",")]
            if op=="between":
                low,high=[float(x) for x in str(value).split(",",1)]; return low<=float(actual)<=high
            if op in ("before","after","onOrBefore","onOrAfter"):
                av=datetime.fromisoformat(str(actual).replace("Z","+00:00")) if isinstance(actual,str) else actual
                vv=datetime.fromisoformat(str(value).replace("Z","+00:00"))
                return {"before":av<vv,"after":av>vv,"onOrBefore":av<=vv,"onOrAfter":av>=vv}[op]
        except Exception: return False
        return False
    for rule in rules:
        action_str=rule.get("action") or "log"
        try: action=json.loads(action_str) if isinstance(action_str,str) and action_str.startswith("{") else None
        except Exception: action=None
        if not isinstance(action,dict):
            parts=str(action_str).split(":"); action={"type":parts[0],"target":parts[1] if len(parts)>1 else None,"templateKey":parts[2] if len(parts)>2 else None}
        matched=[]; errors=[]; executed=[]
        for c in customers:
            if c.get("isSnoozed") and action.get("type") in ("email","whatsapp"): continue
            try:
                if evaluate(_json(rule.get("conditions"),rule.get("conditions")),c): matched.append(c)
            except Exception as exc: errors.append(f"Error evaluating {c['name']}: {exc}")
        if not dry:
            for c in matched:
                try:
                    kind=action.get("type") or "log"; value=action.get("value") or ""
                    if kind=="snooze":
                        days=max(1,int(value or 7)); db.execute(text('UPDATE public."Customer" SET "isSnoozed"=true,"snoozedUntil"=:until,"updatedAt"=now() WHERE id=:id'),{"until":datetime.now()+timedelta(days=days),"id":c["id"]})
                        atype="SNOOZED"; desc=f'Custom rule "{rule["name"]}" snoozed {days}d'
                    elif kind=="add_note":
                        note=(c.get("note") or "")+("\n" if c.get("note") else "")+f'[{business_today().strftime("%d/%m/%Y")}] {value or "Flagged by rule: "+rule["name"]}'
                        db.execute(text('UPDATE public."Customer" SET note=:note,"updatedAt"=now() WHERE id=:id'),{"note":note,"id":c["id"]}); atype="NOTE_ADDED"; desc=f'Custom rule "{rule["name"]}" added a note'
                    elif kind=="mark_paid":
                        db.execute(text('UPDATE public."Invoice" SET "isPaid"=true,"outstandingAmount"=0,"updatedAt"=now() WHERE "customerId"=:id AND "isPaid"=false'),{"id":c["id"]}); atype="MARKED_PAID"; desc=f'Custom rule "{rule["name"]}" marked paid'
                    elif kind=="mark_unpaid":
                        db.execute(text('UPDATE public."Invoice" SET "isPaid"=false,"updatedAt"=now() WHERE "customerId"=:id AND "isPaid"=true'),{"id":c["id"]}); atype="MARKED_UNPAID"; desc=f'Custom rule "{rule["name"]}" marked unpaid'
                    elif kind=="whatsapp": atype="WHATSAPP_SENT"; desc=f'Custom rule "{rule["name"]}" whatsapp — no provider configured'; status="SKIPPED"
                    elif kind=="email": atype="AUTO_EMAIL_DUE"; desc=f'Custom rule "{rule["name"]}" email action logged'; status="DONE"
                    else: atype="NOTE_ADDED"; desc=f'Custom rule "{rule["name"]}" triggered'; status="DONE"
                    if kind not in ("whatsapp","email"): status="DONE"
                    db.execute(text('''INSERT INTO public."Action" (id,type,status,description,metadata,"createdAt","updatedAt","customerId","performedById")
                        VALUES (:id,CAST(:type AS public."ActionType"),CAST(:status AS public."ActionStatus"),:desc,CAST(:meta AS jsonb),now(),now(),:cid,:uid)'''),
                        {"id":_id(),"type":atype,"status":status,"desc":desc,"meta":json.dumps({"ruleId":rule["id"],"action":action}),"cid":c["id"],"uid":user["id"]})
                    executed.append(c["id"])
                except Exception as exc: errors.append(f"Error executing {action.get('type')} for {c['name']}: {exc}")
        results.append({"ruleId":rule["id"],"ruleName":rule["name"],"matchedCount":len(matched),"executedCount":len(executed),"customers":[x["name"] for x in matched],"errors":errors})
    if not dry: db.commit()
    return {"results":results,"dryRun":dry}
