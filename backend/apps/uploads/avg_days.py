"""Customer Average Payment Days: reading the Excel, and keeping hand edits.

A row looks like
  {customerName, averageDaysToPay (days LATE after the due date), averageEarlyDays (days EARLY before the due date),
   salesman, reviewer, totalReceipts, creditPeriod, daysFromInvoice, coveragePct, earlyPct, source, duplicate}
Only customerName and averageDaysToPay are used by the forecast; the rest are for people to read and edit.
"""
from __future__ import annotations

import math
import re
from collections import defaultdict
from io import BytesIO
from typing import Any

_ALNUM = re.compile(r"[^a-z0-9]")
NOT_LATE = ("early", "previous", "credit", "exclude", "coverage", "used", "key", "share")


def _h(value: Any) -> str:
    return _ALNUM.sub("", str(value or "").lower())


def _num(value: Any):
    if value in (None, ""):
        return None
    try:
        v = float(str(value).replace(",", "").strip().rstrip("%")) if not isinstance(value, (int, float)) else float(value)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) and abs(v) < 1e12 else None


def header_map(header: list[Any]) -> dict[str, int]:
    """Position of each wanted column, or missing from the result.

    Long headers carry explanations in brackets, so most checks use only the text before the first bracket.
    """
    hs = [_h(str(x or "").split("(")[0]) for x in header]
    full = [_h(x) for x in header]
    out: dict[str, int] = {}

    def first(pred, src=None):
        src = hs if src is None else src
        return next((i for i, v in enumerate(src) if v and pred(v)), None)

    c = first(lambda v: v in ("customer", "customername", "name", "party", "partyname")) \
        or first(lambda v: "customer" in v and "key" not in v)
    if c is not None:
        out["customer"] = c
    late = first(lambda v: "delay" in v and not any(t in v for t in NOT_LATE)) \
        or first(lambda v: any(t in v for t in ("avg", "average")) and any(t in v for t in ("day", "date", "time", "pay"))
                 and not any(t in v for t in NOT_LATE))
    if late is not None:
        out["late"] = late
    pairs = {
        "early": lambda v: "early" in v and any(t in v for t in ("day", "avg", "average")) and "amount" not in v,
        "salesman": lambda v: "salesman" in v and "register" not in v,
        "reviewer": lambda v: "reviewer" in v,
        "receipts": lambda v: "totalreceipts" in v,
        "credit": lambda v: "creditperiod" in v and not any(t in v for t in ("exclude", "below")),
        "invoice_days": lambda v: "daystopay" in v and "invoice" in v and "exclude" not in v,
        "coverage": lambda v: "coverage" in v,
        "early_pct": lambda v: "early" in v and ("share" in v or "%" in v or "percent" in v),
    }
    for key, pred in pairs.items():
        i = first(pred, full if key == "invoice_days" else None)
        if i is not None and i not in out.values():
            out[key] = i
    return out


def parse_rows(raw: list[list[Any]], key_fn, early_lookup: dict | None = None):
    """raw: rows with the header first. Returns (records, duplicate_count, skipped_count, columns_found)."""
    if len(raw) < 2:
        return [], 0, 0, []
    cols = header_map(raw[0])
    if "customer" not in cols or ("late" not in cols and "early" not in cols):
        return None, 0, 0, list(cols)
    records, seen, dups, skipped = [], set(), 0, 0
    for values in raw[1:]:
        def at(k):
            i = cols.get(k)
            return values[i] if i is not None and i < len(values) else None
        name = str(at("customer") or "").strip()
        if not name or name.lower() in ("total", "total / overall", "overall"):
            skipped += 1
            continue
        late, early = _num(at("late")), _num(at("early"))
        found = (early_lookup or {}).get(name)
        if early is None and found and found.get("early") is not None:
            early = found["early"]
        if late is not None and (late < 0 or late > 999999):
            late = None
        if early is not None:
            early = abs(early)
            if early > 999999:
                early = None
        if late is None and early is None:
            skipped += 1
            continue
        key = key_fn(name)
        dup = key in seen
        dups += dup
        seen.add(key)
        cov = _num(at("coverage"))
        if early is not None:
            early = round(early, 2)
        rec = {"customerName": name, "averageDaysToPay": late, "averageEarlyDays": early, "duplicate": dup, "source": "upload"}
        if found and "earlyPct" not in cols:
            rec["earlyPct"] = round(found.get("pct") or 0, 2)
        for field, col in (("salesman", "salesman"), ("reviewer", "reviewer")):
            v = str(at(col) or "").strip()
            if v:
                rec[field] = v
        for field, col in (("totalReceipts", "receipts"), ("creditPeriod", "credit"), ("daysFromInvoice", "invoice_days"), ("earlyPct", "early_pct")):
            v = _num(at(col))
            if v is not None:
                rec[field] = round(v, 4)
        if cov is not None:
            rec["coveragePct"] = round(cov * 100 if cov <= 1 else cov, 2)
        records.append(rec)
    return records, dups, skipped, list(cols)


def read_workbook(content: bytes, filename: str, raw_reader):
    """Rows of the sheet to use, plus early-payment figures worked out from a 'Combined…' receipts sheet if there is one.

    For a workbook with several sheets the 'Baseline' sheet is used; otherwise the active sheet.
    """
    import zipfile
    if not (zipfile.is_zipfile(BytesIO(content)) and filename.lower().endswith((".xlsx", ".xlsm"))):
        return raw_reader(filename, content), {}, None
    from openpyxl import load_workbook
    wb = load_workbook(BytesIO(content), read_only=True, data_only=True)
    try:
        names = wb.sheetnames
        main = next((n for n in names if n.strip().lower() == "baseline"), None) or wb.active.title
        ws = wb[main]
        if callable(getattr(ws, "reset_dimensions", None)):
            ws.reset_dimensions()
        raw = [list(r) for r in ws.iter_rows(values_only=True)]
        early, source = {}, None
        combined = next((n for n in names if n.strip().lower().startswith("combined")), None)
        if combined and combined != main:
            early = early_from_receipts(wb[combined])
            source = combined if early else None
        return raw, early, source
    finally:
        wb.close()


def early_from_receipts(ws) -> dict[str, dict]:
    """Per customer: amount-weighted days paid before the due date, and the share of receipts paid early."""
    rows = ws.iter_rows(values_only=True)
    header = None
    for row in rows:
        hs = [_h(x) for x in row]
        if any(v == "customer" for v in hs) and any("delay" in v for v in hs):
            header = hs
            break
    if not header:
        return {}
    ci = header.index("customer")
    ai = next((i for i, v in enumerate(header) if v.startswith("receiptamount")), None)
    di = next((i for i, v in enumerate(header) if "delaydays" in v), None)
    if ai is None or di is None:
        return {}
    agg = defaultdict(lambda: [0.0, 0.0, 0.0, ""])  # early amount x days, early amount, all amount, name
    for row in rows:
        if len(row) <= max(ci, ai, di):
            continue
        amt, delay = row[ai], row[di]
        if not isinstance(amt, (int, float)) or not isinstance(delay, (int, float)) or row[ci] in (None, ""):
            continue
        key = str(row[ci]).strip()
        a = agg[key]
        a[3] = key
        a[2] += amt
        if delay < 0:
            a[0] += amt * -delay
            a[1] += amt
    return {k: {"early": (v[0] / v[1]) if v[1] else None, "pct": (100 * v[1] / v[2]) if v[2] else 0.0} for k, v in agg.items()}


def clean_manual(body: dict) -> dict:
    """Validate one hand-typed row."""
    name = re.sub(r"\s+", " ", str(body.get("customerName") or "")).strip()
    if not name:
        raise ValueError("Customer name is required")
    out = {"customerName": name}
    for field, label in (("averageDaysToPay", "Average delay days"), ("averageEarlyDays", "Average early days"),
                         ("creditPeriod", "Credit period"), ("daysFromInvoice", "Days from invoice"),
                         ("totalReceipts", "Total receipts"), ("coveragePct", "Coverage %"), ("earlyPct", "Early share %")):
        raw = body.get(field)
        if raw in (None, ""):
            out[field] = None
            continue
        v = _num(raw)
        if v is None or v < 0 or v > 999999:
            raise ValueError(f"{label} must be a number between 0 and 999999")
        out[field] = round(v, 6)
    for field in ("salesman", "reviewer", "note"):
        v = str(body.get(field) or "").strip()
        if v:
            out[field] = v[:120]
    if out.get("averageDaysToPay") is None and out.get("averageEarlyDays") is None:
        raise ValueError("Give the average delay days, the average early days, or both")
    return out
