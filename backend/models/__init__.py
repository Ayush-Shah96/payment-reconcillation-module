from sqlalchemy import String, Integer, Date, DateTime, Numeric, Boolean, ForeignKey, Text, func, UniqueConstraint, JSON, Index, CheckConstraint
from decimal import Decimal
from sqlalchemy.orm import Mapped, mapped_column, relationship
from infrastructure.database.session import Base
class User(Base):
 __tablename__='users'
 id:Mapped[int]=mapped_column(primary_key=True); username:Mapped[str]=mapped_column(String(140),nullable=False); password_hash:Mapped[str]=mapped_column(String(255)); role:Mapped[str]=mapped_column(String(20),default='SALES'); is_active:Mapped[bool]=mapped_column(Boolean,default=True); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now())
 __table_args__=(Index('uq_users_username_lower',func.lower(username),unique=True),)
class Customer(Base):
 __tablename__='customers'; __table_args__=(CheckConstraint('credit_limit >= 0',name='ck_customer_credit_limit_nonnegative'),)
 id:Mapped[int]=mapped_column(primary_key=True); code:Mapped[str]=mapped_column(String(80),unique=True,index=True); name:Mapped[str]=mapped_column(String(200),index=True); email:Mapped[str|None]=mapped_column(String(255),nullable=True); cc_emails:Mapped[str|None]=mapped_column(Text,nullable=True); phone:Mapped[str|None]=mapped_column(String(60),nullable=True); address:Mapped[str|None]=mapped_column(Text,nullable=True); credit_limit:Mapped[Decimal]=mapped_column(Numeric(15,2),default=Decimal("0.00")); sales_user_id:Mapped[int|None]=mapped_column(ForeignKey('users.id'),nullable=True); is_active:Mapped[bool]=mapped_column(Boolean,default=True); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now())
class Invoice(Base):
 __tablename__='invoices'; __table_args__=(UniqueConstraint('customer_id','invoice_number',name='uq_customer_invoice'),CheckConstraint('original_amount >= 0',name='ck_invoice_original_nonnegative'),CheckConstraint('opening_outstanding >= 0',name='ck_invoice_opening_nonnegative'))
 id:Mapped[int]=mapped_column(primary_key=True); customer_id:Mapped[int]=mapped_column(ForeignKey('customers.id')); invoice_number:Mapped[str]=mapped_column(String(100),index=True); invoice_date:Mapped[object|None]=mapped_column(Date,nullable=True); due_date:Mapped[object|None]=mapped_column(Date,nullable=True); original_amount:Mapped[Decimal]=mapped_column(Numeric(15,2)); opening_outstanding:Mapped[Decimal]=mapped_column(Numeric(15,2)); adjustment_amount:Mapped[Decimal]=mapped_column(Numeric(15,2),default=Decimal("0.00")); status:Mapped[str]=mapped_column(String(24),default='OPEN'); note:Mapped[str|None]=mapped_column(Text,nullable=True); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now())
 customer=relationship('Customer')
 allocations=relationship('PaymentAllocation',back_populates='invoice')
 @property
 def outstanding(self): return max(Decimal('0.00'),Decimal(str(self.opening_outstanding or 0))+Decimal(str(self.adjustment_amount or 0))-sum((Decimal(str(a.amount)) for a in self.allocations if a.is_active),Decimal('0.00')))
class Payment(Base):
 __tablename__='payments'; __table_args__=(UniqueConstraint('reference','amount','payment_date',name='uq_payment_ref_amount_date'),UniqueConstraint('idempotency_key',name='uq_payment_idempotency_key'),CheckConstraint('amount > 0',name='ck_payment_amount_positive'))
 id:Mapped[int]=mapped_column(primary_key=True); customer_id:Mapped[int|None]=mapped_column(ForeignKey('customers.id'),nullable=True); amount:Mapped[Decimal]=mapped_column(Numeric(15,2)); payment_date:Mapped[object]=mapped_column(Date); reference:Mapped[str|None]=mapped_column(String(160),nullable=True,index=True); idempotency_key:Mapped[str|None]=mapped_column(String(160),nullable=True); description:Mapped[str|None]=mapped_column(Text,nullable=True); source:Mapped[str]=mapped_column(String(30),default='MANUAL'); status:Mapped[str]=mapped_column(String(30),default='UNALLOCATED'); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now()); customer=relationship('Customer'); allocations=relationship('PaymentAllocation',back_populates='payment'); refunds=relationship('Refund',back_populates='payment')
 @property
 def allocated_amount(self): return sum((Decimal(str(a.amount)) for a in self.allocations if a.is_active),Decimal('0.00'))
 @property
 def unallocated_amount(self): return max(Decimal('0.00'),Decimal(str(self.amount))-self.allocated_amount-sum((Decimal(str(r.amount)) for r in self.refunds if r.status=='APPROVED'),Decimal('0.00')))
class PaymentAllocation(Base):
 __tablename__='payment_allocations'; __table_args__=(CheckConstraint('amount > 0',name='ck_payment_allocation_amount_positive'),)
 id:Mapped[int]=mapped_column(primary_key=True); payment_id:Mapped[int]=mapped_column(ForeignKey('payments.id')); invoice_id:Mapped[int]=mapped_column(ForeignKey('invoices.id')); amount:Mapped[Decimal]=mapped_column(Numeric(15,2)); is_active:Mapped[bool]=mapped_column(Boolean,default=True); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now()); payment=relationship('Payment',back_populates='allocations'); invoice=relationship('Invoice',back_populates='allocations')
class StatementBatch(Base):
 __tablename__='statement_batches'
 id:Mapped[int]=mapped_column(primary_key=True); filename:Mapped[str]=mapped_column(String(255)); uploaded_by:Mapped[int]=mapped_column(ForeignKey('users.id')); status:Mapped[str]=mapped_column(String(30),default='STAGED'); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now())
class StatementTransaction(Base):
 __tablename__='statement_transactions'; __table_args__=(CheckConstraint('amount > 0',name='ck_statement_transaction_amount_positive'),)
 id:Mapped[int]=mapped_column(primary_key=True); batch_id:Mapped[int]=mapped_column(ForeignKey('statement_batches.id')); transaction_date:Mapped[object]=mapped_column(Date); amount:Mapped[Decimal]=mapped_column(Numeric(15,2)); reference:Mapped[str|None]=mapped_column(String(160),nullable=True); description:Mapped[str|None]=mapped_column(Text,nullable=True); payer:Mapped[str|None]=mapped_column(String(200),nullable=True); status:Mapped[str]=mapped_column(String(30),default='UNMATCHED'); suggested_customer_id:Mapped[int|None]=mapped_column(ForeignKey('customers.id'),nullable=True); suggested_invoice_id:Mapped[int|None]=mapped_column(ForeignKey('invoices.id'),nullable=True); payment_id:Mapped[int|None]=mapped_column(ForeignKey('payments.id'),nullable=True); match_confidence:Mapped[Decimal]=mapped_column(Numeric(5,4),default=Decimal('0.0000')); match_type:Mapped[str|None]=mapped_column(String(40),nullable=True); matching_evidence:Mapped[list|None]=mapped_column(JSON,nullable=True); suggested_allocations:Mapped[list|None]=mapped_column(JSON,nullable=True); exception_category:Mapped[str|None]=mapped_column(String(50),nullable=True)
class Followup(Base):
 __tablename__='followups'
 id:Mapped[int]=mapped_column(primary_key=True); customer_id:Mapped[int]=mapped_column(ForeignKey('customers.id')); invoice_id:Mapped[int|None]=mapped_column(ForeignKey('invoices.id'),nullable=True); assigned_to:Mapped[int]=mapped_column(ForeignKey('users.id')); due_date:Mapped[object]=mapped_column(Date); activity_type:Mapped[str]=mapped_column(String(40),default='CALL'); priority:Mapped[str]=mapped_column(String(20),default='NORMAL'); notes:Mapped[str|None]=mapped_column(Text,nullable=True); status:Mapped[str]=mapped_column(String(20),default='OPEN'); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now()); customer=relationship('Customer'); assignee=relationship('User')
class Commitment(Base):
 __tablename__='commitments'
 id:Mapped[int]=mapped_column(primary_key=True); customer_id:Mapped[int]=mapped_column(ForeignKey('customers.id')); invoice_id:Mapped[int|None]=mapped_column(ForeignKey('invoices.id'),nullable=True); amount:Mapped[Decimal]=mapped_column(Numeric(15,2)); promised_date:Mapped[object]=mapped_column(Date); status:Mapped[str]=mapped_column(String(24),default='PENDING'); note:Mapped[str|None]=mapped_column(Text,nullable=True); customer=relationship('Customer')
class Dispute(Base):
 __tablename__='disputes'
 id:Mapped[int]=mapped_column(primary_key=True); invoice_id:Mapped[int]=mapped_column(ForeignKey('invoices.id')); reason:Mapped[str]=mapped_column(Text); status:Mapped[str]=mapped_column(String(24),default='OPEN'); resolution:Mapped[str|None]=mapped_column(Text,nullable=True); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now()); invoice=relationship('Invoice')
class UploadBatch(Base):
 __tablename__='upload_batches'
 id:Mapped[int]=mapped_column(primary_key=True); kind:Mapped[str]=mapped_column(String(30)); filename:Mapped[str]=mapped_column(String(255)); uploaded_by:Mapped[int]=mapped_column(ForeignKey('users.id')); total_rows:Mapped[int]=mapped_column(Integer,default=0); success_rows:Mapped[int]=mapped_column(Integer,default=0); failed_rows:Mapped[int]=mapped_column(Integer,default=0); status:Mapped[str]=mapped_column(String(30),default='COMPLETED'); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now())
class AuditLog(Base):
 __tablename__='audit_logs'
 id:Mapped[int]=mapped_column(primary_key=True); user_id:Mapped[int|None]=mapped_column(ForeignKey('users.id'),nullable=True); action:Mapped[str]=mapped_column(String(100)); entity_type:Mapped[str]=mapped_column(String(60)); entity_id:Mapped[str]=mapped_column(String(80)); details:Mapped[str|None]=mapped_column(Text,nullable=True); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now())


class PaymentReversal(Base):
 __tablename__='payment_reversals'; __table_args__=(CheckConstraint('amount > 0',name='ck_payment_reversal_amount_positive'),)
 id:Mapped[int]=mapped_column(primary_key=True); payment_id:Mapped[int]=mapped_column(ForeignKey('payments.id')); allocation_id:Mapped[int|None]=mapped_column(ForeignKey('payment_allocations.id'),nullable=True); amount:Mapped[Decimal]=mapped_column(Numeric(15,2)); reason:Mapped[str]=mapped_column(Text); created_by:Mapped[int]=mapped_column(ForeignKey('users.id')); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now())

class Refund(Base):
 __tablename__='refunds'; __table_args__=(CheckConstraint('amount > 0',name='ck_refund_amount_positive'),)
 id:Mapped[int]=mapped_column(primary_key=True); payment_id:Mapped[int]=mapped_column(ForeignKey('payments.id')); amount:Mapped[Decimal]=mapped_column(Numeric(15,2)); refund_date:Mapped[object]=mapped_column(Date); reference:Mapped[str|None]=mapped_column(String(160),nullable=True); reason:Mapped[str]=mapped_column(Text); status:Mapped[str]=mapped_column(String(24),default='APPROVED'); created_by:Mapped[int]=mapped_column(ForeignKey('users.id')); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now()); payment=relationship('Payment',back_populates='refunds')

class Communication(Base):
 __tablename__='communications'
 id:Mapped[int]=mapped_column(primary_key=True); customer_id:Mapped[int]=mapped_column(ForeignKey('customers.id')); invoice_id:Mapped[int|None]=mapped_column(ForeignKey('invoices.id'),nullable=True); channel:Mapped[str]=mapped_column(String(24),default='EMAIL'); recipient:Mapped[str]=mapped_column(String(255)); subject:Mapped[str]=mapped_column(String(255)); body:Mapped[str]=mapped_column(Text); status:Mapped[str]=mapped_column(String(24),default='QUEUED'); provider_message_id:Mapped[str|None]=mapped_column(String(255),nullable=True); error:Mapped[str|None]=mapped_column(Text,nullable=True); created_by:Mapped[int]=mapped_column(ForeignKey('users.id')); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now())

class CustomerContact(Base):
 __tablename__='customer_contacts'
 id:Mapped[int]=mapped_column(primary_key=True); customer_id:Mapped[int]=mapped_column(ForeignKey('customers.id')); name:Mapped[str]=mapped_column(String(160)); email:Mapped[str|None]=mapped_column(String(255),nullable=True); phone:Mapped[str|None]=mapped_column(String(60),nullable=True); designation:Mapped[str|None]=mapped_column(String(100),nullable=True); is_primary:Mapped[bool]=mapped_column(Boolean,default=False)

class DisputeComment(Base):
 __tablename__='dispute_comments'
 id:Mapped[int]=mapped_column(primary_key=True); dispute_id:Mapped[int]=mapped_column(ForeignKey('disputes.id')); user_id:Mapped[int]=mapped_column(ForeignKey('users.id')); comment:Mapped[str]=mapped_column(Text); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now())


class InvoiceAdjustment(Base):
 __tablename__='invoice_adjustments'; __table_args__=(CheckConstraint('amount > 0',name='ck_invoice_adjustment_amount_positive'),)
 id:Mapped[int]=mapped_column(primary_key=True); invoice_id:Mapped[int]=mapped_column(ForeignKey('invoices.id')); adjustment_type:Mapped[str]=mapped_column(String(16)); amount:Mapped[Decimal]=mapped_column(Numeric(15,2)); reason:Mapped[str]=mapped_column(Text); status:Mapped[str]=mapped_column(String(20),default='PENDING'); created_by:Mapped[int]=mapped_column(ForeignKey('users.id')); approved_by:Mapped[int|None]=mapped_column(ForeignKey('users.id'),nullable=True); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now()); approved_at:Mapped[object|None]=mapped_column(DateTime,nullable=True); invoice=relationship('Invoice')


class CustomerAlias(Base):
 __tablename__='customer_aliases'; __table_args__=(UniqueConstraint('customer_id','alias',name='uq_customer_alias'),)
 id:Mapped[int]=mapped_column(primary_key=True); customer_id:Mapped[int]=mapped_column(ForeignKey('customers.id',ondelete='CASCADE'),index=True); alias:Mapped[str]=mapped_column(String(200),index=True); alias_type:Mapped[str]=mapped_column(String(30),default='PAYER'); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now()); customer=relationship('Customer')

class SalesActivity(Base):
 __tablename__='sales_activities'
 id:Mapped[int]=mapped_column(primary_key=True); customer_id:Mapped[int]=mapped_column(ForeignKey('customers.id'),index=True); user_id:Mapped[int]=mapped_column(ForeignKey('users.id')); activity_type:Mapped[str]=mapped_column(String(30),default='NOTE'); subject:Mapped[str]=mapped_column(String(200)); notes:Mapped[str|None]=mapped_column(Text,nullable=True); activity_at:Mapped[object]=mapped_column(DateTime,server_default=func.now()); next_action_at:Mapped[object|None]=mapped_column(DateTime,nullable=True); customer=relationship('Customer'); user=relationship('User')

class InternalRequest(Base):
 __tablename__='internal_requests'
 id:Mapped[int]=mapped_column(primary_key=True); title:Mapped[str]=mapped_column(String(200)); description:Mapped[str]=mapped_column(Text); request_type:Mapped[str]=mapped_column(String(40),default='GENERAL'); priority:Mapped[str]=mapped_column(String(20),default='NORMAL'); status:Mapped[str]=mapped_column(String(24),default='OPEN'); customer_id:Mapped[int|None]=mapped_column(ForeignKey('customers.id'),nullable=True); invoice_id:Mapped[int|None]=mapped_column(ForeignKey('invoices.id'),nullable=True); created_by:Mapped[int]=mapped_column(ForeignKey('users.id')); assigned_to:Mapped[int|None]=mapped_column(ForeignKey('users.id'),nullable=True); due_date:Mapped[object|None]=mapped_column(Date,nullable=True); resolution:Mapped[str|None]=mapped_column(Text,nullable=True); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now()); updated_at:Mapped[object]=mapped_column(DateTime,server_default=func.now(),onupdate=func.now())

class Notification(Base):
 __tablename__='notifications'
 id:Mapped[int]=mapped_column(primary_key=True); user_id:Mapped[int]=mapped_column(ForeignKey('users.id',ondelete='CASCADE'),index=True); title:Mapped[str]=mapped_column(String(200)); message:Mapped[str]=mapped_column(Text); category:Mapped[str]=mapped_column(String(40),default='GENERAL'); read_at:Mapped[object|None]=mapped_column(DateTime,nullable=True); created_at:Mapped[object]=mapped_column(DateTime,server_default=func.now())
