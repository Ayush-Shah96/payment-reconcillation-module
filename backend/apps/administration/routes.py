from fastapi import APIRouter,Depends,HTTPException
from sqlalchemy.orm import Session
from infrastructure.database.session import get_db
from models import User,AuditLog
from apps.common import current_user
router=APIRouter(prefix='/admin',tags=['Administration'])
@router.get('/users')
def users(db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role!='ADMIN': raise HTTPException(403,'Admin only')
 return [{'id':u.id,'username':u.username,'role':u.role,'is_active':u.is_active} for u in db.query(User).order_by(User.username).all()]
@router.get('/audit')
def audit_logs(db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role!='ADMIN': raise HTTPException(403,'Admin only')
 return [{'id':a.id,'user_id':a.user_id,'action':a.action,'entity_type':a.entity_type,'entity_id':a.entity_id,'details':a.details,'created_at':str(a.created_at)} for a in db.query(AuditLog).order_by(AuditLog.id.desc()).limit(500)]


@router.put('/users/{uid}/active')
def set_user_active(uid:int,data:dict,db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role!='ADMIN': raise HTTPException(403,'Admin only')
 target=db.get(User,uid)
 if not target: raise HTTPException(404,'User not found')
 active=data.get('is_active')
 if not isinstance(active,bool): raise HTTPException(400,'is_active must be boolean')
 if target.id==user.id and not active: raise HTTPException(400,'You cannot deactivate your own account')
 if target.role=='ADMIN' and target.is_active and not active:
  active_admins=db.query(User).filter_by(role='ADMIN',is_active=True).count()
  if active_admins<=1: raise HTTPException(400,'Cannot deactivate the last active administrator')
 target.is_active=active
 from apps.common import audit
 audit(db,user,'ACTIVATE' if active else 'DEACTIVATE','USER',uid); db.commit()
 return {'id':uid,'is_active':target.is_active}

@router.put('/users/{uid}/role')
def set_user_role(uid:int,data:dict,db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role!='ADMIN': raise HTTPException(403,'Admin only')
 target=db.get(User,uid)
 if not target: raise HTTPException(404,'User not found')
 role=str(data.get('role','')).upper()
 if role not in ('ADMIN','OPS','SALES','ACCOUNTS'): raise HTTPException(400,'Invalid role')
 if target.id==user.id and role!='ADMIN': raise HTTPException(400,'You cannot remove your own administrator role')
 target.role=role
 from apps.common import audit
 audit(db,user,'CHANGE_ROLE','USER',uid,f'role={role}'); db.commit()
 return {'id':uid,'role':role}
