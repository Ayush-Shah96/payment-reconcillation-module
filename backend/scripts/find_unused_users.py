#!/usr/bin/env python3
"""List the users who have no data, so they can be removed safely. Read-only: nothing is changed here.

Run from the backend folder:

    python scripts/find_unused_users.py              # the report
    python scripts/find_unused_users.py --csv unused.csv

It looks at every table that points at a user (found from the database itself, so tables added later are
included) and sorts each user into one of three groups:

  NO DATA     nothing at all points at the user: no customers, invoices, uploads, actions, logs or usage time.
  LOGIN ONLY  only sign-in records and the user's own settings (sessions, login log, tab access, templates).
  HAS DATA    anything else, for example payments, notes, uploads, sales offers, accounts they created.

Remove users with scripts/delete_users.py (it prints a preview first and changes nothing without --yes).
Use --deactivate there for anyone in HAS DATA: the person can no longer sign in, and history is kept.
"""
import argparse
import csv
import json
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from sqlalchemy import create_engine, text  # noqa: E402
from config.settings import settings  # noqa: E402

# Tables that only hold a user's own sign-in records or personal settings. They do not make a user "have data".
OWN_TABLES = {"Session", "Account", "UserActionLog", "EmailTemplate", "ReportConfig", "_SalesmenVisibility",
              "sales_roles", "sales_pref", "sales_template", "sales_draft"}
SUPER = ("SUPER_ADMIN", "SUPERADMIN")


def foreign_keys(conn):
    """(schema, table, column) for every foreign key that points at public."User"(id)."""
    rows = conn.execute(text("""
        SELECT n.nspname AS schema, c.relname AS tbl, a.attname AS col
        FROM pg_constraint k
        JOIN pg_class c ON c.oid = k.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY(k.conkey)
        WHERE k.contype = 'f' AND k.confrelid = 'public."User"'::regclass AND array_length(k.conkey, 1) = 1
        ORDER BY 1, 2, 3""")).all()
    return [tuple(r) for r in rows]


def main():
    ap = argparse.ArgumentParser(description="List users that have no data.")
    ap.add_argument("--csv", help="also write the report to this file")
    ap.add_argument("--include-inactive", action="store_true", help="include accounts that are already inactive")
    args = ap.parse_args()
    engine = create_engine(settings.database_url, pool_pre_ping=True)
    with engine.connect() as conn:
        where = "" if args.include_inactive else 'WHERE "isActive" = true'
        users = [dict(r) for r in conn.execute(text(
            f'SELECT id, name, username, email, role::text AS role, "isActive" AS active, "createdAt" AS created FROM public."User" {where} ORDER BY lower(coalesce(name, username, email))')).mappings()]
        ids = [u["id"] for u in users]
        refs = {u["id"]: {} for u in users}
        for schema, tbl, col in foreign_keys(conn):
            q = f'SELECT "{col}" AS uid, count(*) AS n FROM "{schema}"."{tbl}" WHERE "{col}" = ANY(:ids) GROUP BY "{col}"'
            key = tbl if schema == "public" else f"{schema}.{tbl}"
            for uid, n in conn.execute(text(q), {"ids": ids}):
                if uid in refs:
                    refs[uid][key] = refs[uid].get(key, 0) + n
        # Rows from other users pointing at this user (created / reports to) are real links too, and are counted above.
        last_login = dict(conn.execute(text('SELECT "userId", max("createdAt") FROM public."UserActionLog" WHERE action=\'LOGIN\' GROUP BY 1')).all())
        row = conn.execute(text("SELECT value FROM public.\"AppSetting\" WHERE key='usage_daily_json'")).first()
        usage = {}
        try:
            for k, v in (json.loads(row[0]) if row and row[0] else {}).items():
                usage[k.split("|")[0]] = usage.get(k.split("|")[0], 0) + int(v or 0)
        except (ValueError, TypeError):
            pass

    report = []
    for u in users:
        r = refs[u["id"]]
        business = {k: v for k, v in r.items() if k.split(".")[-1] not in OWN_TABLES}
        own = {k: v for k, v in r.items() if k not in business}
        secs = usage.get(u["id"], 0)
        if u["role"] in SUPER:
            group = "SUPER ADMIN (never listed for removal)"
        elif business:
            group = "HAS DATA"
        elif own or secs or last_login.get(u["id"]):
            group = "LOGIN ONLY"
        else:
            group = "NO DATA"
        report.append({**u, "group": group, "business": business, "own": own, "minutes": round(secs / 60), "last_login": last_login.get(u["id"])})

    order = ["NO DATA", "LOGIN ONLY", "HAS DATA", "SUPER ADMIN (never listed for removal)"]
    for g in order:
        part = [r for r in report if r["group"] == g]
        print(f"\n=== {g}: {len(part)} ===")
        for r in part:
            what = ", ".join(f"{k}={v}" for k, v in r["business"].items()) if g == "HAS DATA" else ""
            login = r["last_login"].strftime("%d %b %Y") if r["last_login"] else "never"
            print(f"  {(r['name'] or r['username'] or '-'):<28} {(r['email'] or '-'):<30} {r['role']:<16} last login {login:<12} {r['minutes']:>4} min  id={r['id']}  {what}")

    if args.csv:
        with open(args.csv, "w", newline="", encoding="utf-8") as fh:
            w = csv.writer(fh)
            w.writerow(["group", "name", "username", "email", "role", "active", "last_login", "minutes_in_app", "data_links", "id"])
            for r in report:
                w.writerow([r["group"], r["name"], r["username"], r["email"], r["role"], r["active"], r["last_login"] or "", r["minutes"],
                            "; ".join(f"{k}={v}" for k, v in r["business"].items()), r["id"]])
        print(f"\nWritten to {args.csv}")

    safe = [r for r in report if r["group"] == "NO DATA"]
    if safe:
        print("\nTo remove the NO DATA users, preview first (nothing changes without --yes):\n")
        print("  python scripts/delete_users.py " + " ".join(f"--id {r['id']}" for r in safe))
        print("\nTo remove only some, keep just those --id parts. For LOGIN ONLY or HAS DATA users, add --deactivate instead of deleting.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
