"""Backward-compatible shortcut for creating an ADMIN user."""
import getpass
from sqlalchemy import func
from infrastructure.database.session import SessionLocal
from models import User
from config.security import hash_password

db = SessionLocal()
try:
    username = input("Admin username: ").strip()
    if not username or len(username) > 140:
        raise SystemExit("Username must contain 1 to 140 characters")
    if db.query(User).filter(func.lower(User.username) == username.lower()).first():
        raise SystemExit("Username already exists")
    password = getpass.getpass("Password: ")
    confirm = getpass.getpass("Confirm password: ")
    if not password or password != confirm:
        raise SystemExit("Password is empty or the confirmation does not match")
    db.add(User(username=username, password_hash=hash_password(password), role="ADMIN"))
    db.commit()
    print("Admin user created.")
finally:
    db.close()
