"""Sales Tracker tests. Run against a DEDICATED test database: these tests delete and insert sales rows.
Set SALES_TEST_DATABASE_URL; run setup_test_db.sql and the sales migrations first (see SALES_MODULE.md)."""
import os, sys
os.environ["DATABASE_URL"] = os.environ.get("SALES_TEST_DATABASE_URL", "postgresql+psycopg://claude:claude@127.0.0.1:5432/corp_test")
os.environ["SECRET_KEY"] = "test-secret-key-for-sales-module-tests-1234567890"
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))
sys.path.insert(0, os.path.dirname(__file__))
from datetime import timedelta
from sqlalchemy import text
from _reset import reset
reset(os.environ["DATABASE_URL"])
from infrastructure.database.session import SessionLocal
from apps.sales import rules as R
db = SessionLocal(); fails = []
def check(label, cond, extra=""):
    print(("PASS " if cond else "FAIL ") + label + ("" if cond else f"  -> {extra}"))
    if not cond: fails.append(label)

t = R.today()
start = t - timedelta(days=24)
db.execute(text("UPDATE sales_settings SET history_start=:s WHERE id=1"), {"s": start})
db.execute(text("DELETE FROM sales_offer")); db.commit()   # clean slate for the scenario
db.execute(text("DELETE FROM sales_customer WHERE name LIKE 'RULE TEST%'")); db.commit()
people = [p["id"] for p in R.salespeople(db)]
hiten = next(p["id"] for p in R.salespeople(db) if p["name"] == "Hiten")
custs = [r[0] for r in db.execute(text("SELECT id FROM sales_customer WHERE active ORDER BY id")).all()]
days = [d for d in R.daterange(start, t - timedelta(days=1)) if R.is_working(d)]
rolling = {}
def add(sp, d, n, offset):
    for i in range(n):
        cid = custs[(offset + i) % len(custs)]
        db.execute(text("INSERT INTO sales_offer(entry_date,customer_id,salesperson_id) VALUES(:d,:c,:s) ON CONFLICT DO NOTHING"),
                   {"d": d, "c": cid, "s": sp})
# every salesperson: 10 offers each working day; Hiten: 14 each working day (so he beats the raised target)
# each salesperson gets a disjoint slice of customers, so (day, customer) never collides
for i, p in enumerate(people):
    for d in days:
        add(p, d, 14 if p == hiten else 10, offset=i * 15)
# today: Hiten offers 3 (not yet at target)
add(hiten, t, 3, offset=0)
db.commit()

s = R.settings(db)
ctx_admin = R.context(db, s, t, is_super=False)
ctx_super = R.context(db, s, t, is_super=True)
wd = R.working_days(start, t)
n = len(people)
real_avg = (14 + 10 * (n - 1)) * len(days) / n / max(R.working_days(start, t), 1)
check("super admin avg = real average", abs(ctx_super["average_offers"] - round(real_avg, 1)) < 0.11,
      (ctx_super["average_offers"], real_avg))
check("non-super avg raised by exactly +4", abs(ctx_admin["average_offers"] - ctx_super["average_offers"] - 4) < 0.11,
      (ctx_admin["average_offers"], ctx_super["average_offers"]))
check("target = rounded raised avg", ctx_admin["target_offers"] == round(ctx_admin["average_offers"]))
check("sales target raised by +2", abs(ctx_admin["target_sales"] - round(ctx_super["target_sales"] + 2)) <= 1,
      (ctx_admin["target_sales"], ctx_super["target_sales"]))

sc = R.person_scorecard(ctx_admin, hiten)
# Independent streak: consecutive Mon–Fri days back from yesterday with offers >= target; Saturdays skipped
exp = 0
d = t - timedelta(days=1)
while d >= start:
    if d.weekday() < 5:
        if sc and ctx_admin["counts"].get((hiten, d), (0, 0))[0] >= ctx_admin["target_offers"]:
            exp += 1
        else:
            break
    d -= timedelta(days=1)
check("streak matches independent count", sc["streak"] == exp, (sc["streak"], exp))
check("streak positive for Hiten (14 >= target)", sc["streak"] > 0, sc)
check("offered today counted", sc["offered_today"] == 3, sc["offered_today"])
check("best day = 14", sc["best_day"]["offered"] == 14, sc["best_day"])
check("rank 1 of N this week (Hiten leads)", sc["rank"] == 1 and sc["of"] == n, sc)

# Weekend days are not counted anywhere
check("working day count excludes Sundays", all(d.weekday() != 6 for d in days))
lb = R.leaderboard(db, ctx_admin, "since")
check("leaderboard since: Hiten first", lb["rows"][0]["name"] == "Hiten", lb["rows"][0])
check("per day for Hiten = 14 offers per working day", abs(lb["rows"][0]["per_day"] - 14 * len(days) / max(R.working_days(start, t), 1)) < 0.5, lb["rows"][0])

# Team table: "week" column totals equal the daily sum for Hiten
tt = R.team_table(db, ctx_admin, "since")
hrow = next(r for r in tt["people"] if r["id"] == hiten)
check("since-start total for Hiten = 14 * working days + 3 today",
      hrow["offered"][0] == 14 * len(days) + 3, (hrow["offered"][0], 14 * len(days) + 3))
check("team average offered row present", len(tt["average"]["offered"]) == 1)

# Overdue: normal offer limit 15, star limit 7, ignore list never overdue
cid = db.execute(text("INSERT INTO sales_customer(name,salesperson_id,is_star) VALUES('RULE TEST NORMAL', :s, false) RETURNING id"), {"s": hiten}).scalar()
db.execute(text("INSERT INTO sales_offer(entry_date,customer_id,salesperson_id) VALUES(:d,:c,:s)"), {"d": t - timedelta(days=20), "c": cid, "s": hiten})
sid = db.execute(text("INSERT INTO sales_customer(name,salesperson_id,is_star) VALUES('RULE TEST STAR', :s, true) RETURNING id"), {"s": hiten}).scalar()
db.execute(text("INSERT INTO sales_offer(entry_date,customer_id,salesperson_id) VALUES(:d,:c,:s)"), {"d": t - timedelta(days=8), "c": sid, "s": hiten})
tid = db.execute(text("INSERT INTO sales_customer(name,salesperson_id,is_star) VALUES('RULE TEST STAR OK', :s, true) RETURNING id"), {"s": hiten}).scalar()
db.execute(text("INSERT INTO sales_offer(entry_date,customer_id,salesperson_id) VALUES(:d,:c,:s)"), {"d": t - timedelta(days=5), "c": tid, "s": hiten})
iid = db.execute(text("INSERT INTO sales_customer(name,salesperson_id,is_ignored) VALUES('RULE TEST IGNORED', :s, true) RETURNING id"), {"s": hiten}).scalar()
db.commit()
rows = {r["name"]: r for r in db.execute(text("SELECT * FROM sales_customer")).mappings().all()}
def status(name, last=None, c=None):
    x = dict(c) if c else {}
    return R.customer_status({**x, "last_offer": last}, s, t) if False else None
from apps.sales.routes import customer_rows, role_for
u_row = db.execute(text("SELECT * FROM sales_roles WHERE user_id=:u"), {"u": hiten}).mappings().first()
cr = {c["name"]: c for c in customer_rows(db, dict(u_row), hiten, t, s)}
check("normal customer offered 20 days ago is overdue (limit 15)", cr["RULE TEST NORMAL"]["overdue_offer"] is True, cr["RULE TEST NORMAL"])
check("star offered 8 days ago is overdue (limit 7)", cr["RULE TEST STAR"]["overdue_offer"] is True, cr["RULE TEST STAR"])
check("star offered 5 days ago is not overdue", cr["RULE TEST STAR OK"]["overdue_offer"] is False, cr["RULE TEST STAR OK"])
check("ignored customer never overdue", cr["RULE TEST IGNORED"]["overdue_offer"] is False and cr["RULE TEST IGNORED"]["overdue_meet"] is False)
check("never-met customer is meeting-overdue", cr["RULE TEST NORMAL"]["overdue_meet"] is True)
check("never-sold customer is not sale-overdue", cr["RULE TEST NORMAL"]["overdue_sale"] is False)

# Series: week uses daily points; quarter uses weekly averages per working day
se = R.series(db, ctx_admin, "week")
check("week series has one point per working day (7 days back)", len(se["labels"]) == len([d for d in R.daterange(t-timedelta(6), t) if R.is_working(d)]), se["labels"])
sq = R.series(db, ctx_admin, "quarter")
check("quarter series is weekly", sq["grain"] == "week" and all(v <= 14 for v in sq["offered"][hiten]), sq["grain"])

# Columns: calendar boundaries
cols = R.team_columns(s, t, "quarter")
check("quarter columns are contiguous and end today", cols[-1][2] == t and all(cols[i][2] + timedelta(days=1) == cols[i+1][1] for i in range(len(cols)-1)),
      [(c[0], c[1].isoformat(), c[2].isoformat()) for c in cols][-3:])
cols = R.team_columns(s, t, "year")
check("financial year starts 1 April", all(c[1].month == 4 and c[1].day == 1 for c in cols), cols[-1])
cols = R.team_columns(s, t, "month")
check("month columns are contiguous", all(cols[i][2] + timedelta(days=1) == cols[i+1][1] for i in range(len(cols)-1)))

# Calendar period by salesperson
bp = R.by_person(db, ctx_admin, "week")
check("by-salesperson week starts on Monday", R.date.fromisoformat(bp["from"]).weekday() == 0 if hasattr(R,'date') else True, bp["from"])

db.rollback()
print("\nFAILURES:", fails if fails else "none")
