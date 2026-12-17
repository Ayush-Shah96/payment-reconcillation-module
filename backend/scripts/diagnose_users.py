#!/usr/bin/env python3
"""List and diagnose the user table. READ-ONLY: it changes nothing.

Run from the backend folder:
  python scripts/diagnose_users.py            # the user list and the checks
  python scripts/diagnose_users.py --csv users.csv    # also save the list
"""
import argparse
import csv
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import create_engine, text  # noqa: E402

from config.settings import settings  # noqa: E402

WANTED = ("SUPER_ADMIN", "ADMIN", "SALESMAN", "ACCOUNTANT")


def show(title, rows, cols=None):
    print(f"\n=== {title} ({len(rows)}) ===")
    if not rows:
        print("  none")
        return
    cols = cols or list(rows[0].keys())
    width = {c: max(len(str(c)), *(len(str(r.get(c) if r.get(c) is not None else "")) for r in rows)) for c in cols}
    print("  " + "  ".join(str(c).ljust(width[c]) for c in cols))
    for r in rows:
        print("  " + "  ".join(str(r.get(c) if r.get(c) is not None else "").ljust(width[c]) for c in cols))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv")
    ap.add_argument("--dsn", help="database URL (default: the one the app uses)")
    args = ap.parse_args()
    engine = create_engine(args.dsn or settings.database_url)
    with engine.connect() as c:
        q = lambda sql, **p: [dict(r) for r in c.execute(text(sql), p).mappings()]  # noqa: E731
        users = q('''SELECT u.id, u.name, u.username, u.email, u.role::text AS role, u."isActive" AS active,
                            (SELECT x.name FROM public."User" x WHERE x.id=u."createdById") AS created_by, u."createdAt"::date AS created
                     FROM public."User" u ORDER BY u.role::text, u.name''')
        show("All users", users, ["name", "username", "email", "role", "active", "created_by", "created"])
        if args.csv:
            with open(args.csv, "w", newline="", encoding="utf-8") as f:
                w = csv.DictWriter(f, fieldnames=list(users[0].keys()) if users else ["id"]); w.writeheader(); w.writerows(users)
            print(f"\nSaved {args.csv}")
        show("Roles the database allows (enum UserRole)", q('''SELECT e.enumlabel AS role FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid
                                                                WHERE t.typname='UserRole' ORDER BY e.enumsortorder'''))
        show("Users per role", q('''SELECT role::text AS role, count(*) AS users, count(*) FILTER (WHERE "isActive") AS active FROM public."User" GROUP BY 1 ORDER BY 2 DESC'''))
        show("Users whose role is NOT one of " + ", ".join(WANTED), q('''SELECT name, username, role::text AS role, "isActive" AS active FROM public."User"
                                                                      WHERE role::text <> ALL(:w) ORDER BY role::text, name''', w=list(WANTED) + ["SUPERADMIN"]))
        show("Table columns", q('''SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='User' ORDER BY ordinal_position'''))
        show("Duplicate usernames (ignoring case)", q('''SELECT lower(username) AS username, count(*) AS n FROM public."User" GROUP BY 1 HAVING count(*)>1'''))
        show("Duplicate emails (ignoring case)", q('''SELECT lower(email) AS email, count(*) AS n FROM public."User" WHERE email IS NOT NULL AND email<>'' GROUP BY 1 HAVING count(*)>1'''))
        show("Users with no email or no username", q('''SELECT id, name, username, email FROM public."User" WHERE coalesce(email,'')='' OR coalesce(username,'')=''  '''))
        show("Accounts created by someone who no longer exists", q('''SELECT u.name, u.username FROM public."User" u WHERE u."createdById" IS NOT NULL
                                                                     AND NOT EXISTS (SELECT 1 FROM public."User" x WHERE x.id=u."createdById")'''))
        show("Active users that cannot be used (no password)", q('''SELECT name, username, role::text AS role FROM public."User" WHERE "isActive" AND coalesce(password,'')='' '''))
        try:
            show("Offers (Sales Tracker) profile vs system role", q('''SELECT u.name, u.role::text AS system_role, sr.role AS offers_role
                                                                      FROM public."User" u LEFT JOIN sales_roles sr ON sr.user_id=u.id
                                                                      WHERE u."isActive" AND ((u.role::text='SALESMAN') <> (sr.role='salesperson'))
                                                                         OR (sr.role IS NOT NULL AND u.role::text NOT IN ('SALESMAN','ADMIN','SUPER_ADMIN','SUPERADMIN'))
                                                                      ORDER BY u.name'''))
        except Exception as exc:                                  # Sales Tracker tables not installed
            print(f"\n(Offers check skipped: {str(exc).splitlines()[0]})")


if __name__ == "__main__":
    main()
