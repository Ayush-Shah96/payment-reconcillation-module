from fastapi import APIRouter,Depends,HTTPException,UploadFile,File
from sqlalchemy.orm import Session
from datetime import datetime
from decimal import Decimal
from io import BytesIO
import csv
from openpyxl import load_workbook
from infrastructure.database.session import get_db
from models import StatementBatch,StatementTransaction,Customer,Invoice,Payment,PaymentAllocation,User,CustomerAlias
from apps.common import current_user,audit,as_payment
from apps.reconciliation.matching import suggest_transaction
router=APIRouter(prefix='/reconciliation',tags=['Reconciliation'])
@router.post('/upload')
async def upload(file:UploadFile=File(...),db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role not in ('ADMIN','ACCOUNTS'): raise HTTPException(403,'Accounts or Admin required')
 raw=await file.read(20*1024*1024+1); name=file.filename or 'statement.csv'
 if not name.lower().endswith(('.csv','.xlsx','.xlsm')): raise HTTPException(400,'Only CSV and XLSX files are supported')
 if len(raw)>20*1024*1024: raise HTTPException(413,'Upload exceeds the 20 MB limit')
 try:
  if name.lower().endswith(('.xlsx','.xlsm')):
   ws=load_workbook(BytesIO(raw),data_only=True,read_only=True).active; rows=list(ws.values); headers=[str(x or '').strip().lower() for x in rows[0]]; records=[dict(zip(headers,r)) for r in rows[1:]]
  else:
   records=list(csv.DictReader(raw.decode('utf-8-sig').splitlines())); records=[{str(k).strip().lower():v for k,v in r.items()} for r in records]
 except Exception as e: raise HTTPException(400,f'Could not read statement: {e}')
 batch=StatementBatch(filename=name,uploaded_by=user.id); db.add(batch); db.flush(); count=0; seen=set()
 for r in records:
  def pick(*keys):
   for k in keys:
    if k in r and r[k] not in (None,''): return r[k]
  credit=pick('credit','deposit','credit amount')
  debit=pick('debit','withdrawal','debit amount')
  # Bank statement rows are reconciled from incoming credits only. A debit-only row is retained out of the receipt ledger.
  if credit not in (None,'',0,'0','0.00'):
   amt=credit
  elif debit not in (None,'',0,'0','0.00'):
   continue
  else:
   amt=pick('amount','transaction amount')
  if amt is None: continue
  try: amount=Decimal(str(amt).replace(',','').replace('₹','').strip())
  except: continue
  if amount<=0: continue
  dt=pick('date','transaction date','value date') or datetime.utcnow().date().isoformat()
  try: dt=datetime.fromisoformat(str(dt)[:10]).date()
  except: continue
  ref=pick('utr','reference','ref no','transaction id'); desc=pick('description','narration','remarks'); payer=pick('payer','remitter','party name','customer')
  duplicate=None
  fingerprint=(str(ref),dt,amount) if ref else None
  if ref:
   duplicate=fingerprint in seen or db.query(StatementTransaction).filter(StatementTransaction.reference==str(ref),StatementTransaction.transaction_date==dt,StatementTransaction.amount==amount).first()
   seen.add(fingerprint)
  tx=StatementTransaction(batch_id=batch.id,transaction_date=dt,amount=amount,reference=str(ref) if ref else None,description=str(desc) if desc else None,payer=str(payer) if payer else None,status='DUPLICATE' if duplicate else 'UNMATCHED')
  db.add(tx); count+=1
 db.commit(); return {'batch_id':batch.id,'filename':name,'transactions_staged':count,'status':'STAGED'}
@router.get('/transactions')
def transactions(db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role not in ('ADMIN','ACCOUNTS'): raise HTTPException(403,'Accounts or Admin required')
 rows=db.query(StatementTransaction).order_by(StatementTransaction.id.desc()).limit(1000).all(); result=[]
 for t in rows:
  suggestion=suggest_transaction(db,t) if t.status not in ('RECONCILED','DUPLICATE') else None
  customer=suggestion['customer'] if suggestion else (db.get(Customer,t.suggested_customer_id) if t.suggested_customer_id else None)
  if suggestion:
   # Persist the review evidence only. This does not create a receipt or alter balances.
   t.match_confidence=suggestion['confidence']; t.match_type=suggestion['match_type']
   t.matching_evidence=suggestion['evidence']; t.suggested_allocations=suggestion['allocations']
   t.exception_category=suggestion['exception_category']
   t.suggested_customer_id=customer.id if customer else None
   t.suggested_invoice_id=suggestion['allocations'][0]['invoice_id'] if len(suggestion['allocations'])==1 else None
  result.append({'id':t.id,'batch_id':t.batch_id,'date':str(t.transaction_date),'amount':str(t.amount),'reference':t.reference,'description':t.description,'payer':t.payer,'status':t.status,'suggested_customer_id':customer.id if customer else None,'suggested_customer':customer.name if customer else None,'suggested_invoice_id':t.suggested_invoice_id,'suggested_invoice':(db.get(Invoice,t.suggested_invoice_id).invoice_number if t.suggested_invoice_id and db.get(Invoice,t.suggested_invoice_id) else None),'match_confidence':float(t.match_confidence or 0),'match_type':t.match_type,'matching_evidence':t.matching_evidence or [],'suggested_allocations':t.suggested_allocations or [],'customer_candidates':suggestion['customer_candidates'] if suggestion else [],'invoice_candidates':suggestion['invoice_candidates'] if suggestion else [],'exception_category':t.exception_category})
 db.commit(); return result

@router.post('/customers/{customer_id}/aliases')
def add_customer_alias(customer_id:int,data:dict,db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role not in ('ADMIN','OPS','ACCOUNTS'): raise HTTPException(403,'Ops, Accounts or Admin required')
 customer=db.get(Customer,customer_id)
 if not customer: raise HTTPException(404,'Customer not found')
 alias=str(data.get('alias') or '').strip()
 if len(alias)<2 or len(alias)>200: raise HTTPException(422,'Alias must contain 2 to 200 characters')
 if db.query(CustomerAlias).filter(CustomerAlias.customer_id==customer_id,CustomerAlias.alias==alias).first(): raise HTTPException(409,'Alias already exists for this customer')
 row=CustomerAlias(customer_id=customer_id,alias=alias,alias_type=str(data.get('alias_type') or 'PAYER').upper()); db.add(row); audit(db,user,'CREATE','CUSTOMER_ALIAS',customer_id,alias); db.commit(); db.refresh(row)
 return {'id':row.id,'customer_id':row.customer_id,'alias':row.alias,'alias_type':row.alias_type}

@router.post('/transactions/{tid}/approve')
def approve(tid:int,data:dict,db:Session=Depends(get_db),user:User=Depends(current_user)):
 if user.role not in ('ADMIN','ACCOUNTS'): raise HTTPException(403,'Accounts or Admin required')
 t=db.query(StatementTransaction).filter(StatementTransaction.id==tid).with_for_update().first()
 if not t or t.status in ('RECONCILED','DUPLICATE'): raise HTTPException(409,'Transaction is not available for posting')
 raw=data.get('allocations')
 if not raw:
  if data.get('invoice_id') is None or data.get('customer_id') is None: raise HTTPException(400,'Provide allocations or customer_id and invoice_id')
  raw=[{'invoice_id':data['invoice_id'],'amount':str(t.amount),'customer_id':data['customer_id']}]
 try:
  lines=[]; total=Decimal('0.00'); customer_id=None
  for line in raw:
   inv=db.query(Invoice).filter(Invoice.id==int(line['invoice_id'])).with_for_update().first()
   if not inv: raise HTTPException(404,'Invoice not found')
   cid=int(line.get('customer_id') or inv.customer_id)
   if inv.customer_id!=cid: raise HTTPException(400,'Invoice/customer mismatch')
   if customer_id is not None and customer_id!=cid: raise HTTPException(400,'A bank transaction cannot be split across customers')
   customer_id=cid; amount=Decimal(str(line['amount'])).quantize(Decimal('0.01'))
   if amount<=0: raise HTTPException(400,'Allocation amounts must be positive')
   outstanding=Decimal(str(inv.opening_outstanding))+Decimal(str(inv.adjustment_amount))-sum((Decimal(str(a.amount)) for a in inv.allocations if a.is_active),Decimal('0.00'))
   if amount>outstanding: raise HTTPException(400,f'Allocation exceeds outstanding for {inv.invoice_number}')
   lines.append((inv,amount)); total+=amount
  if total!=Decimal(str(t.amount)).quantize(Decimal('0.01')): raise HTTPException(400,'Allocation total must equal bank transaction amount; leave remainder as an unmatched transaction')
  c=db.get(Customer,customer_id)
  if not c: raise HTTPException(404,'Customer not found')
  p=Payment(customer_id=c.id,amount=t.amount,payment_date=t.transaction_date,reference=t.reference,description=t.description or t.payer,source='BANK_STATEMENT',status='UNALLOCATED'); db.add(p); db.flush()
  for inv,amount in lines: db.add(PaymentAllocation(payment_id=p.id,invoice_id=inv.id,amount=amount,is_active=True))
  p.status='ALLOCATED'; t.status='RECONCILED'; t.payment_id=p.id; t.suggested_customer_id=c.id
  t.suggested_invoice_id=lines[0][0].id if len(lines)==1 else None
  audit(db,user,'RECONCILE','STATEMENT_TRANSACTION',t.id,f'payment={p.id}; allocations={len(lines)}')
  db.commit(); db.refresh(p)
  return {'transaction_id':t.id,'payment':as_payment(p),'allocations':[{'invoice_id':i.id,'invoice_number':i.invoice_number,'amount':str(a)} for i,a in lines]}
 except HTTPException: db.rollback(); raise
 except Exception: db.rollback(); raise
