#!/usr/bin/env python3
"""Bring the User table to the three-level structure. PREVIEW by default: nothing is changed unless you add --apply.

    python scripts/restructure_users.py                 # show the plan
    python scripts/restructure_users.py --apply         # do it, in one transaction
    python scripts/restructure_users.py --apply --migrate "old login=new login" --migrate "..."   # hand an old login's data to another

SYSTEM USERS    SUPER_ADMIN (left as they are); ADMIN: dharmesh, shruti, falguni, arun
STAFF ACCOUNTS  SALESMAN: prachi, umang, amit vora, reena, ragini mishra, samik, aarti katke, rajesh dholakia
                ACCOUNTANT: manisha, dhanashree, malti, dipti, swati

What it does, per login (names are matched like scripts/audit_system_users.py; a person who matches two logins keeps the active one):
  * in the list         -> role set to the target role; a login that does not exist yet is created with a temporary password (printed once).
  * a salesman          -> "Map OS" is filled with exactly the OS salesman entries the login sees today (so nobody loses or gains access).
  * not in the list     -> nothing attached to it (no rows pointing at it): DELETED. Something attached: DEACTIVATED, never deleted, and listed.
                           --migrate "old=new" first copies the old login's Map OS entries to the new one and re-points the rows that
                           reference the old login, then removes or deactivates it as above.
  * brokers             -> are data (the Salesman text on invoices and the customer master), not logins: a broker login is treated as "not in the list".
Passwords, aliases and SUPER_ADMIN logins are never touched. Invoices are tied to the Salesman text, so removing a login never deletes an invoice.
"""
import argparse
import re
import secrets
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import bcrypt  # noqa: E402
from sqlalchemy import create_engine, text  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from apps.customers.salesman_alias import canonical, NONE_LABEL  # noqa: E402
from apps.legacy_api.common import _id, _visible_salesman_names  # noqa: E402
from apps.users import osmap  # noqa: E402
from config.settings import settings  # noqa: E402
from scripts.audit_system_users import ACCOUNTANTS, ADMINS, IN_HOUSE, matches  # noqa: E402
from scripts.find_unused_users import OWN_TABLES, foreign_keys  # noqa: E402

TARGETS = [(n, "ADMIN") for n in ADMINS] + [(n, "ACCOUNTANT") for n in ACCOUNTANTS] + [(n, "SALESMAN") for n in IN_HOUSE]


def username_for(name):
    return ".".join(re.sub(r"[^a-z0-9]+", "", w) for w in name.lower().split() if re.sub(r"[^a-z0-9]+", "", w))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true", help="make the changes (without it, only the plan is shown)")
    ap.add_argument("--migrate", action="append", default=[], metavar="OLD=NEW", help="login (name/username) whose data goes to another login")
    ap.add_argument("--dsn")
    ap.add_argument("--owner-dsn", help="connection of the database owner (for example postgres), used ONLY to add the ACCOUNTANT role value when --dsn / the app login is not the owner of the UserRole type")
    args = ap.parse_args()
    engine = create_engine(args.dsn or settings.database_url, pool_pre_ping=True)
    db = sessionmaker(bind=engine)()
    has_role = osmap.role_value_present(db)
    if args.apply:
        osmap.ensure_schema(db)
        db.commit()
        if not has_role:
            why = osmap.ensure_role_value(create_engine(args.owner_dsn) if args.owner_dsn else engine)
            has_role = osmap.role_value_present(db)
            if not has_role:
                who = db.execute(text("SELECT current_user, (SELECT pg_get_userbyid(typowner) FROM pg_type WHERE typname='UserRole' LIMIT 1)")).one()
                sys.exit(f"The ACCOUNTANT role could not be added: the database login '{who[0]}' is not the owner of the UserRole type (the owner is '{who[1]}').\n"
                         f"Nothing was changed. Do ONE of these, then run this script again:\n"
                         f"  1) run it with the owner's connection just for this step:\n"
                         f"       python scripts/restructure_users.py --apply --owner-dsn postgresql+psycopg://{who[1]}:PASSWORD@HOST:5432/DATABASE\n"
                         f"  2) or, in psql as '{who[1]}' (or any superuser):\n"
                         f"       ALTER TYPE public.\"UserRole\" ADD VALUE IF NOT EXISTS 'ACCOUNTANT';\n"
                         f"     (the file backend/migrations/20261218_accountant_role.sql has the same line)\n"
                         f"Database said: {why}")
    users = [dict(r) for r in db.execute(text('''SELECT id, name, username, alias, email, role::text AS role, "isActive" AS active FROM public."User" ORDER BY "createdAt"''')).mappings()]
    ids = [u["id"] for u in users]
    refs = {u["id"]: {} for u in users}
    fks = []
    for schema, tbl, col in foreign_keys(db.connection()):
        if tbl in OWN_TABLES:
            continue
        fks.append((schema, tbl, col))
        for uid, n in db.execute(text(f'SELECT "{col}", count(*) FROM "{schema}"."{tbl}" WHERE "{col}" = ANY(:ids) GROUP BY 1'), {"ids": ids}):
            refs[uid][f"{schema}.{tbl}.{col}"] = n
    fields = lambda u: (u["name"], u["username"], u["alias"], u["email"])  # noqa: E731
    pool = [u for u in users if u["role"] not in ("SUPER_ADMIN", "SUPERADMIN")]
    def seen_invoices(u):
        names = _visible_salesman_names(db, {"id": u["id"], "role": u["role"]}) if u["role"] == "SALESMAN" else None
        return db.execute(text('''SELECT count(*) FROM public."Invoice" WHERE lower(COALESCE("extraFields"->>'Salesman',''))=ANY(:n)'''), {"n": names}).scalar() if names else 0
    inv_of = {u["id"]: seen_invoices(u) for u in pool}
    strong = lambda t, u: matches(t, u["name"], u["username"])  # noqa: E731    a match on name / username, not only email or alias
    keep, create, merged, weak = {}, [], {}, {}
    for target, role in TARGETS:
        found = [u for u in pool if u["id"] not in keep and u["id"] not in merged and matches(target, *fields(u))]
        # the login that holds the data wins; a name / username match beats an email / alias match; then an active one
        found.sort(key=lambda u: (not strong(target, u), -(inv_of[u["id"]] + sum(refs[u["id"]].values())), not u["active"]))
        if not found:
            create.append((target, role))
            continue
        keep[found[0]["id"]] = (target, role)
        for dup in found[1:]:
            if strong(target, dup):               # the same person under a second login: merged into the one that stays
                merged[dup["id"]] = found[0]
            else:                                 # only an email / alias looks like the target: never deleted, only deactivated, for you to check
                weak[dup["id"]] = target
    extras = [u for u in pool if u["id"] not in keep]

    def find(key):                              # an exact name / username / email wins over a similar-looking one
        k = key.lower()
        return next((u for u in users if k in [str(x or "").lower() for x in fields(u)]), None) or next((u for u in users if matches(k, *fields(u))), None)
    handover = dict(merged)
    for pair in args.migrate:
        old, _, new = pair.partition("=")
        o, n = find(old.strip()), find(new.strip())
        if not o or not n or o["id"] == n["id"]:
            sys.exit(f"--migrate {pair!r}: could not find both logins")
        handover[o["id"]] = n

    print(f"{'APPLYING' if args.apply else 'PLAN ONLY (nothing is changed; add --apply)'}")
    print("ACCOUNTANT role in the database: " + ("present" if has_role else "missing (--apply adds it, or stops and tells you what to run)") + "\n")
    print("== Logins that stay ==")
    for u in users:
        if u["id"] in keep:
            t, role = keep[u["id"]]
            print(f"  {(u['name'] or u['username'] or '-'):<26} {u['role']:<12} -> {role:<10} {'' if u['active'] else '(inactive - will be switched on)'}")
    print("\n== Logins to create (temporary password printed once) ==")
    for t, role in create:
        print(f"  {t.title():<26} {role:<10} username {username_for(t)}")
    invoices = {u["id"]: inv_of[u["id"]] for u in extras}
    print("\n== Logins not in your list ==")
    for u in extras:
        attached = sum(refs[u["id"]].values()) + invoices[u["id"]]
        names = _visible_salesman_names(db, {"id": u["id"], "role": u["role"]}) if u["role"] == "SALESMAN" else None
        act = "DELETE (nothing attached)" if not attached else "DEACTIVATE (data attached)"
        if u["id"] in weak:
            act = f"DEACTIVATE (email/alias looks like {weak[u['id']].title()} - check)"
        if u["id"] in merged:
            act = "MERGED (same person, second login)"
        if u["id"] in handover:
            act += f", data goes to {handover[u['id']]['name'] or handover[u['id']]['username']}"
        print(f"  {(u['name'] or u['username'] or '-'):<26} {u['role']:<12} {act:<44} rows={sum(refs[u['id']].values())} invoices={invoices[u['id']]} {', '.join(f'{k}={v}' for k, v in refs[u['id']].items())}")
    print("\nNote: any name in your list spelled differently in the database is created as new; check the two lists above before --apply.")
    if not args.apply:
        db.rollback()
        return

    allowed = {x["label"].lower(): x["label"] for x in osmap.os_labels(db)}
    seeded = {}
    for uid, (t, role) in keep.items():
        u = next(x for x in users if x["id"] == uid)
        if role == "SALESMAN" and not osmap.get_map(db).get(uid):
            seen = _visible_salesman_names(db, {"id": uid, "role": u["role"] if u["role"] == "SALESMAN" else "SALESMAN"}) or []
            own = canonical(t)
            labels = {allowed[x] for x in seen if x in allowed} | ({own} if own and own != NONE_LABEL else set())   # names that match no invoice are dropped: they show nothing anyway
            seeded[uid] = sorted(labels)
    for uid, (t, role) in keep.items():
        db.execute(text('UPDATE public."User" SET role=CAST(:r AS public."UserRole"), "isActive"=true, "updatedAt"=now() WHERE id=:id'), {"r": role, "id": uid})
    for uid, labels in seeded.items():
        osmap.set_labels(db, uid, labels)
    print("\n== Created ==")
    for t, role in create:
        pwd = secrets.token_urlsafe(8)
        uid = _id()
        db.execute(text('''INSERT INTO public."User" (id,name,username,alias,password,role,"isActive","createdAt","updatedAt")
            VALUES (:id,:n,:u,:a,:p,CAST(:r AS public."UserRole"),true,now(),now())'''),
                   {"id": uid, "n": t.title(), "u": username_for(t), "a": (canonical(t) if role == "SALESMAN" and canonical(t) not in (None, NONE_LABEL) else None),
                    "p": bcrypt.hashpw(pwd.encode(), bcrypt.gensalt(12)).decode(), "r": role})
        if role == "SALESMAN" and canonical(t) not in (None, NONE_LABEL):
            osmap.set_labels(db, uid, [canonical(t)])
        print(f"  {t.title():<26} {role:<10} login {username_for(t):<22} temporary password {pwd}")
    print("\n== Not in your list ==")
    for u in extras:
        new = handover.get(u["id"])
        if new:
            moved = sorted(set(osmap.get_map(db).get(new["id"], [])) | set(osmap.get_map(db).get(u["id"], [])))
            names = _visible_salesman_names(db, {"id": u["id"], "role": u["role"]}) if u["role"] == "SALESMAN" else None
            moved = set(moved) | {allowed[x] for x in (names or []) if x in allowed}
            for field in (u["alias"], u["name"], u["username"]):                      # the alias rule: Keval -> KEVAL KAMDAR - BULK
                label = canonical(field)
                if label and label != NONE_LABEL:
                    moved.add(allowed.get(label.lower(), label))
            moved = sorted(moved)
            if keep.get(new["id"], (None, new["role"]))[1] == "SALESMAN":
                osmap.set_labels(db, new["id"], moved)
            for schema, tbl, col in fks:
                if refs[u["id"]].get(f"{schema}.{tbl}.{col}"):
                    try:
                        with db.begin_nested():
                            db.execute(text(f'UPDATE "{schema}"."{tbl}" SET "{col}"=:n WHERE "{col}"=:o'), {"n": new["id"], "o": u["id"]})
                    except Exception as exc:
                        if tbl == "SalesmanMapping":      # the same mapping already exists on the login that stays: the old row is a duplicate
                            with db.begin_nested():
                                db.execute(text(f'DELETE FROM "{schema}"."{tbl}" WHERE "{col}"=:o'), {"o": u["id"]})
                        else:
                            print(f"  could not move {schema}.{tbl}.{col} of {u['name']}: {str(exc).splitlines()[0][:80]}")
        try:                                    # a login that would now point at itself
            with db.begin_nested():
                db.execute(text('DELETE FROM public."SalesmanMapping" WHERE "handlerId"="salesmanId"'))
        except Exception:
            pass
        left = (0 if u["id"] in handover else invoices[u["id"]]) + sum(db.execute(text(f'SELECT count(*) FROM "{s}"."{t}" WHERE "{c}"=:o'), {"o": u["id"]}).scalar() for s, t, c in fks)
        done = "deactivated"
        if not left and u["id"] not in weak:
            try:
                with db.begin_nested():
                    db.execute(text('DELETE FROM public."UserOsSalesman" WHERE "userId"=:o'), {"o": u["id"]})
                    db.execute(text('DELETE FROM public."User" WHERE id=:o'), {"o": u["id"]})
                done = "deleted"
            except Exception:
                pass
        if done == "deactivated":
            db.execute(text('UPDATE public."User" SET "isActive"=false, "updatedAt"=now() WHERE id=:o'), {"o": u["id"]})
        print(f"  {(u['name'] or u['username'] or '-'):<26} {done}")
    db.commit()
    print("\nDone. Give each created user the temporary password above and ask them to change it.")
    print("Next: python scripts/link_sales_profiles.py   (then --apply) gives each salesman and admin their Offers profile.")


if __name__ == "__main__":
    main()
