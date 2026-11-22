"""Persist reconciliation evidence, aliases, activities, internal requests and notifications."""
from alembic import op
import sqlalchemy as sa
revision='0003_matching_and_workflow'
down_revision='0002_payment_idempotency'
branch_labels=None
depends_on=None

def upgrade():
    bind=op.get_bind(); insp=sa.inspect(bind)
    cols={c['name'] for c in insp.get_columns('statement_transactions')}
    if 'match_confidence' not in cols: op.add_column('statement_transactions', sa.Column('match_confidence', sa.Numeric(5,4), nullable=False, server_default='0.0000'))
    if 'match_type' not in cols: op.add_column('statement_transactions', sa.Column('match_type', sa.String(40), nullable=True))
    if 'matching_evidence' not in cols: op.add_column('statement_transactions', sa.Column('matching_evidence', sa.JSON(), nullable=True))
    if 'suggested_allocations' not in cols: op.add_column('statement_transactions', sa.Column('suggested_allocations', sa.JSON(), nullable=True))
    if 'exception_category' not in cols: op.add_column('statement_transactions', sa.Column('exception_category', sa.String(50), nullable=True))
    if 'customer_aliases' not in insp.get_table_names(): op.create_table('customer_aliases', sa.Column('id',sa.Integer(),primary_key=True),sa.Column('customer_id',sa.Integer(),sa.ForeignKey('customers.id',ondelete='CASCADE'),nullable=False),sa.Column('alias',sa.String(200),nullable=False),sa.Column('alias_type',sa.String(30),nullable=False,server_default='PAYER'),sa.Column('created_at',sa.DateTime(),server_default=sa.func.now()),sa.UniqueConstraint('customer_id','alias',name='uq_customer_alias'))
    indexes={i['name'] for i in sa.inspect(bind).get_indexes('customer_aliases')}
    if 'ix_customer_aliases_customer_id' not in indexes: op.create_index('ix_customer_aliases_customer_id','customer_aliases',['customer_id'])
    if 'ix_customer_aliases_alias' not in indexes: op.create_index('ix_customer_aliases_alias','customer_aliases',['alias'])
    if 'sales_activities' not in sa.inspect(bind).get_table_names(): op.create_table('sales_activities',sa.Column('id',sa.Integer(),primary_key=True),sa.Column('customer_id',sa.Integer(),sa.ForeignKey('customers.id'),nullable=False),sa.Column('user_id',sa.Integer(),sa.ForeignKey('users.id'),nullable=False),sa.Column('activity_type',sa.String(30),nullable=False,server_default='NOTE'),sa.Column('subject',sa.String(200),nullable=False),sa.Column('notes',sa.Text()),sa.Column('activity_at',sa.DateTime(),server_default=sa.func.now()),sa.Column('next_action_at',sa.DateTime()))
    if 'ix_sales_activities_customer_id' not in {i['name'] for i in sa.inspect(bind).get_indexes('sales_activities')}: op.create_index('ix_sales_activities_customer_id','sales_activities',['customer_id'])
    if 'internal_requests' not in sa.inspect(bind).get_table_names(): op.create_table('internal_requests',sa.Column('id',sa.Integer(),primary_key=True),sa.Column('title',sa.String(200),nullable=False),sa.Column('description',sa.Text(),nullable=False),sa.Column('request_type',sa.String(40),nullable=False,server_default='GENERAL'),sa.Column('priority',sa.String(20),nullable=False,server_default='NORMAL'),sa.Column('status',sa.String(24),nullable=False,server_default='OPEN'),sa.Column('customer_id',sa.Integer(),sa.ForeignKey('customers.id')),sa.Column('invoice_id',sa.Integer(),sa.ForeignKey('invoices.id')),sa.Column('created_by',sa.Integer(),sa.ForeignKey('users.id'),nullable=False),sa.Column('assigned_to',sa.Integer(),sa.ForeignKey('users.id')),sa.Column('due_date',sa.Date()),sa.Column('resolution',sa.Text()),sa.Column('created_at',sa.DateTime(),server_default=sa.func.now()),sa.Column('updated_at',sa.DateTime(),server_default=sa.func.now()))
    if 'notifications' not in sa.inspect(bind).get_table_names(): op.create_table('notifications',sa.Column('id',sa.Integer(),primary_key=True),sa.Column('user_id',sa.Integer(),sa.ForeignKey('users.id',ondelete='CASCADE'),nullable=False),sa.Column('title',sa.String(200),nullable=False),sa.Column('message',sa.Text(),nullable=False),sa.Column('category',sa.String(40),nullable=False,server_default='GENERAL'),sa.Column('read_at',sa.DateTime()),sa.Column('created_at',sa.DateTime(),server_default=sa.func.now()))
    if 'ix_notifications_user_id' not in {i['name'] for i in sa.inspect(bind).get_indexes('notifications')}: op.create_index('ix_notifications_user_id','notifications',['user_id'])

def downgrade():
    op.drop_index('ix_notifications_user_id',table_name='notifications'); op.drop_table('notifications'); op.drop_table('internal_requests'); op.drop_index('ix_sales_activities_customer_id',table_name='sales_activities'); op.drop_table('sales_activities'); op.drop_index('ix_customer_aliases_alias',table_name='customer_aliases'); op.drop_index('ix_customer_aliases_customer_id',table_name='customer_aliases'); op.drop_table('customer_aliases')
    for name in ['exception_category','suggested_allocations','matching_evidence','match_type','match_confidence']: op.drop_column('statement_transactions',name)
