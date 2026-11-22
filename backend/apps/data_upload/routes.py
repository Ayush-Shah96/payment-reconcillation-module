from fastapi import APIRouter,Depends,HTTPException,UploadFile,File
from sqlalchemy.orm import Session
from datetime import datetime
from decimal import Decimal
from io import BytesIO
import csv
from openpyxl import load_workbook
from infrastructure.database.session import get_db
from models import Customer,Invoice,UploadBatch,User
from apps.common import current_user,audit
router=APIRouter(prefix='/uploads',tags=['Data Upload'])
def read_rows(name,raw):
 if name.lower().endswith(('.xlsx','.xlsm')):
  ws=load_workbook(BytesIO(raw),data_only=True,read_only=True).active; vals=list(ws.values); headers=[str(x or '').strip().lower() for x in vals[0]]; return [dict(zip(headers,r)) for r in vals[1:]]
 return [{str(k).strip().lower():v for k,v in x.items()} for x in csv.DictReader(raw.decode('utf-8-sig').splitlines())]
@router.post('/{kind}')
async def upload(kind:str,file:UploadFile=File(...),db:Session=Depends(get_db),user:User=Depends(current_user)):
 if kind not in ('customers','invoices'): raise HTTPException(400,'Upload kind must be customers or invoices')
 if user.role not in ('ADMIN','OPS'): raise HTTPException(403,'Ops or Admin required')
 name=file.filename or 'upload.csv'
 if not name.lower().endswith(('.csv','.xlsx','.xlsm')): raise HTTPException(400,'Only CSV and XLSX files are supported')
 raw=await file.read(20*1024*1024+1)
 if len(raw)>20*1024*1024: raise HTTPException(413,'Upload exceeds the 20 MB limit')
 try: rows=read_rows(name,raw)
 except Exception as e: raise HTTPException(400,f'File could not be read: {e}')
 batch=UploadBatch(kind=kind,filename=name,uploaded_by=user.id,total_rows=len(rows)); db.add(batch); db.flush(); success=0; errors=[]
 for n,r in enumerate(rows,2):
  try:
   if kind=='customers':
    code=str(r.get('code') or r.get('customer code') or '').strip(); cname=str(r.get('name') or r.get('customer name') or '').strip()
    if not code or not cname: raise ValueError('code and name are required')
    obj=db.query(Customer).filter_by(code=code).first()
    if obj: obj.name=cname; obj.email=r.get('email'); obj.phone=r.get('phone')
    else: db.add(Customer(code=code,name=cname,email=r.get('email'),phone=r.get('phone')))
   else:
    code=str(r.get('customer code') or r.get('customer_code') or '').strip(); number=str(r.get('invoice number') or r.get('invoice_number') or '').strip(); c=db.query(Customer).filter_by(code=code).first()
    if not c or not number: raise ValueError('valid customer code and invoice number are required')
    amount=Decimal(str(r.get('invoice amount') or r.get('amount') or 0).replace(',',''))
    outstanding=Decimal(str(r.get('outstanding') or amount).replace(',',''))
    if amount<0 or outstanding<0: raise ValueError('amounts cannot be negative')
    dt=lambda v: datetime.fromisoformat(str(v)[:10]).date() if v else None
    obj=db.query(Invoice).filter_by(customer_id=c.id,invoice_number=number).first()
    if obj:
     # An outstanding snapshot is not a cash receipt. Preserve the allocation ledger and
     # rebase opening outstanding so the displayed balance equals the imported snapshot.
     allocated=sum((Decimal(str(a.amount)) for a in obj.allocations if a.is_active),Decimal('0.00'))
     obj.original_amount=amount; obj.opening_outstanding=outstanding+allocated-Decimal(str(obj.adjustment_amount or 0))
     obj.invoice_date=dt(r.get('invoice date') or r.get('invoice_date')); obj.due_date=dt(r.get('due date') or r.get('due_date'))
    else: db.add(Invoice(customer_id=c.id,invoice_number=number,invoice_date=dt(r.get('invoice date') or r.get('invoice_date')),due_date=dt(r.get('due date') or r.get('due_date')),original_amount=amount,opening_outstanding=outstanding))
   success+=1
  except Exception as e: errors.append({'row':n,'error':str(e)})
 batch.success_rows=success; batch.failed_rows=len(errors); batch.status='COMPLETED' if not errors else 'COMPLETED_WITH_ERRORS'; audit(db,user,'IMPORT','UPLOAD_BATCH',batch.id,f'{success} successful; {len(errors)} failed'); db.commit(); return {'batch_id':batch.id,'total_rows':len(rows),'success_rows':success,'failed_rows':len(errors),'errors':errors[:200]}
@router.get('/history')
def history(db:Session=Depends(get_db),user:User=Depends(current_user)):
 return [{'id':b.id,'kind':b.kind,'filename':b.filename,'total_rows':b.total_rows,'success_rows':b.success_rows,'failed_rows':b.failed_rows,'status':b.status,'created_at':str(b.created_at)} for b in db.query(UploadBatch).order_by(UploadBatch.id.desc()).limit(200)]
