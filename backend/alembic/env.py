"""Hard stop: this project must use the existing 23-table Prisma schema."""
raise RuntimeError(
    "Alembic migrations are disabled for Collections. Do not run schema migrations; "
    "connect to the existing 23-table PostgreSQL database unchanged."
)
