from fastapi import APIRouter,Depends,HTTPException
from pydantic import BaseModel
from datetime import date
from decimal import Decimal
from datetime import datetime, timezone
from sqlalchemy.orm import Session
from infrastructure.database.session import get_db
from models import Invoice,Customer,User,Dispute,InvoiceAdjustment
from apps.common import current_user,as_invoice,audit
router=APIRouter(prefix='/invoices',tags=['Invoices'])
class InvoiceIn(BaseModel): customer_id:int; invoice_number:str; invoice_date:date|None=None; due_date:date|None=None; original_amount:Decimal; opening_outstanding:Decimal|None=None; note:str|None=None
@router.get('')
def list_invoices(q:str='',status:str='',db:Session=Depends(get_db),user:User=Depends(current_user)):
 query=db.query(Invoice).join(Customer)
 if user.role=='SALES': query=query.filter(Customer.sales_user_id==user.id)
 if q: query=query.filter((Invoice.invoice_number.ilike(f'%{q}%'))|(Customer.name.ilike(f'%{q}%')))
 rows=query.order_by(Invoice.due_date).limit(1000).all(); out=[as_invoice(i) for i in rows]
 return [x for x in out if not status or x['status']==status]
@router.post('')
def create_invoice(data:InvoiceIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role not in ('ADMIN','OPS'): raise HTTPException(403,'Ops or Admin required')
 c=db.get(Customer,data.customer_id)
 if not c: raise HTTPException(404,'Customer not found')
 if db.query(Invoice).filter_by(customer_id=c.id,invoice_number=data.invoice_number).first(): raise HTTPException(409,'Invoice already exists for customer')
 opening=data.opening_outstanding if data.opening_outstanding is not None else data.original_amount
 if opening<0 or data.original_amount<0: raise HTTPException(400,'Amounts cannot be negative')
 i=Invoice(**data.model_dump(exclude={'opening_outstanding'}),opening_outstanding=opening); db.add(i); db.commit(); db.refresh(i); audit(db,user,'CREATE','INVOICE',i.id); db.commit(); return as_invoice(i)
@router.post('/{iid}/disputes')
def dispute(iid:int,data:dict,db:Session=Depends(get_db),user:User=Depends(current_user)):
 i=db.get(Invoice,iid)
 if not i: raise HTTPException(404,'Invoice not found')
 if user.role=='SALES' and i.customer.sales_user_id!=user.id: raise HTTPException(403,'Invoice is outside your assignment')
 reason=str(data.get('reason','')).strip()
 if len(reason)<3: raise HTTPException(400,'A dispute reason is required')
 if db.query(Dispute).filter_by(invoice_id=iid,status='OPEN').first(): raise HTTPException(409,'An open dispute already exists for this invoice')
 d=Dispute(invoice_id=iid,reason=reason); i.status='DISPUTED'; db.add(d); db.flush(); audit(db,user,'OPEN_DISPUTE','INVOICE',iid); db.commit(); return {'id':d.id,'status':d.status}


class AdjustmentIn(BaseModel):
 adjustment_type:str
 amount:Decimal
 reason:str

@router.get('/{iid}/adjustments')
def list_adjustments(iid:int,db:Session=Depends(get_db),user:User=Depends(current_user)):
 i=db.get(Invoice,iid)
 if not i: raise HTTPException(404,'Invoice not found')
 if user.role=='SALES' and i.customer.sales_user_id!=user.id: raise HTTPException(403,'Invoice is outside your assignment')
 return [{'id':x.id,'type':x.adjustment_type,'amount':str(x.amount),'reason':x.reason,'status':x.status,'created_at':str(x.created_at),'approved_at':str(x.approved_at) if x.approved_at else None} for x in db.query(InvoiceAdjustment).filter_by(invoice_id=iid).order_by(InvoiceAdjustment.id.desc()).all()]

@router.post('/{iid}/adjustments')
def create_adjustment(iid:int,data:AdjustmentIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role not in ('ADMIN','OPS','ACCOUNTS'): raise HTTPException(403,'Not authorized')
 i=db.get(Invoice,iid)
 if not i: raise HTTPException(404,'Invoice not found')
 kind=data.adjustment_type.upper()
 if kind not in ('CREDIT','DEBIT') or data.amount<=0 or len(data.reason.strip())<3: raise HTTPException(400,'Valid CREDIT/DEBIT type, positive amount and reason required')
 x=InvoiceAdjustment(invoice_id=iid,adjustment_type=kind,amount=data.amount,reason=data.reason,created_by=user.id,status='PENDING')
 db.add(x); db.flush(); audit(db,user,'CREATE_ADJUSTMENT','INVOICE',iid,f'{kind} {data.amount}; adjustment={x.id}'); db.commit(); return {'id':x.id,'status':x.status}

@router.post('/adjustments/{aid}/approve')
def approve_adjustment(aid:int,db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role not in ('ADMIN','ACCOUNTS'): raise HTTPException(403,'Accounts or Admin approval required')
 x=db.query(InvoiceAdjustment).filter(InvoiceAdjustment.id==aid).with_for_update().first()
 if not x or x.status!='PENDING': raise HTTPException(404,'Pending adjustment not found')
 i=db.query(Invoice).filter(Invoice.id==x.invoice_id).with_for_update().first()
 delta=x.amount if x.adjustment_type=='DEBIT' else -x.amount
 if x.adjustment_type=='CREDIT' and x.amount>i.outstanding: raise HTTPException(400,'Credit note exceeds current outstanding balance')
 i.adjustment_amount=Decimal(str(i.adjustment_amount or 0))+delta
 x.status='APPROVED'; x.approved_by=user.id; x.approved_at=datetime.now(timezone.utc).replace(tzinfo=None)
 audit(db,user,'APPROVE_ADJUSTMENT','INVOICE',i.id,f'adjustment={x.id}; amount={delta}'); db.commit(); return {'id':x.id,'status':x.status,'outstanding':str(i.outstanding)}
