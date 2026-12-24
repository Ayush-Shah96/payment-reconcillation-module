"""Sales Tracker API: the C9 Sales Tab on the Corporate app's identity and database.

Access model (enforced here, not only in the browser):
  salesperson  own customers only; saves its own offers, sales and meetings, today only
  admin        all customers; edits owners, stars, ignore list, details; reads all team reports
  super_admin  as admin, and also sees the real company average
"""
import json
import re
import uuid
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from infrastructure.database.session import get_db
from apps.legacy_api.common import _require_user, _audit
from apps.customers.priority import priority_map, set_priority
from . import rules as R
from . import formats as F

router = APIRouter(tags=["Sales tracker"])

MAX_PHOTO_CHARS = 400_000
MAX_TEXT = 20_000
ADMIN_ROLES = ("admin", "super_admin")


# ---------- access helpers ----------
def role_for(db, user):
    r = db.execute(text("SELECT role, display_name FROM sales_roles WHERE user_id=:u"),
                   {"u": user["id"]}).mappings().first()
    # Any user who can open Offers gets a profile automatically, so every login (new or restructured) sees all salespeople and works as before.
    if str(user.get("role") or "").upper() in ("SUPER_ADMIN", "SUPERADMIN", "ADMIN") or not r:
        try:
            from .sync import provision_profiles
            if provision_profiles(db):
                db.commit()
                r = db.execute(text("SELECT role, display_name FROM sales_roles WHERE user_id=:u"), {"u": user["id"]}).mappings().first()
            else:
                db.rollback()
        except Exception:
            db.rollback()
    # A Super Admin of the application can always use every part of the Offers screen, with or without an assigned role.
    if str(user.get("role") or "").upper() in ("SUPER_ADMIN", "SUPERADMIN"):
        return {"role": "super_admin", "display_name": (r or {}).get("display_name") or user.get("name") or user.get("username") or user.get("email") or "Super admin"}
    if not r:
        r = _auto_profile(db, user)
    # An application Admin sees every Offers view. One who also works as a salesperson keeps offer entry as well.
    if str(user.get("role") or "").upper() == "ADMIN":
        name = (r or {}).get("display_name") or user.get("name") or user.get("username") or "Admin"
        kind = (r or {}).get("role")
        if kind == "super_admin":
            return {"role": kind, "display_name": name}
        return {"role": "admin", "display_name": name, "sells": kind == "salesperson"}
    if not r:
        raise HTTPException(403, "Offers is open to you, but an admin has not linked you to a salesperson profile yet. Ask an admin to add you to the Sales Tracker.")
    return dict(r)


def _pretty_name(name):
    """'"AARTI KATKE- BULK"' -> 'Aarti Katke': drop BULK, quotes and dashes."""
    words = [w for w in re.split(r"[^A-Za-z0-9.]+", str(name or "")) if w and w.upper() != "BULK"]
    return " ".join(w.capitalize() for w in words).strip()


def _auto_profile(db, user):
    """Create the Offers profile on first visit for an active SALESMAN / ADMIN login, so no manual linking script is needed.
    SALESMAN -> salesperson, ADMIN -> admin. Other roles (accountants, viewers...) are not given one."""
    kind = {"SALESMAN": "salesperson", "ADMIN": "admin"}.get(str(user.get("role") or "").upper())
    if not kind:
        return None
    base = _pretty_name(user.get("name") or user.get("username") or user.get("email")) or str(user.get("username") or user["id"])
    try:
        for display in (base, f"{base} ({user.get('username') or str(user['id'])[:6]})"):
            if db.execute(text("SELECT 1 FROM sales_roles WHERE lower(display_name)=lower(:d)"), {"d": display}).first():
                continue
            db.execute(text("INSERT INTO sales_roles(user_id, display_name, role) VALUES (:u,:d,:r) ON CONFLICT (user_id) DO NOTHING"),
                       {"u": user["id"], "d": display, "r": kind})
            break
        db.commit()
    except Exception:
        db.rollback()
    r = db.execute(text("SELECT role, display_name FROM sales_roles WHERE user_id=:u"), {"u": user["id"]}).mappings().first()
    return dict(r) if r else None


def is_admin(role):
    return role in ADMIN_ROLES


def need_salesperson(r):
    if r["role"] not in ("salesperson", "super_admin") and not r.get("sells"):
        raise HTTPException(403, "Only salespeople can record sales activity")


def need_admin(r):
    if not is_admin(r["role"]):
        raise HTTPException(403, "Admin access required")


# A customer nobody owns (no salesperson, and no owner name, or NONE / Unassigned / Market) is open to every salesperson.
UNOWNED_SQL = ("(c.salesperson_id IS NULL AND (c.owner_label IS NULL OR upper(trim(c.owner_label)) IN ('', 'NONE', 'UNASSIGNED', 'MARKET')))")


def _labels_sql(db, uid_param):
    """Customers filed under an OS salesman entry that an administrator ticked for this login (Settings > Users > Map OS): a broker's customers
    for the person who handles brokers. Empty when the Map OS table is not on this database."""
    if not db.execute(text("SELECT to_regclass('public.\"UserOsSalesman\"') IS NOT NULL")).scalar():
        return ""
    norm = "upper(regexp_replace(COALESCE({}, ''), '[^A-Za-z0-9]', '', 'g'))"
    return (f" OR {norm.format('c.owner_label')} IN (SELECT {norm.format('label')} FROM public.\"UserOsSalesman\" WHERE \"userId\"=:{uid_param})")


def may_touch_customer(db, r, user, cid):
    """Salesperson: own customers. Admin: any active customer."""
    if is_admin(r["role"]):
        row = db.execute(text("SELECT 1 FROM sales_customer WHERE id=:c AND active"), {"c": cid}).first()
    else:
        row = db.execute(text("SELECT 1 FROM sales_customer c WHERE c.id=:c AND (c.salesperson_id=:u OR " + UNOWNED_SQL + _labels_sql(db, "u") + ")"),
                         {"c": cid, "u": user["id"]}).first()
    if not row:
        raise HTTPException(403, "Customer is not accessible to you")


def unconfirm_day(db, uid, d):
    """Any change after 'Confirm and save' makes the day unconfirmed again."""
    db.execute(text("UPDATE sales_day SET confirmed_at=NULL WHERE salesperson_id=:u AND entry_date=:d"),
               {"u": uid, "d": d})


def product_name(db, value):
    """Accept a product name or its short code (C9, MX, MEK…); anything else is kept as typed."""
    v = str(value or "").strip()
    if not v:
        return None
    code = db.execute(text("SELECT name FROM sales_product WHERE upper(code)=upper(:v) LIMIT 1"),
                      {"v": v}).scalar()
    return code or v


def clean_lines(db, raw):
    """Sold lines. Blank boxes are allowed (the review screen flags them); numbers must be valid."""
    out = []
    for i, l in enumerate(raw or [], 1):
        if not isinstance(l, dict):
            raise HTTPException(400, f"Sold line {i} is not valid")

        def num(v, label):
            if v in (None, ""):
                return None
            try:
                x = float(str(v).replace(",", "").strip())
            except ValueError:
                raise HTTPException(400, f"{label} must be a number (line {i})")
            if x < 0:
                raise HTTPException(400, f"{label} cannot be negative (line {i})")
            return x

        def txt(v):
            s = str(v or "").strip()
            return s or None

        out.append({
            "line_no": i,
            "product": product_name(db, l.get("product")),
            "qty": num(l.get("qty"), "Quantity"),
            "rate": num(l.get("rate"), "Rate"),
            "deliver": txt(l.get("deliver")),
            "pay": txt(l.get("pay")),
            "freight": txt(l.get("freight")),
            "notes": txt(l.get("notes")),
        })
    return out


def upsert_offer(db, uid, cid, d, note=None, quote=None, touch_note=False):
    """One offer row per salesperson, customer and day. Keeps existing sold lines and quote unless given."""
    return db.execute(text('''
        INSERT INTO sales_offer(entry_date, customer_id, salesperson_id, note, quote, saved_at)
        VALUES (:d, :c, :u, :n, CAST(:q AS jsonb), now())
        ON CONFLICT (entry_date, customer_id) DO UPDATE SET
          note = CASE WHEN :touch THEN excluded.note ELSE sales_offer.note END,
          quote = COALESCE(excluded.quote, sales_offer.quote),
          salesperson_id = excluded.salesperson_id,
          saved_at = now()
        RETURNING id'''), {
        "d": d, "c": cid, "u": uid, "n": note, "touch": touch_note,
        "q": json.dumps(quote) if quote is not None else None,
    }).scalar_one()


def write_lines(db, oid, lines):
    db.execute(text("DELETE FROM sales_offer_line WHERE offer_id=:id"), {"id": oid})
    for l in lines:
        db.execute(text('''INSERT INTO sales_offer_line(offer_id, line_no, product, qty_mt, rate_per_kg,
            deliver_from, payment_terms, freight, notes)
            VALUES (:id, :i, :p, :q, :r, :d, :pay, :f, :n)'''),
                   {"id": oid, "i": l["line_no"], "p": l["product"], "q": l["qty"], "r": l["rate"],
                    "d": l["deliver"], "pay": l["pay"], "f": l["freight"], "n": l["notes"]})


def _share_emails_with_directory(db, cid, to, cc, clear_cc=False):
    """Emails typed in the Email offer window become the customer's emails everywhere: the Customer Directory (Master data) is the
    shared record, so the same To / CC are used by every salesperson, by Payments reminders and by the offers of other people."""
    def split(v):
        seen, out = set(), []
        for x in str(v or "").replace(";", ",").split(","):
            x = x.strip()
            if x and x.lower() not in seen:
                seen.add(x.lower())
                out.append(x)
        return out
    to_list, cc_list = split(to), split(cc)
    set_cc = bool(cc_list) or clear_cc
    if not to_list and not set_cc:
        return
    try:
        with db.begin_nested():
            _ensure_directory_entry(db, cid, to_list)
            db.execute(text('''UPDATE public."Customer" SET
                    emails = CASE WHEN :has_to THEN CAST(:to AS jsonb) ELSE emails END,
                    "toMails" = CASE WHEN :has_to THEN CAST(:to AS jsonb) ELSE "toMails" END,
                    email1 = CASE WHEN :has_to THEN :first ELSE email1 END,
                    "ccMails" = CASE WHEN :has_cc THEN CAST(:cc AS jsonb) ELSE "ccMails" END,
                    "updatedAt" = now()
                WHERE id = ANY(:ids)'''),
                       {"ids": _same_name_ids(db, db.execute(text("SELECT name FROM sales_customer WHERE id=:c"), {"c": cid}).scalar()), "has_to": bool(to_list), "has_cc": set_cc, "to": json.dumps(to_list), "cc": json.dumps(cc_list),
                        "first": to_list[0] if to_list else None})
    except Exception:
        pass        # the directory is optional (older databases): the customer's own emails are already saved


def _ensure_directory_entry(db, cid, to_list):
    """A customer Offers knows but the Customer Directory does not gets a directory entry, so the email is in Master data."""
    name = db.execute(text("SELECT trim(name) FROM sales_customer WHERE id=:c"), {"c": cid}).scalar()
    if not name or not to_list:
        return
    key = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    found = _same_name_ids(db, name) or db.execute(text('SELECT 1 FROM public."Customer" WHERE key=:k LIMIT 1'), {"k": key}).first()
    if not found:
        db.execute(text('''INSERT INTO public."Customer" (id,name,key,"isPaid",emails,"toMails","ccMails","createdAt","updatedAt")
            VALUES (:id,:n,:k,true,'[]','[]','[]',now(),now())'''), {"id": uuid.uuid4().hex, "n": name, "k": key or uuid.uuid4().hex})


def directory_contacts(db):
    """To/CC/phone from Master data > Customer Directory, by customer name. Offers uses them when it has none of its own."""
    try:
        rows = db.execute(text('SELECT name, email1, phone, emails, "toMails" AS to_mails, "ccMails" AS cc_mails FROM public."Customer"')).mappings().all()
    except Exception:
        db.rollback()
        return {}

    def as_list(v):
        if isinstance(v, str):
            try:
                v = json.loads(v)
            except ValueError:
                v = [x for x in v.replace(";", ",").split(",")]
        return [str(x).strip() for x in (v or []) if str(x).strip()]

    out = {}
    for x in rows:
        to = as_list(x["to_mails"]) or as_list(x["emails"]) or as_list(x["email1"])
        if to or _name_key(x["name"]) not in out:
            out[_name_key(x["name"])] = {"to": ", ".join(to), "cc": ", ".join(as_list(x["cc_mails"])), "phone": x["phone"]}
    return out


def customer_rows(db, r, uid, t, s):
    """Customers the viewer may see, with overdue flags already worked out on the server."""
    adm = is_admin(r["role"])
    rows = db.execute(text('''
        SELECT c.id, c.name, c.salesperson_id, c.owner_label, c.active,
               COALESCE(sr.display_name, c.owner_label, 'Unassigned') AS owner,
               c.is_star, c.is_ignored, c.email_to, c.email_cc, c.contact_name,
               c.payment_terms, c.deliver_from, c.signature,
               -- 3 is the existing star; the priority column only tells 2 from 1 (read through to_jsonb so an older table still loads)
               CASE WHEN c.is_star THEN 3 WHEN to_jsonb(c)->>'priority' = '2' THEN 2 ELSE 1 END AS priority,
               ''' + UNOWNED_SQL + ''' AS unassigned,
               COALESCE((SELECT jsonb_agg(cp.product ORDER BY cp.product)
                         FROM sales_customer_product cp WHERE cp.customer_id=c.id), '[]'::jsonb) AS bought,
               COALESCE((SELECT jsonb_agg(DISTINCT l.product)
                         FROM sales_offer o2 JOIN sales_offer_line l ON l.offer_id=o2.id
                         WHERE o2.customer_id=c.id AND COALESCE(l.product,'')<>''), '[]'::jsonb) AS sold_products,
               (SELECT max(o.entry_date) FROM sales_offer o WHERE o.customer_id=c.id) AS last_offer,
               (SELECT max(o.entry_date) FROM sales_offer o WHERE o.customer_id=c.id AND o.entry_date<:t) AS prev_offer,
               (SELECT max(o.entry_date) FROM sales_offer o WHERE o.customer_id=c.id
                  AND EXISTS (SELECT 1 FROM sales_offer_line l WHERE l.offer_id=o.id)) AS last_sale,
               (SELECT max(m.meeting_date) FROM sales_meeting m WHERE m.customer_id=c.id AND m.meeting_date<=:t) AS last_meeting,
               EXISTS (SELECT 1 FROM sales_offer o WHERE o.customer_id=c.id AND o.entry_date=:t) AS offered_today
        FROM sales_customer c LEFT JOIN sales_roles sr ON sr.user_id=c.salesperson_id
        WHERE (:adm AND c.active) OR (NOT :adm AND (c.salesperson_id=:uid OR ''' + UNOWNED_SQL + _labels_sql(db, "uid") + '''))
        ORDER BY c.name'''), {"t": t, "adm": adm, "uid": uid}).mappings().all()
    out = []
    flags = priority_map(db)
    directory = directory_contacts(db)
    figures = credit_figures(db)
    try:
        from apps.customers.master import lookup as master_lookup_index, master_of
        master = master_lookup_index(db)
    except Exception:       # the master is a convenience here; never block the Sales screen
        db.rollback()
        master, master_of = {}, None
    for x in rows:
        c = dict(x)
        m = master_of(master, c["name"]) if master_of else None
        if m:
            c.update({"master_terms": m["paymentTerms"] or None, "master_reviewer": m["reviewer"] or None, "master_status": m["status"],
                      "master_avg_delay": m["avgDelay"], "master_avg_early": m["avgEarly"]})
        c["priority"] = flags.get(_name_key(c["name"]), 1)
        c["is_star"] = c["priority"] == 3
        d = directory.get(_name_key(c["name"]))
        if d:
            c["email_to"] = d["to"] or c.get("email_to")          # the global Customer Directory is the shared record
            c["email_cc"] = d["cc"] or c.get("email_cc")
        figure = figures.get(_name_key(c["name"]), {})
        c["credit_limit"], c["exposure"] = figure.get("credit"), figure.get("expo")
        c.update(R.customer_status(c, s, t))
        if not c.get("active"):                       # a salesman sees not-active customers too, but they are never chased
            for k in ("offer", "sale", "meet"):
                c[f"overdue_{k}"] = False
        # Screen order uses the last offer BEFORE today, so ticking a customer does not move the row.
        c["days_prev"] = (t - c["prev_offer"]).days if c.get("prev_offer") else None
        out.append(c)
    return out


def offer_payload(x):
    d = dict(x)
    d["entry_date"] = d["entry_date"].isoformat()
    d["sold"] = len(d["lines"]) > 0
    d["value_crore"] = round(sum(R.crore(l.get("qty"), l.get("rate")) for l in d["lines"]), 2)
    return d


def today_offers(db, r, uid, t):
    adm = is_admin(r["role"])
    rows = db.execute(text('''
        SELECT o.id, o.entry_date, o.customer_id, c.name AS customer, COALESCE(s.display_name, (SELECT u.name FROM public."User" u WHERE u.id=o.salesperson_id)) AS sp,
               o.salesperson_id, o.note, o.quote,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'line_no', l.line_no,
                   'product', l.product, 'qty', l.qty_mt, 'rate', l.rate_per_kg, 'deliver', l.deliver_from,
                   'pay', l.payment_terms, 'freight', l.freight, 'notes', l.notes) ORDER BY l.line_no)
                 FROM sales_offer_line l WHERE l.offer_id=o.id), '[]'::jsonb) AS lines,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('id', e.id, 'channel', e.channel, 'subject', e.subject,
                   'deal_type', e.quote->>'deal_type', 'items', COALESCE(e.quote->'items', '[]'::jsonb),
                   'sent_at', to_char(e.sent_at AT TIME ZONE 'Asia/Kolkata', 'HH24:MI')) ORDER BY e.id)
                 FROM sales_offer_event e WHERE e.entry_date=o.entry_date AND e.customer_id=o.customer_id
                   AND e.salesperson_id=o.salesperson_id AND e.withdrawn_at IS NULL), '[]'::jsonb) AS events
        FROM sales_offer o
        JOIN sales_customer c ON c.id=o.customer_id
        LEFT JOIN sales_roles s ON s.user_id=o.salesperson_id
        WHERE o.entry_date=:t AND (:adm OR o.salesperson_id=:uid)
        ORDER BY o.saved_at'''), {"t": t, "adm": adm, "uid": uid}).mappings().all()
    codes = R.product_codes(db)
    return [with_items(offer_payload(x), x.get("events"), codes) for x in rows]


def with_items(d, events, codes):
    """offered_items: one entry per chemical offered or sold; offer_count / sold_count: what it counts for."""
    d["offered_items"] = R.offer_items(d.get("quote"), events, d.get("lines"), codes)
    d["offer_count"], d["sold_count"] = R.offer_count(d["offered_items"])
    return d


def last_offer_day(db, uid, t):
    """The salesperson's last offer day before today (yesterday, or Saturday when today is Monday)."""
    return db.execute(text("SELECT max(entry_date) FROM sales_offer WHERE salesperson_id=:u AND entry_date<:t"),
                      {"u": uid, "t": t}).scalar()


def previous_offers(db, uid, t):
    """Everything the salesperson offered or sold on the last offer day, with the sold lines so they can still be changed today."""
    day = last_offer_day(db, uid, t)
    if not day:
        return {"date": None, "rows": []}
    crossed = "false"
    if db.execute(text("SELECT to_regclass('public.sales_offer_dismissal')")).scalar():     # the list shows even without it
        crossed = """EXISTS (SELECT 1 FROM sales_offer_dismissal d WHERE d.salesperson_id=o.salesperson_id
                     AND d.customer_id=o.customer_id AND d.entry_date=o.entry_date)"""
    rows = db.execute(text(f'''
        SELECT o.customer_id, c.name AS customer, {crossed} AS crossed, o.quote,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('id', e.id,
                   'items', COALESCE(e.quote->'items', '[]'::jsonb)) ORDER BY e.id)
                 FROM sales_offer_event e WHERE e.entry_date=o.entry_date AND e.customer_id=o.customer_id
                   AND e.salesperson_id=o.salesperson_id AND e.withdrawn_at IS NULL), '[]'::jsonb) AS events,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('product', l.product, 'qty', l.qty_mt, 'rate', l.rate_per_kg,
                   'deliver', l.deliver_from, 'pay', l.payment_terms, 'freight', l.freight, 'notes', l.notes) ORDER BY l.line_no)
                 FROM sales_offer_line l WHERE l.offer_id=o.id), '[]'::jsonb) AS lines,
               EXISTS (SELECT 1 FROM sales_offer o2 JOIN sales_offer_line l2 ON l2.offer_id=o2.id
                       WHERE o2.customer_id=o.customer_id AND o2.entry_date>o.entry_date) AS sold_later
        FROM sales_offer o JOIN sales_customer c ON c.id=o.customer_id
        WHERE o.salesperson_id=:u AND o.entry_date=:d
        ORDER BY c.name'''), {"u": uid, "d": day}).mappings().all()
    codes = R.product_codes(db)
    return {"date": day.isoformat(), "rows": [with_items({**dict(x), "sold": bool(x["lines"])}, x["events"], codes) for x in rows]}


def template_for(db, uid):
    row = db.execute(text("SELECT subject, cc, body, signature FROM sales_template WHERE salesperson_id=:u"),
                     {"u": uid}).mappings().first()
    if not row:
        return dict(R.DEFAULT_TEMPLATE)
    return {k: (row[k] if row[k] is not None else R.DEFAULT_TEMPLATE[k]) for k in R.DEFAULT_TEMPLATE}


# ---------- boot: everything the Sales screen needs at load ----------
@router.get("/sales/boot")
def boot(db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    t, s = R.today(), R.settings(db)
    is_super = r["role"] == "super_admin"
    ctx = R.context(db, s, t, is_super)
    personal_goal = ctx.get("target_by_person", {}).get(user["id"], {"offers": 20, "sales": 5})
    if r["role"] == "salesperson":
        ctx["target_offers"], ctx["target_sales"] = personal_goal["offers"], personal_goal["sales"]
    customers = customer_rows(db, r, user["id"], t, s)
    prefs = db.execute(text("SELECT hide_intro, photo FROM sales_pref WHERE user_id=:u"),
                       {"u": user["id"]}).mappings().first()
    draft = db.execute(text("SELECT data FROM sales_draft WHERE salesperson_id=:u AND entry_date=:t"),
                       {"u": user["id"], "t": t}).scalar()
    confirmed = db.execute(text("SELECT confirmed_at FROM sales_day WHERE salesperson_id=:u AND entry_date=:t"),
                           {"u": user["id"], "t": t}).scalar()
    products = [dict(x) for x in db.execute(text("SELECT name, code FROM sales_product ORDER BY name")).mappings()]

    # Individual/team scorecards are an admin-only view. The salesperson boot
    # response deliberately contains no scorecard data.
    scorecard = None
    if r["role"] == "salesperson":
        # The salesperson sees own numbers and the company average from the moment the app opens,
        # never other people's numbers or the ranking.
        scorecard = R.person_scorecard(ctx, user["id"])
        scorecard.pop("rank", None)
        scorecard.pop("of", None)
    try:
        with db.begin_nested():
            lead = db.execute(text("SELECT lead_name, lead_email, lead_cc FROM sales_roles WHERE user_id=:u"), {"u": user["id"]}).mappings().first()
    except Exception:           # columns not added yet: the draft falls back to what this device remembers
        lead = None
    return {
        "today": t.isoformat(),
        "now": datetime.now(R.TZ).strftime("%H:%M"),
        "report_lead": {"name": (lead or {}).get("lead_name") or "", "to": (lead or {}).get("lead_email") or "", "cc": (lead or {}).get("lead_cc") or ""},
        "me": {"id": user["id"], "name": r["display_name"], "role": r["role"], "sells": bool(r.get("sells")), "email": user.get("email")},
        "is_admin": is_admin(r["role"]),
        "is_super_admin": is_super,
        "rules": {
            "offer_days": s["offer_days"], "offer_days_star": s["offer_days_star"],
            "accept_days": s["accept_days"], "accept_days_star": s["accept_days_star"],
            "meet_days": s["meet_days"], "meet_days_star": s["meet_days_star"],
            "history_start": s["history_start"].isoformat(),
        },
        "target": {"offers": ctx["target_offers"], "sales": ctx["target_sales"]},
        # Company averages are an admin-only reporting metric. Salesperson targets
        # are still calculated server-side, but the underlying average is not exposed.
        "my_target": (_target_row(db, {"id": user["id"], "name": r["display_name"]}, t)["target"] if r["role"] == "salesperson" else None),
        "company_average": {"offers": ctx["average_offers"], "sales": ctx["average_sales"]},
        "scorecard": scorecard,
        "customers": customers,
        "people": [{"id": p["id"], "name": p["name"]} for p in ctx["people"]] if is_admin(r["role"]) else [],
        "products": products,
        "offers_today": today_offers(db, r, user["id"], t),
        "offered_yesterday": (previous_offers(db, user["id"], t) if r["role"] in ("salesperson", "super_admin") or r.get("sells") else {"date": None, "rows": []}),
        "day_confirmed": confirmed.isoformat() if confirmed else None,
        "template": template_for(db, user["id"]),
        "format_rows": format_rows(db, user["id"]),
        "prefs": {"hide_intro": bool(prefs["hide_intro"]) if prefs else False,
                  "photo": prefs["photo"] if prefs else None},
        "draft": draft,
    }


@router.get("/sales/leaderboard")
def leaderboard(period: str = Query("day", pattern="^(day|week|month|quarter|year|since)$"),
                db: Session = Depends(get_db), user=Depends(_require_user)):
    """Team rankings are visible to administrators and super administrators only."""
    r = role_for(db, user)
    need_admin(r)
    ctx = R.context(db, R.settings(db), R.today(), r["role"] == "super_admin")
    return R.leaderboard(db, ctx, period)


@router.get("/sales/series")
def series(period: str = Query("week", pattern="^(week|month|quarter|year|since)$"),
           db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    ctx = R.context(db, R.settings(db), R.today(), r["role"] == "super_admin")
    if is_admin(r["role"]):
        return R.series(db, ctx, period)
    need_salesperson(r)
    out = R.series(db, ctx, period)
    me = user["id"]
    # Own line and the company average only: other people's lines are removed.
    for k in ("offered", "sold"):
        out[k] = {me: out[k].get(me, [])}
    out["names"] = {me: out["names"].get(me, "")}
    return out


@router.get("/sales/calendar")
def calendar_month(month: Optional[str] = Query(None, pattern=r"^\d{4}-\d{2}$"), db: Session = Depends(get_db), user=Depends(_require_user)):
    """One calendar month of the caller's own offers and sales against the daily targets (the Targets screen). Own numbers only."""
    r = role_for(db, user)
    s, t = R.settings(db), R.today()
    ctx = R.context(db, s, t, r["role"] == "super_admin")
    personal_goal = ctx.get("target_by_person", {}).get(user["id"], {"offers": 20, "sales": 5})
    ctx["target_offers"], ctx["target_sales"] = personal_goal["offers"], personal_goal["sales"]
    try:
        y, m = (int(month[:4]), int(month[5:7])) if month else (t.year, t.month)
        first = date(y, m, 1)
    except ValueError:
        raise HTTPException(400, "month must look like 2026-12")
    if first > t.replace(day=1):
        first = t.replace(day=1)
    last = (first.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)
    to, ts = ctx["target_offers"], ctx["target_sales"]
    days, so_far = [], {"days": 0, "met": 0, "offered": 0, "sold": 0}
    for d in R.daterange(first, last):
        o, sold = ctx["counts"].get((user["id"], d), (0, 0))
        working = R.is_working(d) and d >= s["history_start"]
        status = "off" if not working else "future" if d > t else "today" if d == t else "done"
        days.append({"date": d.isoformat(), "working": working, "status": status, "offered": o, "sold": sold,
                     "met": bool(working and d <= t and o >= to)})
        if working and d <= t and d != t:           # today is still in progress: it counts once it is over
            so_far["days"] += 1
            so_far["met"] += 1 if o >= to else 0
            so_far["offered"] += o
            so_far["sold"] += sold
    prev_ok = first > s["history_start"].replace(day=1)
    nxt = (first.replace(day=28) + timedelta(days=4)).replace(day=1)
    return {"month": first.strftime("%Y-%m"), "label": first.strftime("%B %Y"), "target_offers": to, "target_sales": ts, "days": days,
            "first_weekday": first.weekday(), "prev": (first - timedelta(days=1)).strftime("%Y-%m") if prev_ok else None,
            "next": nxt.strftime("%Y-%m") if nxt <= t else None,
            "summary": {**so_far, "target_offers_total": so_far["days"] * to, "target_sales_total": so_far["days"] * ts}}


@router.post("/sales/yesterday/dismiss")
def dismiss_yesterday(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Cross a customer out of 'offered yesterday, not accepted' (or bring it back with dismissed=false)."""
    r = role_for(db, user)
    need_salesperson(r)
    cid = str(body.get("customer_id") or "")
    try:
        d = date.fromisoformat(str(body.get("entry_date") or ""))
    except ValueError:
        raise HTTPException(400, "entry_date must be a date")
    may_touch_customer(db, r, user, cid)
    if body.get("dismissed", True):
        db.execute(text('''INSERT INTO sales_offer_dismissal(salesperson_id, customer_id, entry_date)
            VALUES (:u, :c, :d) ON CONFLICT DO NOTHING'''), {"u": user["id"], "c": cid, "d": d})
    else:
        db.execute(text("DELETE FROM sales_offer_dismissal WHERE salesperson_id=:u AND customer_id=:c AND entry_date=:d"),
                   {"u": user["id"], "c": cid, "d": d})
    db.commit()
    return {"success": True}


# ---------- salesperson actions ----------
@router.post("/sales/entries")
def save_entry(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Save one customer: Offered and/or the sold lines. Nothing ticked removes the offer.
    Without body.entry_date this is today. With it, an existing entry of the last offer day is changed."""
    r = role_for(db, user)
    need_salesperson(r)
    t = R.today()
    cid = str(body.get("customer_id") or "")
    may_touch_customer(db, r, user, cid)
    if body.get("entry_date") and str(body["entry_date"]) != t.isoformat():
        d = last_offer_day(db, user["id"], t)
        if not d or str(body["entry_date"]) != d.isoformat():
            raise HTTPException(400, "Only today and your last offer day can be changed. Reload the page.")
        if not db.execute(text("SELECT 1 FROM sales_offer WHERE entry_date=:d AND customer_id=:c AND salesperson_id=:u"),
                          {"d": d, "c": cid, "u": user["id"]}).first():
            raise HTTPException(409, "You have no offer for this customer on that day.")
        t = d
    lines = clean_lines(db, body.get("lines") or [])
    offered = bool(body.get("offered")) or bool(lines)
    if not offered:
        db.execute(text("DELETE FROM sales_offer WHERE entry_date=:d AND customer_id=:c"), {"d": t, "c": cid})
        db.execute(text("""UPDATE sales_offer_event SET withdrawn_at=now(), withdraw_reason='Unticked'
            WHERE entry_date=:d AND customer_id=:c AND withdrawn_at IS NULL"""), {"d": t, "c": cid})
        if t == R.today():
            unconfirm_day(db, user["id"], t)
        db.commit()
        return {"success": True, "offered": False, "sold": False}
    oid = upsert_offer(db, user["id"], cid, t, note=body.get("note"), touch_note="note" in body)
    write_lines(db, oid, lines)
    if t == R.today():
        unconfirm_day(db, user["id"], t)
    db.commit()
    return {"success": True, "offered": True, "sold": bool(lines)}


def _entry_day(db, uid, value, t):
    """Today, or the salesperson's last offer day when that date is given: the two days the Offers Panel can change."""
    if not value or str(value) == t.isoformat():
        return t
    d = last_offer_day(db, uid, t)
    if not d or str(value) != d.isoformat():
        raise HTTPException(400, "Only today and your last offer day can be changed. Reload the page.")
    return d


@router.post("/sales/offers/details")
def edit_offer(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Correct what was offered (product, quantity, rate, freight, dispatch point). Sold lines are not touched and no email
    is sent. Quantity and rate are kept as typed, as in the offer window (a quantity may be a range)."""
    r = role_for(db, user)
    need_salesperson(r)
    t = R.today()
    cid = str(body.get("customer_id") or "")
    may_touch_customer(db, r, user, cid)
    d = _entry_day(db, user["id"], body.get("entry_date"), t)
    row = db.execute(text("SELECT id, quote FROM sales_offer WHERE entry_date=:d AND customer_id=:c AND salesperson_id=:u"),
                     {"d": d, "c": cid, "u": user["id"]}).mappings().first()
    if not row:
        raise HTTPException(409, "You have no offer for this customer on that day. Reload the page.")
    typed = []
    for l in body.get("items") or []:
        item = {**l, **{k: str(l.get(k) if l.get(k) is not None else "").strip() for k in ("product", "qty", "rate", "freight", "from")}}
        if item["product"] or item["qty"] or item["rate"]:
            item["product"] = product_name(db, item["product"]) or ""
            typed.append(item)
    if not typed:
        raise HTTPException(400, "Enter at least one product.")

    def merged(quote):          # the items carry their other fields (tanker size, notes ...); the rest of the quote stays
        return json.dumps({**(quote or {}), "items": typed})

    event = db.execute(text("""SELECT id, quote FROM sales_offer_event WHERE entry_date=:d AND customer_id=:c AND salesperson_id=:u
        AND withdrawn_at IS NULL ORDER BY id DESC LIMIT 1"""), {"d": d, "c": cid, "u": user["id"]}).mappings().first()
    if event:
        db.execute(text("UPDATE sales_offer_event SET quote=CAST(:q AS jsonb) WHERE id=:id"), {"q": merged(event["quote"]), "id": event["id"]})
    if event:           # the corrected list is the whole list: an earlier email must not bring a removed chemical back
        db.execute(text("""UPDATE sales_offer_event SET quote=jsonb_set(quote, '{items}', '[]'::jsonb) WHERE entry_date=:d AND customer_id=:c
            AND salesperson_id=:u AND withdrawn_at IS NULL AND id<>:id AND quote IS NOT NULL"""),
                   {"d": d, "c": cid, "u": user["id"], "id": event["id"]})
    db.execute(text("UPDATE sales_offer SET quote=CAST(:q AS jsonb), saved_at=now() WHERE id=:id"), {"q": merged(row["quote"]), "id": row["id"]})
    if d == t:
        unconfirm_day(db, user["id"], t)
    db.commit()
    return {"success": True}


@router.post("/sales/customers/{cid}/offer-email")
def mark_offered_by_email(cid: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Called when the offer email is downloaded or opened: ticks Offered at once and keeps the quote."""
    r = role_for(db, user)
    need_salesperson(r)
    t = R.today()
    may_touch_customer(db, r, user, cid)
    quote = {k: body.get(k) for k in ("items", "to", "cc", "subject", "validity", "channel", "deal_type")}
    quote["items"] = [{**i, "product": product_name(db, i.get("product")) or ""} for i in (quote["items"] or []) if isinstance(i, dict)]
    upsert_offer(db, user["id"], cid, t, quote=quote)
    # One log row per offer sent. The same email copied twice in a row is one offer; a different one (other products, rate,
    # format) is another offer to the same customer.
    q = json.dumps(quote, sort_keys=True, default=str)
    same = db.execute(text("""SELECT 1 FROM sales_offer_event WHERE entry_date=:d AND customer_id=:c AND salesperson_id=:u
            AND withdrawn_at IS NULL AND quote IS NOT NULL AND (quote - 'channel') = (CAST(:q AS jsonb) - 'channel')
            AND sent_at > now() - interval '30 minutes' LIMIT 1"""), {"d": t, "c": cid, "u": user["id"], "q": q}).first()
    if not same:
        db.execute(text("""INSERT INTO sales_offer_event(entry_date, customer_id, salesperson_id, channel, subject, to_addr, quote)
            VALUES (:d, :c, :u, :ch, :s, :to, CAST(:q AS jsonb))"""),
                   {"d": t, "c": cid, "u": user["id"], "ch": quote.get("channel"), "s": quote.get("subject"), "to": quote.get("to"), "q": q})
    unconfirm_day(db, user["id"], t)
    db.commit()
    return {"success": True, "new_offer": not same}


# ---------- offer formats (admin editable, like the Dashboard templates) ----------
# The built-in wording is in the frontend; the database holds edits, hidden flags and added formats.
def _has_formats(db):
    return bool(db.execute(text("SELECT to_regclass('public.sales_offer_format')")).scalar())


def _has_new_columns(db):
    n = db.execute(text("""SELECT count(*) FROM information_schema.columns WHERE table_schema='public'
        AND table_name='sales_offer_format' AND column_name IN ('caption','payment')""")).scalar()
    return n == 2


def format_rows(db, uid=None):
    """Formats everyone sees (owner empty), plus the personal formats of uid when given."""
    if not _has_formats(db):
        return []
    rows = db.execute(text("SELECT * FROM sales_offer_format ORDER BY sort NULLS LAST, name")).mappings().all()
    out = []
    for x in rows:
        d = {k: (v.isoformat() if hasattr(v, "isoformat") else v) for k, v in dict(x).items()}
        owner = d.get("owner_id")
        if owner in (None, "") or (uid is not None and str(owner) == str(uid)):
            out.append(d)
    return out


def _has_owner_column(db):
    return bool(db.execute(text("""SELECT 1 FROM information_schema.columns WHERE table_schema='public'
        AND table_name='sales_offer_format' AND column_name='owner_id'""")).first())


@router.get("/sales/formats")
def list_formats(db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    return {"rows": format_rows(db), "columns": F.COLUMNS, "can_edit": is_admin(r["role"]), "stored": _has_formats(db) and _has_new_columns(db)}


def _need_formats_table(db):
    if not _has_formats(db) or not _has_new_columns(db):
        raise HTTPException(503, "Run backend/migrations/20261219_sales_offer_formats.sql and 20261220_sales_offer_format_caption.sql to save formats.")


def _store_format(db, key, f, uid, active=True, sort=None):
    db.execute(text("""INSERT INTO sales_offer_format(key, name, kind, hint, subject, body, columns, delivery, payment, caption, sort, active, updated_by, updated_at)
        VALUES (:k, :n, :kind, :h, :s, :b, CAST(:c AS jsonb), :d, :p, :cap, :sort, :a, :u, now())
        ON CONFLICT (key) DO UPDATE SET name=excluded.name, kind=excluded.kind, hint=excluded.hint, subject=excluded.subject,
          body=excluded.body, columns=excluded.columns, delivery=excluded.delivery, payment=excluded.payment, caption=excluded.caption,
          sort=excluded.sort, active=excluded.active, updated_by=excluded.updated_by, updated_at=now()"""),
               {"k": key, "n": f["name"], "kind": f["kind"], "h": f["hint"], "s": f["subject"], "b": f["body"],
                "c": json.dumps(f["columns"]), "d": f["delivery"], "p": f["payment"], "cap": f["caption"],
                "sort": sort, "a": active, "u": uid})


@router.post("/sales/formats")
def create_format(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    need_admin(role_for(db, user))
    _need_formats_table(db)
    try:
        f = F.clean(body)
    except ValueError as e:
        raise HTTPException(400, str(e))
    key = "fmt_" + uuid.uuid4().hex[:8]
    _store_format(db, key, f, user["id"], sort=60)
    db.commit()
    return {"success": True, "key": key}


@router.put("/sales/formats/{key}")
def update_format(key: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Saves a built-in (as an edit; the full format is sent) or a format an admin added. active=false hides it."""
    need_admin(role_for(db, user))
    _need_formats_table(db)
    existing = next((x for x in format_rows(db) if x["key"] == key), None)
    if key not in F.BUILTIN_KEYS and not existing:
        raise HTTPException(404, "No such format")
    try:
        f = F.clean(body)
    except ValueError as e:
        raise HTTPException(400, str(e))
    _store_format(db, key, f, user["id"], active=bool(body.get("active", True)), sort=(existing or {}).get("sort") or body.get("sort"))
    db.commit()
    return {"success": True}


@router.delete("/sales/formats/{key}")
def delete_format(key: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Deletes a format an admin added. A built-in is hidden with PUT active=false, and Reset brings it back."""
    need_admin(role_for(db, user))
    _need_formats_table(db)
    if key in F.BUILTIN_KEYS:
        raise HTTPException(400, "A built-in format is hidden, not deleted.")
    db.execute(text("DELETE FROM sales_offer_format WHERE key=:k"), {"k": key})
    db.commit()
    return {"success": True}


@router.post("/sales/formats/{key}/reset")
def reset_format(key: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    need_admin(role_for(db, user))
    _need_formats_table(db)
    if key not in F.BUILTIN_KEYS:
        raise HTTPException(400, "Only built-in formats can be reset.")
    db.execute(text("DELETE FROM sales_offer_format WHERE key=:k"), {"k": key})
    db.commit()
    return {"success": True}


# ---------- a salesperson's own formats (visible only to that person) ----------
def _need_owner_column(db):
    _need_formats_table(db)
    if not _has_owner_column(db):
        raise HTTPException(503, "Run backend/migrations/20261221_sales_offer_format_owner.sql to save your own formats.")


def _own_format(db, key, uid):
    row = db.execute(text("SELECT key FROM sales_offer_format WHERE key=:k AND owner_id=:u"), {"k": key, "u": str(uid)}).first()
    if not row:
        raise HTTPException(404, "No such format of yours")


def _store_own(db, key, f, uid, active=True):
    _store_format(db, key, f, str(uid), active=active, sort=70)
    db.execute(text("UPDATE sales_offer_format SET owner_id=:u WHERE key=:k"), {"u": str(uid), "k": key})


@router.post("/sales/my-formats")
def create_my_format(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    need_salesperson(role_for(db, user))
    _need_owner_column(db)
    try:
        f = F.clean(body)
    except ValueError as e:
        raise HTTPException(400, str(e))
    key = "my_" + uuid.uuid4().hex[:8]
    _store_own(db, key, f, user["id"])
    db.commit()
    return {"success": True, "key": key}


@router.put("/sales/my-formats/{key}")
def update_my_format(key: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    need_salesperson(role_for(db, user))
    _need_owner_column(db)
    _own_format(db, key, user["id"])
    try:
        f = F.clean(body)
    except ValueError as e:
        raise HTTPException(400, str(e))
    _store_own(db, key, f, user["id"], active=bool(body.get("active", True)))
    db.commit()
    return {"success": True}


@router.delete("/sales/my-formats/{key}")
def delete_my_format(key: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    need_salesperson(role_for(db, user))
    _need_owner_column(db)
    _own_format(db, key, user["id"])
    db.execute(text("DELETE FROM sales_offer_format WHERE key=:k AND owner_id=:u"), {"k": key, "u": str(user["id"])})
    db.commit()
    return {"success": True}


DEAL_TYPES = ("bt", "delivered", "exworks", "cipla")


@router.post("/sales/customers/{cid}/deal-type")
def set_deal_type(cid: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """The kind of deal offered today (BT order, Delivered, Ex Works, Cipla). Keeps the row where it is."""
    r = role_for(db, user)
    need_salesperson(r)
    may_touch_customer(db, r, user, cid)
    dt = body.get("deal_type")
    custom = {x["key"] for x in format_rows(db, user["id"]) if x.get("kind") == "offer" and x.get("active", True)}
    if dt not in (set(F.BUILTIN_KEYS) - {"withdraw"}) | custom:
        raise HTTPException(400, "Choose one of the offer formats.")
    row = db.execute(text("SELECT id FROM sales_offer WHERE entry_date=:d AND customer_id=:c"), {"d": R.today(), "c": cid}).first()
    if not row:
        raise HTTPException(409, "Tick Offered first.")
    db.execute(text("UPDATE sales_offer SET quote = COALESCE(quote,'{}'::jsonb) || CAST(:q AS jsonb) WHERE id=:id"),
               {"q": json.dumps({"deal_type": dt}), "id": row[0]})
    db.commit()
    return {"success": True}


@router.post("/sales/customers/{cid}/star")
def toggle_star(cid: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Priority flag: 3 Red, 2 Yellow, 1 Green, the same one Master Data and Collections show. Salespeople: own and unassigned customers. Admins: any.
    Level 3 is the existing star (is_star), so the shorter offer limits and the admin screens keep working. {"star": bool} is still accepted."""
    r = role_for(db, user)
    may_touch_customer(db, r, user, cid)
    level = body.get("level", 3 if body.get("star") else 1)
    if level not in (1, 2, 3):
        raise HTTPException(400, "Priority must be 1 (Green), 2 (Yellow) or 3 (Red)")
    name = db.execute(text("SELECT name FROM sales_customer WHERE id=:id"), {"id": cid}).scalar()
    if not name:
        raise HTTPException(404, "Customer not found")
    set_priority(db, name, level, user["id"])
    db.commit()
    return {"success": True, "level": level, "is_star": level == 3}


@router.post("/sales/customers/{cid}/offer-withdraw")
def withdraw_offer(cid: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Withdraws one offer of today, or of the last offer day (body.entry_date): body.event_id or, without it, the latest one. The customer is unticked when no offer is
    left and nothing was sold; with another offer still out it stays ticked, and with a sale it stays green."""
    r = role_for(db, user)
    need_salesperson(r)
    t = R.today()
    may_touch_customer(db, r, user, cid)
    today, t = t, _entry_day(db, user["id"], body.get("entry_date"), t)
    row = db.execute(text("""SELECT o.id, o.quote, EXISTS (SELECT 1 FROM sales_offer_line l WHERE l.offer_id=o.id) AS sold
        FROM sales_offer o WHERE o.entry_date=:d AND o.customer_id=:c"""), {"d": t, "c": cid}).mappings().first()
    if not row or (t != today and not db.execute(text("SELECT 1 FROM sales_offer WHERE id=:id AND salesperson_id=:u"),
                                                {"id": row["id"], "u": user["id"]}).first()):
        raise HTTPException(409, "There is no offer on that day to withdraw.")
    active = db.execute(text("""SELECT id, quote FROM sales_offer_event WHERE entry_date=:d AND customer_id=:c AND salesperson_id=:u
        AND withdrawn_at IS NULL ORDER BY id"""), {"d": t, "c": cid, "u": user["id"]}).mappings().all()
    if not active and row["sold"]:
        raise HTTPException(409, "This offer already has a sale. Remove the sold lines first.")
    target = None
    if active:
        want = body.get("event_id")
        target = next((e for e in active if str(e["id"]) == str(want)), None) if want not in (None, "") else active[-1]
        if target is None:
            raise HTTPException(409, "That offer was already withdrawn.")
        db.execute(text("UPDATE sales_offer_event SET withdrawn_at=now(), withdraw_reason=:why WHERE id=:id"),
                   {"id": target["id"], "why": body.get("reason")})
    left = [e for e in active if target is None or e["id"] != target["id"]]
    if db.execute(text("SELECT to_regclass('public.sales_offer_withdrawal')")).scalar():
        quote = target["quote"] if target is not None else row["quote"]
        db.execute(text("""INSERT INTO sales_offer_withdrawal(entry_date, customer_id, salesperson_id, quote, subject, to_addr, reason)
            VALUES (:d, :c, :u, CAST(:q AS jsonb), :s, :to, :why)"""),
                   {"d": t, "c": cid, "u": user["id"], "q": json.dumps(quote) if quote else None,
                    "s": body.get("subject"), "to": body.get("to"), "why": body.get("reason")})
    if left:
        db.execute(text("UPDATE sales_offer SET quote=CAST(:q AS jsonb) WHERE id=:id"),
                   {"q": json.dumps(left[-1]["quote"]) if left[-1]["quote"] else None, "id": row["id"]})
    elif not row["sold"]:
        db.execute(text("DELETE FROM sales_offer WHERE id=:id"), {"id": row["id"]})
    if t == today:
        unconfirm_day(db, user["id"], t)
    db.commit()
    return {"success": True, "offers_left": len(left), "still_offered": bool(left) or bool(row["sold"])}


@router.post("/sales/day/confirm")
def confirm_day(db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    need_salesperson(r)
    db.execute(text('''INSERT INTO sales_day(salesperson_id, entry_date, confirmed_at)
        VALUES (:u, :d, now()) ON CONFLICT (salesperson_id, entry_date)
        DO UPDATE SET confirmed_at=now()'''), {"u": user["id"], "d": R.today()})
    db.commit()
    return {"success": True}


@router.put("/sales/draft")
def save_draft(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Unsaved screen state, kept on the server so a reload does not lose it."""
    r = role_for(db, user)
    need_salesperson(r)
    t = R.today()
    data = body.get("data")
    if not data:
        db.execute(text("DELETE FROM sales_draft WHERE salesperson_id=:u AND entry_date=:d"),
                   {"u": user["id"], "d": t})
    else:
        db.execute(text('''INSERT INTO sales_draft(salesperson_id, entry_date, data, saved_at)
            VALUES (:u, :d, CAST(:x AS jsonb), now())
            ON CONFLICT (salesperson_id, entry_date) DO UPDATE SET data=excluded.data, saved_at=now()'''),
                   {"u": user["id"], "d": t, "x": json.dumps(data)})
    db.commit()
    return {"success": True}


def _meeting_row(x):
    return {"id": x["id"], "date": x["meeting_date"].isoformat(), "customer_id": x["customer_id"], "customer": x["customer"], "place": x["place"] or "",
            "notes": x["notes"] or "", "salesperson_id": x["salesperson_id"], "salesperson": x["sp"], "saved_at": x["saved_at"].isoformat() if x["saved_at"] else None,
            "updated_at": x["updated_at"].isoformat() if x["updated_at"] else None, "history": x["history"] or []}


MEETING_SELECT = '''SELECT m.id, m.meeting_date, m.customer_id, c.name AS customer, m.place, m.notes, m.salesperson_id, m.saved_at, m.updated_at, m.history,
        COALESCE(sr.display_name, (SELECT u.name FROM public."User" u WHERE u.id=m.salesperson_id)) AS sp
    FROM sales_meeting m JOIN sales_customer c ON c.id=m.customer_id LEFT JOIN sales_roles sr ON sr.user_id=m.salesperson_id'''


def _meeting_date(v, default=None):
    if v in (None, ""):
        return default
    try:
        d = date.fromisoformat(str(v)[:10])
    except ValueError:
        raise HTTPException(400, "Meeting date is not a valid date") from None
    t = R.today()
    if d < t.replace(year=t.year - 3) or d > t + timedelta(days=366):
        raise HTTPException(400, "Meeting date is too far from today")
    return d


def _meeting_for(db, r, user, mid):
    m = db.execute(text("SELECT id, salesperson_id, customer_id, meeting_date, place, notes, history FROM sales_meeting WHERE id=:i"), {"i": mid}).mappings().first()
    if not m:
        raise HTTPException(404, "Meeting not found")
    if not is_admin(r["role"]) and m["salesperson_id"] != user["id"]:
        raise HTTPException(403, "You can change only your own meetings")
    return dict(m)


@router.get("/sales/meetings")
def list_meetings(customer_id: Optional[str] = Query(None), q: Optional[str] = Query(None), frm: Optional[date] = Query(None, alias="from"),
                  to: Optional[date] = Query(None), limit: int = Query(500, ge=1, le=2000),
                  db: Session = Depends(get_db), user=Depends(_require_user)):
    """Meetings, newest first. A salesperson sees their own; an admin sees everyone's."""
    r = role_for(db, user)
    where, params = ["(:adm OR m.salesperson_id=:uid)"], {"adm": is_admin(r["role"]), "uid": user["id"], "lim": limit}
    if customer_id:
        where.append("m.customer_id=:cid"); params["cid"] = customer_id
    if q and q.strip():
        where.append("(c.name ILIKE :q OR COALESCE(m.place,'') ILIKE :q OR COALESCE(m.notes,'') ILIKE :q)"); params["q"] = f"%{q.strip()}%"
    if frm:
        where.append("m.meeting_date>=:frm"); params["frm"] = frm
    if to:
        where.append("m.meeting_date<=:to"); params["to"] = to
    rows = db.execute(text(f"{MEETING_SELECT} WHERE {' AND '.join(where)} ORDER BY m.meeting_date DESC, m.id DESC LIMIT :lim"), params).mappings().all()
    return {"meetings": [_meeting_row(x) for x in rows]}


def _meeting_event(user, r, what):
    return {"at": datetime.now(R.TZ).isoformat(timespec="seconds"), "by": r["display_name"], "what": what}


@router.post("/sales/meetings")
def log_meeting(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Add a meeting: date (today when left out), customer, place, notes."""
    r = role_for(db, user)
    cid = str(body.get("customer_id") or "")
    may_touch_customer(db, r, user, cid)
    d = _meeting_date(body.get("date"), R.today())
    place, notes = str(body.get("place") or "").strip()[:200] or None, str(body.get("notes") or "").strip()[:MAX_TEXT] or None
    mid = db.execute(text('''INSERT INTO sales_meeting(meeting_date, customer_id, salesperson_id, place, notes, history)
        VALUES (:d, :c, :u, :p, :n, CAST(:h AS jsonb)) RETURNING id'''),
                     {"d": d, "c": cid, "u": user["id"], "p": place, "n": notes, "h": json.dumps([_meeting_event(user, r, "Added")])}).scalar_one()
    db.commit()
    row = db.execute(text(f"{MEETING_SELECT} WHERE m.id=:i"), {"i": mid}).mappings().first()
    return {"success": True, "meeting": _meeting_row(row)}


@router.put("/sales/meetings/{mid}")
def update_meeting(mid: int, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    m = _meeting_for(db, r, user, mid)
    d = _meeting_date(body.get("date"), m["meeting_date"]) if "date" in body else m["meeting_date"]
    place = (str(body.get("place") or "").strip()[:200] or None) if "place" in body else m["place"]
    notes = (str(body.get("notes") or "").strip()[:MAX_TEXT] or None) if "notes" in body else m["notes"]
    changes = []
    if d != m["meeting_date"]:
        changes.append(f"Date {m['meeting_date'].isoformat()} to {d.isoformat()}")
    if (place or "") != (m["place"] or ""):
        changes.append(f"Place \"{m['place'] or ''}\" to \"{place or ''}\"")
    if (notes or "") != (m["notes"] or ""):
        changes.append("Notes changed" + (f" (was: {(m['notes'] or '')[:80]})" if m["notes"] else " (were empty)"))
    if not changes:
        return {"success": True, "meeting": None}
    hist = list(m["history"] or []) + [_meeting_event(user, r, "; ".join(changes))]
    db.execute(text("UPDATE sales_meeting SET meeting_date=:d, place=:p, notes=:n, history=CAST(:h AS jsonb), updated_at=now(), saved_at=now() WHERE id=:i"),
               {"d": d, "p": place, "n": notes, "h": json.dumps(hist), "i": mid})
    db.commit()
    row = db.execute(text(f"{MEETING_SELECT} WHERE m.id=:i"), {"i": mid}).mappings().first()
    return {"success": True, "meeting": _meeting_row(row)}


@router.delete("/sales/meetings/{mid}")
def delete_meeting(mid: int, db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    m = _meeting_for(db, r, user, mid)
    _audit(db, user, "SALES_MEETING_DELETED", f"{m['customer_id']} {m['meeting_date']} {m['place'] or ''} {(m['notes'] or '')[:200]}")
    db.execute(text("DELETE FROM sales_meeting WHERE id=:i"), {"i": mid})
    db.commit()
    return {"success": True}


# ---------- team lead for the day report ----------
def _clean_lead(body):
    emails = lambda v: ", ".join(dict.fromkeys(x.strip() for x in str(v or "").replace(";", ",").split(",") if x.strip()))[:400] or None  # noqa: E731
    return {"n": str(body.get("name") or "").strip()[:120] or None, "e": emails(body.get("to")), "c": emails(body.get("cc"))}


@router.put("/sales/report-lead")
def save_report_lead(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """The team lead's name and emails for my day report, kept on the server so they appear on every device."""
    role_for(db, user)
    db.execute(text("UPDATE sales_roles SET lead_name=:n, lead_email=:e, lead_cc=:c WHERE user_id=:u"), {**_clean_lead(body), "u": user["id"]})
    db.commit()
    return {"success": True}


@router.get("/sales/admin/leads")
def get_leads(db: Session = Depends(get_db), user=Depends(_require_user)):
    need_admin(role_for(db, user))
    rows = db.execute(text("SELECT user_id, display_name, lead_name, lead_email, lead_cc FROM sales_roles WHERE role='salesperson' ORDER BY display_name")).mappings().all()
    return {"people": [{"id": x["user_id"], "name": x["display_name"], "lead": x["lead_name"] or "", "to": x["lead_email"] or "", "cc": x["lead_cc"] or ""} for x in rows]}


@router.put("/sales/admin/leads")
def set_leads(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Admin sets the team lead for one salesperson (ids: [id]) or for several / all at once."""
    need_admin(role_for(db, user))
    ids = [str(i) for i in (body.get("ids") or [])]
    if not ids:
        raise HTTPException(400, "Choose at least one salesperson")
    res = db.execute(text("UPDATE sales_roles SET lead_name=:n, lead_email=:e, lead_cc=:c WHERE role='salesperson' AND user_id = ANY(:ids)"), {**_clean_lead(body), "ids": ids})
    _audit(db, user, "SALES_REPORT_LEAD_SET", f"{res.rowcount} salespeople")
    db.commit()
    return {"success": True, "updated": res.rowcount}


@router.put("/sales/template")
def save_template(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    need_salesperson(r)
    vals = {k: str(body.get(k) or "")[:MAX_TEXT] for k in ("subject", "cc", "body", "signature")}
    db.execute(text('''INSERT INTO sales_template(salesperson_id, subject, cc, body, signature, updated_at)
        VALUES (:u, :subject, :cc, :body, :signature, now())
        ON CONFLICT (salesperson_id) DO UPDATE SET subject=excluded.subject, cc=excluded.cc,
          body=excluded.body, signature=excluded.signature, updated_at=now()'''), {"u": user["id"], **vals})
    db.commit()
    return {"success": True}


@router.put("/sales/prefs")
def save_prefs(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    photo = body.get("photo")
    if photo is not None and (not str(photo).startswith("data:image/") or len(str(photo)) > MAX_PHOTO_CHARS):
        raise HTTPException(400, "Photo must be an image smaller than 300 KB")
    db.execute(text('''INSERT INTO sales_pref(user_id, hide_intro, photo) VALUES (:u, :h, :p)
        ON CONFLICT (user_id) DO UPDATE SET hide_intro=excluded.hide_intro,
          photo=COALESCE(excluded.photo, sales_pref.photo)'''),
               {"u": user["id"], "h": bool(body.get("hide_intro")), "p": photo})
    db.commit()
    return {"success": True}


@router.patch("/sales/customers/{cid}/details")
def customer_details(cid: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Emails, greeting, payment, dispatch point and signature. Salespeople: own customers. Admins: any."""
    r = role_for(db, user)
    may_touch_customer(db, r, user, cid)
    db.execute(text('''UPDATE sales_customer SET email_to=:to, email_cc=:cc, contact_name=:contact,
        payment_terms=:pay, deliver_from=:deliver, signature=:sig, updated_at=now(), updated_by=:by
        WHERE id=:id'''), {
        "id": cid, "by": user["id"],
        "to": str(body.get("to") or "").strip() or None,
        "cc": str(body.get("cc") or "").strip() or None,
        "contact": str(body.get("contact") or "").strip() or "Sir/Madam",
        "pay": str(body.get("pay") or "").strip() or None,
        "deliver": str(body.get("deliver") or "").strip() or None,
        "sig": str(body.get("signature") or "")[:MAX_TEXT] or None,
    })
    _share_emails_with_directory(db, cid, body.get("to"), body.get("cc"))
    db.commit()
    _to_master(db, user, [cid])
    return {"success": True}


EMAIL_RE = re.compile(r"^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$")


@router.patch("/sales/customers/{cid}/emails")
def customer_emails(cid: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """To / CC typed in the Email window. Saved on the Offers customer and in Master data > Customer Directory."""
    r = role_for(db, user)
    may_touch_customer(db, r, user, cid)
    fields = {}
    for key in ("to", "cc"):
        if key not in body:
            continue
        parts = [x.strip() for x in str(body.get(key) or "").replace(";", ",").split(",") if x.strip()]
        bad = [x for x in parts if not EMAIL_RE.match(x)]
        if bad:
            raise HTTPException(400, f"Not an email ID: {bad[0]}")
        fields[key] = ", ".join(parts)
    if not fields.get("to"):                        # an emptied To box never wipes the saved address
        fields.pop("to", None)
    if not fields:
        return {"success": True}
    for key, column in (("to", "email_to"), ("cc", "email_cc")):
        if key in fields:
            db.execute(text(f"UPDATE sales_customer SET {column}=:v, updated_at=now(), updated_by=:by WHERE id=:id"),
                       {"v": fields[key] or None, "by": user["id"], "id": cid})
    _share_emails_with_directory(db, cid, fields.get("to"), fields.get("cc"), clear_cc="cc" in fields)
    db.commit()
    _to_master(db, user, [cid])
    return {"success": True}


# ---------- what the customer owes ----------
_NAME_WORDS = {"private": "pvt", "p": "pvt", "limited": "ltd", "company": "co"}


def _name_key(name):
    """The same company however its name is punctuated or abbreviated: "Pvt. Ltd." and "Private Limited" match."""
    words = re.sub(r"[^a-z0-9]+", " ", str(name or "").lower().replace("&", " and ")).split()
    return "".join(_NAME_WORDS.get(w, w) for w in words)


def _same_name_ids(db, name):
    """Customer Directory entries of this company."""
    key = _name_key(name)
    return [x["id"] for x in db.execute(text('SELECT id, name FROM public."Customer"')).mappings() if _name_key(x["name"]) == key]


def directory_ids(db):
    """{name without case, spaces and punctuation: [Customer ids]}, location groups under their parent."""
    out = {}
    rows = db.execute(text('SELECT id, name, "parentId" AS parent FROM public."Customer"')).mappings().all()
    children = {}
    for x in rows:
        out.setdefault(_name_key(x["name"]), set()).add(x["id"])
        if x["parent"]:
            children.setdefault(x["parent"], []).append(x["id"])
    for ids in out.values():
        ids.update([child for i in ids for child in children.get(i, [])])
    return out


def credit_figures(db):
    """Credit and Expo per name, the figures of the Credit Limit tab: the credit limit, and open invoices less payment holds."""
    try:
        holds = bool(db.execute(text("SELECT to_regclass('recon.payment_hold') IS NOT NULL")).scalar())
        customers = {x["id"]: dict(x) for x in db.execute(text('''SELECT c.id, c."creditLimit" AS lim, c."originalCreditLimit" AS original,
            COALESCE((SELECT SUM(i."outstandingAmount") FROM public."Invoice" i WHERE i."customerId"=c.id AND i."isPaid"=false),0) AS os
            FROM public."Customer" c''')).mappings()}
        held = {x["k"]: float(x["h"] or 0) for x in db.execute(text(
            'SELECT "customerKey" AS k, SUM("activeAmount") AS h FROM recon.payment_hold WHERE "activeAmount">0 GROUP BY 1')).mappings()} if holds else {}
        out = {}
        for key, ids in directory_ids(db).items():
            rows = [customers[i] for i in ids if i in customers]
            limits = [float(x["lim"] if x["lim"] is not None else x["original"]) for x in rows
                      if x["lim"] is not None or x["original"] is not None]
            out[key] = {"credit": max(limits) if limits else None,
                        "expo": round(sum(max(0.0, float(x["os"] or 0) - held.get(x["id"], 0.0)) for x in rows), 2)}
        return out
    except Exception:               # the figures are a help; the Offers screen works without them
        db.rollback()
        return {}


@router.get("/sales/customers/{cid}/dues")
def customer_dues(cid: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Shown before an offer is written: every open invoice, what is due, what is not yet due."""
    r = role_for(db, user)
    may_touch_customer(db, r, user, cid)
    name = db.execute(text("SELECT name FROM sales_customer WHERE id=:c"), {"c": cid}).scalar()
    from apps.payments.collection_view import open_invoices
    ids = sorted(directory_ids(db).get(_name_key(name), set()))
    invoices = open_invoices(db, ids)
    invoices.sort(key=lambda i: (i["dueDate"] is None, i["dueDate"] or "", i["number"] or ""))
    due = [i for i in invoices if i["days"] is not None and i["days"] >= 0]
    figures = credit_figures(db).get(_name_key(name), {})
    phones = db.execute(text('SELECT phone FROM public."Customer" WHERE id = ANY(:ids) AND COALESCE(phone,\'\')<>\'\' LIMIT 1'),
                        {"ids": ids}).scalar() if ids else None
    return {"found": bool(ids), "invoices": invoices, "phone": phones,
            "due": round(sum(i["outstanding"] for i in due), 2),
            "not_due": round(sum(i["outstanding"] for i in invoices if i not in due), 2),
            "credit": figures.get("credit"), "expo": figures.get("expo")}


# ---------- admin: customers ----------
CUSTOMER_FIELDS = {"is_star", "is_ignored", "salesperson_id", "active", "email_to", "email_cc",
                   "contact_name", "payment_terms", "deliver_from", "signature"}


def _check_owner(db, value):
    if value in (None, ""):
        return None
    ok = db.execute(text("SELECT 1 FROM sales_roles WHERE user_id=:u AND role='salesperson'"),
                    {"u": str(value)}).first()
    if not ok:
        raise HTTPException(400, "Selected owner is not a Sales Tracker salesperson")
    return str(value)


@router.post("/sales/customers")
def add_customer(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    need_admin(r)
    name = str(body.get("name") or "").strip()
    if not name:
        raise HTTPException(400, "Customer name is required")
    owner = _check_owner(db, body.get("salesperson_id"))
    try:
        cid = db.execute(text('''INSERT INTO sales_customer(name, salesperson_id, email_to, email_cc,
            contact_name, payment_terms, deliver_from, is_star, is_ignored, updated_by)
            VALUES (:name, :owner, :to, :cc, :contact, :pay, :deliver, :star, :ign, :by) RETURNING id'''), {
            "name": name, "owner": owner,
            "to": body.get("email_to") or None, "cc": body.get("email_cc") or None,
            "contact": body.get("contact_name") or "Sir/Madam", "pay": body.get("payment_terms") or None,
            "deliver": body.get("deliver_from") or None, "star": bool(body.get("is_star")),
            "ign": bool(body.get("is_ignored")), "by": user["id"]}).scalar_one()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "A customer with this name already exists")
    if body.get("is_star"):
        set_priority(db, name, 3, user["id"])
    _audit(db, user, "SALES_CUSTOMER_ADDED", name)
    db.commit()
    _share_emails_with_directory(db, cid, body.get("email_to"), body.get("email_cc")); db.commit()
    _to_master(db, user, [cid])
    return {"success": True, "id": cid}


@router.patch("/sales/customers/{cid}")
def edit_customer(cid: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    need_admin(r)
    sets, params = [], {"id": cid, "by": user["id"]}
    for k, v in body.items():
        if k not in CUSTOMER_FIELDS:
            continue
        if k == "salesperson_id":
            v = _check_owner(db, v)
        sets.append(f"{k}=:{k}")
        params[k] = v
    if not sets:
        raise HTTPException(400, "No editable fields supplied")
    sets += ["updated_at=now()", "updated_by=:by"]
    res = db.execute(text(f"UPDATE sales_customer SET {', '.join(sets)} WHERE id=:id"), params)
    if not res.rowcount:
        raise HTTPException(404, "Customer not found")
    if "is_star" in params:                     # the admin's flag button: keep the shared flag in step
        set_priority(db, db.execute(text("SELECT name FROM sales_customer WHERE id=:id"), {"id": cid}).scalar(),
                     3 if params["is_star"] else 1, user["id"])
    _audit(db, user, "SALES_CUSTOMER_UPDATED", cid)
    db.commit()
    if "email_to" in params or "email_cc" in params:
        c = db.execute(text("SELECT email_to, email_cc FROM sales_customer WHERE id=:i"), {"i": cid}).mappings().first()
        if c:
            _share_emails_with_directory(db, cid, c["email_to"], c["email_cc"]); db.commit()
    _to_master(db, user, [cid])
    return {"success": True}


def _to_master(db, user, ids):
    """What an admin sets on an Offers customer is saved in the global Customer Master too. Never blocks the Offers save."""
    try:
        push_offers_to_master(db, user, ids)
    except Exception:
        db.rollback()
        import logging
        logging.getLogger(__name__).exception("Offers -> Customer Master sync failed")


def _yes(v):
    return str(v or "").strip().lower() in ("yes", "y", "true", "1")


from apps.sales.sync import match_salesperson, push_offers_to_master      # noqa: E402  (shared with the Customer Master sync)


@router.get("/sales/customers/from-master")
def customers_from_master(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Customer Master -> Offers: EVERY customer in the master, active or not, as rows of a customer-list upload. The screen previews them through
    /sales/customers/import before anything is saved.
      * a salesman with a Sales Tracker profile        -> that salesperson's customer
      * a broker (an OS salesman entry without a login) -> filed under the broker's name; whoever has that entry ticked in Map OS sees it
      * NONE, blank, or a salesman without a profile    -> nobody's: every salesperson sees it"""
    r = role_for(db, user)
    need_admin(r)
    from apps.customers.master import master_rows
    from apps.customers.salesman_alias import NONE_LABEL, canonical, kind
    people = R.salespeople(db)
    rows, groups = [], {"salespeople": 0, "brokers": 0, "unassigned": 0}
    for m in master_rows(db):
        who = match_salesperson(m["salesman"], people)
        label = canonical(m["salesman"])
        owner_label = ""
        if who:
            groups["salespeople"] += 1
        elif label and kind(label) == "broker":
            owner_label = label
            groups["brokers"] += 1
        else:
            groups["unassigned"] += 1
        rows.append({"Customer": m["name"], "Salesperson": who["name"] if who else "", "Owner label": owner_label,
                     "Active": "Yes" if m["status"] == "Active" else "No"})
    return {"rows": rows, "skipped": [], "skippedTotal": 0, "groups": groups}


@router.post("/sales/customers/import")
def import_customers(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Upload or paste a customer list. apply=false returns the preview; apply=true saves it."""
    r = role_for(db, user)
    need_admin(r)
    rows = body.get("rows") or []
    if not isinstance(rows, list) or not rows or len(rows) > 2000:
        raise HTTPException(400, "Send between 1 and 2000 rows")
    people = {p["name"].strip().lower(): p["id"] for p in R.salespeople(db)}
    plan, seen = [], set()
    for raw in rows:
        if not isinstance(raw, dict):
            continue
        row = {str(k).strip().lower(): ("" if v is None else str(v).strip()) for k, v in raw.items()}
        name = row.get("customer", "")
        item = {"customer": name, "salesperson": row.get("salesperson", ""), "action": "", "reason": ""}
        if not name:
            plan.append({**item, "action": "skipped", "reason": "No customer name"})
            continue
        key = db.execute(text("SELECT public.sales_name_key(:n)"), {"n": name}).scalar()
        if key in seen:
            plan.append({**item, "action": "skipped", "reason": "Listed twice in this file"})
            continue
        seen.add(key)
        from_master = "owner label" in row           # rows built from the Customer Master: broker / unassigned customers and not-active ones are allowed
        owner = people.get(row.get("salesperson", "").lower())
        owner_label = (row.get("owner label") or "").strip() or None
        if not owner and not from_master:
            plan.append({**item, "action": "skipped", "reason": "Unknown salesperson"})
            continue
        want_active = _yes(row.get("active")) if from_master else None
        if from_master:
            item["salesperson"] = (row.get("salesperson") or owner_label or "Unassigned (every salesperson)") + ("" if want_active else " (not active)")
        existing = db.execute(text('''SELECT id, salesperson_id, owner_label, active, email_to, email_cc, contact_name, payment_terms,
            deliver_from FROM sales_customer WHERE name_key=:k ORDER BY active DESC LIMIT 1'''), {"k": key}).mappings().first()
        details = {
            "email_to": row.get("email") or None, "email_cc": row.get("cc") or None,
            "contact_name": row.get("dear") or None, "payment_terms": row.get("payment") or None,
            "deliver_from": row.get("deliver from") or None,
        }
        item.update(details=details, owner=owner, star=_yes(row.get("star")), ignore=_yes(row.get("ignore")),
                    label=owner_label, master=from_master, active=want_active)
        if not existing:
            item["action"] = "new"
        elif existing["salesperson_id"] != owner or (from_master and not owner and (existing["owner_label"] or None) != owner_label):
            item.update(action="moved", id=existing["id"])
        elif from_master and bool(existing["active"]) != bool(want_active):
            item.update(action="updated", id=existing["id"])
        else:
            changed = any(v and v != (existing[k] or None) for k, v in details.items())
            item.update(action="updated" if changed else "same", id=existing["id"])
        plan.append(item)

    counts = {}
    for it in plan:
        counts[it["action"]] = counts.get(it["action"], 0) + 1
    if body.get("apply"):
        for it in plan:
            if it["action"] not in ("new", "moved", "updated"):
                continue
            d = it["details"]
            if it["action"] == "new":
                db.execute(text('''INSERT INTO sales_customer(name, salesperson_id, owner_label, active, email_to, email_cc,
                    contact_name, payment_terms, deliver_from, is_star, is_ignored, updated_by)
                    VALUES (:n, :o, :lab, :act, :to, :cc, COALESCE(:contact, 'Sir/Madam'), :pay, :deliver, :star, :ign, :by)'''),
                           {"n": it["customer"], "o": it["owner"], "lab": it["label"], "act": True if it["active"] is None else it["active"], "to": d["email_to"], "cc": d["email_cc"],
                            "contact": d["contact_name"], "pay": d["payment_terms"], "deliver": d["deliver_from"],
                            "star": it["star"], "ign": it["ignore"], "by": user["id"]})
            else:
                db.execute(text('''UPDATE sales_customer SET salesperson_id=:o,
                    owner_label=CASE WHEN :m THEN :lab ELSE owner_label END, active=CASE WHEN :m THEN :act ELSE active END,
                    email_to=COALESCE(:to, email_to), email_cc=COALESCE(:cc, email_cc),
                    contact_name=COALESCE(:contact, contact_name), payment_terms=COALESCE(:pay, payment_terms),
                    deliver_from=COALESCE(:deliver, deliver_from), updated_at=now(), updated_by=:by
                    WHERE id=:id'''), {"o": it["owner"], "m": bool(it["master"]), "lab": it["label"], "act": bool(it["active"]), "to": d["email_to"], "cc": d["email_cc"],
                                       "contact": d["contact_name"], "pay": d["payment_terms"],
                                       "deliver": d["deliver_from"], "by": user["id"], "id": it["id"]})
        for it in plan:
            if it["action"] == "new" and it["star"]:
                set_priority(db, it["customer"], 3, user["id"])
        _audit(db, user, "SALES_CUSTOMERS_IMPORTED", json.dumps(counts))
        db.commit()
        names = [it["customer"] for it in plan if it["action"] in ("new", "moved", "updated")]
        if names:
            ids = [x[0] for x in db.execute(text("SELECT id FROM sales_customer WHERE name = ANY(:n)"), {"n": names}).all()]
            _to_master(db, user, ids)
    for it in plan:
        it.pop("details", None)
    return {"applied": bool(body.get("apply")), "counts": counts, "plan": plan}


# ---------- admin: reports ----------
@router.get("/sales/admin/offers")
def admin_offers(frm: Optional[date] = Query(None, alias="from"), to: Optional[date] = Query(None),
                 db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    need_admin(r)
    s = R.settings(db)
    a = max(frm or (R.today() - timedelta(days=30)), s["history_start"])
    b = to or R.today()
    rows = db.execute(text('''
        SELECT o.id, o.entry_date, c.id AS customer_id, c.name AS customer, sr.display_name AS sp,
               o.salesperson_id, o.note, o.quote,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('line_no', l.line_no, 'product', l.product,
                   'qty', l.qty_mt, 'rate', l.rate_per_kg, 'deliver', l.deliver_from, 'pay', l.payment_terms,
                   'freight', l.freight, 'notes', l.notes) ORDER BY l.line_no)
                 FROM sales_offer_line l WHERE l.offer_id=o.id), '[]'::jsonb) AS lines,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('items', COALESCE(e.quote->'items', '[]'::jsonb)) ORDER BY e.id)
                 FROM sales_offer_event e WHERE e.entry_date=o.entry_date AND e.customer_id=o.customer_id
                   AND e.salesperson_id=o.salesperson_id AND e.withdrawn_at IS NULL), '[]'::jsonb) AS events
        FROM sales_offer o
        JOIN sales_customer c ON c.id=o.customer_id
        JOIN sales_roles sr ON sr.user_id=o.salesperson_id
        WHERE o.entry_date BETWEEN :a AND :b
        ORDER BY o.entry_date DESC, sr.display_name, c.name
        LIMIT 100000'''), {"a": a, "b": b}).mappings().all()
    codes = R.product_codes(db)
    return {"from": a.isoformat(), "to": b.isoformat(), "rows": [with_items(offer_payload(x), x["events"], codes) for x in rows]}


# ---------- targets (set by the super admin) ----------
TARGET_PERIODS = {"day": "today", "week": "this week (Mon-Sat)", "month": "this month", "quarter": "this quarter"}
TARGET_METRICS = {"qty": "Quantity sold (MT)", "value": "Value sold (Rs crore)"}


def _window(period, t):
    return {"day": t, "week": R.monday_of(t), "month": R.month_start(t), "quarter": R.quarter_start(t)}[period], t


def _progress(db, pid, metric, period, amount, t):
    a, b = _window(period, t)
    row = db.execute(text('''SELECT COALESCE(SUM(l.qty_mt),0) AS qty,
            COALESCE(SUM(l.qty_mt * 1000 * COALESCE(l.rate_per_kg,0) / 10000000.0),0) AS value
        FROM sales_offer o JOIN sales_offer_line l ON l.offer_id=o.id
        WHERE o.salesperson_id=:p AND o.entry_date BETWEEN :a AND :b'''), {"p": pid, "a": a, "b": b}).mappings().one()
    done = float(row["qty"] if metric == "qty" else row["value"])
    amount = float(amount)
    return {"done": round(done, 2), "target": amount, "pct": round(100 * done / amount) if amount else 0,
            "from": a.isoformat(), "to": b.isoformat()}


def _has_targets(db):
    """The targets table comes from migration 20261217_sales_targets.sql; until it is run, targets simply do not exist."""
    return bool(db.execute(text("SELECT to_regclass('public.sales_target')")).scalar())


def _target_row(db, person, t):
    x = db.execute(text("SELECT metric, period, amount FROM sales_target WHERE salesperson_id=:p"), {"p": person["id"]}).mappings().first() if _has_targets(db) else None
    daily = db.execute(text("SELECT COALESCE(daily_offer_target,20) AS offers, COALESCE(daily_sold_target,5) AS sales FROM sales_roles WHERE user_id=:p"), {"p": person["id"]}).mappings().first()
    out = {"salesperson_id": person["id"], "name": person["name"], "target": None,
           "daily_offer_target": int((daily or {}).get("offers") or 20), "daily_sold_target": int((daily or {}).get("sales") or 5)}
    auto = R.customer_quarter_targets(db).get(str(person["id"]))          # added up from the Customer Master
    out["target_auto"] = auto
    if auto:
        x = {"metric": "qty", "period": "quarter", "amount": auto["mt"]}
    if x:
        out["target"] = {"metric": x["metric"], "period": x["period"], "amount": float(x["amount"]),
                         "metric_label": TARGET_METRICS[x["metric"]], "period_label": TARGET_PERIODS[x["period"]],
                         **_progress(db, person["id"], x["metric"], x["period"], x["amount"], t)}
    return out


def _people(db):
    return [{"id": x["user_id"], "name": x["display_name"]} for x in db.execute(
        text("SELECT user_id, display_name FROM sales_roles WHERE role='salesperson' ORDER BY display_name")).mappings()]


@router.get("/sales/targets")
def get_targets(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Admins see everyone's target and progress; a salesperson sees only their own."""
    r = role_for(db, user)
    t = R.today()
    if is_admin(r["role"]):
        return {"can_edit": True, "metrics": TARGET_METRICS, "periods": TARGET_PERIODS,
                "rows": [_target_row(db, p, t) for p in _people(db)]}
    return {"can_edit": False, "metrics": TARGET_METRICS, "periods": TARGET_PERIODS,
            "rows": [_target_row(db, {"id": user["id"], "name": r["display_name"]}, t)]}


@router.put("/sales/targets/{pid}")
def set_target(pid: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Admin can set per-salesperson daily offer/sold goals and the existing quantity/value target."""
    r = role_for(db, user)
    if not is_admin(r["role"]): raise HTTPException(403, "Only an admin can set targets")
    if pid not in {p["id"] for p in _people(db)}: raise HTTPException(404, "Not a salesperson")
    has_daily = "dailyOfferTarget" in body or "dailySoldTarget" in body
    if has_daily:
        try: offers, sold = int(body.get("dailyOfferTarget", 20)), int(body.get("dailySoldTarget", 5))
        except (TypeError, ValueError): raise HTTPException(400, "Daily offer and sold targets must be whole numbers")
        if not (1 <= offers <= 100000 and 1 <= sold <= 100000): raise HTTPException(400, "Daily targets must be between 1 and 100000")
        db.execute(text("UPDATE sales_roles SET daily_offer_target=:o,daily_sold_target=:s WHERE user_id=:p"), {"o": offers, "s": sold, "p": pid})
    if body.get("clear"):
        if _has_targets(db): db.execute(text("DELETE FROM sales_target WHERE salesperson_id=:p"), {"p": pid})
        db.commit(); return {"success": True, "target": None}
    has_metric = any(k in body for k in ("metric", "period", "amount"))
    if has_metric:
        if not _has_targets(db): raise HTTPException(503, "Run backend/migrations/20261217_sales_targets.sql first")
        metric, period = str(body.get("metric") or ""), str(body.get("period") or "month")
        try: amount = round(float(body.get("amount")), 2)
        except (TypeError, ValueError): raise HTTPException(400, "Enter the target as a number")
        if metric not in TARGET_METRICS or period not in TARGET_PERIODS: raise HTTPException(400, "Pick Quantity or Value, and a period")
        if not (0 < amount <= 1_000_000): raise HTTPException(400, "The target must be more than 0")
        db.execute(text("""INSERT INTO sales_target(salesperson_id, metric, period, amount, set_by, updated_at)
            VALUES (:p,:m,:pe,:a,:u,now()) ON CONFLICT (salesperson_id)
            DO UPDATE SET metric=excluded.metric, period=excluded.period, amount=excluded.amount, set_by=excluded.set_by, updated_at=now()"""),
            {"p": pid, "m": metric, "pe": period, "a": amount, "u": user["id"]})
    if not has_daily and not has_metric: raise HTTPException(400, "No target values supplied")
    db.commit()
    return {"success": True, **_target_row(db, {"id": pid, "name": ""}, R.today())}


@router.get("/sales/admin/pulse")
def pulse(db: Session = Depends(get_db), user=Depends(_require_user)):
    """A cheap fingerprint of everything the admin screens show. The screen asks every few seconds and reloads only when it changes."""
    r = role_for(db, user)
    need_admin(r)
    v = db.execute(text('''SELECT md5(concat_ws('|',
        (SELECT count(*) || ':' || COALESCE(max(saved_at)::text,'') FROM sales_offer),
        (SELECT count(*) || ':' || COALESCE(sum(COALESCE(qty_mt,0)*100 + COALESCE(rate_per_kg,0))::text,'') FROM sales_offer_line),
        (SELECT count(*) || ':' || COALESCE(max(saved_at)::text,'') FROM sales_meeting),
        (SELECT count(*) || ':' || COALESCE(max(confirmed_at)::text,'') FROM sales_day),
        (SELECT count(*) || ':' || COALESCE(max(updated_at)::text,'') FROM sales_target))) AS v''' if _has_targets(db) else '''SELECT md5(concat_ws('|',
        (SELECT count(*) || ':' || COALESCE(max(saved_at)::text,'') FROM sales_offer),
        (SELECT count(*) || ':' || COALESCE(sum(COALESCE(qty_mt,0)*100 + COALESCE(rate_per_kg,0))::text,'') FROM sales_offer_line),
        (SELECT count(*) || ':' || COALESCE(max(saved_at)::text,'') FROM sales_meeting),
        (SELECT count(*) || ':' || COALESCE(max(confirmed_at)::text,'') FROM sales_day))) AS v''')).scalar()
    return {"version": v, "now": datetime.now(R.TZ).strftime("%H:%M:%S")}


@router.get("/sales/admin/by-salesperson")
def admin_by_person(period: str = Query("day", pattern="^(day|week|month|quarter|year|all)$"),
                    db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    need_admin(r)
    ctx = R.context(db, R.settings(db), R.today(), r["role"] == "super_admin")
    return R.by_person(db, ctx, period)


@router.get("/sales/admin/team-table")
def admin_team_table(bucket: str = Query("week", pattern="^(day|week|month|quarter|year|since)$"),
                     db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    need_admin(r)
    ctx = R.context(db, R.settings(db), R.today(), r["role"] == "super_admin")
    return R.team_table(db, ctx, bucket)


@router.get("/sales/admin/person/{pid}")
def admin_person(pid: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    """One salesperson's scorecard, for the admin's ← → browser."""
    r = role_for(db, user)
    need_admin(r)
    name = db.execute(text("SELECT display_name FROM sales_roles WHERE user_id=:u AND role='salesperson'"),
                      {"u": pid}).scalar()
    if not name:
        raise HTTPException(404, "Not a salesperson")
    ctx = R.context(db, R.settings(db), R.today(), r["role"] == "super_admin")
    return {"id": pid, "name": name, "scorecard": R.person_scorecard(ctx, pid)}