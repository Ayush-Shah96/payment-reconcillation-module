from datetime import date, datetime
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from infrastructure.database.session import get_db
from models import InternalRequest, Notification, SalesActivity, Customer, Invoice, User
from apps.common import current_user, audit

router=APIRouter(tags=['Workflow'])

class RequestIn(BaseModel):
    title:str=Field(min_length=3,max_length=200)
    description:str=Field(min_length=3)
    request_type:str='GENERAL'
    priority:str='NORMAL'
    customer_id:int|None=None
    invoice_id:int|None=None
    assigned_to:int|None=None
    due_date:date|None=None

class ActivityIn(BaseModel):
    customer_id:int
    activity_type:str='NOTE'
    subject:str=Field(min_length=2,max_length=200)
    notes:str|None=None
    next_action_at:datetime|None=None

@router.get('/internal-requests')
def list_requests(db:Session=Depends(get_db),user:User=Depends(current_user)):
    q=db.query(InternalRequest)
    if user.role not in ('ADMIN','OPS'):
        q=q.filter((InternalRequest.created_by==user.id)|(InternalRequest.assigned_to==user.id))
    return [{'id':r.id,'title':r.title,'description':r.description,'request_type':r.request_type,'priority':r.priority,'status':r.status,'customer_id':r.customer_id,'invoice_id':r.invoice_id,'created_by':r.created_by,'assigned_to':r.assigned_to,'due_date':str(r.due_date) if r.due_date else None,'resolution':r.resolution,'created_at':r.created_at.isoformat() if r.created_at else None} for r in q.order_by(InternalRequest.created_at.desc()).limit(500)]

@router.post('/internal-requests')
def create_request(data:RequestIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
    if data.customer_id and not db.get(Customer,data.customer_id): raise HTTPException(404,'Customer not found')
    if data.invoice_id and not db.get(Invoice,data.invoice_id): raise HTTPException(404,'Invoice not found')
    if data.assigned_to and not db.query(User).filter(User.id==data.assigned_to,User.is_active.is_(True)).first(): raise HTTPException(400,'Assignee is not an active user')
    row=InternalRequest(**data.model_dump(),created_by=user.id); db.add(row); db.flush()
    if row.assigned_to: db.add(Notification(user_id=row.assigned_to,title='New internal request',message=row.title,category='REQUEST'))
    audit(db,user,'CREATE','INTERNAL_REQUEST',row.id); db.commit(); db.refresh(row)
    return {'id':row.id,'status':row.status,'title':row.title}

@router.patch('/internal-requests/{request_id}')
def update_request(request_id:int,data:dict,db:Session=Depends(get_db),user:User=Depends(current_user)):
    row=db.get(InternalRequest,request_id)
    if not row: raise HTTPException(404,'Request not found')
    if user.role not in ('ADMIN','OPS') and row.assigned_to!=user.id and row.created_by!=user.id: raise HTTPException(403,'You cannot update this request')
    if 'status' in data:
        status=str(data['status']).upper()
        if status not in ('OPEN','IN_PROGRESS','WAITING','RESOLVED','CLOSED'): raise HTTPException(422,'Invalid request status')
        row.status=status
    if 'resolution' in data: row.resolution=str(data['resolution'] or '')[:10000]
    if 'assigned_to' in data and user.role in ('ADMIN','OPS'):
        assignee=int(data['assigned_to']) if data['assigned_to'] else None
        if assignee and not db.query(User).filter(User.id==assignee,User.is_active.is_(True)).first(): raise HTTPException(400,'Assignee is not an active user')
        row.assigned_to=assignee
    audit(db,user,'UPDATE','INTERNAL_REQUEST',row.id); db.commit()
    return {'id':row.id,'status':row.status,'assigned_to':row.assigned_to,'resolution':row.resolution}

@router.get('/notifications')
def notifications(db:Session=Depends(get_db),user:User=Depends(current_user)):
    rows=db.query(Notification).filter(Notification.user_id==user.id).order_by(Notification.created_at.desc()).limit(100).all()
    return [{'id':n.id,'title':n.title,'message':n.message,'category':n.category,'read':n.read_at is not None,'created_at':n.created_at.isoformat() if n.created_at else None} for n in rows]

@router.post('/notifications/{notification_id}/read')
def mark_read(notification_id:int,db:Session=Depends(get_db),user:User=Depends(current_user)):
    row=db.query(Notification).filter(Notification.id==notification_id,Notification.user_id==user.id).first()
    if not row: raise HTTPException(404,'Notification not found')
    if not row.read_at: row.read_at=datetime.utcnow(); db.commit()
    return {'id':row.id,'read':True}

@router.get('/customers/{customer_id}/activities')
def customer_activities(customer_id:int,db:Session=Depends(get_db),user:User=Depends(current_user)):
    customer=db.get(Customer,customer_id)
    if not customer: raise HTTPException(404,'Customer not found')
    if user.role=='SALES' and customer.sales_user_id!=user.id: raise HTTPException(403,'Customer is outside your assignment')
    rows=db.query(SalesActivity).filter(SalesActivity.customer_id==customer_id).order_by(SalesActivity.activity_at.desc()).limit(250).all()
    return [{'id':a.id,'activity_type':a.activity_type,'subject':a.subject,'notes':a.notes,'user_id':a.user_id,'user_name':a.user.username if a.user else None,'activity_at':a.activity_at.isoformat() if a.activity_at else None,'next_action_at':a.next_action_at.isoformat() if a.next_action_at else None} for a in rows]

@router.post('/customers/{customer_id}/activities')
def create_activity(customer_id:int,data:ActivityIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
    customer=db.get(Customer,customer_id)
    if not customer: raise HTTPException(404,'Customer not found')
    if user.role=='SALES' and customer.sales_user_id!=user.id: raise HTTPException(403,'Customer is outside your assignment')
    row=SalesActivity(customer_id=customer_id,user_id=user.id,activity_type=data.activity_type.upper(),subject=data.subject,notes=data.notes,next_action_at=data.next_action_at)
    db.add(row); audit(db,user,'CREATE','SALES_ACTIVITY',customer_id,data.activity_type); db.commit(); db.refresh(row)
    return {'id':row.id,'customer_id':row.customer_id,'activity_type':row.activity_type,'subject':row.subject,'activity_at':row.activity_at.isoformat() if row.activity_at else None}
