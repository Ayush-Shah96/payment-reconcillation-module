"""Customer priority flag, one value per customer for every screen: 3 = Red, 2 = Yellow, 1 = Green (the default).

Kept by company name, so Master Data, Offers and Collections read the same value. Offers' own columns (is_star / priority) are written
along with it, so its offer limits for important (Red) customers keep working.
"""
from __future__ import annotations

from sqlalchemy import text

from apps.legacy_api.common import _rows

NAMES = {3: "Red", 2: "Yellow", 1: "Green"}
_WORDS = {"red": 3, "r": 3, "3": 3, "high": 3, "★★★": 3, "yellow": 2, "y": 2, "2": 2, "medium": 2, "★★": 2, "green": 1, "g": 1, "1": 1, "low": 1, "★": 1}


def parse_level(value) -> int | None:
    """None for a blank; ValueError for anything that is not a flag."""
    s = str(value if value is not None else "").strip().lower()
    if not s:
        return None
    if s.endswith(".0"):
        s = s[:-2]
    if s not in _WORDS:
        raise ValueError(f"Priority must be Red, Yellow or Green (not '{value}')")
    return _WORDS[s]


def _key(name) -> str:
    from apps.sales.routes import _name_key
    return _name_key(name)


def _ensure(db) -> None:
    if db.execute(text("SELECT to_regclass('recon.customer_priority') IS NOT NULL")).scalar():
        return
    db.execute(text("SELECT pg_advisory_xact_lock(747310022)"))
    db.execute(text("CREATE SCHEMA IF NOT EXISTS recon"))
    db.execute(text('''CREATE TABLE IF NOT EXISTS recon.customer_priority (
        "nameKey" text PRIMARY KEY, level smallint NOT NULL, "updatedAt" timestamp NOT NULL DEFAULT now(), "updatedBy" text)'''))


def priority_map(db) -> dict[str, int]:
    """{company name key: level}. Customers not in it are Green. Stars set before the flags count until the flag is changed."""
    out: dict[str, int] = {}
    if db.execute(text("SELECT to_regclass('public.sales_customer') IS NOT NULL")).scalar():
        for c in _rows(db, "SELECT name, is_star, to_jsonb(c)->>'priority' AS p FROM sales_customer c"):
            level = 3 if c["is_star"] else 2 if c["p"] == "2" else 1
            key = _key(c["name"])
            out[key] = max(level, out.get(key, 1))
    if db.execute(text("SELECT to_regclass('recon.customer_priority') IS NOT NULL")).scalar():
        for r in _rows(db, 'SELECT "nameKey", level FROM recon.customer_priority'):
            out[r["nameKey"]] = int(r["level"])
    return out


def set_priority(db, name, level: int, user_id=None) -> None:
    """Save the flag and copy it to the Offers customers of the same company. The caller commits."""
    key = _key(name)
    if not key:
        return
    _ensure(db)
    db.execute(text('''INSERT INTO recon.customer_priority ("nameKey", level, "updatedAt", "updatedBy") VALUES (:k, :l, now(), :by)
        ON CONFLICT ("nameKey") DO UPDATE SET level=:l, "updatedAt"=now(), "updatedBy"=:by'''), {"k": key, "l": level, "by": user_id})
    if db.execute(text("SELECT to_regclass('public.sales_customer') IS NOT NULL")).scalar():
        ids = [c["id"] for c in _rows(db, "SELECT id, name FROM sales_customer") if _key(c["name"]) == key]
        if ids:
            db.execute(text("UPDATE sales_customer SET is_star=:s, priority=:p, updated_at=now(), updated_by=:by WHERE id = ANY(:ids)"),
                       {"s": level == 3, "p": level, "by": user_id, "ids": ids})


def levels_by_customer_id(db) -> dict[str, int]:
    """{public."Customer".id: level} for Red and Yellow customers, for the Collections screen."""
    levels = priority_map(db)
    out = {}
    for c in _rows(db, 'SELECT id, name FROM public."Customer"'):
        level = levels.get(_key(c["name"]), 1)
        if level > 1:
            out[str(c["id"])] = level
    return out
