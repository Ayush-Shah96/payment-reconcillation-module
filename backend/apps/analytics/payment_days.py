"""Customer payment-delay resolution for the Excel-driven forecast.

The workbook is keyed by customer name, while the application is keyed by
Customer.id.  This module performs a conservative one-to-one resolution so a
normalised-name collision or conflicting duplicate workbook rows cannot
silently assign one customer's delay to another account.
"""
from __future__ import annotations

import re
from collections import defaultdict
from decimal import Decimal, InvalidOperation
import json
from typing import Any

from sqlalchemy import text

EXCEL_SETTING = "customer_average_payment_days"
DEFAULT_DELAY_DAYS = 15


def _one(db, sql: str, params: dict | None = None) -> dict | None:
    row = db.execute(text(sql), params or {}).mappings().first()
    return dict(row) if row else None


def _rows(db, sql: str, params: dict | None = None) -> list[dict]:
    return [dict(row) for row in db.execute(text(sql), params or {}).mappings().all()]


def _json(value: Any, default=None):
    if value is None:
        return default
    if isinstance(value, (dict, list)):
        return value
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return default


def normalize_customer_name(value: Any) -> str:
    """Canonicalize common legal-name variants without fuzzy/partial matching."""
    cleaned = str(value or "").replace("\u00a0", " ").strip().casefold()
    tokens = re.findall(r"[a-z0-9]+", cleaned)
    aliases = {
        "ltd": "limited",
        "pvt": "private",
        "corp": "corporation",
        "inc": "incorporated",
        "co": "company",
    }
    return "".join(aliases.get(token, token) for token in tokens)


def _valid_days(value: Any) -> Decimal | None:
    if value in (None, ""):
        return None
    try:
        days = Decimal(str(value).strip())
    except (InvalidOperation, TypeError, ValueError):
        return None
    # OutstandingLedger.avgDays is NUMERIC(12,6). Reject values outside that
    # representable range rather than allowing a malformed workbook cell to
    # break every forecast request during Decimal quantization or SQL insert.
    if not days.is_finite() or days < 0 or days > Decimal("999999.999999"):
        return None
    try:
        return days.quantize(Decimal("0.000001"))
    except InvalidOperation:
        return None


def build_excel_delay_index(excel_rows: list[dict] | None) -> tuple[dict[str, float], set[str], dict]:
    """Resolve workbook rows by normalised name.

    Repeated rows are accepted only when every valid value for that name agrees
    (to 6 decimal places). Conflicting duplicate values are marked ambiguous;
    they are not averaged or resolved by row order.
    """
    grouped: dict[str, list[Decimal]] = defaultdict(list)
    valid_records = 0
    for row in excel_rows or []:
        if not isinstance(row, dict):
            continue
        key = normalize_customer_name(row.get("customerName"))
        days = _valid_days(row.get("averageDaysToPay"))
        if not key or days is None:
            continue
        grouped[key].append(days)
        valid_records += 1

    resolved: dict[str, float] = {}
    conflicts: set[str] = set()
    duplicate_names = 0
    for key, values in grouped.items():
        distinct = set(values)
        if len(values) > 1:
            duplicate_names += 1
        if len(distinct) == 1:
            resolved[key] = float(values[0])
        else:
            conflicts.add(key)

    diagnostics = {
        "validExcelRecords": valid_records,
        "uniqueExcelNames": len(grouped),
        "duplicateExcelNames": duplicate_names,
        "conflictingExcelNames": len(conflicts),
    }
    return resolved, conflicts, diagnostics


def resolve_customer_delay_profiles(
    customer_rows: list[dict],
    excel_rows: list[dict] | None,
    default_delay_days: int = DEFAULT_DELAY_DAYS,
) -> tuple[dict[str, dict], dict]:
    """Resolve each database customer to an Excel delay or the explicit fallback.

    Excel values are applied only if the normalised name identifies exactly one
    database customer and the workbook has one unambiguous value for that name.
    Every other customer receives the configured fallback delay and a reason.
    """
    excel_by_name, conflicting_excel_names, diagnostics = build_excel_delay_index(excel_rows)
    customer_ids_by_name: dict[str, list[str]] = defaultdict(list)
    for customer in customer_rows or []:
        key = normalize_customer_name(customer.get("name") or customer.get("customerName"))
        customer_id = str(customer.get("id") or customer.get("customerId") or "")
        if key and customer_id:
            customer_ids_by_name[key].append(customer_id)

    profiles: dict[str, dict] = {}
    reasons = defaultdict(int)
    for customer in customer_rows or []:
        customer_id = str(customer.get("id") or customer.get("customerId") or "")
        name = customer.get("name") or customer.get("customerName") or ""
        key = normalize_customer_name(name)
        matched_ids = customer_ids_by_name.get(key, [])
        if key in conflicting_excel_names:
            reason = "conflicting_excel_duplicates"
        elif len(matched_ids) > 1:
            reason = "ambiguous_database_name"
        elif key in excel_by_name:
            reason = "excel"
        else:
            reason = "missing_excel_match"

        if reason == "excel":
            delay = excel_by_name[key]
            source = "excel"
        else:
            delay = float(default_delay_days)
            source = "default"
        profiles[customer_id] = {
            "customerId": customer_id,
            "customerName": str(name),
            "averageDaysToPay": delay,
            "source": source,
            "matchReason": reason,
        }
        reasons[reason] += 1

    diagnostics.update({
        "customersInDatabase": len(profiles),
        "customersMatchedToExcel": reasons["excel"],
        "customersUsingDefault": len(profiles) - reasons["excel"],
        "customersWithConflictingExcelRows": reasons["conflicting_excel_duplicates"],
        "customersWithAmbiguousDatabaseNames": reasons["ambiguous_database_name"],
        "customersWithoutExcelMatch": reasons["missing_excel_match"],
        "defaultDelayDays": int(default_delay_days),
    })
    return profiles, diagnostics


def load_customer_delay_profiles(db, default_delay_days: int = DEFAULT_DELAY_DAYS) -> tuple[dict[str, dict], dict]:
    """Load the saved workbook and resolve it against stable database Customer IDs."""
    setting = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key LIMIT 1', {"key": EXCEL_SETTING})
    payload = _json(setting.get("value") if setting else None, {}) or {}
    if isinstance(payload, dict):
        excel_rows = payload.get("rows", [])
        meta = payload.get("meta", {})
    elif isinstance(payload, list):
        excel_rows, meta = payload, {}
    else:
        excel_rows, meta = [], {}
    customer_rows = _rows(db, 'SELECT id, name FROM public."Customer"')
    # Names the admin mapped to a customer (Settings -> Mapping) are read as that customer's name.
    try:
        from apps.settings.mapping import company_aliases
        aliases = company_aliases(db)
    except Exception:  # mapping is optional; never block the forecast
        aliases = {}
    if aliases:
        names = {str(c["id"]): c["name"] for c in customer_rows}
        mapped = []
        for r in excel_rows or []:
            target = aliases.get(normalize_customer_name(r.get("customerName"))) if isinstance(r, dict) else None
            mapped.append({**r, "customerName": names[target]} if target in names else r)
        excel_rows = mapped
    profiles, diagnostics = resolve_customer_delay_profiles(customer_rows, excel_rows, default_delay_days)
    diagnostics["excelUploadedAt"] = meta.get("uploadedAt") if isinstance(meta, dict) else None
    diagnostics["excelFilename"] = meta.get("filename") if isinstance(meta, dict) else None
    return profiles, diagnostics
