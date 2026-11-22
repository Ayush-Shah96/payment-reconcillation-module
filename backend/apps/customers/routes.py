from fastapi import APIRouter,Depends,HTTPException
from pydantic import BaseModel,EmailStr
from decimal import Decimal
from sqlalchemy.orm import Session
from infrastructure.database.session import get_db
from models import Customer,User
from apps.common import current_user,as_customer,audit
router=APIRouter(prefix='/customers',tags=['Customers'])
class CustomerIn(BaseModel): code:str; name:str; email:EmailStr|None=None; cc_emails:str|None=None; phone:str|None=None; address:str|None=None; credit_limit:Decimal=Decimal("0.00"); sales_user_id:int|None=None
@router.get('')
def list_customers(q:str='',db:Session=Depends(get_db),user:User=Depends(current_user)):
 query=db.query(Customer).filter(Customer.is_active==True)
 if user.role=='SALES': query=query.filter(Customer.sales_user_id==user.id)
 if q: query=query.filter((Customer.name.ilike(f'%{q}%'))|(Customer.code.ilike(f'%{q}%')))
 return [as_customer(c) for c in query.order_by(Customer.name).limit(500)]
@router.post('')
def create_customer(data:CustomerIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role not in ('ADMIN','OPS'): raise HTTPException(403,'Ops or Admin required')
 if db.query(Customer).filter(Customer.code==data.code).first(): raise HTTPException(409,'Customer code already exists')
 if data.sales_user_id and not db.query(User).filter_by(id=data.sales_user_id,role='SALES',is_active=True).first(): raise HTTPException(400,'Assigned user must be an active Sales user')
 c=Customer(**data.model_dump()); db.add(c); db.commit(); db.refresh(c); audit(db,user,'CREATE','CUSTOMER',c.id); db.commit(); return as_customer(c)
@router.put('/{cid}')
def update_customer(cid:int,data:CustomerIn,db:Session=Depends(get_db),user:User=Depends(current_user)):
 c=db.get(Customer,cid)
 if not c: raise HTTPException(404,'Customer not found')
 if user.role not in ('ADMIN','OPS'): raise HTTPException(403,'Ops or Admin required to edit customer master')
 if data.sales_user_id and not db.query(User).filter_by(id=data.sales_user_id,role='SALES',is_active=True).first(): raise HTTPException(400,'Assigned user must be an active Sales user')
 for k,v in data.model_dump().items(): setattr(c,k,v)
 audit(db,user,'UPDATE','CUSTOMER',c.id); db.commit(); return as_customer(c)
