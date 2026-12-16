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
    {"key": "sales", "label": "Sales Tracker", "path": "/sales"},
)
TAB_ACCESS_KEYS = tuple(item["key"] for item in TAB_ACCESS_ITEMS)
TAB_ACCESS_SETTING_PREFIX = "user_tab_access:"
DEFAULT_TAB_ACCESS = {key: True for key in TAB_ACCESS_KEYS}


def normalize_tab_access(value) -> dict[str, bool]:
    """Return a complete, safe permission map; absent settings preserve legacy access."""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (TypeError, ValueError):
            value = {}
    if not isinstance(value, dict):
        value = {}

    normalized = {}
    for key in TAB_ACCESS_KEYS:
        raw = value.get(key, False if key == "sales" else True)
        if isinstance(raw, str):
            raw = raw.strip().lower() in ("1", "true", "yes", "on")
        normalized[key] = bool(raw)
    return normalized
