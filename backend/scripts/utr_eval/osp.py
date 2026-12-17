import openpyxl,glob,re,datetime as dt,pickle
from collections import Counter
def D(x): return x.date() if isinstance(x,dt.datetime) else None
def parse_os(path):
    ws=openpyxl.load_workbook(path,data_only=True,read_only=True).active
    asof=None; rows=[]; t=None
    for r in ws.iter_rows(values_only=True):
        r=list(r)+[None]*22
        if isinstance(r[0],str) and r[0].startswith('Invoice Wise'):
            m=re.search(r'(\d\d)/(\d\d)/(\d{4})',r[0]); asof=dt.date(int(m[3]),int(m[2]),int(m[1]))
        if t is None and any(isinstance(x,str) and x.strip()=='Type' for x in r):
            t=[i for i,x in enumerate(r) if isinstance(x,str) and x.strip()=='Type'][0]; continue
        if t is None or r[0] not in ('GUJ','MAH'): continue
        rows.append({'branch':r[0],'code':str(r[1]).strip(),'party':str(r[2]).strip(),'type':r[t],'no':str(r[t+1]).strip(),'date':D(r[t+2]),
          'salesman':(r[t+5] or '').strip() if isinstance(r[t+5],str) else '', 'due':D(r[t+7]),'doc_amt':r[t+9],'pending':r[t+10]})
    return asof,rows
if __name__=="__main__":
    snaps={}
    for f in sorted(glob.glob('os/*.xlsx')):
        a,rows=parse_os(f); snaps[a]=rows
        print(a,len(rows),dict(Counter(r['type'] for r in rows)),'net',round(sum(float(r['pending'] or 0) for r in rows)/1e7,2),'cr')
    pickle.dump(snaps,open('os.pkl','wb'))
