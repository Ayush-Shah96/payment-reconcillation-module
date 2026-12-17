#!/usr/bin/env python3
"""Which logins should stay, which can be removed, which must be migrated. READ-ONLY: nothing is changed.

Run from the backend folder:
    python scripts/audit_system_users.py
    python scripts/audit_system_users.py --csv audit.csv

For every login it shows
  * the target group it matches (SUPERADMIN / ADMIN / SALESMAN in-house / SALESMAN broker / ACCOUNTANT / no match),
  * the invoices and companies that login actually sees (a SALESMAN login sees the invoices whose Salesman label is its own, or one
    mapped to it, exactly as the app decides it),
  * the other data that points at the login (uploads, notes, payments, accounts it created ...),
and then says REMOVE (nothing at all attached), MIGRATE (data attached) or KEEP.
It also lists the Salesman labels found on invoices that no login owns, because those are the brokers / salesmen kept as data.
"""
import argparse
import csv
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import create_engine, text  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from apps.legacy_api.common import _visible_salesman_names  # noqa: E402
from config.settings import settings  # noqa: E402
from scripts.find_unused_users import OWN_TABLES, foreign_keys  # noqa: E402

# ---- the target lists, as given ----
ADMINS = ["dharmesh", "shruti", "falguni", "arun"]
IN_HOUSE = ["prachi", "umang", "amit vora", "reena", "ragini mishra", "samik", "aarti katke", "rajesh dholakia"]
ACCOUNTANTS = ["manisha", "dhanashree", "malti", "dipti", "swati"]
BROKERS = ["atul gandhi", "bkm", "bhairav sheth", "bharat mehta", "direct", "eastmen", "bhavesh sheth", "hardik makwana", "jinesh bharat shah",
           "nidhi sharma", "rashish aashar", "sunil mehta"]
NOISE = {"bulk", "m", "d", "h", "c", "b", "k"}


def tokens(v):
    t = [w for w in re.split(r"[^a-z0-9]+", str(v or "").lower()) if w]
    return [w for w in t if w not in NOISE] or t


def matches(target, *fields):
    want = set(tokens(target))
    if target == "bkm":
        want = {"b", "k", "m"}
    for f in fields:
        have = set(tokens(f)) | ({"b", "k", "m"} if re.sub(r"[^a-z]", "", str(f or "").lower()) in ("bkm",) else set())
        if want and want <= have:
            return True
    return False


def group_of(u):
    if u["role"] in ("SUPER_ADMIN", "SUPERADMIN"):
        return "SUPERADMIN"
    fields = (u["name"], u["username"], u["alias"], u["email"])
    for key, label in ((ADMINS, "ADMIN"), (ACCOUNTANTS, "ACCOUNTANT"), (IN_HOUSE, "SALESMAN in-house"), (BROKERS, "SALESMAN broker")):
        for t in key:
            if matches(t, *fields):
                return label
    return "no match"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv")
    args = ap.parse_args()
    engine = create_engine(settings.database_url, pool_pre_ping=True)
    db = sessionmaker(bind=engine)()
    users = [dict(r) for r in db.execute(text('''SELECT id, name, username, alias, email, role::text AS role, "isActive" AS active FROM public."User" ORDER BY role::text, name''')).mappings()]
    refs = {u["id"]: {} for u in users}
    ids = [u["id"] for u in users]
    for schema, tbl, col in foreign_keys(db.connection()):
        key = tbl if schema == "public" else f"{schema}.{tbl}"
        if key.split(".")[-1] in OWN_TABLES:
            continue
        for uid, n in db.execute(text(f'SELECT "{col}", count(*) FROM "{schema}"."{tbl}" WHERE "{col}" = ANY(:ids) GROUP BY 1'), {"ids": ids}):
            refs[uid][key] = refs[uid].get(key, 0) + n

    owned_labels = set()
    rows = []
    for u in users:
        g = group_of(u)
        names = _visible_salesman_names(db, {"id": u["id"], "role": u["role"]})      # the app's own rule; None = sees everything
        if names is None:
            inv = comp = None
        elif not names:
            inv = comp = 0
        else:
            owned_labels.update(names)
            inv, comp = db.execute(text('''SELECT count(*), count(DISTINCT "customerId") FROM public."Invoice"
                WHERE lower(COALESCE("extraFields"->>'Salesman',''))=ANY(:n)'''), {"n": names}).one()
        other = refs[u["id"]]
        if u["role"] in ("SUPER_ADMIN", "SUPERADMIN"):
            action = "KEEP"
        elif g == "no match" and not (inv or comp) and not other:
            action = "REMOVE (nothing attached)"
        elif g == "no match":
            action = "MIGRATE (has data, not in your list)"
        elif g in ("SALESMAN broker",):
            action = "BROKER: becomes data, no login" + (" - migrate its invoices" if inv else "")
        else:
            want = {"ADMIN": "ADMIN", "ACCOUNTANT": "ACCOUNTANT", "SALESMAN in-house": "SALESMAN"}.get(g)
            action = "KEEP as " + g + (f" (role {u['role']} -> {want})" if want and u["role"] != want else "")
        rows.append({**u, "group": g, "invoices": "all" if inv is None else inv, "companies": "all" if comp is None else comp,
                     "other": "; ".join(f"{k}={v}" for k, v in other.items()), "action": action, "labels": ", ".join(names or [])})

    for title, pick in (("KEEP", lambda r: r["action"].startswith("KEEP")), ("BROKERS (data, no login)", lambda r: r["action"].startswith("BROKER")),
                        ("MIGRATE", lambda r: r["action"].startswith("MIGRATE")), ("REMOVE", lambda r: r["action"].startswith("REMOVE"))):
        part = [r for r in rows if pick(r)]
        print(f"\n=== {title}: {len(part)} ===")
        for r in part:
            print(f"  {(r['name'] or '-'):<26} {r['username'] or '-':<24} {r['role']:<14} {r['group']:<18} invoices={r['invoices']!s:<5} companies={r['companies']!s:<4} {r['other']}")

    labels = [x[0] for x in db.execute(text('''SELECT DISTINCT lower("extraFields"->>'Salesman') FROM public."Invoice" WHERE COALESCE("extraFields"->>'Salesman','')<>'' ''')).all()]
    loose = sorted(l for l in labels if l not in owned_labels)
    print(f"\n=== Salesman labels on invoices that no login owns ({len(loose)}) - these stay as data ===")
    for l in loose:
        n = db.execute(text('''SELECT count(*) FROM public."Invoice" WHERE lower("extraFields"->>'Salesman')=:l'''), {"l": l}).scalar()
        kind = "broker" if any(matches(b, l) for b in BROKERS) else "in-house" if any(matches(i, l) for i in IN_HOUSE) else "?"
        print(f"  {l:<34} invoices={n:<6} looks like: {kind}")
    print("\nStill to create (not in the database): " + ", ".join(f"{a.title()} (ADMIN)" for a in ADMINS if not any(r["group"] == "ADMIN" and matches(a, r["name"], r["username"], r["alias"], r["email"]) for r in rows))
          + "; " + ", ".join(f"{a.title()} (ACCOUNTANT)" for a in ACCOUNTANTS if not any(r["group"] == "ACCOUNTANT" and matches(a, r["name"], r["username"], r["alias"]) for r in rows)))
    if args.csv:
        with open(args.csv, "w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0].keys())); w.writeheader(); w.writerows(rows)
        print(f"\nWritten to {args.csv}")


if __name__ == "__main__":
    main()
