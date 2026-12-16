"""Sales Tracker API: the C9 Sales Tab on the Corporate app's identity and database.

Access model (enforced here, not only in the browser):
  salesperson  own customers only; saves its own offers, sales and meetings, today only
  admin        all customers; edits owners, stars, ignore list, details; reads all team reports
  super_admin  as admin, and also sees the real company average
"""
import json
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from infrastructure.database.session import get_db
from apps.legacy_api.common import _require_user, _audit
from . import rules as R

router = APIRouter(tags=["Sales tracker"])

MAX_PHOTO_CHARS = 400_000
MAX_TEXT = 20_000
ADMIN_ROLES = ("admin", "super_admin")


# ---------- access helpers ----------
def role_for(db, user):
    r = db.execute(text("SELECT role, display_name FROM sales_roles WHERE user_id=:u"),
                   {"u": user["id"]}).mappings().first()
    if not r:
        raise HTTPException(403, "Sales Tracker access has not been assigned")
    return dict(r)


def is_admin(role):
    return role in ADMIN_ROLES


def need_salesperson(r):
    if r["role"] != "salesperson":
        raise HTTPException(403, "Only salespeople can record sales activity")


def need_admin(r):
    if not is_admin(r["role"]):
        raise HTTPException(403, "Admin access required")


def may_touch_customer(db, r, user, cid):
    """Salesperson: own customers. Admin: any active customer."""
    if is_admin(r["role"]):
        row = db.execute(text("SELECT 1 FROM sales_customer WHERE id=:c AND active"), {"c": cid}).first()
    else:
        row = db.execute(text("SELECT 1 FROM sales_customer WHERE id=:c AND active AND salesperson_id=:u"),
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


def customer_rows(db, r, uid, t, s):
    """Customers the viewer may see, with overdue flags already worked out on the server."""
    adm = is_admin(r["role"])
    rows = db.execute(text('''
        SELECT c.id, c.name, c.salesperson_id, c.owner_label,
               COALESCE(sr.display_name, c.owner_label, 'Unassigned') AS owner,
               c.is_star, c.is_ignored, c.email_to, c.email_cc, c.contact_name,
               c.payment_terms, c.deliver_from, c.signature,
               COALESCE((SELECT jsonb_agg(cp.product ORDER BY cp.product)
                         FROM sales_customer_product cp WHERE cp.customer_id=c.id), '[]'::jsonb) AS bought,
               (SELECT max(o.entry_date) FROM sales_offer o WHERE o.customer_id=c.id) AS last_offer,
               (SELECT max(o.entry_date) FROM sales_offer o WHERE o.customer_id=c.id
                  AND EXISTS (SELECT 1 FROM sales_offer_line l WHERE l.offer_id=o.id)) AS last_sale,
               (SELECT max(m.meeting_date) FROM sales_meeting m WHERE m.customer_id=c.id) AS last_meeting,
               EXISTS (SELECT 1 FROM sales_offer o WHERE o.customer_id=c.id AND o.entry_date=:t) AS offered_today
        FROM sales_customer c LEFT JOIN sales_roles sr ON sr.user_id=c.salesperson_id
        WHERE c.active AND (:adm OR c.salesperson_id=:uid)
        ORDER BY c.name'''), {"t": t, "adm": adm, "uid": uid}).mappings().all()
    out = []
    for x in rows:
        c = dict(x)
        c.update(R.customer_status(c, s, t))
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
        SELECT o.id, o.entry_date, o.customer_id, c.name AS customer, s.display_name AS sp,
               o.salesperson_id, o.note, o.quote,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'line_no', l.line_no,
                   'product', l.product, 'qty', l.qty_mt, 'rate', l.rate_per_kg, 'deliver', l.deliver_from,
                   'pay', l.payment_terms, 'freight', l.freight, 'notes', l.notes) ORDER BY l.line_no)
                 FROM sales_offer_line l WHERE l.offer_id=o.id), '[]'::jsonb) AS lines
        FROM sales_offer o
        JOIN sales_customer c ON c.id=o.customer_id
        JOIN sales_roles s ON s.user_id=o.salesperson_id
        WHERE o.entry_date=:t AND (:adm OR o.salesperson_id=:uid)
        ORDER BY o.saved_at'''), {"t": t, "adm": adm, "uid": uid}).mappings().all()
    return [offer_payload(x) for x in rows]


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
    customers = customer_rows(db, r, user["id"], t, s)
    prefs = db.execute(text("SELECT hide_intro, photo FROM sales_pref WHERE user_id=:u"),
                       {"u": user["id"]}).mappings().first()
    draft = db.execute(text("SELECT data FROM sales_draft WHERE salesperson_id=:u AND entry_date=:t"),
                       {"u": user["id"], "t": t}).scalar()
    confirmed = db.execute(text("SELECT confirmed_at FROM sales_day WHERE salesperson_id=:u AND entry_date=:t"),
                           {"u": user["id"], "t": t}).scalar()
    products = [dict(x) for x in db.execute(text("SELECT name, code FROM sales_product ORDER BY name")).mappings()]

    scorecard = None
    if r["role"] == "salesperson":
        scorecard = R.person_scorecard(ctx, user["id"])
        scorecard.pop("rank")  # ranking is for admins only
        scorecard.pop("of")
        stars = [c for c in customers if c["is_star"] and not c["is_ignored"]]
        scorecard["stars"] = {
            "total": len(stars),
            "done": sum(1 for c in stars if c["days_offer"] is not None and c["days_offer"] < s["offer_days_star"]),
            "limit_days": s["offer_days_star"],
        }
    return {
        "today": t.isoformat(),
        "now": datetime.now(R.TZ).strftime("%H:%M"),
        "me": {"id": user["id"], "name": r["display_name"], "role": r["role"]},
        "is_admin": is_admin(r["role"]),
        "is_super_admin": is_super,
        "rules": {
            "offer_days": s["offer_days"], "offer_days_star": s["offer_days_star"],
            "accept_days": s["accept_days"], "accept_days_star": s["accept_days_star"],
            "meet_days": s["meet_days"], "meet_days_star": s["meet_days_star"],
            "history_start": s["history_start"].isoformat(),
        },
        "target": {"offers": ctx["target_offers"], "sales": ctx["target_sales"]},
        # Super admin: the real average. Everyone else: the average raised by the boost.
        "company_average": {"offers": ctx["average_offers"], "sales": ctx["average_sales"]},
        "scorecard": scorecard,
        "customers": customers,
        "people": [{"id": p["id"], "name": p["name"]} for p in ctx["people"]],
        "products": products,
        "offers_today": today_offers(db, r, user["id"], t),
        "day_confirmed": confirmed.isoformat() if confirmed else None,
        "template": template_for(db, user["id"]),
        "prefs": {"hide_intro": bool(prefs["hide_intro"]) if prefs else False,
                  "photo": prefs["photo"] if prefs else None},
        "draft": draft,
    }


@router.get("/sales/leaderboard")
def leaderboard(period: str = Query("day", pattern="^(day|week|month|quarter|year|since)$"),
                db: Session = Depends(get_db), user=Depends(_require_user)):
    """Team ranking. Admins and the super admin only."""
    r = role_for(db, user)
    need_admin(r)
    ctx = R.context(db, R.settings(db), R.today(), r["role"] == "super_admin")
    return R.leaderboard(db, ctx, period)


@router.get("/sales/series")
def series(period: str = Query("week", pattern="^(week|month|quarter|year|since)$"),
           db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    ctx = R.context(db, R.settings(db), R.today(), r["role"] == "super_admin")
    out = R.series(db, ctx, period)
    if not is_admin(r["role"]):
        # A salesperson gets their own line and the company average, never a colleague's figures.
        for key in ("names", "offered", "sold"):
            out[key] = {k: v for k, v in out[key].items() if k == user["id"]}
    return out


# ---------- salesperson actions ----------
@router.post("/sales/entries")
def save_entry(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Save one customer for today: Offered and/or the sold lines. Nothing ticked removes today's offer."""
    r = role_for(db, user)
    need_salesperson(r)
    t = R.today()
    cid = str(body.get("customer_id") or "")
    may_touch_customer(db, r, user, cid)
    lines = clean_lines(db, body.get("lines") or [])
    offered = bool(body.get("offered")) or bool(lines)
    if not offered:
        db.execute(text("DELETE FROM sales_offer WHERE entry_date=:d AND customer_id=:c"), {"d": t, "c": cid})
        unconfirm_day(db, user["id"], t)
        db.commit()
        return {"success": True, "offered": False, "sold": False}
    oid = upsert_offer(db, user["id"], cid, t, note=body.get("note"), touch_note="note" in body)
    write_lines(db, oid, lines)
    unconfirm_day(db, user["id"], t)
    db.commit()
    return {"success": True, "offered": True, "sold": bool(lines)}


@router.post("/sales/customers/{cid}/offer-email")
def mark_offered_by_email(cid: str, body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Called when the offer email is downloaded or opened: ticks Offered at once and keeps the quote."""
    r = role_for(db, user)
    need_salesperson(r)
    t = R.today()
    may_touch_customer(db, r, user, cid)
    quote = {k: body.get(k) for k in ("items", "to", "cc", "subject", "validity", "channel")}
    upsert_offer(db, user["id"], cid, t, quote=quote)
    unconfirm_day(db, user["id"], t)
    db.commit()
    return {"success": True}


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


@router.post("/sales/meetings")
def log_meeting(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    r = role_for(db, user)
    cid = str(body.get("customer_id") or "")
    may_touch_customer(db, r, user, cid)
    db.execute(text('''INSERT INTO sales_meeting(meeting_date, customer_id, salesperson_id)
        VALUES (:d, :c, :u) ON CONFLICT DO NOTHING'''), {"d": R.today(), "c": cid, "u": user["id"]})
    db.commit()
    return {"success": True}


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
    db.commit()
    return {"success": True}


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
    _audit(db, user, "SALES_CUSTOMER_ADDED", name)
    db.commit()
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
    _audit(db, user, "SALES_CUSTOMER_UPDATED", cid)
    db.commit()
    return {"success": True}


def _yes(v):
    return str(v or "").strip().lower() in ("yes", "y", "true", "1")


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
        owner = people.get(row.get("salesperson", "").lower())
        if not owner:
            plan.append({**item, "action": "skipped", "reason": "Unknown salesperson"})
            continue
        existing = db.execute(text('''SELECT id, salesperson_id, email_to, email_cc, contact_name, payment_terms,
            deliver_from FROM sales_customer WHERE name_key=:k AND active'''), {"k": key}).mappings().first()
        details = {
            "email_to": row.get("email") or None, "email_cc": row.get("cc") or None,
            "contact_name": row.get("dear") or None, "payment_terms": row.get("payment") or None,
            "deliver_from": row.get("deliver from") or None,
        }
        item.update(details=details, owner=owner, star=_yes(row.get("star")), ignore=_yes(row.get("ignore")))
        if not existing:
            item["action"] = "new"
        elif existing["salesperson_id"] != owner:
            item.update(action="moved", id=existing["id"])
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
                db.execute(text('''INSERT INTO sales_customer(name, salesperson_id, email_to, email_cc,
                    contact_name, payment_terms, deliver_from, is_star, is_ignored, updated_by)
                    VALUES (:n, :o, :to, :cc, COALESCE(:contact, 'Sir/Madam'), :pay, :deliver, :star, :ign, :by)'''),
                           {"n": it["customer"], "o": it["owner"], "to": d["email_to"], "cc": d["email_cc"],
                            "contact": d["contact_name"], "pay": d["payment_terms"], "deliver": d["deliver_from"],
                            "star": it["star"], "ign": it["ignore"], "by": user["id"]})
            else:
                db.execute(text('''UPDATE sales_customer SET salesperson_id=:o,
                    email_to=COALESCE(:to, email_to), email_cc=COALESCE(:cc, email_cc),
                    contact_name=COALESCE(:contact, contact_name), payment_terms=COALESCE(:pay, payment_terms),
                    deliver_from=COALESCE(:deliver, deliver_from), updated_at=now(), updated_by=:by
                    WHERE id=:id'''), {"o": it["owner"], "to": d["email_to"], "cc": d["email_cc"],
                                       "contact": d["contact_name"], "pay": d["payment_terms"],
                                       "deliver": d["deliver_from"], "by": user["id"], "id": it["id"]})
        _audit(db, user, "SALES_CUSTOMERS_IMPORTED", json.dumps(counts))
        db.commit()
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
                 FROM sales_offer_line l WHERE l.offer_id=o.id), '[]'::jsonb) AS lines
        FROM sales_offer o
        JOIN sales_customer c ON c.id=o.customer_id
        JOIN sales_roles sr ON sr.user_id=o.salesperson_id
        WHERE o.entry_date BETWEEN :a AND :b
        ORDER BY o.entry_date DESC, sr.display_name, c.name
        LIMIT 5000'''), {"a": a, "b": b}).mappings().all()
    return {"from": a.isoformat(), "to": b.isoformat(), "rows": [offer_payload(x) for x in rows]}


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
