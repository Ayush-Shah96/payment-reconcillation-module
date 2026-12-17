"""Map OS: which OS-sheet "Salesman" entries each system user may see.

The OS sheet writes a Salesman text on every invoice. An administrator ticks, per login, the entries that login may see; invoices,
forecast and companies of a SALESMAN login are then limited to those entries (see ``_visible_salesman_names``). A login with nothing
ticked keeps the earlier rule (its own name, reporting line and salesman mappings), so no existing access changes until an admin maps.
"""
from __future__ import annotations

from sqlalchemy import text

from apps.customers.salesman_alias import LABELS, NONE_LABEL, kind

TABLE = 'public."UserOsSalesman"'


def ensure_schema(db) -> None:
    """Create the mapping table and the ACCOUNTANT role value (both safe to repeat)."""
    db.execute(text(f'''CREATE TABLE IF NOT EXISTS {TABLE} (
        "userId" text NOT NULL, label text NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now(), PRIMARY KEY ("userId", label))'''))
    db.execute(text(f'CREATE UNIQUE INDEX IF NOT EXISTS user_os_salesman_lower ON {TABLE} ("userId", lower(label))'))


def role_value_present(db) -> bool:
    return bool(db.execute(text("SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='UserRole' AND e.enumlabel='ACCOUNTANT'")).first())


def ensure_role_value(engine) -> str | None:
    """Add ACCOUNTANT to the UserRole type. It needs its own committed statement, so it runs on a separate autocommit connection.
    Returns None when the value is there, otherwise the database's reason."""
    try:
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
            conn.execute(text("ALTER TYPE public.\"UserRole\" ADD VALUE IF NOT EXISTS 'ACCOUNTANT'"))
        return None
    except Exception as exc:
        return str(exc).strip().splitlines()[0][:300]


def os_labels(db) -> list[dict]:
    """Every OS Salesman entry: the ones on invoices now plus the salesman list, each with its type."""
    seen: dict[str, str] = {}
    try:
        with db.begin_nested():
            for r in db.execute(text('''SELECT DISTINCT trim("extraFields"->>'Salesman') AS s FROM public."Invoice"
                                        WHERE COALESCE(trim("extraFields"->>'Salesman'),'')<>'' ''')).mappings():
                seen.setdefault(r["s"].lower(), r["s"])
    except Exception:
        pass
    for label in LABELS:
        if label != NONE_LABEL:
            seen.setdefault(label.lower(), label)
    return [{"label": v, "kind": kind(v)} for v in sorted(seen.values(), key=str.lower)]


def get_map(db) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for r in db.execute(text(f'SELECT "userId", label FROM {TABLE} ORDER BY lower(label)')).mappings():
        out.setdefault(r["userId"], []).append(r["label"])
    return out


def set_labels(db, user_id: str, labels: list[str]) -> list[str]:
    clean = list(dict.fromkeys(str(x).strip()[:120] for x in labels if str(x or "").strip()))
    db.execute(text(f'DELETE FROM {TABLE} WHERE "userId"=:u'), {"u": user_id})
    for label in clean:
        db.execute(text(f'INSERT INTO {TABLE} ("userId", label) VALUES (:u, :l) ON CONFLICT DO NOTHING'), {"u": user_id, "l": label})
    return clean
