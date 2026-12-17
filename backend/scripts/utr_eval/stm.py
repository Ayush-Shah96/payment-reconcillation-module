import sys,glob,json,io
sys.path.insert(0,__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)),'..','..'))
from apps.reconciliation import banks
import pandas as pd, xlrd, openpyxl
def grids(path):
    if path.endswith('.xls'):
        wb=xlrd.open_workbook(path)
        for sh in wb.sheets():
            yield sh.name,[sh.row_values(r) for r in range(sh.nrows)]
    else:
        wb=openpyxl.load_workbook(path,data_only=True)
        for ws in wb: yield ws.title,[list(r) for r in ws.iter_rows(values_only=True)]
credits=[];lines=[]
for f in sorted(glob.glob('stmts/*')):
    for name,g in grids(f):
        res=banks.parse_statement(g,f)
        print(f,name,res.get('bank'),res.get('rows'),len(res['credits']),res.get('debits'),res.get('warnings'))
        credits+=res['credits']; lines+=res['lines']
def ser(x): return json.loads(json.dumps(x,default=str))
json.dump(ser(credits),open('credits.json','w')); json.dump(ser(lines),open('lines.json','w'))
df=pd.DataFrame(credits); print(df.groupby('bank').agg(n=('amount','count'),amt=('amount','sum'),d0=('date','min'),d1=('date','max')))
print(df.head(8).to_string())
