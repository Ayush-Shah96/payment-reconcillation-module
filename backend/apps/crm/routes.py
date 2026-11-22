from fastapi import APIRouter,Depends,HTTPException
from pydantic import BaseModel,Field,EmailStr
from sqlalchemy.orm import Session
from datetime import date
from decimal import Decimal
from infrastructure.database.session import get_db
from models import Customer,Invoice,Payment,Followup,Commitment,Dispute,DisputeComment,CustomerContact,Communication,User,CustomerAlias
from apps.common import current_user,as_customer,as_invoice,as_payment,audit
router=APIRouter(prefix='/crm',tags=['Customer 360 and Disputes'])
def scoped_customer(db,user,cid):
 c=db.get(Customer,cid)
 if not c: raise HTTPException(404,'Customer not found')
 if user.role=='SALES' and c.sales_user_id!=user.id: raise HTTPException(403,'Customer is outside your assignment')
 return c
class ContactIn(BaseModel):
 name:str; email:EmailStr|None=None; phone:str|None=None; designation:str|None=None; is_primary:bool=False
class DisputeIn(BaseModel): reason:str=Field(min_length=3)
class ResolveIn(BaseModel): resolution:str=Field(min_length=3)
class CommentIn(BaseModel): comment:str=Field(min_length=1)
@router.get('/customers/{cid}')
def customer_360(cid:int,db:Session=Depends(get_db),user:User=Depends(current_user)):
 c=scoped_customer(db,user,cid)
 invoices=db.query(Invoice).filter_by(customer_id=cid).order_by(Invoice.due_date).all()
 payments=db.query(Payment).filter_by(customer_id=cid).order_by(Payment.payment_date.desc()).all()
 followups=db.query(Followup).filter_by(customer_id=cid).order_by(Followup.due_date.desc()).limit(100).all()
 commitments=db.query(Commitment).filter_by(customer_id=cid).order_by(Commitment.promised_date.desc()).all()
 disputes=db.query(Dispute).join(Invoice).filter(Invoice.customer_id==cid).all()
 return {'customer':as_customer(c),'summary':{'invoice_count':len(invoices),'outstanding':str(sum((Decimal(str(i.outstanding)) for i in invoices),Decimal('0'))),'overdue':str(sum((Decimal(str(i.outstanding)) for i in invoices if i.due_date and i.due_date<date.today()),Decimal('0'))),'receipt_total':str(sum((Decimal(str(p.amount)) for p in payments),Decimal('0')))},'invoices':[as_invoice(i) for i in invoices],'payments':[as_payment(p) for p in payments],'followups':[{'id':f.id,'due_date':str(f.due_date),'status':f.status,'notes':f.notes,'assigned_to':f.assigned_to} for f in followups],'commitments':[{'id':x.id,'amount':str(x.amount),'promised_date':str(x.promised_date),'status':x.status,'note':x.note} for x in commitments],'disputes':[{'id':d.id,'invoice_id':d.invoice_id,'reason':d.reason,'status':d.status,'resolution':d.resolution} for d in disputes],'contacts':[{'id':x.id,'name':x.name,'email':x.email,'phone':x.phone,'designation':x.designation,'is_primary':x.is_primary} for x in db.query(CustomerContact).filter_by(customer_id=cid).all()],'aliases':[{'id':x.id,'alias':x.alias,'alias_type':x.alias_type} for x in db.query(CustomerAlias).filter_by(customer_id=cid).order_by(CustomerAlias.alias).all()]}
@router.post('/customers/{cid}/contacts')
def add_contact(cid:int,data:ContactIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
 scoped_customer(db,user,cid)
 if user.role not in ('ADMIN','OPS'): raise HTTPException(403,'Ops or Admin required')
 if data.is_primary:
  for x in db.query(CustomerContact).filter_by(customer_id=cid).all(): x.is_primary=False
 c=CustomerContact(customer_id=cid,**data.model_dump()); db.add(c); db.flush(); audit(db,user,'CREATE','CUSTOMER_CONTACT',c.id); db.commit(); return {'id':c.id}
@router.get('/disputes')
def list_disputes(status:str='',db:Session=Depends(get_db),user:User=Depends(current_user)):
 q=db.query(Dispute).join(Invoice).join(Customer)
 if user.role=='SALES': q=q.filter(Customer.sales_user_id==user.id)
 if status: q=q.filter(Dispute.status==status.upper())
 return [{'id':d.id,'invoice_id':d.invoice_id,'invoice_number':d.invoice.invoice_number,'customer_id':d.invoice.customer_id,'customer':d.invoice.customer.name,'reason':d.reason,'status':d.status,'resolution':d.resolution,'created_at':str(d.created_at)} for d in q.order_by(Dispute.created_at.desc()).all()]
@router.post('/disputes/{did}/comments')
def dispute_comment(did:int,data:CommentIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
 d=db.get(Dispute,did)
 if not d: raise HTTPException(404,'Dispute not found')
 scoped_customer(db,user,d.invoice.customer_id)
 x=DisputeComment(dispute_id=did,user_id=user.id,comment=data.comment); db.add(x); audit(db,user,'COMMENT','DISPUTE',did); db.commit(); return {'id':x.id}
@router.post('/disputes/{did}/resolve')
def resolve_dispute(did:int,data:ResolveIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role not in ('ADMIN','OPS','ACCOUNTS'): raise HTTPException(403,'Not authorized')
 d=db.get(Dispute,did)
 if not d: raise HTTPException(404,'Dispute not found')
 d.status='RESOLVED'; d.resolution=data.resolution
 other=db.query(Dispute).filter(Dispute.invoice_id==d.invoice_id,Dispute.id!=did,Dispute.status=='OPEN').count()
 if not other: d.invoice.status='OPEN'
 audit(db,user,'RESOLVE','DISPUTE',did,data.resolution); db.commit(); return {'id':did,'status':d.status}
@router.get('/disputes/{did}/comments')
def dispute_comments(did:int,db:Session=Depends(get_db),user:User=Depends(current_user)):
 d=db.get(Dispute,did)
 if not d: raise HTTPException(404,'Dispute not found')
 scoped_customer(db,user,d.invoice.customer_id)
 return [{'id':x.id,'user_id':x.user_id,'comment':x.comment,'created_at':str(x.created_at)} for x in db.query(DisputeComment).filter_by(dispute_id=did).order_by(DisputeComment.created_at).all()]
