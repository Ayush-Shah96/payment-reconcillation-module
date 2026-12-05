"""Verify the 23 core PostgreSQL tables and report optional app extensions."""
from sqlalchemy import create_engine, text
from config.settings import settings
from apps.legacy_api.common import EXPECTED_TABLES, OPTIONAL_TABLES

engine = create_engine(settings.database_url)
with engine.connect() as connection:
    actual = set(connection.execute(text("SELECT tablename FROM pg_tables WHERE schemaname='public'")).scalars())
missing = EXPECTED_TABLES - actual
extra = actual - EXPECTED_TABLES - OPTIONAL_TABLES
print(f"Core tables expected: {len(EXPECTED_TABLES)}; found: {len(actual & EXPECTED_TABLES)}")
print(f"Total public tables detected: {len(actual)}")
print(f"Optional extensions present: {', '.join(sorted(actual & OPTIONAL_TABLES)) or 'none'}")
if missing or extra:
    raise SystemExit(f"Schema mismatch. Missing={sorted(missing)}; extra={sorted(extra)}")
print("Collections core SQL table inventory verified.")
