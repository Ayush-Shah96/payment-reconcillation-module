#!/usr/bin/env python3
"""Delete every INACTIVE login from the User table, whatever is attached to it. PREVIEW by default; --apply does it.

    python scripts/purge_inactive_users.py            # shows each login and what would be removed or cleared (nothing is changed)
    python scripts/purge_inactive_users.py --apply    # deletes them

Uses the same removal as Settings > Users > "Delete forever" (apps/users/routes.py::_purge_user):
  * a link that may be empty (an action's "performed by", a snapshot's "uploaded by", a customer's salesperson ...) is cleared;
  * a link that MUST have a user (a salesperson's Offers history, mapping rows ...) has its rows deleted with the login;
  * their own settings and sessions go with them.
Before that, the OS salesman entries (Map OS) are dropped, and an Offers customer that belonged to the login keeps the person's name as its
owner text, so it shows as that salesman's customer and can be reassigned in Offers.
SUPER_ADMIN logins and every ACTIVE login are never touched. Run a database backup first: this cannot be undone.
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import create_engine, text  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from apps.users.routes import _purge_user  # noqa: E402
from config.settings import settings  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--dsn")
    args = ap.parse_args()
    db = sessionmaker(bind=create_engine(args.dsn or settings.database_url, pool_pre_ping=True))()
    users = [dict(r) for r in db.execute(text('''SELECT id, name, username, role::text AS role FROM public."User"
        WHERE "isActive" = false AND role::text NOT IN ('SUPER_ADMIN','SUPERADMIN') ORDER BY lower(COALESCE(name, username))''')).mappings()]
    print(f"{'DELETING' if args.apply else 'PLAN ONLY (nothing is changed; add --apply)'}: {len(users)} inactive login(s)\n")
    done = failed = 0
    for u in users:
        try:
            with db.begin_nested():
                try:
                    with db.begin_nested():
                        db.execute(text('DELETE FROM public."UserOsSalesman" WHERE "userId"=:u'), {"u": u["id"]})
                except Exception:
                    pass
                try:
                    with db.begin_nested():
                        db.execute(text('''UPDATE public.sales_customer SET owner_label = COALESCE(NULLIF(owner_label,''),
                            (SELECT display_name FROM public.sales_roles WHERE user_id=:u), :n) WHERE salesperson_id=:u'''), {"u": u["id"], "n": u["name"] or u["username"]})
                except Exception:
                    pass
                cleared = _purge_user(db, u["id"])
            done += 1
            print(f"  {(u['name'] or '-'):<28} {u['role']:<10} " + (", ".join(f"{k}={v}" for k, v in cleared.items()) or "nothing else attached"))
        except Exception as exc:
            failed += 1
            print(f"  {(u['name'] or '-'):<28} FAILED: {str(exc).splitlines()[0][:110]}")
    if args.apply:
        db.commit()
        print(f"\nDeleted {done}, failed {failed}.")
    else:
        db.rollback()
        print(f"\nWould delete {done}, would fail {failed}. Nothing was changed.")


if __name__ == "__main__":
    main()
