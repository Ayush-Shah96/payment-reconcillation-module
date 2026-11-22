"""Interactively create an application user. Run from backend/: python -m scripts.create_user"""
import getpass
from sqlalchemy import func
from infrastructure.database.session import SessionLocal
from models import User
from config.security import hash_password

ROLES = ("SALES", "ACCOUNTS", "ADMIN", "OPS")

def main():
    db = SessionLocal()
    try:
        username = input("Username: ").strip()
        if not username or len(username) > 140:
            raise SystemExit("Username must contain 1 to 140 characters")
        if db.query(User).filter(func.lower(User.username) == username.lower()).first():
            raise SystemExit("Username already exists")
        print("Roles: " + ", ".join(ROLES))
        role = input("Role [SALES]: ").strip().upper() or "SALES"
        if role not in ROLES:
            raise SystemExit("Invalid role. Choose SALES, ACCOUNTS, ADMIN or OPS")
        password = getpass.getpass("Password: ")
        confirm = getpass.getpass("Confirm password: ")
        if not password:
            raise SystemExit("Password cannot be empty")
        if password != confirm:
            raise SystemExit("Passwords do not match")
        db.add(User(username=username, password_hash=hash_password(password), role=role))
        db.commit()
        print(f"User '{username}' created with role {role}.")
    finally:
        db.close()

if __name__ == "__main__":
    main()
