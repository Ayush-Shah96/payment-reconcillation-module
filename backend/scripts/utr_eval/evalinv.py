import sys,json,re,pickle,datetime as dt
sys.path.insert(0,__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)),'..','..'))
from collections import defaultdict,Counter
from apps.reconciliation import utrmap as U, matching as M
S=pickle.load(open('os.pkl','rb')); ds=sorted(S)
led=json.load(open('ledger.json')); cr=json.load(open('credits.json'))
for c in cr: c['amount']=float(c['amount'])
truth={int(k):v for k,v in json.load(open('truth.json')).items()}
D=lambda s: dt.date.fromisoformat(str(s)[:10])
def before(d):
    c=[x for x in ds if x<d]; return c[-1] if c else None
def pool_for(codes,d):
    sd=before(d)
    if not sd: return []
    out=[]
    for x in S[sd]:
        if x['type']=='INV' and x['code'] in codes and float(x['pending'] or 0)>0:
            out.append({'invoiceNumber':x['no'],'dueDate':str(x['due']) if x['due'] else None,'invoiceDate':str(x['date']) if x['date'] else None,
                        'outstanding':float(x['pending']),'invoiceAmount':float(x['doc_amt'] or x['pending']),'branch':x['branch']})
    return out
# build per-credit evaluation items in date order
items=[]
for i,t in truth.items():
    c=cr[i]; d=D(c['date'])
    nums=[]
    for b in t['bills']:
        m=re.match(r'INV-([A-Z]+)-([A-Z0-9]+)$',b)
        if m: nums.append(m[2])
    if not t['codes'] or not nums: continue
    items.append((d,i,t,nums))
items.sort(key=lambda x:(x[0],x[1]))
CUT=dt.date(2026,11,30)
hist=defaultdict(list)   # code -> history rows from the training period (before CUT)
for d,i,t,nums in items:
    if d>=CUT: continue
    codes=set(t['codes']); pool={p['invoiceNumber']:p for p in pool_for(codes,d)}
    # one ledger line per bill is not stored per amount here; approximate: single-bill credits only
    if len(nums)==1 and nums[0] in pool:
        p=pool[nums[0]]; hist[t['codes'][0]].append({'paid':cr[i]['amount'],'pending':p['outstanding'],'bill':p['invoiceAmount'],'due':p['dueDate'],'date':str(d)})
profiles={k:U.learn_profile(v) for k,v in hist.items()}
print('profiles learned for',len(profiles),'customers; TDS-habit:',sum(1 for p in profiles.values() if p['tds']),' flat:',sum(1 for p in profiles.values() if p['flatPct']),' early-rate:',sum(1 for p in profiles.values() if p.get('yearlyRate')))
def run(use_new,profile_on):
    res=Counter(); byconf=defaultdict(Counter)
    for d,i,t,nums in items:
        if d<CUT: continue
        codes=set(t['codes']); pool=pool_for(codes,d)
        if not pool or not all(n in {p['invoiceNumber'] for p in pool} for n in nums): res['truth_not_in_pool']+=1; continue
        amt=cr[i]['amount']
        if use_new:
            out=U.suggest_allocation(pool,amt,profile=profiles.get(t['codes'][0]) if profile_on else None,pay_date=d)
            got=set(out['picks']); conf=out['confidence']
        else:
            picks=M.best_case(pool,amt); got=set(picks); conf='HIGH' if picks else 'NONE'
        tr=set(nums)
        k='exact set' if got==tr else 'partial overlap' if got&tr else 'none suggested' if not got else 'wrong'
        res[k]+=1; byconf[conf][k]+=1
    return res,byconf
for name,args in (('OLD best_case (TDS 0.1% now, no profile, no scenarios)',(False,False)),('NEW engine, no learned profile',(True,False)),('NEW engine + learned customer profile',(True,True))):
    res,bc=run(*args); n=sum(v for k,v in res.items() if k!='truth_not_in_pool')
    print('\n'+name,'  evaluated',n,'(skipped',res['truth_not_in_pool'],'truth invoice not in OS pool)')
    for k in ('exact set','partial overlap','wrong','none suggested'): print(f'   {k:16s}{res[k]:5d}  {res[k]/n:6.1%}')
    for c in ('HIGH','MEDIUM','LOW','NONE'):
        if bc[c]: t=sum(bc[c].values()); print(f'   conf {c:6s} n={t:4d}  correct {bc[c]["exact set"]/t:6.1%}')

print('\n--- why the engine cannot decide (NEW + profile, LOW/NONE only) ---')
why=Counter(); ex=defaultdict(list)
for d,i,t,nums in items:
    if d<CUT: continue
    codes=set(t['codes']); pool=pool_for(codes,d)
    if not pool or not all(n in {p['invoiceNumber'] for p in pool} for n in nums): continue
    amt=cr[i]['amount']; out=U.suggest_allocation(pool,amt,profile=profiles.get(t['codes'][0]),pay_date=d)
    if out['confidence'] in('HIGH','MEDIUM'): continue
    tr=[p for p in pool if p['invoiceNumber'] in nums]; tot=sum(p['outstanding'] for p in tr)
    r=amt/tot
    if out['alternatives']: k='several combinations fit (ambiguous)'
    elif r<0.985: k=f'part payment: credit is {r:.0%} of the invoice(s) it paid'
    elif r<0.999: k='short by 0.1%-1.5% (discount / unusual deduction)'
    elif r<=1.0005: k='amount fits but search did not find it (limit)'
    else: k='credit more than the invoices (advance / on account / adjustment)'
    if k.startswith('part'): k='part payment (credit < 98.5% of invoices)'
    why[k]+=1; ex[k].append((t['party'][:22],round(amt),round(tot),nums[:3],len(pool)))
for k,v in why.most_common(): print(f'{v:4d}  {k}')
for k in why:
    print(k); [print('     ',e) for e in ex[k][:3]]

print('\n--- accuracy by rule (NEW + profile) ---')
byr=defaultdict(Counter)
for d,i,t,nums in items:
    if d<CUT: continue
    codes=set(t['codes']); pool=pool_for(codes,d)
    if not pool or not all(n in {p['invoiceNumber'] for p in pool} for n in nums): continue
    out=U.suggest_allocation(pool,cr[i]['amount'],profile=profiles.get(t['codes'][0]),pay_date=d)
    k=(out['confidence'],out['rule'][:60]); byr[k]['n']+=1; byr[k]['ok']+= set(out['picks'])==set(nums)
for k,v in sorted(byr.items()): print(f'{k[0]:7s}{k[1]:62s} n={v["n"]:4d} correct {v["ok"]/v["n"]:6.1%}')
