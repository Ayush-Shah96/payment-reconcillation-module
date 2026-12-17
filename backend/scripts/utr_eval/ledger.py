import openpyxl, re, glob, datetime as dt, json
def parse_ledger(path, bank):
    ws=openpyxl.load_workbook(path,data_only=True).active
    out=[]; cur=None
    for r in ws.iter_rows(values_only=True):
        brn,typ,num,date,part,chq,debit,credit,bal,_=(list(r)+[None]*10)[:10]
        if typ and isinstance(date,dt.datetime):
            cur={"bank":bank,"type":typ,"vno":str(num),"date":date.date(),"party":str(part).strip(),"ref":str(chq).strip() if chq else "","debit":debit or 0,"credit":credit or 0,"bills":[],"note":[]}
            out.append(cur)
        elif cur and part and isinstance(part,str):
            t=part.strip()
            if t.startswith("(Account Branch"): cur["branch"]=t.strip("()").split(":")[-1].strip()
            else:
                for m in re.finditer(r"Ag\.Bill No\.\s*([A-Z]+-[A-Z]+-[A-Z0-9]+|[A-Z0-9\-]+)",t): cur["bills"].append(m.group(1))
                if "ON AC" in t.upper() or "ADV" in t.upper(): cur["note"].append(t)
    return out
if __name__=="__main__":
    from collections import Counter
    allr=[]
    for f in sorted(glob.glob("led_*.xlsx")):
        b=f[4:-5]; rows=parse_ledger(f,b); allr+=rows
        c=Counter(r["type"] for r in rows)
        print(b,len(rows),dict(c), "debit",round(sum(float(r['debit']) for r in rows)/1e7,2),"cr",round(sum(float(r['credit']) for r in rows)/1e7,2))
    json.dump([{**r,"date":str(r["date"]),"debit":float(r["debit"]),"credit":float(r["credit"])} for r in allr],open("ledger.json","w"))
    for t in ("BRE","BPE","JOV","CRE"):
        ex=[r for r in allr if r["type"]==t][:3]
        for e in ex: print(t,e)
