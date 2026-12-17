"""Ground truth: bank credit -> (Tally party, bills) from the bank books. Evaluate the project's customer matcher."""
import sys,json,re,pickle,datetime as dt
sys.path.insert(0,__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)),'..','..'))
from collections import defaultdict,Counter
from apps.reconciliation import parser as P
from apps.reconciliation.namematch import loose_key
cr=json.load(open('credits.json')); led=json.load(open('ledger.json'))
for c in cr: c['amount']=float(c['amount'])
S=pickle.load(open('os.pkl','rb')); ds=sorted(S)
# customer list from OS (code = Tally party code)
cust={}
for d in ds:
    for x in S[d]:
        cust.setdefault(x['code'],x['party'])
customers=[{'id':k,'name':v,'_key':P.name_key(v),'_open':True} for k,v in cust.items()]
index={}
for c in customers: index.setdefault(c['_key'],[]).append(c)
name2code=defaultdict(set)
for k,v in cust.items(): name2code[v.upper().strip()].add(k)
BANK={'YES':'YES BANK','KOTAK':'KOTAK','RBL':'RBL','ICICI':'ICICI','HSBC':'HSBC'}
G=defaultdict(lambda:{'bills':[],'amt':0,'lines':0})
for r in led:
    if r['type']!='BRE': continue
    g=G[(r['bank'],r['vno'],r['ref'],r['party'])]; g['amt']+=r['debit']; g['date']=r['date']; g['bills']+=r['bills']; g['lines']+=1
D=lambda s: dt.date.fromisoformat(s[:10])
byb=defaultdict(list)
for i,c in enumerate(cr): c['i']=i; byb[c['bank']].append(c)
used=set(); truth={}
for k,g in sorted(G.items(), key=lambda kv: kv[1]['date']):
    b=BANK[k[0]]; d=D(g['date']); amt=round(g['amt'],2)
    cands=[c for c in byb[b] if c['i'] not in used and abs(c['amount']-amt)<=1.0 and abs((D(c['date'])-d).days)<=4]
    if not cands: continue
    # tie-break by name similarity to ledger party
    pk=loose_key(k[3])
    def score(c):
        return (pk[:6] in loose_key(c['particulars'])) *2 + (D(c['date'])==d)
    pick=max(cands,key=score); used.add(pick['i'])
    codes=name2code.get(k[3].upper().strip(),set())
    truth[pick['i']]={'party':k[3],'codes':sorted(codes),'bills':g['bills'],'vno':k[1],'ref':k[2],'ledger_date':g['date'],'ambiguous':len(cands)>1}
print('credits with ledger truth:',len(truth),'of',len(cr),' (ledger covers to 10 Dec only)')
print('truth party found in OS master by exact name:',sum(1 for t in truth.values() if t['codes']),'/',len(truth))
json.dump({str(k):v for k,v in truth.items()},open('truth.json','w'))
# evaluate project matcher on credits with truth
ok=bad=none=0; errs=[]; meth=Counter()
for i,t in truth.items():
    c=cr[i]
    company=P.extract_company(c['particulars']) if hasattr(P,'extract_company') else None
    comp=company[0] if isinstance(company,tuple) else company
    m=P.match_customer(comp,customers,index,master_names=[],aliases={},narration=c['particulars'])
    if not m: none+=1; errs.append((c['particulars'][:70],comp,t['party'])); continue
    meth[m['_matchMethod']]+=1
    if m['id'] in t['codes'] or m['name'].upper()==t['party'].upper(): ok+=1
    else: bad+=1; errs.append(('WRONG '+c['particulars'][:60],m['name'],t['party']))
n=ok+bad+none
print(f'project name matcher vs ledger: correct {ok} ({ok/n:.1%})  wrong {bad} ({bad/n:.1%})  unmatched {none} ({none/n:.1%})',dict(meth))
import random; random.seed(3)
for e in random.sample(errs,min(25,len(errs))): print(e)
