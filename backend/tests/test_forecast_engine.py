"""End-to-end tests for the daily-outstanding forecast engine.

WARNING: uploads and writes go to the database named in TEST_DATABASE_URL.
Use a throwaway copy of the database, never the live one.

Run from the backend folder:
  TEST_DATABASE_URL=postgresql+psycopg://USER:PASS@HOST:5432/TEST_DB python tests/test_forecast_engine.py
"""
import os, io, sys, json
if not os.environ.get("TEST_DATABASE_URL"):
    if __name__ == "__main__":
        raise SystemExit("Set TEST_DATABASE_URL to a throwaway database copy.")
    import pytest
    pytest.skip("Set TEST_DATABASE_URL to a throwaway database copy to run forecast integration checks.", allow_module_level=True)
os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, BACKEND); os.chdir(BACKEND)
from datetime import datetime
from openpyxl import Workbook
from sqlalchemy import create_engine, text
from fastapi.testclient import TestClient
from config.security import create_token
import main

eng = create_engine(os.environ["DATABASE_URL"])
results = []
def check(label, got, want):
    ok = (got == want) or (isinstance(want, float) and got is not None and abs(got - want) < 0.5)
    results.append(ok)
    print(("PASS" if ok else "FAIL"), label, "got=", got, "want=", want)

with eng.begin() as c:
    c.execute(text("""INSERT INTO public."User" (id,name,username,role,"isActive","createdAt","updatedAt")
        VALUES ('e-admin','Engine Admin','e_admin','ADMIN',true,now(),now()) ON CONFLICT (id) DO NOTHING"""))
    c.execute(text("""INSERT INTO public."User" (id,name,username,alias,role,"isActive","createdAt","updatedAt")
        VALUES ('e-meena','Meena','e_meena','Meena','SALESMAN',true,now(),now()) ON CONFLICT (id) DO NOTHING"""))
ADMIN = {"Authorization": "Bearer " + create_token("e-admin", "ADMIN", 0)}
MEENA = {"Authorization": "Bearer " + create_token("e-meena", "SALESMAN", 0)}
client = TestClient(main.app)

def xlsx(headers, rows):
    wb = Workbook(); ws = wb.active; ws.append(headers)
    for r in rows: ws.append(r)
    buf = io.BytesIO(); wb.save(buf); buf.seek(0); return buf

D = lambda s: datetime.strptime(s, "%Y-%m-%d")
OUT_HEADERS = ["Customer Name", "Invoice No", "Invoice Amount", "Outstanding Amount", "Invoice Date", "Due Date", "As On Date", "Salesman"]
def outstanding_day(as_on, lines):
    rows = [[c, inv, amt, os_, D("2026-10-01"), D(due), D(as_on), sm] for (c, inv, amt, os_, due, sm) in lines]
    f = xlsx(OUT_HEADERS, rows)
    r = client.post("/api/upload", files={"file": (f"outstanding-{as_on}.xlsx", f, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}, headers=ADMIN)
    return r.status_code, (r.json() if r.content else {})

# Customer average days Excel: Alpha 10 days; Beta uses the 15-day fallback.
f = xlsx(["Customer Name", "Average delay Date (time taken to pay after due date)"], [["Alpha Traders", 10]])
r = client.post("/api/master-data/customer-average-payment-days", files={"file": ("avg.xlsx", f, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}, headers=ADMIN)
check("avg-days excel uploads", r.status_code, 200)

A, B, D_, F, E = ("Alpha Traders", "INV-A"), ("Alpha Traders", "INV-B"), ("Beta Foods", "INV-D"), ("Alpha Traders", "INV-F"), ("Alpha Traders", "INV-E")
s1, m1 = outstanding_day("2026-11-01", [
    (A[0], A[1], 1000, 1000, "2026-11-05", "Ravi"), (B[0], B[1], 500, 500, "2026-11-10", "Ravi"),
    (D_[0], D_[1], 800, 800, "2026-11-03", "Meena"), (F[0], F[1], 400, 400, "2026-10-20", "Ravi")])
check("day 1 upload ok", s1, 200)
s2, m2 = outstanding_day("2026-11-02", [
    (B[0], B[1], 500, 300, "2026-11-10", "Ravi"), (D_[0], D_[1], 800, 800, "2026-11-03", "Meena"),
    (F[0], F[1], 400, 400, "2026-10-20", "Ravi")])
check("day 2 upload ok", s2, 200)
s3, m3 = outstanding_day("2026-11-03", [
    (D_[0], D_[1], 800, 800, "2026-11-03", "Meena"), (F[0], F[1], 400, 400, "2026-10-20", "Ravi"),
    (E[0], E[1], 700, 700, "2026-11-20", "Ravi")])
check("day 3 upload ok", s3, 200)

def daily(headers=ADMIN, month="2026-11"):
    r = client.get(f"/api/forecast/daily?month={month}", headers=headers); assert r.status_code == 200, r.text
    return {d["date"]: d for d in r.json()["days"]}

days = daily()
def day(n): return days[f"2026-11-{n:02d}"]
check("Nov 1 due (upload, nothing due)", day(1)["dueAmount"], 0)
with eng.connect() as _c:
    _rec = _c.execute(text("""SELECT COALESCE(SUM(amount),0) FROM public."Payment" WHERE source='SNAPSHOT_INFERRED' AND "paymentDate"::date = DATE '2026-11-01'""")).scalar()
check("Nov 1 collected = recorded payments that day (no earlier upload)", day(1)["collectedAmount"], round(float(_rec)) if float(_rec) else 0)
check("Nov 2 collected = A 1000 + B fell 200", day(2)["collectedAmount"], 1200)
check("Nov 2 forecast = F expected today", day(2)["forecastAmount"], 400)
check("Nov 3 due = D 800 due that day", day(3)["dueAmount"], 800)
check("Nov 3 collected = B 300 disappeared", day(3)["collectedAmount"], 300)
check("Nov 3 forecast = 0 (F was forecast once, on 2 Nov, when it first became late)", day(3)["forecastAmount"], 0)
check("Nov 4 due is an estimate (no upload that day)", day(4)["dueEstimated"], True)
check("Nov 4 forecast = 0 (F is not forecast again)", day(4)["forecastAmount"], 0)
check("Nov 15 forecast (E is due 30 Nov, not 15)", day(15)["forecastAmount"], 0)
check("Nov 18 forecast = Beta 800 (3 Nov due + 15-day default)", day(18)["forecastAmount"], 800)
check("Nov 30 forecast = E 700 (20 Nov + 10 days)", day(30)["forecastAmount"], 700)
check("Nov 1 forecast rebuilt from database (F first became late on 31 Oct, so none on 1 Nov)", day(1)["forecastAmount"], 0)
check("Nov 1 forecast flagged as an estimate", day(1)["forecastEstimated"], True)

mon = client.get("/api/analytics/forecast", headers=ADMIN).json()["rows"]
nov = next(r for r in mon if r["month"] == "Nov 26")
check("Monthly Nov Due = sum of daily Due", nov["outstanding"], round(sum(d["dueAmount"] or 0 for k, d in days.items() if k.startswith("2026-11"))))
check("Monthly Nov Collected = sum of daily Collected", nov["collected"], round(sum(d["collectedAmount"] or 0 for k, d in days.items() if k.startswith("2026-11"))))
check("Monthly Nov Forecast = sum of daily Forecast", nov["forecast"], round(sum(d["forecastAmount"] or 0 for k, d in days.items() if k.startswith("2026-11"))))

# Reads must not write.
def counts():
    with eng.connect() as c:
        return tuple(c.execute(text(q)).scalar() for q in [
            'SELECT count(*) FROM public."OutstandingLedger"', 'SELECT count(*) FROM public."Payment"',
            'SELECT count(*) FROM public."Invoice"', 'SELECT count(*) FROM public."AppSetting"',
            'SELECT count(*) FROM public."CollectionsForecastRun"'])
before = counts()
for _ in range(3):
    daily(); client.get("/api/analytics/forecast", headers=ADMIN)
check("reads do not write (rows unchanged)", counts(), before)

# Salesman scope: Meena only sees Beta Foods, which uses the 15-day fallback; Due and Collected remain scoped to her invoice.
md = daily(headers=MEENA)
check("Meena Nov 2 collected = 0 (her invoice unchanged)", md["2026-11-02"]["collectedAmount"], 0)
check("Meena Nov 3 due = 800", md["2026-11-03"]["dueAmount"], 800)
check("Meena Nov 3 collected = 0 (Beta still open)", md["2026-11-03"]["collectedAmount"], 0)
check("Meena Nov 4 forecast = 0 (Beta expected payment date has not arrived)", md["2026-11-04"]["forecastAmount"], 0)
check("Meena Nov 18 forecast = Beta 800 using 15-day fallback", md["2026-11-18"]["forecastAmount"], 800)

# Re-upload of 3 Nov without E: replaces that day only.
s3b, _ = outstanding_day("2026-11-03", [
    (D_[0], D_[1], 800, 800, "2026-11-03", "Meena"), (F[0], F[1], 400, 400, "2026-10-20", "Ravi")])
check("re-upload same date ok", s3b, 200)
with eng.connect() as c:
    n3 = c.execute(text('SELECT count(*) FROM public."OutstandingLedger" WHERE "asOn"=\'2026-11-03\'')).scalar()
check("re-upload replaces that day only (2 invoices left)", n3, 2)
days = daily()
check("after re-upload Nov 30 forecast = 0 (E gone)", day(30)["forecastAmount"], 0)
check("after re-upload Nov 3 collected still 300", day(3)["collectedAmount"], 300)

# Excel change: applies to the latest upload (Nov 3) only.
f = xlsx(["Customer Name", "Average delay Date (time taken to pay after due date)"], [["Alpha Traders", 20]])
r = client.post("/api/master-data/customer-average-payment-days", files={"file": ("avg2.xlsx", f, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}, headers=ADMIN)
check("Excel update ok", r.status_code, 200)
days = daily()
check("after Excel change Nov 9 forecast = F (400 due 20 days after 20 Oct)", day(9)["forecastAmount"], 400)
check("Nov 1 due unchanged by Excel change", day(1)["dueAmount"], 0)
check("Nov 2 collected unchanged by Excel change", day(2)["collectedAmount"], 1200)
print(f"\n{sum(results)}/{len(results)} checks passed")
