import openpyxl,re,datetime as dt,json
from collections import Counter
def num(x):
    if x is None: return None
    if isinstance(x,(int,float)): return float(x)
    s=re.sub(r'[^\d.\-]','',str(x)); 
    try: return float(s) if s else None
    except: return None
def pdate(x):
    if isinstance(x,dt.datetime): return x.date()
    m=re.search(r'(\d{1,2})[./](\d{1,2})[./](\d{2,4})',str(x or ''))
    if not m: return None
    y=int(m[3]); y+=2000 if y<100 else 0
    return dt.date(y,int(m[2]),int(m[1]))
ws=openpyxl.load_workbook((__import__('sys').argv[1] if len(__import__('sys').argv)>1 else 'voucher_sheet.xlsx'),data_only=True)['Sheet2']
blocks=[];cur=None;cols=None
for r in ws.iter_rows(values_only=True):
    r=list(r)+[None]*10
    if all(v is None for v in r): continue
    txt=[str(v).strip().upper() if v is not None else '' for v in r]
    if 'PARTY NAME' in txt: cols=txt; continue
    hd=[(i,v) for i,v in enumerate(r) if pdate(v) and i<2]
    if hd and any('BANK' in t for t in txt):
        i=hd[0][0]; cur={'date':pdate(r[i]),'by':str(r[i+1]).strip(),'bank':str(r[i+3]).strip(),'mode':str(r[i+4]).strip(),'lines':[]}; blocks.append(cur); continue
    if cur is not None and cols and 'CD NO' in cols:
        d=dict(zip(cols,r)); cd=d.get('CD NO')
        if isinstance(cd,(int,float)) or (cd is not None and str(cd).strip().isdigit()):
            bill=str(d.get('BILL NO') or '').strip()
            cur['lines'].append({'code':str(int(float(cd))),'party':str(d.get('PARTY NAME')).strip(),'bill':bill,'bill_date':pdate(d.get('BILL DATE')) if d.get('BILL DATE') else None,
              'bill_amt':num(d.get('BILL AMT')),'tds_base':num(d.get('01 % TDS ON AMOUNT')),'tds':num(d.get('TDS DEDUCTED')),'recd':num(d.get('RTGS RECD AMT'))})
print('blocks',len(blocks),'lines',sum(len(b['lines']) for b in blocks))
L=[l for b in blocks for l in b['lines']]
onacc=[l for l in L if l['bill'].upper().startswith('ON ACC')]
print('ON ACC lines',len(onacc),round(sum(l['recd'] or 0 for l in onacc)/1e7,2),'cr of',round(sum(l['recd'] or 0 for l in L)/1e7,2))
bills=[l for l in L if not l['bill'].upper().startswith('ON ACC')]
withtds=[l for l in bills if l['tds']]
print('bill lines',len(bills),'with TDS',len(withtds), 'distinct parties with TDS',len({l['party'] for l in withtds}),'of',len({l['party'] for l in bills}))
bad=0
for l in withtds:
    exp=(l['bill_amt'] or 0)/1.18*0.001
    if abs((l['tds'] or 0)-exp)>1.5 and abs((l['tds'] or 0)-(l['bill_amt'] or 0)*0.001)>1.5: bad+=1
print('TDS formula bill/1.18*0.1% exact for',len(withtds)-bad,'of',len(withtds))
print('recd = bill - tds:', sum(1 for l in withtds if abs((l['bill_amt'] or 0)-l['tds']-(l['recd'] or 0))<1.5),'/',len(withtds))
print(Counter(b['by'] for b in blocks),Counter(b['bank'] for b in blocks),Counter(b['mode'][:4] for b in blocks))
# bills-lines per block
print('multi-bill receipts',sum(1 for b in blocks if len(b['lines'])>1),'of',len(blocks))
json.dump([{**b,'date':str(b['date']),'lines':[{**l,'bill_date':str(l['bill_date']) if l['bill_date'] else None} for l in b['lines']]} for b in blocks],open('vouchers.json','w'))
