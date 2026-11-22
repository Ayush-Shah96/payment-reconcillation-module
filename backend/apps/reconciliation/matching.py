"""Deterministic bank-to-invoice matching. Suggestions never post financial entries."""
from __future__ import annotations
from decimal import Decimal
from difflib import SequenceMatcher
import re
from sqlalchemy.orm import Session
from models import Customer, Invoice, StatementTransaction, CustomerAlias, PaymentAllocation

CENT = Decimal('0.01')

def money(value):
    return Decimal(str(value or 0)).quantize(CENT)

def normalize(value: str | None) -> str:
    value = (value or '').casefold()
    value = re.sub(r'\b(private limited|pvt ltd|private ltd|limited|ltd|llp|incorporated|inc)\b', ' ', value)
    return re.sub(r'[^a-z0-9]', '', value)

def similarity(a: str, b: str) -> float:
    na, nb = normalize(a), normalize(b)
    if not na or not nb: return 0.0
    return SequenceMatcher(None, na, nb).ratio()

def _available(db: Session, invoice: Invoice) -> Decimal:
    paid = db.query(PaymentAllocation).filter(PaymentAllocation.invoice_id == invoice.id, PaymentAllocation.is_active.is_(True)).all()
    allocated = sum((money(x.amount) for x in paid), Decimal('0.00'))
    return max(Decimal('0.00'), money(invoice.opening_outstanding) + money(invoice.adjustment_amount) - allocated)

def suggest_transaction(db: Session, tx: StatementTransaction) -> dict:
    payer = tx.payer or tx.description or ''
    ref = tx.reference or ''
    customers = db.query(Customer).filter(Customer.is_active.is_(True)).all()
    scored = []
    for c in customers:
        alias_scores = [similarity(payer, c.name), similarity(payer, c.code)]
        aliases = db.query(CustomerAlias).filter(CustomerAlias.customer_id == c.id).all()
        alias_scores.extend(similarity(payer, a.alias) for a in aliases)
        score = max(alias_scores or [0.0])
        code_match = bool(c.code and normalize(c.code) in normalize(ref + ' ' + payer))
        if code_match: score = max(score, 0.99)
        if score >= 0.50: scored.append((c, score, code_match))
    scored.sort(key=lambda x: (-x[2], -x[1], x[0].id))
    customer = scored[0][0] if scored and (scored[0][1] >= .93 and (len(scored)==1 or scored[0][1]-scored[1][1]>=.07)) else None
    identity_score = scored[0][1] if scored else 0.0
    invoice_query = db.query(Invoice).filter(Invoice.status.notin_(['CANCELLED']))
    if customer: invoice_query = invoice_query.filter(Invoice.customer_id == customer.id)
    elif scored and scored[0][1] >= .82:
        invoice_query = invoice_query.filter(Invoice.customer_id.in_([c.id for c,s,_ in scored if s >= scored[0][1]-.08]))
    invoices = invoice_query.order_by(Invoice.due_date.asc(), Invoice.id.asc()).limit(250).all()
    candidates=[]
    for inv in invoices:
        available = _available(db, inv)
        if available <= 0: continue
        number_match = bool(inv.invoice_number and len(normalize(inv.invoice_number)) >= 4 and normalize(inv.invoice_number) in normalize(ref+' '+(tx.description or '')))
        name_score = 1.0 if customer and inv.customer_id == customer.id else max((s for c,s,_ in scored if c.id == inv.customer_id), default=0.0)
        if not customer and not number_match and name_score < .70: continue
        amount_diff = abs(money(tx.amount)-available)
        amount_score = max(0.0, 1.0-float(amount_diff/max(money(tx.amount), Decimal('1.00'))))
        score = (0.55*name_score)+(0.30*amount_score)+(0.15*(1.0 if number_match else 0.0))
        candidates.append((inv, available, score, number_match, amount_diff))
    candidates.sort(key=lambda x:(not x[3], -x[2], x[4], x[0].id))
    amount=money(tx.amount)
    exact=[x for x in candidates if abs(amount-x[1]) <= CENT]
    allocations=[]; match_type='UNMATCHED'; confidence=0.0; evidence=[]
    if exact:
        best=exact[0]
        allocations=[{'invoice_id':best[0].id,'amount':str(best[1])}]
        match_type='EXACT'; confidence=min(.995,.88 + .10*best[2]); evidence=['Exact invoice balance equals bank credit']
        if best[3]: confidence=.995; evidence.append('Invoice number found in bank reference/narration')
    else:
        # Bounded two/three invoice combination; only invoices of the resolved customer are considered.
        pool=[x for x in candidates if x[2]>=.72][:60]
        found=None
        for i,left in enumerate(pool):
            for j in range(i+1,len(pool)):
                if left[1]+pool[j][1] == amount: found=[left,pool[j]]; break
            if found: break
        if not found:
            for i,left in enumerate(pool[:35]):
                for j in range(i+1,min(len(pool),i+25)):
                    subtotal=left[1]+pool[j][1]
                    for k in range(j+1,min(len(pool),j+15)):
                        if subtotal+pool[k][1] == amount: found=[left,pool[j],pool[k]]; break
                    if found: break
                if found: break
        if found:
            allocations=[{'invoice_id':x[0].id,'amount':str(x[1])} for x in found]
            match_type='MULTI_INVOICE_EXACT'; confidence=.91 if customer else .78
            evidence=[f'Exact sum across {len(found)} open invoices']
        elif candidates and customer:
            inv,available,score,number_match,diff=candidates[0]
            if amount < available:
                allocations=[{'invoice_id':inv.id,'amount':str(amount)}]
                match_type='PARTIAL_CANDIDATE'; confidence=min(.86,.55+.30*score)
                evidence=['Bank credit is below the invoice outstanding; proposed as partial payment']
            elif amount > available:
                allocations=[{'invoice_id':inv.id,'amount':str(available)}]
                match_type='EXCESS_CANDIDATE'; confidence=min(.82,.50+.30*score)
                evidence=['Bank credit exceeds selected invoice outstanding; remainder requires review']
    exception = 'UNIDENTIFIED_CUSTOMER' if not customer else ('UNMATCHED_INVOICE' if not allocations else None)
    if tx.status == 'DUPLICATE': exception='DUPLICATE_TRANSACTION'
    return {'customer':customer,'customer_candidates':[{'id':c.id,'name':c.name,'score':round(s,4)} for c,s,_ in scored[:5]],
            'invoice_candidates':[{'id':i.id,'invoice_number':i.invoice_number,'outstanding':str(a),'score':round(s,4),'invoice_number_match':n} for i,a,s,n,d in candidates[:8]],
            'allocations':allocations,'match_type':match_type,'confidence':round(confidence,4),'evidence':evidence,'exception_category':exception}
