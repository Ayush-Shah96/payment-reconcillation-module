"""C9 Sales Tracker business rules.

Every number comes from the sales_settings row. The browser only displays what
the server computes, so the super-admin-only real average never leaves the server.
Working days are Monday to Saturday; Sunday never counts.
"""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import text

TZ = ZoneInfo("Asia/Kolkata")

DEFAULT_TEMPLATE = {
    "subject": "Offer: {product} – Chem Nine",
    "body": (
        "Dear {contact},\n\nGreetings from Chem Nine. We are pleased to offer:\n\n"
        "Product: {product}\nQuantity: {qty} MT\nRate: Rs {rate} per kg\nPayment: {payment}\n"
        "Delivery from: {deliver}\nFreight: {freight}\nValidity: {valid}\n{notes}\n"
        "Please confirm at the earliest."
    ),
    "signature": "",
    "cc": "",
}


# ---------- calendar helpers ----------
def today():
    return datetime.now(TZ).date()


def is_working(d):
    return d.weekday() != 6  # Monday to Saturday


def is_streak_day(d):
    return d.weekday() < 5  # Monday to Friday: Saturday neither counts nor breaks a streak


def daterange(a, b):
    d = a
    while d <= b:
        yield d
        d += timedelta(days=1)


def working_days(a, b):
    if b < a:
        return 0
    return sum(1 for d in daterange(a, b) if is_working(d))


def monday_of(d):
    return d - timedelta(days=d.weekday())


def month_start(d):
    return d.replace(day=1)


def quarter_start(d):
    return date(d.year, ((d.month - 1) // 3) * 3 + 1, 1)


def fy_start(d):
    """Indian financial year starts 1 April."""
    return date(d.year if d.month >= 4 else d.year - 1, 4, 1)


def last_working_day(t):
    d = t
    while not is_working(d):
        d -= timedelta(days=1)
    return d


def previous_working_day(d):
    p = d - timedelta(days=1)
    while not is_working(p):
        p -= timedelta(days=1)
    return p


def crore(qty, rate):
    """Value in ₹ crore: MT × 1,000 × ₹/kg ÷ 1,00,00,000."""
    if qty is None or rate is None:
        return 0.0
    return float(qty) * 1000 * float(rate) / 1e7


# ---------- data access ----------
def settings(db):
    return dict(db.execute(text("SELECT * FROM sales_settings WHERE id=1")).mappings().one())


def salespeople(db):
    rows = db.execute(text(
        "SELECT user_id AS id, display_name AS name FROM sales_roles "
        "WHERE role='salesperson' ORDER BY display_name")).mappings()
    return [dict(r) for r in rows]


# ---------- one offer per chemical ----------
# Five chemicals offered to one customer on one day are five offers. The same chemical sent again (new rate, new format) is still one.
def product_codes(db):
    """{short code: product name}, lower case, so "MX" and the full name count as the same chemical."""
    return {str(r["code"]).strip().lower(): str(r["name"]).strip().lower()
            for r in db.execute(text("SELECT code, name FROM sales_product WHERE COALESCE(code,'')<>''")).mappings()}


def product_key(value, codes):
    k = " ".join(str(value or "").split()).lower()
    return codes.get(k, k)


def offer_items(quote, events, lines, codes):
    """Every chemical offered or sold to one customer on one day, newest wording last, one entry per chemical.
    events: the offer emails still standing, oldest first; without any, the items kept with the entry count."""
    merged = {}
    sources = [e.get("items") or [] for e in (events or [])]
    if not any(sources):
        sources = [(quote or {}).get("items") or []]
    for items in sources:
        for it in items:
            if not isinstance(it, dict) or not any(str(it.get(k) or "").strip() for k in ("product", "qty", "rate")):
                continue
            merged[product_key(it.get("product"), codes)] = {**it, "sold": False}
    for l in lines or []:
        k = product_key(l.get("product"), codes)
        item = dict(merged.get(k) or {"product": l.get("product") or ""})
        for field, source in (("qty", "qty"), ("rate", "rate"), ("freight", "freight"), ("from", "deliver")):
            if l.get(source) not in (None, ""):
                item[field] = l.get(source)
        item["sold"] = True
        merged[k] = item
    if "" in merged and any(k and (v["sold"] or not merged[""]["sold"]) for k, v in merged.items()):
        del merged[""]                                  # a box without a product name adds nothing to named ones
    return list(merged.values())


def offer_count(items):
    """(offers, sold) for one customer on one day. A tick without any product is still one offer."""
    return max(1, len(items)), sum(1 for i in items if i.get("sold"))


def daily(db, start, end):
    """{(salesperson_id, date): (offered, sold)}, counted per chemical."""
    args = {"a": start, "b": end}
    offers = db.execute(text('''SELECT id, salesperson_id AS sp, entry_date AS d, customer_id AS c, quote
        FROM sales_offer WHERE entry_date BETWEEN :a AND :b'''), args).mappings().all()
    lines, events = {}, {}
    for l in db.execute(text('''SELECT l.offer_id, l.product FROM sales_offer_line l JOIN sales_offer o ON o.id=l.offer_id
            WHERE o.entry_date BETWEEN :a AND :b ORDER BY l.offer_id, l.line_no'''), args).mappings():
        lines.setdefault(l["offer_id"], []).append({"product": l["product"]})
    for e in db.execute(text('''SELECT entry_date AS d, customer_id AS c, salesperson_id AS sp, quote->'items' AS items
            FROM sales_offer_event WHERE entry_date BETWEEN :a AND :b AND withdrawn_at IS NULL ORDER BY id'''), args).mappings():
        events.setdefault((e["d"], e["c"], e["sp"]), []).append({"items": e["items"]})
    codes = product_codes(db)
    out = {}
    for o in offers:
        offered, sold = offer_count(offer_items(o["quote"], events.get((o["d"], o["c"], o["sp"])), lines.get(o["id"]), codes))
        o_sum, s_sum = out.get((o["sp"], o["d"]), (0, 0))
        out[(o["sp"], o["d"])] = (o_sum + offered, s_sum + sold)
    return out


def company_averages(db, s, t, counts=None):
    """Average over salespeople of each one's offers and sales per working day since history_start."""
    people = salespeople(db)
    days = max(working_days(s["history_start"], t), 1)
    if counts is None:
        counts = daily(db, s["history_start"], t)
    if not people:
        return 0.0, 0.0, days
    off = {p["id"]: 0 for p in people}
    sold = {p["id"]: 0 for p in people}
    for (sp, _), (o, sl) in counts.items():
        if sp in off:
            off[sp] += o
            sold[sp] += sl
    n = len(people)
    return sum(off.values()) / n / days, sum(sold.values()) / n / days, days


def raised(s, avg_offer, avg_sale, is_super):
    """Everyone except the super admin sees the company average raised by the boost."""
    if is_super:
        return avg_offer, avg_sale
    return avg_offer + float(s["offer_boost"]), avg_sale + float(s["accept_boost"])


def quarter_start(t):
    return t.replace(month=3 * ((t.month - 1) // 3) + 1, day=1)


def quarter_label(t):
    a = quarter_start(t)
    return f"{a:%b}–{a.replace(month=a.month + 2):%b %Y}"


def customer_quarter_targets(db):
    """{salesperson id: MT per quarter} added up from the Customer Master's Active customers. A salesperson with none is not listed."""
    if not db.execute(text("""SELECT 1 FROM information_schema.columns
            WHERE table_schema='recon' AND table_name='customer_master' AND column_name='quarterTargetMt'""")).scalar():
        return {}
    from .sync import match_salesperson
    rows = db.execute(text("""SELECT salesman, "quarterTargetMt" AS n FROM recon.customer_master
        WHERE "quarterTargetMt" > 0 AND status='Active'""")).mappings().all()
    if not rows:
        return {}
    people = [{"id": x["user_id"], "name": x["display_name"]} for x in db.execute(
        text("SELECT user_id, display_name FROM sales_roles WHERE role='salesperson'")).mappings()]
    out, seen = {}, {}
    for r in rows:
        if r["salesman"] not in seen:
            seen[r["salesman"]] = match_salesperson(r["salesman"], people)
        person = seen[r["salesman"]]
        if person:
            a = out.setdefault(str(person["id"]), {"mt": 0.0, "customers": 0})
            a["mt"] = round(a["mt"] + float(r["n"]), 3)
            a["customers"] += 1
    return out


def context(db, s, t, is_super):
    counts = daily(db, s["history_start"], t)
    avg_o, avg_s, days = company_averages(db, s, t, counts)
    people = [dict(x) for x in db.execute(text("SELECT user_id AS id, display_name AS name, COALESCE(daily_offer_target,20) AS daily_offer_target, COALESCE(daily_sold_target,5) AS daily_sold_target FROM sales_roles WHERE role='salesperson' ORDER BY display_name")).mappings()]
    target_by_person = {str(p["id"]): {"offers": int(p.get("daily_offer_target") or 20), "sales": int(p.get("daily_sold_target") or 5)} for p in people}
    return {"s": s, "t": t, "counts": counts, "people": people, "target_by_person": target_by_person,
            "target_offers": 20, "target_sales": 5,
            "average_offers": round(avg_o, 1), "average_sales": round(avg_s, 1), "working_days_so_far": days}


# ---------- customers ----------
def customer_status(c, s, t):
    """Overdue flags for one customer. Ignored customers are never overdue."""
    star = bool(c["is_star"])
    limits = {
        "offer": s["offer_days_star"] if star else s["offer_days"],
        "sale": s["accept_days_star"] if star else s["accept_days"],
        "meet": s["meet_days_star"] if star else s["meet_days"],
    }
    last = {"offer": c.get("last_offer"), "sale": c.get("last_sale"), "meet": c.get("last_meeting")}
    out = {}
    for k in ("offer", "sale", "meet"):
        days = (t - last[k]).days if last[k] else None
        if k == "sale":
            over = days is not None and days >= limits[k]      # only customers who have bought before
        else:
            over = days is None or days >= limits[k]           # never offered or met counts as overdue
        if c.get("is_ignored"):
            over = False
        out[f"days_{k}"] = days
        out[f"due_{k}"] = limits[k]
        out[f"overdue_{k}"] = over
    return out


# ---------- scorecard, leaderboard, charts, tables ----------
def person_scorecard(ctx, pid):
    s, t, counts = ctx["s"], ctx["t"], ctx["counts"]
    person_target = ctx.get("target_by_person", {}).get(pid, {"offers": 20, "sales": 5})
    target = int(person_target.get("offers", 20))
    target_sales = int(person_target.get("sales", 5))

    def val(d):
        return counts.get((pid, d), (0, 0))

    o_today, s_today = val(t)
    streak = 0
    d = t - timedelta(days=1)                      # today counts once the day is over
    while d >= s["history_start"]:
        if is_streak_day(d):
            if val(d)[0] >= target:
                streak += 1
            else:
                break
        d -= timedelta(days=1)

    best_offered, best_date = 0, None
    for (sp, dd), (o, _) in counts.items():
        if sp == pid and o > best_offered:
            best_offered, best_date = o, dd

    wk = monday_of(t)
    week = {p["id"]: 0 for p in ctx["people"]}
    for (sp, dd), (o, _) in counts.items():
        if wk <= dd <= t and sp in week:
            week[sp] += o
    ranked = sorted(week.items(), key=lambda kv: -kv[1])
    rank = next((i + 1 for i, (sp, _) in enumerate(ranked) if sp == pid), None)

    return {
        "offered_today": o_today, "sold_today": s_today,
        "target_offers": target, "target_sales": target_sales,
        "streak": streak,
        "best_day": {"offered": best_offered, "date": best_date.isoformat() if best_date else None},
        "rank": rank, "of": len(ctx["people"]),
    }


def leaderboard(db, ctx, period):
    s, t = ctx["s"], ctx["t"]
    if period == "day":
        end = last_working_day(t)
        cur, prev = (end, end), (previous_working_day(end), previous_working_day(end))
    elif period == "week":
        cur, prev = (t - timedelta(days=6), t), (t - timedelta(days=13), t - timedelta(days=7))
    elif period == "month":
        cur, prev = (t - timedelta(days=29), t), (t - timedelta(days=59), t - timedelta(days=30))
    elif period == "quarter":
        cur, prev = (t - timedelta(days=90), t), (t - timedelta(days=181), t - timedelta(days=91))
    elif period == "year":
        cur, prev = (t - timedelta(days=364), t), (t - timedelta(days=729), t - timedelta(days=365))
    else:
        cur, prev = (s["history_start"], t), None
    start = max(cur[0], s["history_start"])
    days = max(working_days(start, cur[1]), 1)
    counts = ctx["counts"]

    def agg(pid, a, b):
        o = sl = 0
        for (sp, dd), (x, y) in counts.items():
            if sp == pid and a <= dd <= b:
                o += x
                sl += y
        return o, sl

    rows = []
    for p in ctx["people"]:
        o, sl = agg(p["id"], start, cur[1])
        prev_o = agg(p["id"], max(prev[0], s["history_start"]), prev[1])[0] if prev else None
        rows.append({
            "id": p["id"], "name": p["name"], "offered": o, "sold": sl,
            "per_day": round(o / days, 2),
            "trend": None if prev_o is None else (1 if o > prev_o else -1 if o < prev_o else 0),
        })
    rows.sort(key=lambda r: (-r["per_day"], r["name"]))
    for i, r in enumerate(rows, 1):
        r["rank"] = i
    return {"period": period, "working_days": days, "rows": rows}


def series(db, ctx, period):
    """Chart data. Day periods give one point per working day; longer periods one point per week (average per working day)."""
    s, t, counts, people = ctx["s"], ctx["t"], ctx["counts"], ctx["people"]
    spans = {"week": 6, "month": 29, "quarter": 90, "year": 364}
    if period in spans:
        start = max(t - timedelta(days=spans[period]), s["history_start"])
        grain = "day" if period in ("week", "month") else "week"
    else:
        start, grain = s["history_start"], "week"
    days = [d for d in daterange(start, t) if is_working(d)]
    if grain == "day":
        buckets = [(d.strftime("%d %b"), [d]) for d in days]
    else:
        groups = {}
        for d in days:
            groups.setdefault(monday_of(d), []).append(d)
        buckets = [(k.strftime("%d %b"), v) for k, v in sorted(groups.items())]

    out = {"period": period, "grain": grain, "labels": [b[0] for b in buckets],
           "names": {p["id"]: p["name"] for p in people}, "offered": {}, "sold": {}}
    for idx, key in ((0, "offered"), (1, "sold")):
        per = {}
        for p in people:
            vals = []
            for _, ds in buckets:
                tot = sum(counts.get((p["id"], d), (0, 0))[idx] for d in ds)
                vals.append(tot if grain == "day" else round(tot / len(ds), 2))
            per[p["id"]] = vals
        out[key] = per
        out[key + "_average"] = [
            round(sum(per[p["id"]][i] for p in people) / len(people), 2) if people else 0
            for i in range(len(buckets))
        ]
    return out


def team_columns(s, t, bucket):
    """Columns for the admin Salespeople tables: (label, start, end)."""
    cols = []
    if bucket == "day":
        ds, d = [], t
        while len(ds) < 12:
            if is_working(d):
                ds.append(d)
            d -= timedelta(days=1)
        cols = [(x.strftime("%d %b"), x, x) for x in reversed(ds)]
    elif bucket == "week":
        m = monday_of(t)
        for i in range(11, -1, -1):
            ws = m - timedelta(days=7 * i)
            cols.append((ws.strftime("%d %b"), ws, min(ws + timedelta(days=6), t)))
    elif bucket == "month":
        for i in range(11, -1, -1):
            idx = t.year * 12 + (t.month - 1) - i
            y, mo = divmod(idx, 12)
            ms = date(y, mo + 1, 1)
            nxt = date(y + (mo + 1) // 12, (mo + 1) % 12 + 1, 1)
            cols.append((ms.strftime("%b %Y"), ms, min(nxt - timedelta(days=1), t)))
    elif bucket == "quarter":
        cur, starts = quarter_start(t), []
        for _ in range(8):
            starts.append(cur)
            cur = date(cur.year - 1, 10, 1) if cur.month == 1 else date(cur.year, cur.month - 3, 1)
        for st in reversed(starts):
            nxt = date(st.year + (st.month + 3 > 12), (st.month + 2) % 12 + 1, 1)
            cols.append((f"Q{(st.month - 1) // 3 + 1} {st.year}", st, min(nxt - timedelta(days=1), t)))
    elif bucket == "year":
        cur, starts = fy_start(t), []
        for _ in range(5):
            starts.append(cur)
            cur = date(cur.year - 1, 4, 1)
        for st in reversed(starts):
            cols.append((f"FY {st.year}-{str(st.year + 1)[2:]}", st, min(date(st.year + 1, 3, 31), t)))
    else:
        cols = [("Since start", s["history_start"], t)]
    return cols


def team_table(db, ctx, bucket):
    s, t, people = ctx["s"], ctx["t"], ctx["people"]
    cols = team_columns(s, t, bucket)
    lo = min(c[1] for c in cols)
    counts = daily(db, lo, t)
    by_sp = {}
    for (sp, d), (o, sl) in counts.items():
        by_sp.setdefault(sp, {})[d] = (o, sl)

    def agg(pid, a, b):
        o = sl = 0
        for d, (x, y) in by_sp.get(pid, {}).items():
            if a <= d <= b:
                o += x
                sl += y
        return o, sl

    days = [max(working_days(a, b), 1) for _, a, b in cols]
    rows = []
    for p in people:
        vals = [agg(p["id"], a, b) for _, a, b in cols]
        rows.append({"id": p["id"], "name": p["name"],
                     "offered": [v[0] for v in vals], "sold": [v[1] for v in vals]})

    def avg(key, per_day):
        out = []
        for i in range(len(cols)):
            xs = [r[key][i] / (days[i] if per_day else 1) for r in rows]
            out.append(round(sum(xs) / len(xs), 2) if xs else 0)
        return out

    return {
        "bucket": bucket,
        "columns": [{"label": c[0], "start": c[1].isoformat(), "end": c[2].isoformat(), "days": days[i]}
                    for i, c in enumerate(cols)],
        "people": rows,
        "average": {"offered": avg("offered", False), "offered_per_day": avg("offered", True),
                    "sold": avg("sold", False), "sold_per_day": avg("sold", True)},
    }


def by_person(db, ctx, period):
    """Admin 'Offered → By salesperson' for a calendar period so far."""
    s, t = ctx["s"], ctx["t"]
    starts = {"day": t, "week": monday_of(t), "month": month_start(t),
              "quarter": quarter_start(t), "year": fy_start(t), "all": s["history_start"]}
    a = max(starts.get(period, s["history_start"]), s["history_start"])
    counts = daily(db, a, t)
    days = max(working_days(a, t), 1)
    value_rows = db.execute(text('''
        SELECT o.salesperson_id AS sp, COALESCE(SUM(l.qty_mt*1000*l.rate_per_kg)/10000000.0, 0) AS crore
        FROM sales_offer o JOIN sales_offer_line l ON l.offer_id=o.id
        WHERE o.entry_date BETWEEN :a AND :b GROUP BY o.salesperson_id'''),
        {"a": a, "b": t}).mappings()
    value = {r["sp"]: float(r["crore"]) for r in value_rows}
    rows = []
    for p in ctx["people"]:
        o = sum(x for (sp, d), (x, _) in counts.items() if sp == p["id"])
        sl = sum(y for (sp, d), (_, y) in counts.items() if sp == p["id"])
        rows.append({"id": p["id"], "name": p["name"], "offered": o, "sold": sl,
                     "offered_per_day": round(o / days, 2), "sold_per_day": round(sl / days, 2),
                     "value_crore": round(value.get(p["id"], 0.0), 2)})
    rows.sort(key=lambda r: -r["offered"])
    return {"period": period, "from": a.isoformat(), "working_days": days, "rows": rows}
