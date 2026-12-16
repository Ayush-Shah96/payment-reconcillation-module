import os, sys, json
os.environ["DATABASE_URL"] = os.environ.get("SALES_TEST_DATABASE_URL", "postgresql+psycopg://claude:claude@127.0.0.1:5432/corp_test")
os.environ["SECRET_KEY"] = "test-secret-key-for-sales-module-tests-1234567890"
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))
from fastapi import FastAPI
from fastapi.testclient import TestClient
from config.security import create_token
from apps.sales.routes import router
app = FastAPI(); app.include_router(router, prefix="/api")
c = TestClient(app)
U = {"hiten": "cmrnkq7eq000d04jr0d006olm", "dharmesh": "cmp6pbxiu000004l4hql8tppw"}
H = lambda n: {"Authorization": "Bearer " + create_token(U[n], "x")}
out = {}
out["/api/sales/boot|hiten"] = c.get("/api/sales/boot", headers=H("hiten")).json()
out["/api/sales/boot|dharmesh"] = c.get("/api/sales/boot", headers=H("dharmesh")).json()
for key, url in {"lb": "/api/sales/leaderboard?period=day", "series": "/api/sales/series?period=week",
                 "offers": "/api/sales/admin/offers?from=2026-11-01&to=2026-12-16",
                 "byp": "/api/sales/admin/by-salesperson?period=day", "team": "/api/sales/admin/team-table?bucket=week",
                 "person": "/api/sales/admin/person/" + U["hiten"]}.items():
    out[key] = c.get(url, headers=H("dharmesh")).json()
d = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "frontend", "src", "test", "fixtures")); os.makedirs(d, exist_ok=True)
json.dump(out, open(d + "/fixtures.json", "w"), default=str)
print({k: (len(v.get("customers", [])) if isinstance(v, dict) else "?") for k, v in out.items()})
