from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from config.settings import settings

connect_args = {"connect_timeout": 5} if settings.database_url.startswith(("postgresql://", "postgresql+psycopg://")) else {}
engine = create_engine(settings.database_url, pool_pre_ping=True, connect_args=connect_args)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
