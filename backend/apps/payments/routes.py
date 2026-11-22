from fastapi import APIRouter,Depends,HTTPException,Header
from pydantic import BaseModel, Field
from datetime import date
from decimal import Decimal
from sqlalchemy.orm import Session
from sqlalchemy import select
from infrastructure.database.session import get_db
from models import Payment,PaymentAllocation,Invoice,Customer,User,PaymentReversal,Refund
from apps.common import current_user,as_payment,audit
router=APIRouter(prefix='/payments',tags=['Payments'])
MONEY=Decimal("0.01")
def money(v): return Decimal(str(v)).quantize(MONEY)
def accounts(user):
 if user.role not in ('ADMIN','ACCOUNTS'): raise HTTPException(403,'Accounts or Admin required')
class PaymentIn(BaseModel):
 customer_id:int|None=None
 amount:Decimal=Field(gt=0)
 payment_date:date
 reference:str|None=None
 description:str|None=None
 source:str='MANUAL'
class AllocationLine(BaseModel): invoice_id:int; amount:Decimal=Field(gt=0)
class AllocationBatch(BaseModel): allocations:list[AllocationLine]
class RefundIn(BaseModel): amount:Decimal=Field(gt=0); refund_date:date; reference:str|None=None; reason:str=Field(min_length=3)
class ReversalIn(BaseModel): reason:str=Field(min_length=3)
@router.get('')
def list_payments(db:Session=Depends(get_db),user:User=Depends(current_user)):
 q=db.query(Payment)
 if user.role=='SALES': q=q.join(Customer).filter(Customer.sales_user_id==user.id)
 return [as_payment(p) for p in q.order_by(Payment.payment_date.desc()).limit(1000)]
@router.get('/{pid}')
def payment_detail(pid:int,db:Session=Depends(get_db),user:User=Depends(current_user)):
 p=db.get(Payment,pid)
 if not p: raise HTTPException(404,'Payment not found')
 if user.role=='SALES' and (not p.customer or p.customer.sales_user_id!=user.id): raise HTTPException(403,'Not assigned')
 return {**as_payment(p),'allocations':[{'id':a.id,'invoice_id':a.invoice_id,'invoice_number':a.invoice.invoice_number,'amount':str(a.amount),'is_active':a.is_active} for a in p.allocations]}
@router.post('')
def create_payment(data:PaymentIn,idempotency_key:str|None=Header(default=None,alias='Idempotency-Key'),db:Session=Depends(get_db),user:User=Depends(current_user)):
 accounts(user)
 if data.customer_id and not db.get(Customer,data.customer_id): raise HTTPException(404,'Customer not found')
 if idempotency_key:
  if len(idempotency_key)>160: raise HTTPException(400,'Idempotency-Key must be at most 160 characters')
  prior=db.query(Payment).filter_by(idempotency_key=idempotency_key).first()
  if prior: return as_payment(prior)
 p=Payment(**data.model_dump(),idempotency_key=idempotency_key,status='UNALLOCATED'); db.add(p)
 try:
  db.flush(); audit(db,user,'RECEIVE','PAYMENT',p.id); db.commit(); db.refresh(p)
 except Exception:
  db.rollback(); raise HTTPException(409,'Duplicate or invalid payment')
 return as_payment(p)
@router.post('/{pid}/allocate')
def allocate(pid:int,data:AllocationLine,db:Session=Depends(get_db),user:User=Depends(current_user)):
 return allocate_many(pid,AllocationBatch(allocations=[data]),db,user)
@router.post('/{pid}/allocate-many')
def allocate_many(pid:int,data:AllocationBatch,db:Session=Depends(get_db),user:User=Depends(current_user)):
 accounts(user)
 if not data.allocations: raise HTTPException(400,'At least one allocation is required')
 try:
  p=db.query(Payment).filter(Payment.id==pid).with_for_update().first()
  if not p: raise HTTPException(404,'Payment not found')
  remaining=money(p.unallocated_amount)
  total=sum((money(x.amount) for x in data.allocations),Decimal('0.00'))
  if total<=0 or total>remaining: raise HTTPException(400,'Allocation exceeds unallocated receipt balance')
  grouped={}
  for line in data.allocations: grouped[line.invoice_id]=grouped.get(line.invoice_id,Decimal('0.00'))+money(line.amount)
  for invoice_id,requested in grouped.items():
   inv=db.query(Invoice).filter(Invoice.id==invoice_id).with_for_update().first()
   if not inv: raise HTTPException(404,f'Invoice {invoice_id} not found')
   if p.customer_id and p.customer_id!=inv.customer_id: raise HTTPException(400,'Cross-customer allocation is not allowed')
   if not p.customer_id: p.customer_id=inv.customer_id
   outstanding=money(inv.opening_outstanding)+money(inv.adjustment_amount)-sum((money(a.amount) for a in inv.allocations if a.is_active),Decimal('0.00'))
   if requested>outstanding: raise HTTPException(400,f'Allocation exceeds outstanding for invoice {inv.invoice_number}')
  for invoice_id,requested in grouped.items(): db.add(PaymentAllocation(payment_id=p.id,invoice_id=invoice_id,amount=requested,is_active=True))
  db.flush()
  allocated=sum((money(a.amount) for a in p.allocations if a.is_active),Decimal('0.00'))
  refunded=sum((money(r.amount) for r in db.query(Refund).filter_by(payment_id=p.id,status='APPROVED').all()),Decimal('0.00'))
  p.status='ALLOCATED' if allocated+refunded>=money(p.amount) else ('PARTIALLY_REFUNDED' if refunded>0 else 'PARTIALLY_ALLOCATED')
  audit(db,user,'ALLOCATE','PAYMENT',p.id,f'{len(data.allocations)} invoice allocation(s); total={total}')
  db.commit(); db.refresh(p)
  return {'payment':as_payment(p),'allocations_created':len(data.allocations)}
 except HTTPException: db.rollback(); raise
 except Exception: db.rollback(); raise
@router.post('/{pid}/allocations/{aid}/reverse')
def reverse_allocation(pid:int,aid:int,data:ReversalIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
 accounts(user)
 p=db.query(Payment).filter(Payment.id==pid).with_for_update().first()
 a=db.query(PaymentAllocation).filter_by(id=aid,payment_id=pid).with_for_update().first()
 if not p or not a or not a.is_active: raise HTTPException(404,'Active allocation not found')
 a.is_active=False; db.add(PaymentReversal(payment_id=pid,allocation_id=aid,amount=a.amount,reason=data.reason,created_by=user.id))
 total=sum((money(x.amount) for x in p.allocations if x.is_active),Decimal('0.00'))
 refunded=sum((money(r.amount) for r in db.query(Refund).filter_by(payment_id=p.id,status='APPROVED').all()),Decimal('0.00'))
 p.status='REFUNDED' if refunded+total>=money(p.amount) else ('PARTIALLY_REFUNDED' if refunded>0 else ('UNALLOCATED' if total==0 else ('ALLOCATED' if total>=money(p.amount) else 'PARTIALLY_ALLOCATED')))
 audit(db,user,'REVERSE_ALLOCATION','PAYMENT',pid,f'allocation={aid}; reason={data.reason}')
 db.commit(); db.refresh(p); return as_payment(p)
@router.post('/{pid}/refunds')
def refund(pid:int,data:RefundIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
 accounts(user)
 p=db.query(Payment).filter(Payment.id==pid).with_for_update().first()
 if not p: raise HTTPException(404,'Payment not found')
 available=money(p.unallocated_amount)
 if money(data.amount)>available: raise HTTPException(400,'Refund exceeds unallocated, unrefunded receipt amount')
 r=Refund(payment_id=pid,amount=money(data.amount),refund_date=data.refund_date,reference=data.reference,reason=data.reason,created_by=user.id)
 db.add(r); db.flush()
 refunded=sum((money(x.amount) for x in db.query(Refund).filter_by(payment_id=p.id,status='APPROVED').all()),Decimal('0.00'))
 allocated=sum((money(x.amount) for x in p.allocations if x.is_active),Decimal('0.00'))
 p.status='REFUNDED' if refunded+allocated>=money(p.amount) else 'PARTIALLY_REFUNDED'
 audit(db,user,'REFUND','PAYMENT',pid,f'amount={data.amount}; reason={data.reason}'); db.commit(); db.refresh(r)
 return {'id':r.id,'payment_id':pid,'amount':str(r.amount),'status':r.status}
@router.get('/{pid}/history')
def payment_history(pid:int,db:Session=Depends(get_db),user:User=Depends(current_user)):
 p=db.get(Payment,pid)
 if not p: raise HTTPException(404,'Payment not found')
 if user.role=='SALES' and (not p.customer or p.customer.sales_user_id!=user.id): raise HTTPException(403,'Not assigned')
 reversals=db.query(PaymentReversal).filter_by(payment_id=pid).all()
 refunds=db.query(Refund).filter_by(payment_id=pid).all()
 return {'allocations':[{'id':a.id,'invoice_id':a.invoice_id,'amount':str(a.amount),'active':a.is_active,'created_at':str(a.created_at)} for a in p.allocations],'reversals':[{'id':r.id,'allocation_id':r.allocation_id,'amount':str(r.amount),'reason':r.reason,'created_at':str(r.created_at)} for r in reversals],'refunds':[{'id':r.id,'amount':str(r.amount),'reason':r.reason,'status':r.status} for r in refunds]}
