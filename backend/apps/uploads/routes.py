"""Implemented uploads API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Uploads'])

@router.post("/upload")
async def upload_file(request: Request, file: UploadFile = File(...), db: Session = Depends(get_db), user=Depends(_require_user)):
    """Import CSV/XLSX into legacy Customer/Invoice/Payment tables.

    The parser accepts the original UI's workbook upload flow. Unknown columns
    are ignored; rows are not silently treated as successfully imported.
    """
    content=await file.read()
    name=(file.filename or "upload").lower()
    try:
        if name.endswith(".csv"):
            import csv, io
            rows=list(csv.DictReader(io.StringIO(content.decode("utf-8-sig"))))
        else:
            from openpyxl import load_workbook
            import io
            wb=load_workbook(io.BytesIO(content),read_only=True,data_only=True)
            ws=wb.active; vals=list(ws.iter_rows(values_only=True))
            if not vals: raise HTTPException(400,"No worksheet rows found")
            headers=[str(x or "").strip() for x in vals[0]]
            rows=[dict(zip(headers,r)) for r in vals[1:] if any(x is not None for x in r)]
    except HTTPException: raise
    except Exception as exc: raise HTTPException(400,f"Unable to read upload: {exc}")
    kind=request.query_params.get("type") or request.query_params.get("kind") or "outstanding"
    imported=0; skipped=0; errors=[]
    snapshot_id=None
    if kind not in ("payments", "payment", "contacts", "contact", "people", "person", "staff"):
        snapshot_id=_id()
        db.execute(text('UPDATE public."Snapshot" SET "isActive"=false'))
        db.execute(text('INSERT INTO public."Snapshot" (id,filename,label,"asOn","uploadedAt","rowCount","isActive","uploadedById") VALUES (:id,:filename,:label,now(),now(),:count,true,:uid)'),{"id":snapshot_id,"filename":file.filename or "upload","label":file.filename,"count":len(rows),"uid":user["id"]})
    for index,row in enumerate(rows, start=2):
        norm={re.sub(r"[^a-z0-9]","",str(k or "").lower()):v for k,v in row.items()}
        def get(*keys):
            for k in keys:
                v=norm.get(re.sub(r"[^a-z0-9]","",k.lower()))
                if v not in (None,""): return v
            return None
        try:
            cname=str(get("Customer Name","Customer","Party Name","Staff Name","Person Name","Name") or "").strip()
            if not cname: skipped+=1; continue
            if kind in ("people", "person", "staff"):
                if not _one(db,'SELECT id FROM public."Staff" WHERE lower(name)=lower(:name) LIMIT 1',{"name":cname}):
                    db.execute(text('INSERT INTO public."Staff" (id,name,email,phone,role,"createdAt") VALUES (:id,:name,:email,:phone,CAST(:role AS public."StaffRole"),now())'),{"id":_id(),"name":cname,"email":get("Email"),"phone":get("Phone"),"role":"SALES_TEAM"})
                imported+=1
                continue
            customer=_one(db,'SELECT id FROM public."Customer" WHERE lower(name)=lower(:name) LIMIT 1',{"name":cname})
            if not customer:
                cid=_id(); key=re.sub(r"[^a-z0-9]+","-",cname.lower()).strip("-") or cid
                db.execute(text('INSERT INTO public."Customer" (id,name,key,"createdAt","updatedAt") VALUES (:id,:name,:key,now(),now())'),{"id":cid,"name":cname,"key":key}); customer={"id":cid}
            if kind in ("contacts", "contact"):
                emails=[str(get("Email","Email 1","Email1") or "").strip(),str(get("Email 2","Email2") or "").strip(),str(get("Email 3","Email3") or "").strip()]
                emails=[x for x in emails if x]
                db.execute(text('UPDATE public."Customer" SET email1=:e1,email2=:e2,email3=:e3,phone=:phone,phone2=:phone2,emails=CAST(:emails AS jsonb),"toMails"=CAST(:emails AS jsonb),"updatedAt"=now() WHERE id=:id'),{"e1":emails[0] if len(emails)>0 else None,"e2":emails[1] if len(emails)>1 else None,"e3":emails[2] if len(emails)>2 else None,"phone":get("Phone","Mobile"),"phone2":get("Phone 2","Phone2"),"emails":json.dumps(emails),"id":customer["id"]})
                imported+=1
                continue
            if kind in ("payments", "payment"):
                invno=str(get("Invoice No","Invoice Number","Invoice") or "").strip()
                inv=_one(db,'SELECT id,"outstandingAmount" AS outstanding FROM public."Invoice" WHERE "customerId"=:cid AND "invoiceNumber"=:n LIMIT 1',{"cid":customer["id"],"n":invno})
                if not inv: skipped+=1; continue
                amount=Decimal(str(get("Payment Amount","Amount","Payment") or 0))
                if amount<=0: skipped+=1; continue
                pid=_id(); db.execute(text('INSERT INTO public."Payment" (id,amount,"paymentDate",source,note,"createdAt","invoiceId") VALUES (:id,:amount,:dt,CAST(:src AS public."PaymentSource"),:note,now(),:iid)'),{"id":pid,"amount":amount,"dt":get("Payment Date","Date") or date.today(),"src":"FILE_UPLOAD","note":"Imported from "+str(file.filename),"iid":inv["id"]})
                rem=max(Decimal("0"),Decimal(str(inv["outstanding"] or 0))-amount); db.execute(text('UPDATE public."Invoice" SET "outstandingAmount"=:v,"isPaid"=:paid,"updatedAt"=now() WHERE id=:id'),{"v":rem,"paid":rem<=0,"id":inv["id"]})
            else:
                invno=str(get("Invoice No","Invoice Number","Invoice") or "").strip()
                if not invno: skipped+=1; continue
                amount=Decimal(str(get("Invoice Amount","Amount","Total") or 0)); outstanding=Decimal(str(get("Outstanding Amount","Outstanding","Balance") or amount))
                existing=_one(db,'SELECT id FROM public."Invoice" WHERE "customerId"=:cid AND "invoiceNumber"=:num LIMIT 1',{"cid":customer["id"],"num":invno})
                params={"num":invno,"invdate":get("Invoice Date","Date"),"due":get("Due Date"),"period":int(get("Credit Period") or 0),"amount":amount,"outstanding":outstanding,"days":int(get("Days Overdue") or 0),"paid":outstanding<=0,"cid":customer["id"],"extra":json.dumps({}),"snapshot":snapshot_id}
                if existing:
                    iid=existing["id"]
                    db.execute(text('UPDATE public."Invoice" SET "invoiceDate"=:invdate,"dueDate"=:due,"creditPeriod"=:period,"invoiceAmount"=:amount,"outstandingAmount"=:outstanding,"daysOverdue"=:days,"isPaid"=:paid,"snapshotId"=:snapshot,"updatedAt"=now() WHERE id=:id'),{**params,"id":iid})
                else:
                    iid=_id()
                    db.execute(text('INSERT INTO public."Invoice" (id,"invoiceNumber","invoiceDate","dueDate","creditPeriod","invoiceAmount","outstandingAmount","daysOverdue","isPaid","createdAt","updatedAt","customerId","extraFields","snapshotId") VALUES (:id,:num,:invdate,:due,:period,:amount,:outstanding,:days,:paid,now(),now(),:cid,CAST(:extra AS jsonb),:snapshot)'),{**params,"id":iid})
            imported+=1
        except Exception as exc:
            skipped+=1; errors.append({"row":index,"error":str(exc)[:300]})
    if snapshot_id:
        db.execute(text('UPDATE public."Snapshot" SET "rowCount"=:count WHERE id=:id'),{"count":imported,"id":snapshot_id})
    _audit(db,user,"DATA_UPLOAD",f"{file.filename}: imported={imported}, skipped={skipped}"); db.commit()
    return {"imported":imported,"skipped":skipped,"failed":len(errors),"reasons":errors[:100],"filename":file.filename}
