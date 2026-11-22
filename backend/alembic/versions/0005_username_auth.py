"""Replace user name/email login identity with a single username."""
from alembic import op
import sqlalchemy as sa

revision = "0005_username_auth"
down_revision = "0004_financial_constraints"
branch_labels = None
depends_on = None

def upgrade():
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {c["name"] for c in inspector.get_columns("users")}
    if "username" not in columns:
        op.add_column("users", sa.Column("username", sa.String(length=140), nullable=True))
    selected = ["id", "username"]
    if "name" in columns:
        selected.append("name")
    if "email" in columns:
        selected.append("email")
    rows = bind.execute(sa.text("SELECT " + ", ".join(selected) + " FROM users ORDER BY id")).mappings().all()
    used = set()
    for row in rows:
        existing = (row.get("username") or "").strip()
        base = existing or (row.get("name") or "").strip() or (row.get("email") or "").split("@")[0].strip() or f"user{row['id']}"
        candidate = base[:140]
        suffix = 1
        while candidate.casefold() in used:
            tail = f"_{suffix}"
            candidate = base[:140-len(tail)] + tail
            suffix += 1
        used.add(candidate.casefold())
        bind.execute(sa.text("UPDATE users SET username=:username WHERE id=:id"), {"username": candidate, "id": row["id"]})
    with op.batch_alter_table("users") as batch:
        batch.alter_column("username", existing_type=sa.String(length=140), nullable=False)
        if "name" in columns:
            batch.drop_column("name")
        if "email" in columns:
            batch.drop_column("email")
    # Keep username uniqueness case-insensitive across supported databases.
    inspector = sa.inspect(bind)
    indexes = {i["name"] for i in inspector.get_indexes("users")}
    if "uq_users_username_lower" not in indexes:
        op.create_index("uq_users_username_lower", "users", [sa.text("lower(username)")], unique=True)

def downgrade():
    raise RuntimeError("Username-only authentication migration is intentionally irreversible; restore a database backup instead.")
