from fastapi import APIRouter,Depends
from sqlalchemy.orm import Session
from infrastructure.database.session import get_db
from models import Invoice,Customer,Payment,User
from apps.common import current_user,as_invoice,as_payment
router=APIRouter(prefix='/reports',tags=['Reports'])
@router.get('/outstanding')
def outstanding(db:Session=Depends(get_db),user:User=Depends(current_user)):
 q=db.query(Invoice).join(Customer)
 if user.role=='SALES': q=q.filter(Customer.sales_user_id==user.id)
 return [x for x in (as_invoice(i) for i in q.all()) if x['outstanding']>0]
@router.get('/aging')
def aging(db:Session=Depends(get_db),user:User=Depends(current_user)):
 from datetime import date
 buckets={'not_due':0,'0_30':0,'31_60':0,'61_90':0,'90_plus':0}
 q=db.query(Invoice).join(Customer)
 if user.role=='SALES': q=q.filter(Customer.sales_user_id==user.id)
 for i in q.all():
  if i.outstanding<=0: continue
  days=(date.today()-i.due_date).days if i.due_date else 0
  key='not_due' if days<0 else '0_30' if days<=30 else '31_60' if days<=60 else '61_90' if days<=90 else '90_plus'; buckets[key]+=i.outstanding
 return {k:round(v,2) for k,v in buckets.items()}

@router.get('/customer-wise')
def customer_wise(db:Session=Depends(get_db),user:User=Depends(current_user)):
 q=db.query(Customer)
 if user.role=='SALES': q=q.filter(Customer.sales_user_id==user.id)
 rows=[]
 for c in q.all():
  invoices=db.query(Invoice).filter_by(customer_id=c.id).all()
  rows.append({'customer_id':c.id,'customer_code':c.code,'customer':c.name,'invoice_count':len(invoices),'outstanding':float(sum((i.outstanding for i in invoices),start=__import__('decimal').Decimal('0.00'))),'overdue':float(sum((i.outstanding for i in invoices if i.due_date and i.due_date<__import__('datetime').date.today()),start=__import__('decimal').Decimal('0.00')))})
 return sorted(rows,key=lambda x:x['outstanding'],reverse=True)

@router.get('/payments')
def payment_register(db:Session=Depends(get_db),user:User=Depends(current_user)):
 q=db.query(Payment)
 if user.role=='SALES': q=q.join(Customer).filter(Customer.sales_user_id==user.id)
 return [as_payment(p) for p in q.order_by(Payment.payment_date.desc()).all()]

@router.get('/commitments')
def commitment_report(db:Session=Depends(get_db),user:User=Depends(current_user)):
 from models import Commitment
 q=db.query(Commitment)
 if user.role=='SALES': q=q.join(Customer).filter(Customer.sales_user_id==user.id)
 return [{'id':x.id,'customer':x.customer.name,'amount':str(x.amount),'promised_date':str(x.promised_date),'status':x.status,'note':x.note} for x in q.order_by(Commitment.promised_date).all()]

@router.get('/disputes')
def dispute_report(db:Session=Depends(get_db),user:User=Depends(current_user)):
 from models import Dispute
 q=db.query(Dispute).join(Invoice).join(Customer)
 if user.role=='SALES': q=q.filter(Customer.sales_user_id==user.id)
 return [{'id':d.id,'customer':d.invoice.customer.name,'invoice':d.invoice.invoice_number,'reason':d.reason,'status':d.status,'age_days':(__import__('datetime').date.today()-d.created_at.date()).days if d.created_at else 0} for d in q.all()]
