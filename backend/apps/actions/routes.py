"""Implemented actions API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from config.settings import settings
from email.message import EmailMessage
from email.utils import getaddresses
import smtplib
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Actions'])

@router.get("/actions")
def actions(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    q=request.query_params
    page=max(1,int(q.get("page","1") or 1))
    page_size=max(1,min(500,int(q.get("pageSize",q.get("limit","100")) or 100)))
    clauses=[]; params={"limit":page_size,"offset":(page-1)*page_size}
    if q.get("customerId"):
        clauses.append('"customerId"=:cid'); params["cid"]=q.get("customerId")
    where=('WHERE '+' AND '.join(clauses)) if clauses else ''
    rows=_rows(db,f'''SELECT id,type::text AS type,status::text AS status,description,metadata,"scheduledFor" AS "scheduledFor","executedAt" AS "executedAt","createdAt" AS "createdAt","customerId" AS "customerId","performedById" AS "performedById" FROM public."Action" {where} ORDER BY "createdAt" DESC LIMIT :limit OFFSET :offset''',params)
    total=int(_one(db,f'SELECT COUNT(*) AS n FROM public."Action" {where}',params)["n"])
    return {"actions":rows,"total":total,"page":page,"pageSize":page_size,"totalPages":(total+page_size-1)//page_size}

@router.get("/actions/summary")
def actions_summary(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    if user["role"] not in ("ADMIN", "SUPER_ADMIN", "SUPERADMIN"): raise HTTPException(403,"Forbidden")
    days=max(1,min(365,int(request.query_params.get("days","7") or 7)))
    since=business_today()-timedelta(days=days-1)
    active=_rows(db,'SELECT id,name,email,username,alias,role::text AS role FROM public."User" WHERE "isActive"=true')
    summary={}
    def display(u,fallback="Unknown User"):
        return (u.get("name") or u.get("username") or u.get("alias") or u.get("email") or fallback)
    for u in active:
        summary[u["id"]]={"_name":display(u),"_email":u.get("email") or "","_role":u.get("role") or "","days":{}}
    logs=_rows(db,'''SELECT l.action,l."userId" AS "userId",l."createdAt" AS "createdAt",u.name,u.email,u.username,u.alias,u.role::text AS role
        FROM public."UserActionLog" l LEFT JOIN public."User" u ON u.id=l."userId"
        WHERE l.action IN ('LOGIN','EMAIL_GENERATED') AND l."createdAt">=:since ORDER BY l."createdAt"''',{"since":since})
    for log in logs:
        uid=log.get("userId") or "unknown"; day=log["createdAt"].date().isoformat()
        if uid not in summary: summary[uid]={"_name":display(log),"_email":log.get("email") or "","_role":log.get("role") or "","days":{}}
        summary[uid]["days"].setdefault(day,{})[log["action"]]=summary[uid]["days"].setdefault(day,{}).get(log["action"],0)+1
        if log["action"]=="LOGIN":
            iso=log["createdAt"].isoformat()
            if not summary[uid].get("_firstLogin") or iso<summary[uid]["_firstLogin"]: summary[uid]["_firstLogin"]=iso
            if not summary[uid].get("_lastLogin") or iso>summary[uid]["_lastLogin"]: summary[uid]["_lastLogin"]=iso
    actions=_rows(db,'''SELECT a.type::text AS type,a."createdAt" AS "createdAt",a."performedById" AS "performedById",
        u.name,u.email,u.username,u.alias,u.role::text AS role FROM public."Action" a
        LEFT JOIN public."User" u ON u.id=a."performedById" WHERE a."createdAt">=:since ORDER BY a."createdAt"''',{"since":since})
    for action in actions:
        uid=action.get("performedById") or "unknown"; day=action["createdAt"].date().isoformat()
        if uid not in summary: summary[uid]={"_name":display(action,"System" if uid=="cron" else "Unknown User"),"_email":action.get("email") or "","_role":action.get("role") or "","days":{}}
        bucket=summary[uid]["days"].setdefault(day,{})
        bucket[action["type"]]=bucket.get(action["type"],0)+1
    usage_row=_one(db,'SELECT value FROM public."AppSetting" WHERE key=\'usage_daily_json\' LIMIT 1')
    usage=_json(usage_row.get("value") if usage_row else None,{}) or {}
    for key,seconds in usage.items():
        try: uid,day=key.split("|",1)
        except ValueError: continue
        if day < since.isoformat(): continue
        if uid not in summary: summary[uid]={"_name":"Unknown User","_email":"","_role":"","days":{}}
        bucket=summary[uid]["days"].setdefault(day,{})
        bucket["TIME_USED_SECONDS"]=bucket.get("TIME_USED_SECONDS",0)+int(seconds or 0)
    app_row=_one(db,'SELECT value FROM public."AppSetting" WHERE key=\'usage_app_daily_json\' LIMIT 1')
    app_usage=_json(app_row.get("value") if app_row else None,{}) or {}
    for key,count in app_usage.items():
        try: uid,day,app_key=key.split("|",2)
        except ValueError: continue
        if day < since.isoformat(): continue
        if uid not in summary: summary[uid]={"_name":"Unknown User","_email":"","_role":"","days":{}}
        summary[uid].setdefault("_apps",{})[app_key]=summary[uid].setdefault("_apps",{}).get(app_key,0)+int(count or 0)
    # Logins the admin mapped to one person (Settings -> Mapping) are shown, and counted, as one.
    from apps.settings.mapping import user_merges, user_departments, department_for
    for dup, main in user_merges(db).items():
        src = summary.pop(dup, None)
        if not src: continue
        dst = summary.setdefault(main, {"_name": src.get("_name"), "_email": src.get("_email") or "", "_role": src.get("_role") or "", "days": {}})
        for day, bucket in src.get("days", {}).items():
            into = dst["days"].setdefault(day, {})
            for k, v in bucket.items(): into[k] = into.get(k, 0) + int(v or 0)
        for k, v in (src.get("_apps") or {}).items():
            dst.setdefault("_apps", {})[k] = dst.setdefault("_apps", {}).get(k, 0) + int(v or 0)
        for k in ("_firstLogin",):
            if src.get(k) and (not dst.get(k) or src[k] < dst[k]): dst[k] = src[k]
        if src.get("_lastLogin") and (not dst.get("_lastLogin") or src["_lastLogin"] > dst["_lastLogin"]): dst["_lastLogin"] = src["_lastLogin"]
        dst.setdefault("_mergedFrom", []).append(src.get("_name") or dup)
    dept = user_departments(db)
    for uid, item in summary.items():
        item["_department"] = department_for(item.get("_role"), dept.get(uid))
        item["_departmentSet"] = uid in dept
    for uid, item in summary.items():
        item["_emailsSent"] = sum(
            int(count or 0) for day_data in item.get("days", {}).values()
            for action, count in day_data.items()
            if action in ("EMAIL_SENT", "AUTO_EMAIL_DUE", "AUTO_EMAIL_FOLLOWUP", "AUTO_EMAIL_SREP15", "AUTO_EMAIL_HEAD20", "AUTO_EMAIL_WATCHLIST")
        )
    return summary

@router.post("/actions")
def create_action(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    customer_id = body.get("customerId")
    if customer_id and (not _customer(db, str(customer_id)) or not _customer_visible(db, user, str(customer_id))):
        raise HTTPException(404, "Customer not found")
    typ=body.get('type') or 'NOTE_ADDED'
    allowed={'EMAIL_SENT','WHATSAPP_SENT','PAYMENT_RECORDED','COMMITMENT_RECORDED','NOTE_ADDED','SNOOZED','UNSNOOZED','MARKED_PAID','MARKED_UNPAID','AUTO_EMAIL_DUE','AUTO_EMAIL_FOLLOWUP','AUTO_EMAIL_SREP15','AUTO_EMAIL_HEAD20','AUTO_EMAIL_WATCHLIST','CUSTOMER_MERGED'}
    if typ not in allowed: raise HTTPException(400,"Unsupported action type")
    aid=_id(); metadata=body.get('metadata')
    db.execute(text('''INSERT INTO public."Action" (id,type,status,description,metadata,"scheduledFor","createdAt","updatedAt","customerId","performedById")
        VALUES (:id,CAST(:type AS public."ActionType"),CAST(:status AS public."ActionStatus"),:description,CAST(:metadata AS jsonb),:scheduled,now(),now(),:customer,:uid)'''),
        {"id":aid,"type":typ,"status":body.get('status') or 'DONE',"description":body.get('description'),"metadata":json.dumps(metadata) if metadata is not None else None,"scheduled":body.get('scheduledFor'),"customer":body.get('customerId'),"uid":user['id']})
    db.commit(); return {"id":aid,"type":typ,"status":body.get('status') or 'DONE'}

@router.post("/email/generated")
def generated_email(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    customer_name=body.get("customerName")
    _audit(db,user,"EMAIL_GENERATED",f"Generated email for {customer_name}" if customer_name else "")
    db.commit()
    return {"ok":True,"customerId":body.get("customerId")}

@router.post("/email")
def send_email(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    # The default provider preserves the original compose-in-Outlook workflow.
    # SMTP is an optional real delivery provider when credentials are configured.
    cfg = (_setting(db, "email_provider", "draft") or "draft").lower()
    if cfg == "m365":
        raise HTTPException(503, "Microsoft 365 delivery is not configured. Set email_provider=draft or configure email_provider=smtp with SMTP credentials.")
    if cfg not in {"draft", "smtp"}:
        raise HTTPException(400, f"Unsupported email provider: {cfg}")

    to_value = body.get("to") or ""
    cc_value = body.get("cc") or ""
    to_addrs = [addr for _, addr in getaddresses(to_value if isinstance(to_value, list) else [str(to_value)]) if addr]
    cc_addrs = [addr for _, addr in getaddresses(cc_value if isinstance(cc_value, list) else [str(cc_value)]) if addr]
    if not to_addrs:
        raise HTTPException(422, "At least one valid recipient is required")
    subject = str(body.get("subject") or "")
    automation_type = body.get("automationType") or "EMAIL_SENT"
    allowed = {"EMAIL_SENT", "AUTO_EMAIL_DUE", "AUTO_EMAIL_FOLLOWUP", "AUTO_EMAIL_SREP15", "AUTO_EMAIL_HEAD20", "AUTO_EMAIL_WATCHLIST"}
    if automation_type not in allowed:
        automation_type = "EMAIL_SENT"

    provider = "draft"
    if cfg == "smtp":
        if not settings.smtp_host or not settings.smtp_from:
            raise HTTPException(503, "SMTP is selected but SMTP_HOST and SMTP_FROM are not configured")
        message = EmailMessage()
        message["From"] = settings.smtp_from
        message["To"] = ", ".join(to_addrs)
        if cc_addrs:
            message["Cc"] = ", ".join(cc_addrs)
        message["Subject"] = subject
        plain = str(body.get("text") or body.get("body") or "")
        message.set_content(plain)
        html = body.get("html")
        if html:
            message.add_alternative(str(html), subtype="html")
        try:
            if settings.smtp_use_tls and int(settings.smtp_port) == 465:
                with smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, timeout=20) as smtp:
                    if settings.smtp_username:
                        smtp.login(settings.smtp_username, settings.smtp_password or "")
                    smtp.send_message(message)
            else:
                with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=20) as smtp:
                    smtp.ehlo()
                    if settings.smtp_use_tls:
                        smtp.starttls()
                        smtp.ehlo()
                    if settings.smtp_username:
                        smtp.login(settings.smtp_username, settings.smtp_password or "")
                    smtp.send_message(message)
            provider = "smtp"
        except Exception as exc:
            raise HTTPException(502, f"SMTP delivery failed: {exc.__class__.__name__}") from exc

    db.execute(text('''INSERT INTO public."Action" (id,type,status,description,metadata,"createdAt","updatedAt","customerId","performedById")
        VALUES (:id,CAST(:type AS public."ActionType"),'DONE',:description,CAST(:metadata AS jsonb),now(),now(),:cid,:uid)'''),
        {"id": _id(), "type": automation_type, "description": f"Email {provider} to {', '.join(to_addrs)}. Subject: {subject}",
         "metadata": json.dumps({"to": to_addrs, "cc": cc_addrs, "subject": subject, "provider": provider}),
         "cid": body.get("customerId"), "uid": user["id"]})
    if body.get("invoiceId"):
        db.execute(text('''INSERT INTO public."InvoiceAudit" (id,event,description,"automationKey","createdAt","invoiceId")
            VALUES (:id,:event,:description,:key,now(),:invoice)'''),
            {"id": _id(), "event": automation_type, "description": f"Email {provider} to {', '.join(to_addrs)}",
             "key": automation_type, "invoice": body["invoiceId"]})
    db.commit()
    return {"success": True, "provider": provider}
