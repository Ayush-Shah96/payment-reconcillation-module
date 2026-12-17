import sys,json,re,pickle,datetime as dt
sys.path.insert(0,__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)),'..','..'))
from collections import defaultdict,Counter
from apps.reconciliation import parser as P
from apps.reconciliation.namematch import loose_key
exec(open('truth.py').read().split("# evaluate project matcher")[0].split("print('credits with ledger truth")[0])
truth={int(k):v for k,v in json.load(open('truth.json')).items()}
CUT=dt.date(2026,11,30)
NONCUST=('CONTRA','WCDL','CASH','INSURANCE')
def is_cust(t): return bool(t['codes']) and not any(t['party'].upper().startswith(x) for x in NONCUST)
def keys_old(c):
    k=[]
    comp=P.extract_company(c['particulars']); comp=comp[0] if isinstance(comp,tuple) else comp
    if comp and loose_key(comp): k.append(('name',loose_key(comp)))
    for m in re.finditer(r'(?<!\d)(\d{9,16})(?!\d)',c['particulars']):
        if not re.match(r'^(20\d\d|0\d{2}\d{9,})',m[1]) or True: k.append(('acct',c['bank']+':'+m[1]))
    return k
from apps.reconciliation import utrmap as U
def keys(c):
    comp=P.extract_company(c['particulars']); comp=comp[0] if isinstance(comp,tuple) else comp
    return U.sender_keys(c['particulars'],comp,c['bank'])
learn={}
res=Counter(); resb=Counter()
rows=sorted(((D(cr[i]['date']),i,t) for i,t in truth.items() if is_cust(t)),key=lambda x:(x[0],x[1]))
for d,i,t in rows:
    c=cr[i]; code=t['codes'][0]
    comp=P.extract_company(c['particulars']); comp=comp[0] if isinstance(comp,tuple) else comp
    m=P.match_customer(comp,customers,index,master_names=[],aliases={},narration=c['particulars'])
    base='ok' if m and m['id'] in t['codes'] else 'wrong' if m else 'none'
    # learned memory consulted when the name matcher finds nothing
    mem=None
    for kk in keys(c):
        if kk in learn and len(set(learn[kk]))==1: mem=learn[kk][0]; break
    if d>=CUT:
        res[base]+=1
        comb=base if base!='none' else ('ok' if mem in t['codes'] else 'wrong' if mem else 'none')
        resb[comb]+=1
    # learning from the (confirmed) truth for everything before the cut AND progressively after
    for kk in keys(c): learn.setdefault(kk,[]).append(code)
n=sum(res.values()); 
print('customer credits in test period:',n)
print('project name matcher :',{k:f'{v} ({v/n:.1%})' for k,v in res.items()})
print('name matcher + learned memory (account no. / sender name, confirmed by the salesman or accounts):',{k:f'{v} ({v/n:.1%})' for k,v in resb.items()})
# what remains unmatched: types
rem=Counter(); ex=[]
for d,i,t in rows:
    if d<CUT: continue
    c=cr[i]; comp=P.extract_company(c['particulars']); comp=comp[0] if isinstance(comp,tuple) else comp
    m=P.match_customer(comp,customers,index,master_names=[],aliases={},narration=c['particulars'])
    if m and m['id'] in t['codes']: continue
    p=c['particulars'].upper()
    k='finance programme / bank code (GCP, LOAN, BILL PAYMENT)' if re.search(r'GCP/|FSC|LOANREL|SCF|SUPPLY CHAIN',p) else 'multi-plant customer (several Tally party codes)' if len([1 for x in customers if loose_key(x['name'])[:10]==loose_key(t['party'])[:10]])>1 else 'name cut off / unusual layout'
    rem[k]+=1; ex.append((k,c['particulars'][:80],t['party'][:30]))
print(dict(rem))
for k in rem: 
    print(k); [print('    ',e[1],'=>',e[2]) for e in ex if e[0]==k][:0]
    for e in [e for e in ex if e[0]==k][:4]: print('    ',e[1],'=>',e[2])
