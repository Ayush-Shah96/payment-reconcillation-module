from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session
from infrastructure.database.session import get_db
from models import User
from config.security import verify_password, create_token, hash_password
from apps.common import current_user, audit

router = APIRouter(prefix="/auth", tags=["Authentication"])

class Login(BaseModel):
    username: str = Field(min_length=1, max_length=140)
    password: str

class UserCreate(BaseModel):
    username: str = Field(min_length=1, max_length=140)
    password: str = Field(min_length=1)
    role: str = "SALES"

@router.post("/login")
def login(data: Login, db: Session = Depends(get_db)):
    username = data.username.strip()
    user = db.query(User).filter(func.lower(User.username) == username.lower()).first()
    if not user or not user.is_active or not verify_password(data.password, user.password_hash):
        raise HTTPException(401, "Username or password is incorrect")
    return {"access_token": create_token(str(user.id), user.role), "token_type": "bearer",
            "user": {"id": user.id, "username": user.username, "role": user.role}}

@router.get("/me")
def me(user: User = Depends(current_user)):
    return {"id": user.id, "username": user.username, "role": user.role}

@router.post("/users")
def create_user(data: UserCreate, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if user.role != "ADMIN":
        raise HTTPException(403, "Admin only")
    role = data.role.upper()
    if role not in ("ADMIN", "OPS", "SALES", "ACCOUNTS"):
        raise HTTPException(400, "Invalid role")
    username = data.username.strip()
    if not username:
        raise HTTPException(400, "Username cannot be empty")
    if db.query(User).filter(func.lower(User.username) == username.lower()).first():
        raise HTTPException(409, "Username already exists")
    new_user = User(username=username, password_hash=hash_password(data.password), role=role)
    db.add(new_user)
    db.commit()
    db.refresh(new_user)
    audit(db, user, "CREATE", "USER", new_user.id, new_user.username)
    db.commit()
    return {"id": new_user.id, "username": new_user.username, "role": new_user.role}
