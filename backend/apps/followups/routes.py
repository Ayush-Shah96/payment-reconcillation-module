from fastapi import APIRouter,Depends,HTTPException
from pydantic import BaseModel
from datetime import date
from decimal import Decimal
from sqlalchemy.orm import Session
from infrastructure.database.session import get_db
from models import Followup,Commitment,Customer,User,Invoice
from apps.common import current_user,audit
router=APIRouter(prefix='/followups',tags=['Follow-ups'])
class FollowupIn(BaseModel): customer_id:int; invoice_id:int|None=None; assigned_to:int|None=None; due_date:date; activity_type:str='CALL'; priority:str='NORMAL'; notes:str|None=None
class CommitmentIn(BaseModel): customer_id:int; invoice_id:int|None=None; amount:Decimal; promised_date:date; note:str|None=None
@router.get('')
def list_followups(db:Session=Depends(get_db),user:User=Depends(current_user)):
 q=db.query(Followup)
 if user.role=='SALES': q=q.filter(Followup.assigned_to==user.id)
 return [{'id':x.id,'customer_id':x.customer_id,'customer':x.customer.name,'invoice_id':x.invoice_id,'assigned_to':x.assigned_to,'due_date':str(x.due_date),'activity_type':x.activity_type,'priority':x.priority,'notes':x.notes,'status':x.status} for x in q.order_by(Followup.due_date).limit(500)]
@router.post('')
def create_followup(data:FollowupIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
 c=db.get(Customer,data.customer_id)
 if not c: raise HTTPException(404,'Customer not found')
 if user.role=='SALES' and c.sales_user_id!=user.id: raise HTTPException(403,'Customer is outside your assignment')
 assigned=data.assigned_to or user.id
 if user.role=='SALES' and assigned!=user.id: raise HTTPException(403,'Cannot assign follow-up to another user')
 if assigned and not db.get(User,assigned): raise HTTPException(404,'Assignee not found')
 if data.invoice_id:
  inv=db.get(Invoice,data.invoice_id)
  if not inv or inv.customer_id!=c.id: raise HTTPException(400,'Invoice does not belong to customer')
 f=Followup(**data.model_dump(exclude={'assigned_to'}),assigned_to=assigned); db.add(f); db.commit(); db.refresh(f); audit(db,user,'CREATE','FOLLOWUP',f.id); db.commit(); return {'id':f.id,'status':f.status}
@router.post('/{fid}/complete')
def complete(fid:int,db:Session=Depends(get_db),user:User=Depends(current_user)):
 f=db.get(Followup,fid)
 if not f: raise HTTPException(404,'Follow-up not found')
 if user.role=='SALES' and f.assigned_to!=user.id: raise HTTPException(403,'Not assigned')
 f.status='COMPLETED'; audit(db,user,'COMPLETE','FOLLOWUP',fid); db.commit(); return {'id':fid,'status':f.status}
@router.get('/commitments')
def commitments(db:Session=Depends(get_db),user:User=Depends(current_user)):
 q=db.query(Commitment)
 if user.role=='SALES': q=q.join(Customer).filter(Customer.sales_user_id==user.id)
 return [{'id':x.id,'customer_id':x.customer_id,'customer':x.customer.name,'invoice_id':x.invoice_id,'amount':float(x.amount),'promised_date':str(x.promised_date),'status':x.status,'note':x.note} for x in q.order_by(Commitment.promised_date).all()]
@router.post('/commitments')
def add_commitment(data:CommitmentIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
 if data.amount<=0: raise HTTPException(400,'Amount must be positive')
 customer=db.get(Customer,data.customer_id)
 if not customer: raise HTTPException(404,'Customer not found')
 if user.role=='SALES' and customer.sales_user_id!=user.id: raise HTTPException(403,'Customer is outside your assignment')
 if data.invoice_id:
  inv=db.get(Invoice,data.invoice_id)
  if not inv or inv.customer_id!=data.customer_id: raise HTTPException(400,'Invoice does not belong to customer')
 c=Commitment(**data.model_dump()); db.add(c); db.commit(); db.refresh(c); audit(db,user,'CREATE','COMMITMENT',c.id); db.commit(); return {'id':c.id,'status':c.status}

@router.put('/commitments/{cid}/status')
def update_commitment(cid:int,data:dict,db:Session=Depends(get_db),user:User=Depends(current_user)):
 c=db.get(Commitment,cid)
 if not c: raise HTTPException(404,'Commitment not found')
 customer=db.get(Customer,c.customer_id)
 if user.role=='SALES' and customer.sales_user_id!=user.id: raise HTTPException(403,'Not assigned')
 status=str(data.get('status','')).upper()
 if status not in ('PENDING','FULFILLED','PARTIAL','BROKEN','CANCELLED'): raise HTTPException(400,'Invalid commitment status')
 c.status=status; audit(db,user,'UPDATE_COMMITMENT','COMMITMENT',cid,f'status={status}'); db.commit(); return {'id':cid,'status':status}

@router.put('/{fid}/reschedule')
def reschedule_followup(fid:int,data:dict,db:Session=Depends(get_db),user:User=Depends(current_user)):
 f=db.get(Followup,fid)
 if not f: raise HTTPException(404,'Follow-up not found')
 if user.role=='SALES' and f.assigned_to!=user.id: raise HTTPException(403,'Not assigned')
 try: new_date=date.fromisoformat(str(data.get('due_date')))
 except Exception: raise HTTPException(400,'Valid due_date (YYYY-MM-DD) is required')
 f.due_date=new_date; f.status='OPEN'; audit(db,user,'RESCHEDULE','FOLLOWUP',fid,f'due_date={new_date}'); db.commit(); return {'id':fid,'due_date':str(new_date),'status':f.status}
