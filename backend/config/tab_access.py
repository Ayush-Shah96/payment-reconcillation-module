"""Shared tab-access definitions for the legacy-schema Collections API."""
from __future__ import annotations

import json

TAB_ACCESS_ITEMS = (
    {"key": "dashboard", "label": "Dashboard", "path": "/dashboard"},
    {"key": "follow-up", "label": "Follow-ups", "path": "/follow-up"},
    {"key": "forecast", "label": "Forecast", "path": "/forecast"},
    {"key": "reconciliation", "label": "Reconcillation", "path": "/reconciliation"},
    {"key": "discounting-option", "label": "Discounting Option", "path": "/discounting-option"},
    {"key": "payments", "label": "Payments", "path": "/payments"},
    {"key": "invoices", "label": "Invoices", "path": "/invoices"},
    {"key": "credit-limit", "label": "Credit Limit", "path": "/credit-limit"},
    {"key": "upload", "label": "Master Data", "path": "/upload"},
    {"key": "settings", "label": "Settings", "path": "/settings"},
    {"key": "sales", "label": "Offers", "path": "/sales"},
)
TAB_ACCESS_KEYS = tuple(item["key"] for item in TAB_ACCESS_ITEMS)
TAB_ACCESS_SETTING_PREFIX = "user_tab_access:"
DEFAULT_TAB_ACCESS = {key: True for key in TAB_ACCESS_KEYS}


def normalize_tab_access(value) -> dict[str, bool]:
    """Return a complete permission map. Every section is open by default; an admin turns sections off per user in App Access."""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (TypeError, ValueError):
            value = {}
    if not isinstance(value, dict):
        value = {}

    normalized = {}
    for key in TAB_ACCESS_KEYS:
        raw = value.get(key, True)
        if isinstance(raw, str):
            raw = raw.strip().lower() in ("1", "true", "yes", "on")
        normalized[key] = bool(raw)
    return normalized


OPEN_ALL_MARKER = "tab_access_all_tabs_open_v2"


def open_all_tabs_once(db) -> int:
    """One time: switch every section on in every saved per-user map. Offers used to be closed by default and was missing from the App Access screens,
    and some users were saved with other sections off by those screens, so people were missing applications nobody had chosen to hide.
    From now on every section is open by default and an admin's choice in App Access is never touched again."""
    from sqlalchemy import text
    if db.execute(text('SELECT 1 FROM public."AppSetting" WHERE key=:k'), {"k": OPEN_ALL_MARKER}).first():
        return 0
    changed = 0
    for row in db.execute(text('SELECT id, value FROM public."AppSetting" WHERE key LIKE :p'), {"p": TAB_ACCESS_SETTING_PREFIX + "%"}).mappings().all():
        raw = row["value"]
        data = raw
        if isinstance(raw, str):
            try:
                data = json.loads(raw)
            except ValueError:
                continue
        if isinstance(data, dict) and not all(data.get(k) is True for k in TAB_ACCESS_KEYS):
            data = {**data, **{k: True for k in TAB_ACCESS_KEYS}}
            db.execute(text('UPDATE public."AppSetting" SET value=:v, "updatedAt"=now() WHERE id=:i'), {"v": json.dumps(data, separators=(",", ":")), "i": row["id"]})
            changed += 1
    import uuid
    db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:i,:k,:v,now())'), {"i": uuid.uuid4().hex, "k": OPEN_ALL_MARKER, "v": "true"})
    return changed
