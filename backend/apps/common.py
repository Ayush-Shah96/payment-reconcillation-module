from fastapi import Depends, HTTPException
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from sqlalchemy.orm import Session
from infrastructure.database.session import get_db
from config.security import decode_token
from models import User, AuditLog
from datetime import date
bearer=HTTPBearer(auto_error=False)
def current_user(credentials:HTTPAuthorizationCredentials=Depends(bearer),db:Session=Depends(get_db)):
 if not credentials: raise HTTPException(401,'Sign in required')
 payload=decode_token(credentials.credentials); user=db.get(User,int(payload['sub']))
 if not user or not user.is_active: raise HTTPException(401,'Account is inactive')
 return user
def audit(db,user,action,kind,entity_id,details=''):
 db.add(AuditLog(user_id=user.id,action=action,entity_type=kind,entity_id=str(entity_id),details=details))
def as_customer(c): return {'id':c.id,'code':c.code,'name':c.name,'email':c.email,'cc_emails':c.cc_emails,'phone':c.phone,'address':c.address,'credit_limit':float(c.credit_limit or 0),'sales_user_id':c.sales_user_id,'is_active':c.is_active}
def as_invoice(i):
    if i.status in ('DISPUTED','CANCELLED'):
        status=i.status
    elif i.outstanding<=0:
        status='PAID'
    elif i.outstanding < (i.opening_outstanding or 0)+(i.adjustment_amount or 0):
        status='PARTIAL'
    elif i.due_date and i.due_date < date.today():
        status='OVERDUE'
    else:
        status='NOT_DUE'
    return {'id':i.id,'customer_id':i.customer_id,'customer_name':i.customer.name if i.customer else '', 'invoice_number':i.invoice_number,'invoice_date':str(i.invoice_date) if i.invoice_date else None,'due_date':str(i.due_date) if i.due_date else None,'original_amount':float(i.original_amount),'outstanding':float(i.outstanding),'status':status}
def as_payment(p): return {'id':p.id,'customer_id':p.customer_id,'customer_name':p.customer.name if p.customer else None,'amount':float(p.amount),'allocated_amount':float(p.allocated_amount),'unallocated_amount':float(p.unallocated_amount),'payment_date':str(p.payment_date),'reference':p.reference,'description':p.description,'source':p.source,'status':p.status}
