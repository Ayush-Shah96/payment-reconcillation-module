"""Sales Tracker tests. Run against a DEDICATED test database: these tests delete and insert sales rows.
Set SALES_TEST_DATABASE_URL; run setup_test_db.sql and the sales migrations first (see SALES_MODULE.md)."""
import os, sys, json
os.environ["DATABASE_URL"] = os.environ.get("SALES_TEST_DATABASE_URL", "postgresql+psycopg://claude:claude@127.0.0.1:5432/corp_test")
os.environ["SECRET_KEY"] = "test-secret-key-for-sales-module-tests-1234567890"
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))
sys.path.insert(0, os.path.dirname(__file__))
from _reset import reset
reset(os.environ["DATABASE_URL"])
from fastapi import FastAPI
from fastapi.testclient import TestClient
from config.security import create_token
from apps.sales.routes import router

app = FastAPI(); app.include_router(router, prefix="/api")
c = TestClient(app, raise_server_exceptions=True)
U = {"aashil":"cmp43s0r30000tkrdylrnuie6","dharmesh":"cmp6pbxiu000004l4hql8tppw","hiten":"cmrnkq7eq000d04jr0d006olm",
     "umang":"cmrnkq3uk000104jr3o7z7w4z","keval":"cmrnkq45c000204jr9ivhxybc"}
def H(name): return {"Authorization": "Bearer " + create_token(U[name], "x")}
fails = []
def check(label, cond, extra=""):
    print(("PASS " if cond else "FAIL ") + label + ("" if cond else f"  -> {extra}"))
    if not cond: fails.append(label)

# 1 auth & access
r = c.get("/api/sales/boot", headers={"Authorization": "Bearer bad"}); check("bad token rejected", r.status_code == 401, r.status_code)
r = c.get("/api/sales/boot", headers=H("hiten")); check("salesperson boot 200", r.status_code == 200, (r.status_code, r.text[:300]))
hb = r.json()
check("salesperson sees only own customers", all(x["salesperson_id"] == U["hiten"] for x in hb["customers"]) and len(hb["customers"]) > 0, len(hb["customers"]))
check("salesperson has scorecard", hb["scorecard"] is not None and "streak" in hb["scorecard"], hb.get("scorecard"))
check("boot has rules and template", hb["rules"]["offer_days"] == 15 and "{product}" in hb["template"]["subject"], hb["rules"])
ab = c.get("/api/sales/boot", headers=H("dharmesh")).json()
check("admin sees all customers", len(ab["customers"]) == 221, len(ab["customers"]))
check("admin has no scorecard", ab["scorecard"] is None)
sb = c.get("/api/sales/boot", headers=H("aashil")).json()
check("super admin sees real average (not raised)", sb["company_average"]["offers"] != ab["company_average"]["offers"] or sb["company_average"]["offers"] == 0,
      (sb["company_average"], ab["company_average"]))
check("non-super average is raised by 4", round(ab["company_average"]["offers"] - sb["company_average"]["offers"]) == 4 or sb["company_average"]["offers"]==0, (ab["company_average"], sb["company_average"]))

# 2 entries
mine = hb["customers"][0]["id"]; other = next(x["id"] for x in ab["customers"] if x["salesperson_id"] == U["umang"])
r = c.post("/api/sales/entries", json={"customer_id": other, "offered": True}, headers=H("hiten")); check("cannot save other's customer", r.status_code == 403, r.status_code)
r = c.post("/api/sales/entries", json={"customer_id": mine, "offered": True}, headers=H("dharmesh")); check("admin cannot save entries", r.status_code == 403, r.status_code)
r = c.post("/api/sales/entries", json={"customer_id": mine, "offered": True}, headers=H("hiten")); check("offer saved", r.status_code == 200 and r.json()["offered"], r.text)
r = c.post("/api/sales/entries", json={"customer_id": mine, "offered": True, "lines":[{"product":"C9","qty":"","rate":"","deliver":"Kandla"}]}, headers=H("hiten"))
check("sold line with blank qty/rate allowed", r.status_code == 200 and r.json()["sold"], r.text)
r = c.post("/api/sales/entries", json={"customer_id": mine, "lines":[{"product":"MX","qty":"abc"}]}, headers=H("hiten")); check("non-numeric qty rejected", r.status_code == 400, r.status_code)
r = c.post("/api/sales/entries", json={"customer_id": mine, "lines":[{"product":"MX","qty":"5","rate":"-1"}]}, headers=H("hiten")); check("negative rate rejected", r.status_code == 400, r.status_code)
r = c.post("/api/sales/entries", json={"customer_id": mine, "lines":[{"product":"C9","qty":"2.5","rate":"80","deliver":"Kandla","pay":"45","freight":"E"}]}, headers=H("hiten")); check("full sold line saved", r.status_code == 200, r.text)
hb = c.get("/api/sales/boot", headers=H("hiten")).json()
row = next(o for o in hb["offers_today"] if o["customer_id"] == mine)
check("product code C9 mapped to name", row["lines"][0]["product"] == "SOLVENT C-9", row["lines"])
check("value in crore computed (2.5*1000*80/1e7=0.02)", abs(row["value_crore"] - 0.02) < 1e-6, row["value_crore"])
check("sold appears in boot", row["sold"] is True)
r = c.post("/api/sales/entries", json={"customer_id": mine, "offered": False}, headers=H("hiten")); check("untick with no lines clears offer", r.status_code == 200 and r.json()["offered"] is False, r.text)
hb = c.get("/api/sales/boot", headers=H("hiten")).json()
check("cleared offer gone from today", not any(o["customer_id"] == mine for o in hb["offers_today"]))

# 3 email offer, confirm, unconfirm
r = c.post(f"/api/sales/customers/{mine}/offer-email", json={"items":[{"product":"C9","qty":"1","rate":"70"}],"to":"a@x.com","subject":"Offer"}, headers=H("hiten"))
check("email marks offered with quote", r.status_code == 200, r.text)
hb = c.get("/api/sales/boot", headers=H("hiten")).json()
check("offered via email is in today list", any(o["customer_id"] == mine for o in hb["offers_today"]))
r = c.post("/api/sales/day/confirm", headers=H("hiten")); check("confirm day", r.status_code == 200)
check("day shows confirmed", c.get("/api/sales/boot", headers=H("hiten")).json()["day_confirmed"] is not None)
c.post("/api/sales/entries", json={"customer_id": mine, "offered": True}, headers=H("hiten"))
check("change after confirm unconfirms day", c.get("/api/sales/boot", headers=H("hiten")).json()["day_confirmed"] is None)

# 4 meetings, drafts, template, prefs, details
r = c.post("/api/sales/meetings", json={"customer_id": mine}, headers=H("hiten")); check("meeting logged", r.status_code == 200)
r = c.post("/api/sales/meetings", json={"customer_id": other}, headers=H("hiten")); check("meeting on other customer refused", r.status_code == 403)
r = c.post("/api/sales/meetings", json={"customer_id": other}, headers=H("dharmesh")); check("admin can log meeting for any", r.status_code == 200)
r = c.put("/api/sales/draft", json={"data":{mine:{"sold":True,"qty":"3"}}}, headers=H("hiten")); check("draft saved", r.status_code == 200)
check("draft restored on boot", c.get("/api/sales/boot", headers=H("hiten")).json()["draft"][mine]["qty"] == "3")
r = c.put("/api/sales/template", json={"subject":"S {product}","cc":"x@y.com","body":"B {contact}","signature":"Sig"}, headers=H("hiten")); check("template saved", r.status_code == 200)
check("template returned on boot", c.get("/api/sales/boot", headers=H("hiten")).json()["template"]["body"] == "B {contact}")
r = c.put("/api/sales/prefs", json={"hide_intro": True, "photo": "data:image/png;base64,AAAA"}, headers=H("hiten")); check("prefs saved", r.status_code == 200)
r = c.put("/api/sales/prefs", json={"photo": "http://evil"}, headers=H("hiten")); check("non-image photo rejected", r.status_code == 400)
r = c.patch(f"/api/sales/customers/{mine}/details", json={"to":"buyer@x.com","contact":"Mr Shah","pay":"30 days","deliver":"Kandla"}, headers=H("hiten"))
check("salesperson edits own customer details", r.status_code == 200, r.text)
r = c.patch(f"/api/sales/customers/{other}/details", json={"to":"z@x.com"}, headers=H("hiten")); check("salesperson cannot edit other's customer", r.status_code == 403)

# 5 admin customers
r = c.patch(f"/api/sales/customers/{mine}", json={"is_star": True}, headers=H("hiten")); check("salesperson cannot star", r.status_code == 403)
r = c.patch(f"/api/sales/customers/{mine}", json={"is_star": True, "salesperson_id": U["umang"]}, headers=H("dharmesh")); check("admin star + reassign", r.status_code == 200, r.text)
r = c.patch(f"/api/sales/customers/{mine}", json={"salesperson_id": U["dharmesh"]}, headers=H("dharmesh")); check("owner must be a salesperson", r.status_code == 400)
r = c.patch(f"/api/sales/customers/{mine}", json={"is_ignored": True}, headers=H("dharmesh")); check("admin ignore", r.status_code == 200)
ab = c.get("/api/sales/boot", headers=H("dharmesh")).json()
cu = next(x for x in ab["customers"] if x["id"] == mine)
check("ignored customer never overdue", cu["overdue_offer"] is False and cu["overdue_meet"] is False, cu)
r = c.patch(f"/api/sales/customers/{mine}", json={"is_ignored": False}, headers=H("dharmesh"))
r = c.post("/api/sales/customers", json={"name":"Acme Test Ltd","salesperson_id":U["keval"]}, headers=H("dharmesh")); check("add customer", r.status_code == 200, r.text)
r = c.post("/api/sales/customers", json={"name":"ACME TEST PVT LIMITED"}, headers=H("dharmesh")); check("duplicate name refused (409)", r.status_code == 409, r.status_code)
rows = [{"Customer":"NEW CO LTD","Salesperson":"Umang","Email":"a@b.com, c@d.com","Star":"Yes"},
        {"Customer":"ACME TEST LTD","Salesperson":"Umang"},
        {"Customer":"GHOST CO","Salesperson":"Nobody"},
        {"Customer":"","Salesperson":"Umang"}]
pv = c.post("/api/sales/customers/import", json={"rows": rows, "apply": False}, headers=H("dharmesh")).json()
check("import preview classifies rows", pv["counts"] == {"new":1,"moved":1,"skipped":2}, pv["counts"])
check("import preview does not write", not any(x["name"]=="NEW CO LTD" for x in c.get("/api/sales/boot", headers=H("dharmesh")).json()["customers"]))
ap = c.post("/api/sales/customers/import", json={"rows": rows, "apply": True}, headers=H("dharmesh")).json()
check("import applied", ap["applied"] and ap["counts"]["new"] == 1)
check("imported star + email saved", any(x["name"]=="NEW CO LTD" and x["is_star"] and x["email_to"] for x in c.get("/api/sales/boot", headers=H("dharmesh")).json()["customers"]))

# 6 reports & charts
r = c.get("/api/sales/admin/offers", headers=H("hiten")); check("salesperson cannot read admin offers", r.status_code == 403)
r = c.get("/api/sales/admin/offers", headers=H("dharmesh")); check("admin offers 200", r.status_code == 200 and "rows" in r.json(), r.text[:200])
for p in ["day","week","month","quarter","year","all"]:
    r = c.get(f"/api/sales/admin/by-salesperson?period={p}", headers=H("dharmesh")); check(f"by-salesperson {p}", r.status_code == 200, r.text[:200])
for b in ["day","week","month","quarter","year","since"]:
    r = c.get(f"/api/sales/admin/team-table?bucket={b}", headers=H("dharmesh")); ok = r.status_code == 200
    cols = r.json()["columns"] if ok else []
    exp = {"day":12,"week":12,"month":12,"quarter":8,"year":5,"since":1}[b]
    check(f"team-table {b} has {exp} columns", ok and len(cols) == exp, (r.status_code, len(cols)))
for p in ["day","week","month","quarter","year","since"]:
    r = c.get(f"/api/sales/leaderboard?period={p}", headers=H("hiten")); check(f"leaderboard {p} blocked for salesperson", r.status_code == 403, r.text[:150])
    r = c.get(f"/api/sales/leaderboard?period={p}", headers=H("dharmesh")); check(f"leaderboard {p} for admin", r.status_code == 200 and "rows" in r.json(), r.text[:150])
for p in ["week","month","quarter","year","since"]:
    r = c.get(f"/api/sales/series?period={p}", headers=H("hiten")); check(f"series {p}", r.status_code == 200 and len(r.json()["labels"]) > 0, r.text[:150])
body = c.get("/api/sales/series?period=week", headers=H("hiten")).json()
check("series shows a salesperson only their own line", list(body["offered"]) == [U["hiten"]] and list(body["sold"]) == [U["hiten"]] and list(body["names"]) == [U["hiten"]], list(body["names"]))
check("salesperson scorecard has no rank", "rank" not in c.get("/api/sales/boot", headers=H("hiten")).json()["scorecard"])
r = c.get("/api/sales/admin/person/" + U["umang"], headers=H("dharmesh")); check("admin person scorecard", r.status_code == 200 and "streak" in r.json()["scorecard"], r.text[:200])
r = c.get("/api/sales/admin/person/" + U["dharmesh"], headers=H("dharmesh")); check("admin person of non-salesperson 404", r.status_code == 404)

print("\nFAILURES:", fails if fails else "none")
