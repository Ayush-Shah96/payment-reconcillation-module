#!/usr/bin/env python3
"""Delete (or deactivate) user logins in the Collections database.

Run from the backend folder. Without --yes nothing is changed: the script only
prints what would happen.

  # 1. Preview who would be removed and what related data would change
  python scripts/delete_users.py --username asha.k --username bina.m

  # 2. Apply the same change after checking the preview
  python scripts/delete_users.py --username asha.k --username bina.m --yes

Selecting users (repeatable, at least one required):
  --username NAME      match username (case-insensitive)
  --email ADDRESS      match email (case-insensitive)
  --id USER_ID         match the internal user id

Options:
  --deactivate                  block sign-in and end sessions, keep the account
                                and its audit history (recommended for leavers)
  --reassign-created-to ID      accounts created by the deleted users are moved
                                to this user instead of being left orphaned
  --include-super-admin         allow deleting SUPER_ADMIN accounts (refused otherwise)
  --yes                         apply the change (without it, dry run only)

Every applied run is appended to scripts/user_deletion_log.txt.
"""
import argparse
import sys
from datetime import datetime, timezone
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from sqlalchemy import create_engine, text  # noqa: E402
from config.settings import settings  # noqa: E402
from config.tab_access import TAB_ACCESS_SETTING_PREFIX  # noqa: E402

LOG_FILE = Path(__file__).resolve().parent / "user_deletion_log.txt"
SUPER_ROLES = ("SUPER_ADMIN", "SUPERADMIN")


def parse_args():
    p = argparse.ArgumentParser(description="Delete or deactivate user logins.")
    p.add_argument("--username", action="append", default=[], help="username (repeatable)")
    p.add_argument("--email", action="append", default=[], help="email (repeatable)")
    p.add_argument("--id", dest="ids", action="append", default=[], help="internal user id (repeatable)")
    p.add_argument("--deactivate", action="store_true", help="deactivate instead of deleting")
    p.add_argument("--reassign-created-to", metavar="USER_ID", help="move accounts they created to this user")
    p.add_argument("--include-super-admin", action="store_true", help="allow deleting SUPER_ADMIN accounts")
    p.add_argument("--yes", action="store_true", help="apply the change (default is dry run)")
    args = p.parse_args()
    if not (args.username or args.email or args.ids):
        p.error("give at least one --username, --email or --id")
    return args


def find_targets(conn, args):
    """Return (targets, missing). Each identifier must match exactly one user."""
    cols = 'SELECT id, name, username, email, role::text AS role, "isActive" AS is_active FROM public."User"'
    found, missing = {}, []
    if args.ids:
        rows = conn.execute(text(f"{cols} WHERE id = ANY(:v)"), {"v": list(args.ids)}).mappings().all()
        matched = {r["id"] for r in rows}
        missing += [f"id={i}" for i in args.ids if i not in matched]
        found.update({r["id"]: r for r in rows})
    for label, column, values in (("username", "username", args.username), ("email", "email", args.email)):
        if not values:
            continue
        lowered = [v.strip().lower() for v in values]
        rows = conn.execute(text(f"{cols} WHERE lower({column}) = ANY(:v)"), {"v": lowered}).mappings().all()
        matched = {(r[column] or "").lower() for r in rows}
        missing += [f"{label}={v}" for v, low in zip(values, lowered) if low not in matched]
        found.update({r["id"]: r for r in rows})
    return list(found.values()), missing


def count(conn, sql, ids):
    return conn.execute(text(sql), {"ids": ids}).scalar() or 0


def related_counts(conn, ids):
    return {
        "logins reporting to these users": count(conn, 'SELECT count(*) FROM public."User" WHERE "reportingToId"=ANY(:ids) AND id<>ALL(:ids)', ids),
        "accounts they created (kept, see --reassign-created-to)": count(conn, 'SELECT count(*) FROM public."User" WHERE "createdById"=ANY(:ids) AND id<>ALL(:ids)', ids),
        "salesman mappings": count(conn, 'SELECT count(*) FROM public."SalesmanMapping" WHERE "handlerId"=ANY(:ids) OR "salesmanId"=ANY(:ids)', ids),
        "active sessions": count(conn, 'SELECT count(*) FROM public."Session" WHERE "userId"=ANY(:ids)', ids),
        "uploads (kept, uploader cleared)": count(conn, 'SELECT count(*) FROM public."Snapshot" WHERE "uploadedById"=ANY(:ids)', ids),
        "reminders (kept, creator cleared)": count(conn, 'SELECT count(*) FROM public."Reminder" WHERE "createdById"=ANY(:ids)', ids),
        "forecast runs (kept, creator cleared)": count(conn, 'SELECT count(*) FROM public."CollectionsForecastRun" WHERE "createdById"=ANY(:ids)', ids),
        "email templates (deleted)": count(conn, 'SELECT count(*) FROM public."EmailTemplate" WHERE "userId"=ANY(:ids)', ids),
        "report configs (deleted)": count(conn, 'SELECT count(*) FROM public."ReportConfig" WHERE "userId"=ANY(:ids)', ids),
    }


def audit(lines):
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with LOG_FILE.open("a", encoding="utf-8") as fh:
        for line in lines:
            fh.write(f"{stamp}  {line}\n")


def main():
    args = parse_args()
    engine = create_engine(settings.database_url, pool_pre_ping=True)

    with engine.connect() as conn:
        targets, missing = find_targets(conn, args)
        if missing:
            print("No matching user for: " + ", ".join(missing))
            print("Nothing was changed.")
            return 1
        if not targets:
            print("No users selected. Nothing was changed.")
            return 1

        ids = [t["id"] for t in targets]
        supers = [t for t in targets if t["role"] in SUPER_ROLES]
        if supers and not args.include_super_admin:
            names = ", ".join(t["username"] or t["email"] or t["id"] for t in supers)
            print(f"Refusing: SUPER_ADMIN account(s) selected ({names}). Add --include-super-admin to allow.")
            print("Nothing was changed.")
            return 1
        if supers:
            remaining = count(conn, 'SELECT count(*) FROM public."User" WHERE role::text IN (\'SUPER_ADMIN\',\'SUPERADMIN\') AND "isActive"=true AND id<>ALL(:ids)', ids)
            if remaining == 0:
                print("Refusing: this would leave no active SUPER_ADMIN. Nothing was changed.")
                return 1

        if args.reassign_created_to:
            if args.reassign_created_to in ids:
                print("The reassign target is one of the users being removed. Nothing was changed.")
                return 1
            if not conn.execute(text('SELECT 1 FROM public."User" WHERE id=:id'), {"id": args.reassign_created_to}).first():
                print("The reassign target user does not exist. Nothing was changed.")
                return 1

        action = "DEACTIVATE" if args.deactivate else "DELETE"
        print(f"\nAction: {action}   ({'APPLY' if args.yes else 'DRY RUN - nothing will change'})\n")
        for t in targets:
            state = "active" if t["is_active"] else "inactive"
            print(f"  - {t['username'] or '-':<20} {t['email'] or '-':<30} {t['role']:<17} {state:<8} id={t['id']}")
        print("\nRelated data:")
        for label, n in related_counts(conn, ids).items():
            print(f"  {label}: {n}")

    if not args.yes:
        print("\nDry run only. Re-run with --yes to apply.")
        return 0

    keys = [TAB_ACCESS_SETTING_PREFIX + i for i in ids] + [f"analytics_projections:{i}" for i in ids]
    with engine.begin() as conn:  # one transaction: all or nothing
        if args.deactivate:
            conn.execute(text('UPDATE public."User" SET "isActive"=false, "updatedAt"=now() WHERE id=ANY(:ids)'), {"ids": ids})
            conn.execute(text('DELETE FROM public."Session" WHERE "userId"=ANY(:ids)'), {"ids": ids})
        else:
            # No cascade on these, so clear them first.
            conn.execute(text('UPDATE public."User" SET "reportingToId"=NULL, "updatedAt"=now() WHERE "reportingToId"=ANY(:ids)'), {"ids": ids})
            if args.reassign_created_to:
                conn.execute(text('UPDATE public."User" SET "createdById"=:target, "updatedAt"=now() WHERE "createdById"=ANY(:ids)'),
                             {"target": args.reassign_created_to, "ids": ids})
            conn.execute(text('UPDATE public."Snapshot" SET "uploadedById"=NULL WHERE "uploadedById"=ANY(:ids)'), {"ids": ids})
            conn.execute(text('UPDATE public."Action" SET "performedById"=NULL WHERE "performedById"=ANY(:ids)'), {"ids": ids})
            conn.execute(text('UPDATE public."Reminder" SET "createdById"=NULL WHERE "createdById"=ANY(:ids)'), {"ids": ids})
            conn.execute(text('UPDATE public."CollectionsForecastRun" SET "createdById"=NULL WHERE "createdById"=ANY(:ids)'), {"ids": ids})
            conn.execute(text('DELETE FROM public."EmailTemplate" WHERE "userId"=ANY(:ids)'), {"ids": ids})
            conn.execute(text('DELETE FROM public."ReportConfig" WHERE "userId"=ANY(:ids)'), {"ids": ids})
            conn.execute(text('DELETE FROM public."SalesmanMapping" WHERE "handlerId"=ANY(:ids) OR "salesmanId"=ANY(:ids)'), {"ids": ids})
            conn.execute(text('DELETE FROM public."AppSetting" WHERE key=ANY(:keys)'), {"keys": keys})
            # Account, Session, UserActionLog and _SalesmenVisibility cascade.
            conn.execute(text('DELETE FROM public."User" WHERE id=ANY(:ids)'), {"ids": ids})

    summary = [f"{action} {len(targets)} user(s): " + ", ".join(t["username"] or t["email"] or t["id"] for t in targets)]
    if args.reassign_created_to:
        summary.append(f"accounts they created moved to {args.reassign_created_to}")
    audit(summary)
    print("\nDone. " + "; ".join(summary) + ".")
    print(f"Logged to {LOG_FILE.name}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
