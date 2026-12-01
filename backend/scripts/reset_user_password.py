"""Reset an existing Collections user password without changing the schema."""
from getpass import getpass
from sqlalchemy import create_engine, text
import bcrypt
from config.settings import settings

identifier = input("Existing user email or username: ").strip()
if not identifier:
    raise SystemExit("A user email or username is required.")
password = getpass("New password (minimum 6 characters): ")
confirm = getpass("Confirm new password: ")
if len(password) < 6:
    raise SystemExit("Password must be at least 6 characters.")
if password != confirm:
    raise SystemExit("Passwords do not match.")
engine = create_engine(settings.database_url, pool_pre_ping=True)
with engine.begin() as conn:
    user = conn.execute(text('''SELECT id,email,username,"isActive" FROM public."User"
        WHERE lower(email)=lower(:v) OR lower(username)=lower(:v)
        ORDER BY CASE WHEN lower(username)=lower(:v) THEN 0 ELSE 1 END LIMIT 1'''), {"v": identifier}).mappings().first()
    if not user:
        raise SystemExit("No matching user exists. No data was changed.")
    if not user["isActive"]:
        raise SystemExit("The matching user is inactive. Activate the account through an authorized administrator first.")
    encoded = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("ascii")
    conn.execute(text('UPDATE public."User" SET password=:p,"updatedAt"=now() WHERE id=:id'), {"p": encoded, "id": user["id"]})
    print(f"Password updated for existing user: {user['username'] or user['email']}")
    print("No table was created, dropped, or migrated.")
