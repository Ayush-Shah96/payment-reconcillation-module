from fastapi import APIRouter,Depends,HTTPException
from pydantic import BaseModel,EmailStr,Field
from sqlalchemy.orm import Session
from email.message import EmailMessage
import smtplib,ssl
from config.settings import settings
from infrastructure.database.session import get_db
from models import Customer,Invoice,Communication,User
from apps.common import current_user,audit
router=APIRouter(prefix='/communications',tags=['Communications'])
class EmailIn(BaseModel):
 customer_id:int; invoice_id:int|None=None; recipient:EmailStr|None=None; subject:str=Field(min_length=2,max_length=255); body:str=Field(min_length=2)
@router.get('')
def history(customer_id:int|None=None,db:Session=Depends(get_db),user:User=Depends(current_user)):
 q=db.query(Communication)
 if customer_id:
  c=db.get(Customer,customer_id)
  if not c: raise HTTPException(404,'Customer not found')
  if user.role=='SALES' and c.sales_user_id!=user.id: raise HTTPException(403,'Not assigned')
  q=q.filter_by(customer_id=customer_id)
 return [{'id':x.id,'customer_id':x.customer_id,'recipient':x.recipient,'subject':x.subject,'channel':x.channel,'status':x.status,'error':x.error,'created_at':str(x.created_at)} for x in q.order_by(Communication.created_at.desc()).limit(1000).all()]
@router.post('/email')
def send_email(data:EmailIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
 c=db.get(Customer,data.customer_id)
 if not c: raise HTTPException(404,'Customer not found')
 if user.role=='SALES' and c.sales_user_id!=user.id: raise HTTPException(403,'Not assigned')
 recipient=str(data.recipient or c.email or '')
 if not recipient: raise HTTPException(400,'Customer has no email recipient')
 if data.invoice_id:
  i=db.get(Invoice,data.invoice_id)
  if not i or i.customer_id!=c.id: raise HTTPException(400,'Invoice does not belong to customer')
 row=Communication(customer_id=c.id,invoice_id=data.invoice_id,recipient=recipient,subject=data.subject,body=data.body,created_by=user.id,status='QUEUED')
 db.add(row); db.flush()
 try:
  if not settings.smtp_host or not settings.smtp_from:
   row.status='CONFIGURATION_REQUIRED'; row.error='Configure SMTP_HOST and SMTP_FROM to enable delivery'
  else:
   msg=EmailMessage(); msg['From']=settings.smtp_from; msg['To']=recipient; msg['Subject']=data.subject
   if c.cc_emails: msg['Cc']=c.cc_emails
   msg.set_content(data.body)
   if settings.smtp_username and settings.smtp_password: 
    with smtplib.SMTP(settings.smtp_host,settings.smtp_port,timeout=20) as server:
     server.starttls(context=ssl.create_default_context()); server.login(settings.smtp_username,settings.smtp_password); server.send_message(msg)
   else:
    with smtplib.SMTP(settings.smtp_host,settings.smtp_port,timeout=20) as server: server.send_message(msg)
   row.status='SENT'
 except Exception as e:
  row.status='FAILED'; row.error=str(e)[:1000]
 audit(db,user,'SEND_EMAIL','CUSTOMER',c.id,f'communication={row.id}; status={row.status}')
 db.commit(); db.refresh(row)
 return {'id':row.id,'status':row.status,'error':row.error}
