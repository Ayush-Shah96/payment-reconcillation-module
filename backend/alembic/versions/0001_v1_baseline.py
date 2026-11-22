"""Baseline existing V1 schema and added collection entities."""
from alembic import op
import sqlalchemy as sa
from config.settings import settings
from infrastructure.database.session import Base
import models
revision='0001_v1_baseline'
down_revision=None
branch_labels=None
depends_on=None
def upgrade():
    # Baseline migration: creates the current complete metadata for a fresh database.
    # For an existing V1 database, stamp this revision only after backing up and verifying its schema.
    bind=op.get_bind()
    Base.metadata.create_all(bind=bind,checkfirst=True)
def downgrade():
    raise RuntimeError('Baseline migration is intentionally non-destructive; restore a database backup instead.')
