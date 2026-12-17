#!/usr/bin/env python3
"""Give every active salesman / admin login an Offers (Sales Tracker) profile. PREVIEW by default; --apply does it.

    python scripts/link_sales_profiles.py
    python scripts/link_sales_profiles.py --apply

Offers needs a row in sales_roles for each login: SALESMAN -> salesperson, ADMIN / SUPER_ADMIN -> admin / super_admin. A login without one sees
"an admin has not linked you to a salesperson profile yet". The display name is the person's name without "BULK" and dashes ("AMIT VORA BULK" -> "Amit Vora").
Then Offers customers with no salesperson but an owner name that matches one of these people (for example "AMIT VORA BULK") are linked to them.
Existing profiles are never changed.
"""
import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import create_engine, text  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from apps.sales.sync import match_salesperson  # noqa: E402
from config.settings import settings  # noqa: E402


def pretty(name):
    words = [w for w in re.split(r"[^A-Za-z0-9.]+", str(name or "")) if w and w.upper() != "BULK"]
    return " ".join(w.capitalize() for w in words).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--dsn")
    ap.add_argument("--brokers-to", metavar="NAME", help='tick every broker entry in Map OS for this login (for example "Rajesh Dholakia"), so Offers shows him the brokers\' customers')
    args = ap.parse_args()
    db = sessionmaker(bind=create_engine(args.dsn or settings.database_url, pool_pre_ping=True))()
    have = {r[0] for r in db.execute(text("SELECT user_id FROM public.sales_roles"))}
    taken = {str(r[0]).lower() for r in db.execute(text("SELECT display_name FROM public.sales_roles"))}
    users = [dict(r) for r in db.execute(text('''SELECT id, name, username, role::text AS role FROM public."User"
        WHERE "isActive" AND role::text IN ('SALESMAN','ADMIN','SUPER_ADMIN','SUPERADMIN') ORDER BY role::text, lower(COALESCE(name, username))''')).mappings()]
    print(f"{'APPLYING' if args.apply else 'PLAN ONLY (nothing is changed; add --apply)'}\n")
    for u in users:
        if u["id"] in have:
            continue
        role = "salesperson" if u["role"] == "SALESMAN" else "admin" if u["role"] == "ADMIN" else "super_admin"
        display = pretty(u["name"] or u["username"]) or str(u["username"])
        if display.lower() in taken:
            print(f"  {u['name']:<26} SKIPPED: the profile name '{display}' is already used by someone else")
            continue
        taken.add(display.lower())
        db.execute(text("INSERT INTO public.sales_roles(user_id, display_name, role) VALUES (:u, :d, :r)"), {"u": u["id"], "d": display, "r": role})
        print(f"  {u['name']:<26} -> {role:<11} shown as '{display}'")
    people = [{"id": r[0], "name": r[1]} for r in db.execute(text("SELECT user_id, display_name FROM public.sales_roles WHERE role='salesperson'"))]
    linked = 0
    for c in db.execute(text('''SELECT id, owner_label FROM public.sales_customer WHERE salesperson_id IS NULL AND COALESCE(owner_label,'')<>'' ''')).mappings().all():
        m = match_salesperson(c["owner_label"], people)
        if m:
            db.execute(text("UPDATE public.sales_customer SET salesperson_id=:p, owner_label=NULL, updated_at=now() WHERE id=:c"), {"p": m["id"], "c": c["id"]})
            linked += 1
    print(f"\nCustomers linked to their salesperson by owner name: {linked}")
    if args.brokers_to:
        from apps.users import osmap
        who = db.execute(text('''SELECT id, name FROM public."User" WHERE "isActive" AND (lower(name)=lower(:n) OR lower(username)=lower(:n)) LIMIT 1'''), {"n": args.brokers_to}).mappings().first()
        if not who:
            print(f"  --brokers-to: no active login called '{args.brokers_to}'")
        else:
            osmap.ensure_schema(db)
            labels = [x["label"] for x in osmap.os_labels(db) if x["kind"] == "broker"]
            keep = osmap.get_map(db).get(who["id"], [])
            osmap.set_labels(db, who["id"], sorted(set(keep) | set(labels)))
            print(f"  Map OS for {who['name']}: {len(set(keep) | set(labels))} entries ({len(labels)} brokers ticked)")
    if args.apply:
        db.commit()
        print("Done.")
    else:
        db.rollback()
        print("Nothing was changed.")


if __name__ == "__main__":
    main()
