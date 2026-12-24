"""Customer details are one record: what an admin sets in Offers shows in the global Customer Master / directory, and the other way round.

What is shared, and how:
* Salesperson (owner)  Offers customer owner  <->  Customer Master "Salesman" (the master's text is matched to a Sales Tracker salesperson).
* Status               Offers active          <->  Customer Master Active / Not Active.
* Payment terms        copied only into a blank (formats differ: Offers writes A-30 / L-90, the master writes "60 Days"), so nothing is overwritten.
* To / CC emails       the Customer Directory (Master data) is the shared record; Offers writes into it when saved, and reads from it first.
Nothing here deletes a customer anywhere.
"""
from __future__ import annotations

import re
from apps.customers.salesman_alias import NONE_LABEL, canonical

from sqlalchemy import text

from apps.analytics.payment_days import normalize_customer_name

MAX_NAME_WORDS = 6


def match_salesperson(name: str, people: list[dict]) -> dict | None:
    """A master "Salesman" text -> one Sales Tracker salesperson: the exact name, or one name's words all inside the other's when only one person fits."""
    words = lambda v: [w for w in re.split(r"[^a-z0-9]+", str(v or "").lower()) if w and w != "bulk"]  # noqa: E731
    mine = words(name)
    if not mine or len(mine) > MAX_NAME_WORDS or str(name or "").strip().lower() in ("market", "unassigned", "none", "na", "n/a", "-"):
        return None
    exact = [p for p in people if words(p["name"]) == mine]
    if len(exact) == 1:
        return exact[0]
    fits = [p for p in people if set(mine) <= set(words(p["name"])) or set(words(p["name"])) <= set(mine)]
    if len(fits) == 1:
        return fits[0]
    first = [p for p in people if words(p["name"])[:1] == mine[:1]]     # same first name, when only one person has it
    return first[0] if len(first) == 1 else None


def _people(db) -> list[dict]:
    return [{"id": x["user_id"], "name": x["display_name"]} for x in db.execute(
        text("SELECT user_id, display_name FROM sales_roles WHERE role='salesperson' ORDER BY display_name")).mappings()]


def terms_to_offers(master_terms) -> str | None:
    t = str(master_terms or "").strip()
    if not t:
        return None
    if re.fullmatch(r"advance", t, re.I):
        return "A"
    m = re.fullmatch(r"(?:l\.?\s?c\.?)\s*(\d{1,3})\s*days?", t, re.I)
    return f"L-{m.group(1)}" if m else t


def terms_to_master(offers_terms) -> str | None:
    t = str(offers_terms or "").strip()
    if not t:
        return None
    if re.fullmatch(r"a", t, re.I):
        return "Advance"
    m = re.fullmatch(r"l\s*[-–]?\s*(\d{1,3})", t, re.I)
    if m:
        return f"LC {m.group(1)} Days"
    return None                      # A-30 and free text have no exact master wording: the master is left as it is


def push_master_to_offers(db, rows: list[dict], *, create: bool = False, user=None) -> dict:
    """Customer Master rows -> Offers customers of the same name. create=True also adds an Active customer that Offers does not have yet
    (single-row saves only; a whole uploaded sheet goes through "Assign from Customer Master" so it can be previewed)."""
    done = {"updated": 0, "created": 0}
    people = _people(db)
    have = {}
    for c in db.execute(text("SELECT id, name, salesperson_id, payment_terms, active FROM sales_customer")).mappings():
        have.setdefault(normalize_customer_name(c["name"]), dict(c))
    for r in rows:
        key = r["nameKey"]
        owner = match_salesperson(r.get("salesman"), people) if r.get("salesman") else None
        active = r.get("status", "Active") == "Active"
        c = have.get(key)
        if c is None:
            if create and active and owner:
                db.execute(text('''INSERT INTO sales_customer(name, salesperson_id, payment_terms, updated_by) VALUES (:n, :o, :p, :by)
                    ON CONFLICT DO NOTHING'''), {"n": r["name"], "o": owner["id"], "p": terms_to_offers(r.get("paymentTerms")), "by": (user or {}).get("id")})
                done["created"] += 1
                from apps.customers.priority import priority_map, set_priority
                from apps.sales.routes import _name_key
                level = priority_map(db).get(_name_key(r["name"]), 1)
                if level > 1:
                    set_priority(db, r["name"], level, (user or {}).get("id"))
            continue
        sets, params = [], {"id": c["id"], "by": (user or {}).get("id")}
        if owner and owner["id"] != c["salesperson_id"]:
            sets.append("salesperson_id=:o"); params["o"] = owner["id"]
        if bool(c["active"]) != active:
            sets.append("active=:a"); params["a"] = active
        t = terms_to_offers(r.get("paymentTerms"))
        if t and not str(c["payment_terms"] or "").strip():
            sets.append("payment_terms=:p"); params["p"] = t
        if sets:
            db.execute(text(f"UPDATE sales_customer SET {', '.join(sets)}, updated_at=now(), updated_by=:by WHERE id=:id"), params)
            done["updated"] += 1
    return done


def push_offers_to_master(db, user, customer_ids: list[str]) -> int:
    """Offers customers -> the Customer Master row of the same name (added when missing)."""
    from apps.customers import master as M
    if not customer_ids:
        return 0
    rows = db.execute(text('''SELECT c.id, c.name, c.payment_terms, c.active, sr.display_name AS owner
        FROM sales_customer c LEFT JOIN sales_roles sr ON sr.user_id=c.salesperson_id WHERE c.id = ANY(:ids)'''), {"ids": list(customer_ids)}).mappings().all()
    if not rows:
        return 0
    index, people, out = M.lookup(db), _people(db), []
    for c in rows:
        cur = index.get(normalize_customer_name(c["name"]))
        keep_text = cur and c["owner"] and (m := match_salesperson(cur["salesman"], people)) and m["name"] == c["owner"]
        want = {"name": c["name"],
                "paymentTerms": (cur or {}).get("paymentTerms") or terms_to_master(c["payment_terms"]) or "",
                "salesman": (cur["salesman"] if keep_text else ((canonical(c["owner"]) if c["owner"] else None) or (cur or {}).get("salesman") or NONE_LABEL)),
                "reviewer": (cur or {}).get("reviewer") or "", "avgEarly": (cur or {}).get("avgEarly"), "avgDelay": (cur or {}).get("avgDelay"),
                "status": "Active" if c["active"] else "Not Active"}
        if cur and all((cur.get(a) or "") == (want[b] or "") for a, b in (("paymentTerms", "paymentTerms"), ("salesman", "salesman"), ("status", "status"))):
            continue                                                  # the master already says the same
        out.append(M.clean_row(want, keep_custom=True))
    if not out:
        return 0
    M.save_rows(db, user, out, clear_blank=False, audit_text=f"Customer master updated from Offers: {', '.join(r['name'] for r in out[:3])}", sync_offers=False)
    return len(out)


def ensure_sales_schema(db) -> None:
    """Columns added after the first Sales Tracker release: meeting place / notes / history, and each salesperson's team lead for the day report.
    Idempotent; safe to run on every start."""
    db.execute(text("SELECT pg_advisory_xact_lock(724002)"))
    for stmt in (
        "ALTER TABLE sales_meeting ADD COLUMN IF NOT EXISTS place text",
        "ALTER TABLE sales_meeting ADD COLUMN IF NOT EXISTS notes text",
        "ALTER TABLE sales_meeting ADD COLUMN IF NOT EXISTS history jsonb NOT NULL DEFAULT '[]'::jsonb",
        "ALTER TABLE sales_meeting ADD COLUMN IF NOT EXISTS updated_at timestamptz",
        # more than one meeting with the same customer on a day is allowed now
        "ALTER TABLE sales_meeting DROP CONSTRAINT IF EXISTS sales_meeting_meeting_date_customer_id_salesperson_id_key",
        "ALTER TABLE sales_roles ADD COLUMN IF NOT EXISTS lead_name text",
        "ALTER TABLE sales_roles ADD COLUMN IF NOT EXISTS lead_email text",
        "ALTER TABLE sales_roles ADD COLUMN IF NOT EXISTS lead_cc text",
        "ALTER TABLE sales_roles ADD COLUMN IF NOT EXISTS daily_offer_target integer NOT NULL DEFAULT 20",
        "ALTER TABLE sales_roles ADD COLUMN IF NOT EXISTS daily_sold_target integer NOT NULL DEFAULT 5",
        "ALTER TABLE sales_customer ADD COLUMN IF NOT EXISTS priority smallint",     # salesperson's 1-3 stars
        # every offer email copied / downloaded for a customer is kept, so one customer can be offered several times a day
        # and one offer can be withdrawn without touching the others
        """CREATE TABLE IF NOT EXISTS sales_offer_event (
            id bigserial PRIMARY KEY,
            entry_date date NOT NULL,
            customer_id text NOT NULL,
            salesperson_id text NOT NULL,
            channel text,
            subject text,
            to_addr text,
            quote jsonb,
            sent_at timestamptz NOT NULL DEFAULT now(),
            withdrawn_at timestamptz,
            withdraw_reason text)""",
        "CREATE INDEX IF NOT EXISTS sales_offer_event_day ON sales_offer_event(entry_date, customer_id)",
        # customers a salesperson crossed out of the "offered yesterday" list
        """CREATE TABLE IF NOT EXISTS sales_offer_dismissal (
            salesperson_id text NOT NULL,
            customer_id text NOT NULL,
            entry_date date NOT NULL,
            PRIMARY KEY (salesperson_id, customer_id, entry_date))""",
    ):
        db.execute(text(stmt))


def _pretty_name(name) -> str:
    words = [w for w in re.split(r"[^A-Za-z0-9.]+", str(name or "")) if w and w.upper() != "BULK"]
    return " ".join(w.capitalize() for w in words).strip()


def provision_profiles(db) -> int:
    """Give every ACTIVE salesman / admin login that has no Offers profile one (SALESMAN -> salesperson, ADMIN -> admin).
    Idempotent and cheap; existing profiles are never changed. Returns how many were created. Caller commits."""
    db.execute(text("SELECT pg_advisory_xact_lock(724003)"))
    taken = {str(r[0]).lower() for r in db.execute(text("SELECT display_name FROM sales_roles"))}
    users = db.execute(text('''SELECT u.id, u.name, u.username, u.email, u.role::text AS role FROM public."User" u
        WHERE u."isActive" AND u.role::text IN ('SALESMAN','ADMIN') AND NOT EXISTS (SELECT 1 FROM sales_roles r WHERE r.user_id=u.id)
        ORDER BY lower(COALESCE(u.name,u.username))''')).mappings().all()
    made = 0
    for u in users:
        base = _pretty_name(u["name"] or u["username"] or u["email"]) or str(u["username"] or u["id"])
        display = base if base.lower() not in taken else f"{base} ({u['username'] or str(u['id'])[:6]})"
        if display.lower() in taken:
            continue
        db.execute(text("INSERT INTO sales_roles(user_id, display_name, role) VALUES (:u,:d,:r) ON CONFLICT DO NOTHING"),
                   {"u": u["id"], "d": display, "r": "salesperson" if u["role"] == "SALESMAN" else "admin"})
        taken.add(display.lower())
        made += 1
    return made