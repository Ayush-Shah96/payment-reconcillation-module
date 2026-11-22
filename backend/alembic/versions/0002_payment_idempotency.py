"""Add payment idempotency key for retry-safe receipt creation."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy import inspect
revision='0002_payment_idempotency'
down_revision='0001_v1_baseline'
branch_labels=None
depends_on=None
def upgrade():
    bind=op.get_bind(); columns={c['name'] for c in inspect(bind).get_columns('payments')}
    if 'idempotency_key' not in columns:
        op.add_column('payments',sa.Column('idempotency_key',sa.String(length=160),nullable=True))
    indexes={i['name'] for i in inspect(bind).get_indexes('payments')}
    uniques={c.get('name') for c in inspect(bind).get_unique_constraints('payments')}
    if 'uq_payment_idempotency_key' not in uniques and 'uq_payment_idempotency_key' not in indexes:
        op.create_index('uq_payment_idempotency_key','payments',['idempotency_key'],unique=True)
def downgrade():
    op.drop_index('uq_payment_idempotency_key',table_name='payments')
    op.drop_column('payments','idempotency_key')
