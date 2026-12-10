from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from config.settings import settings


# This project uses synchronous SQLAlchemy sessions throughout the API.
# Never pass an asyncpg URL to create_engine(); it requires create_async_engine().
if not settings.database_url.startswith("postgresql+psycopg://"):
    raise RuntimeError(
        "Invalid DATABASE_URL for this backend. Expected "
        "postgresql+psycopg://USER:PASSWORD@HOST:5432/DATABASE"
    )

engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,
    pool_size=10,
    max_overflow=20,
    pool_recycle=1800,
    connect_args={"connect_timeout": 5},
)

SessionLocal = sessionmaker(
    bind=engine,
    autoflush=False,
    autocommit=False,
    expire_on_commit=False,
)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
