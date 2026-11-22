from fastapi import HTTPException
ROLES=('ADMIN','OPS','SALES','ACCOUNTS')
def require_role(user, *roles):
    if user.role not in roles and user.role != 'ADMIN': raise HTTPException(403,'You do not have permission for this action')
