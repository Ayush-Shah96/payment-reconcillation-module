"""Add database-level non-negative/positive monetary constraints."""
from alembic import op
import sqlalchemy as sa
revision='0004_financial_constraints'
down_revision='0003_matching_and_workflow'
branch_labels=None
depends_on=None
CHECKS={
 'customers':[('ck_customer_credit_limit_nonnegative','credit_limit >= 0')],
 'invoices':[('ck_invoice_original_nonnegative','original_amount >= 0'),('ck_invoice_opening_nonnegative','opening_outstanding >= 0')],
 'payments':[('ck_payment_amount_positive','amount > 0')],
 'payment_allocations':[('ck_payment_allocation_amount_positive','amount > 0')],
 'statement_transactions':[('ck_statement_transaction_amount_positive','amount > 0')],
 'payment_reversals':[('ck_payment_reversal_amount_positive','amount > 0')],
 'refunds':[('ck_refund_amount_positive','amount > 0')],
 'invoice_adjustments':[('ck_invoice_adjustment_amount_positive','amount > 0')],
}
def upgrade():
    bind=op.get_bind(); inspector=sa.inspect(bind)
    for table,checks in CHECKS.items():
        existing={x.get('name') for x in inspector.get_check_constraints(table)}
        missing=[(name,expr) for name,expr in checks if name not in existing]
        if missing:
            with op.batch_alter_table(table) as batch:
                for name,expr in missing: batch.create_check_constraint(name,expr)
            inspector=sa.inspect(bind)
def downgrade():
    bind=op.get_bind(); inspector=sa.inspect(bind)
    for table,checks in reversed(list(CHECKS.items())):
        existing={x.get('name') for x in inspector.get_check_constraints(table)}
        names=[name for name,_ in checks if name in existing]
        if names:
            with op.batch_alter_table(table) as batch:
                for name in names: batch.drop_constraint(name,type_='check')
            inspector=sa.inspect(bind)
