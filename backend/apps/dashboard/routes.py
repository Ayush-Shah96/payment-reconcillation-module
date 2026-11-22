from fastapi import APIRouter,Depends
from sqlalchemy.orm import Session
from sqlalchemy import func
from infrastructure.database.session import get_db
from models import Customer,Invoice,Payment,Followup,User
from apps.common import current_user
router=APIRouter(prefix='/dashboard',tags=['Dashboard'])
@router.get('')
def dashboard(db:Session=Depends(get_db),user:User=Depends(current_user)):
 iq=db.query(Invoice).join(Customer); pq=db.query(Payment)
 if user.role=='SALES': iq=iq.filter(Customer.sales_user_id==user.id); pq=pq.join(Customer).filter(Customer.sales_user_id==user.id)
 invoices=iq.all(); payments=pq.all(); outstanding=sum(i.outstanding for i in invoices); overdue=sum(i.outstanding for i in invoices if i.due_date and i.due_date.isoformat() < __import__('datetime').date.today().isoformat())
 return {'customers':db.query(Customer).count() if user.role!='SALES' else db.query(Customer).filter_by(sales_user_id=user.id).count(),'invoices':len(invoices),'total_outstanding':round(outstanding,2),'overdue_outstanding':round(overdue,2),'received_total':round(sum(float(p.amount) for p in payments),2),'unallocated_receipts':round(sum(p.unallocated_amount for p in payments),2),'open_followups':db.query(Followup).filter_by(status='OPEN').count()}
