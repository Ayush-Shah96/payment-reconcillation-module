"""Shared tab-access definitions for the legacy-schema Collections API."""
from __future__ import annotations

import json

TAB_ACCESS_ITEMS = (
    {"key": "dashboard", "label": "Dashboard", "path": "/dashboard"},
    {"key": "sales", "label": "Offers", "path": "/sales"},
    {"key": "reconciliation", "label": "Reconciliation", "path": "/reconciliation"},
    {"key": "forecast", "label": "Forecast", "path": "/forecast"},
    {"key": "discounting-option", "label": "Discounting", "path": "/discounting-option"},
    {"key": "payments", "label": "Payments", "path": "/payments"},
    {"key": "credit-limit", "label": "Credit Limits", "path": "/credit-limit"},
    {"key": "upload", "label": "Master Data", "path": "/upload"},
    {"key": "settings", "label": "Settings", "path": "/settings"},
    {"key": "follow-up", "label": "Follow-ups", "path": "/follow-up"},
    {"key": "invoices", "label": "Invoices", "path": "/invoices"},
)
# Views inside a section. Saved in the same per-user map as "section.view"; open unless an admin turns it off.
# admin: the view exists for administrators only, so turning it on never gives it to anyone else.
SUB_TABS = {
    "sales": (("offered", "Offered", True), ("overdue", "Overdue offers", True), ("people", "Salespeople", True), ("targets", "Targets", True),
              ("customers", "Customers", True), ("meetings", "Meetings", True), ("formats", "Offer formats", True)),
    "reconciliation": (("analysis", "Daily Analysis", True), ("statement", "Bank Statement", False), ("approved", "Approved Invoices", False), ("collected", "Collected", False)),
    "forecast": (("calendar", "Daily Calendar", False), ("weekly", "Weekly", False), ("monthly", "Monthly", False)),
    "discounting-option": (("sheet", "Sheet 8", False), ("rates", "Rates", False), ("runs", "Past runs", False)),
    "payments": (("invoices", "Invoices", False), ("collected", "Collected", False), ("ledger", "Payment Ledger", False),
                 ("discounts", "Discounts", True), ("collection", "Payment Collection", True)),
    "upload": (("outstanding", "Outstanding Invoices", False), ("reports", "Reports", True),
               ("directory.data", "Customer Master: Customer Data", False), ("directory.contacts", "Customer Master: Customer Contacts", False),
               ("people.sales", "People Directory: Sales", False), ("people.accounts", "People Directory: Accounts", False),
               ("people.admins", "People Directory: Admins", False), ("statements.statements", "Bank Statements: Statements", False),
               ("statements.cheques", "Bank Statements: Cheque Entries", False), ("statements.ledgers", "Bank Statements: Ledgers", False)),
    "settings": (("templates", "Templates", False), ("users", "Users", False), ("activity", "Usage Logs", True), ("app-access", "App Access", True),
                 ("mapping", "Mapping", True), ("profile", "My Profile", False)),
}
# Sections without their own entry in the sidebar are not offered on the access screens (a saved choice is kept).
NOT_IN_SIDEBAR = ("follow-up", "invoices")
for _item in TAB_ACCESS_ITEMS:
    _item["hidden"] = _item["key"] in NOT_IN_SIDEBAR
    _item["subtabs"] = [{"key": f"{_item['key']}.{k}", "label": label, "adminOnly": admin} for k, label, admin in SUB_TABS.get(_item["key"], ())]
SUB_TAB_KEYS = tuple(s["key"] for item in TAB_ACCESS_ITEMS for s in item["subtabs"])
TAB_ACCESS_KEYS = tuple(item["key"] for item in TAB_ACCESS_ITEMS)
TAB_ACCESS_SETTING_PREFIX = "user_tab_access:"
# Administrators always see every section and view. Per-user restrictions apply to everyone else (accountants, salesmen, ...).
FULL_ACCESS_ROLES = ("ADMIN", "SUPER_ADMIN", "SUPERADMIN")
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
    for key in TAB_ACCESS_KEYS + SUB_TAB_KEYS:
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
