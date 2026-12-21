"""Bill-discounting ("Sheet 8") calculations.

Pure functions only: no database, no web framework. They reproduce, bill by bill, the
formulas of the `eligible` sheet in the "Dec 26 Discounting" workbook, and then roll the
bills up per customer the way the workbook's PivotTable does.

Per bill (rates are percentages, e.g. 9.1 for 9.1 %):

    early days    = due date - discount (pay-out) date
    delay days    = days the customer is expected to pay AFTER the due date
    disc cost     = amount * rate      / 100 * early days            / 365
    OD cost       = amount * loan rate / 100 * (early days + delay)  / 365   ("OD BENEFIT" column)
    INV benefit   = amount * ROI       / 100 * (early days + delay)  / 365
    profit on OD  = OD cost - disc cost
    profit on INV = INV benefit - disc cost
    effective     = (disc cost / amount) / (early + delay) * 365
    worth it      = profit on OD >= threshold

Which bills are costed is the user's choice (the workbook lists the invoices by hand): only
bills that are ticked ("picked") count. A bill's due date can be overridden ("due date as per
broker / portal" column of the workbook); otherwise the ERP due date is used.

Per customer (the PivotTable): AMT, OD cost, disc cost, profits and INV benefit are sums;
delay days and avg early days are simple per-bill averages; effective rate is the MAX of
the per-bill effective rates.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from math import isfinite

DAYS_IN_YEAR = 365

DEFAULT_SETTINGS = {
    "loanRate": 10.8,         # WCDL / OD rate (cell C3 of the workbook)
    "roiRate": 7.0,           # return on surplus cash (cell C2)
    "profitThreshold": 1000.0,  # "Profit Abv Rs. 1K"
}

GROUP_UNDER_30 = "Under 30 Days"
GROUP_31_60 = "31-60 Days"
GROUP_OVER_60 = "Over 60 Days"
GROUP_FILTERS = {
    "all": None,
    "under30": GROUP_UNDER_30,
    "31-60": GROUP_31_60,
    "over60": GROUP_OVER_60,
}


def to_date(value) -> date | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def days_group(early_days: int) -> str:
    """Same banding as the workbook's DAYS GROUP column."""
    if early_days < 30:
        return GROUP_UNDER_30
    if early_days <= 60:
        return GROUP_31_60
    return GROUP_OVER_60


def cost_bill(amount: float, rate: float, early_days: int, delay_days: int,
              loan_rate: float, roi_rate: float, threshold: float, benefit_days: int | None = None) -> dict:
    """Cost one bill. `early_days` must be > 0 (the caller screens that).

    Like the workbook: Disc cost runs for `early_days` (due date - discount date); OD cost and INV benefit run
    for `benefit_days` (payment date - benefit-from date). Both default to the same anchor: early + delay days."""
    hold_days = early_days + delay_days          # days the cash is brought forward (effective-rate base)
    if benefit_days is None:
        benefit_days = hold_days
    disc_cost = amount * (rate / 100.0) * early_days / DAYS_IN_YEAR
    od_cost = amount * (loan_rate / 100.0) * benefit_days / DAYS_IN_YEAR
    inv_benefit = amount * (roi_rate / 100.0) * benefit_days / DAYS_IN_YEAR
    profit_od = od_cost - disc_cost
    profit_inv = inv_benefit - disc_cost
    effective = (disc_cost / amount) / hold_days * DAYS_IN_YEAR if amount and hold_days else 0.0
    return {
        "discCost": disc_cost,
        "odCost": od_cost,
        "invBenefit": inv_benefit,
        "profitOd": profit_od,
        "profitInv": profit_inv,
        "effectiveRate": effective,                 # fraction, 0.091 = 9.1 %
        "worthIt": profit_od >= threshold,
        "daysGroup": days_group(early_days),
    }


OVERRIDE_FIELDS = ("amount", "avgEarlyDays")          # the only figures that can be typed over


def apply_overrides(row: dict, overrides: dict, loan: float, roi: float) -> None:
    """Typed-in AMT / Avg. early days replace the ones the ticked bills give; every other figure of the row is then
    calculated from AMT, rate, delay days, avg early days, loan rate and ROI with the workbook's formulas:
    Disc = AMT*rate*early/365, OD = AMT*loan*(early+delay)/365, INV = AMT*ROI*(early+delay)/365,
    profits = OD - Disc and INV - Disc, effective rate = rate*early/(early+delay)."""
    typed = {k: float(v) for k, v in overrides.items() if k in OVERRIDE_FIELDS and v is not None}
    row["overrides"] = sorted(typed)
    row["auto"] = {k: row[k] for k in OVERRIDE_FIELDS}          # what the bills alone give
    if not typed:
        return
    amount = typed.get("amount", row["amount"])
    early = typed.get("avgEarlyDays", row["avgEarlyDays"])
    row["amount"], row["avgEarlyDays"] = amount, early
    rate, delay = row["rate"], row["delayDays"]
    if amount is None or early is None or rate is None:
        return
    hold = early + delay
    row["discCost"] = amount * rate / 100.0 * early / DAYS_IN_YEAR
    row["odCost"] = amount * loan / 100.0 * hold / DAYS_IN_YEAR
    row["invBenefit"] = amount * roi / 100.0 * hold / DAYS_IN_YEAR
    row["profitOd"] = row["odCost"] - row["discCost"]
    row["profitInv"] = row["invBenefit"] - row["discCost"]
    row["effectiveRate"] = (rate / 100.0) * early / hold if hold else 0.0


def build_sheet(customers: list[dict], invoices: list[dict], config: dict, as_on: date,
                profit_filter: str = "all", group_filter: str = "all") -> dict:
    """Build the Sheet 8 payload.

    customers: [{id, name, delayDays, delaySource}] (delay already resolved from the master)
    invoices:  [{id, customerId, invoiceNumber, dueDate, amount}] unpaid bills (ERP due date)
    config:    {settings, customers: {id: {rate, delayDays, payoutDate}}, picked: [ids],
                billDueDates: {id: iso date}, billDiscDates: {id: iso date}}
    """
    settings = {**DEFAULT_SETTINGS, **(config.get("settings") or {})}
    loan, roi, threshold = (float(settings["loanRate"]), float(settings["roiRate"]),
                            float(settings["profitThreshold"]))
    per_customer_cfg = config.get("customers") or {}
    picked = set(str(x) for x in (config.get("picked") or []))
    bill_due_dates = config.get("billDueDates") or {}
    bill_disc_dates = config.get("billDiscDates") or {}     # per-bill pay-out date (a C2FO bill keeps the day it was sent)
    wanted_group = GROUP_FILTERS.get(group_filter)

    by_customer: dict[str, list[dict]] = {}
    for inv in invoices:
        by_customer.setdefault(str(inv["customerId"]), []).append(inv)

    rows = []
    for cust in customers:
        cid = str(cust["id"])
        cfg = per_customer_cfg.get(cid) or {}
        rate = cfg.get("rate")
        rate = float(rate) if rate not in (None, "") else None

        if cfg.get("delayDays") is not None:
            delay, delay_source = int(cfg["delayDays"]), "custom"
        else:
            delay, delay_source = int(cust["delayDays"]), cust["delaySource"]

        # Costing dates, as in the workbook: Disc cost / early days run from the discount date (K4 in the workbook),
        # OD cost / INV benefit from the benefit-from date (M4). Both default to the sheet date at the top.
        disc_custom, ben_custom = to_date(cfg.get("discDate")), to_date(cfg.get("benefitFrom"))
        payout = disc_custom or as_on
        benefit_from = ben_custom or payout
        payout_source = "custom" if disc_custom else "as_on"

        bills, not_due_amount, not_due_count = [], 0.0, 0
        for inv in by_customer.get(cid, []):
            erp_due = to_date(inv["dueDate"])
            custom_due = to_date(bill_due_dates.get(str(inv["id"])))
            due = custom_due or erp_due
            amount = float(inv["amount"] or 0)
            if due is None or amount <= 0:
                continue
            bill_payout = to_date(bill_disc_dates.get(str(inv["id"]))) or payout
            bill_benefit_from = ben_custom or bill_payout
            early = (due - bill_payout).days
            if early <= 0:                       # nothing to discount once it is due
                continue
            not_due_amount += amount
            not_due_count += 1
            bill = {
                "id": str(inv["id"]), "invoiceNumber": inv.get("invoiceNumber"),
                "erpDueDate": erp_due.isoformat() if erp_due else None,
                "dueDate": due.isoformat(), "dueDateSource": "custom" if custom_due else "erp",
                "amount": amount, "earlyDays": early,
                "payoutDate": bill_payout.isoformat(), "payoutDateSource": "bill" if str(inv["id"]) in bill_disc_dates and to_date(bill_disc_dates.get(str(inv["id"]))) else payout_source,
                "payDate": (due + timedelta(days=delay)).isoformat(),
                "included": str(inv["id"]) in picked, "calculated": False,
            }
            if rate is not None:
                benefit_days = max((due - bill_benefit_from).days + delay, 0)
                bill["benefitDays"] = benefit_days
                bill.update(cost_bill(amount, rate, early, delay, loan, roi, threshold, benefit_days))
                bill["calculated"] = True
            else:
                bill["daysGroup"] = days_group(early)
            bills.append(bill)

        bills.sort(key=lambda b: (b["earlyDays"], b["invoiceNumber"] or ""))   # lowest early days first

        counted = []
        for bill in bills:
            ok = bill["included"] and bill["calculated"]
            if ok and profit_filter == "yes" and not bill["worthIt"]:
                ok = False
            if ok and wanted_group and bill["daysGroup"] != wanted_group:
                ok = False
            bill["counted"] = ok
            if ok:
                counted.append(bill)

        row = {
            "customerId": cid, "customerName": cust["name"],
            "rate": rate, "delayDays": delay, "delayDaysSource": delay_source,
            "payoutDate": payout.isoformat(), "payoutDateSource": payout_source,
            "discDate": payout.isoformat(), "discDateCustom": bool(disc_custom),
            "benefitFrom": benefit_from.isoformat(), "benefitFromCustom": bool(ben_custom),
            "notDueAmount": round(not_due_amount, 2), "notDueCount": not_due_count,
            "pickedCount": sum(1 for b in bills if b["included"]),
            "billCount": len(counted), "bills": bills,
            "amount": None, "avgEarlyDays": None, "odCost": None, "discCost": None,
            "profitOd": None, "invBenefit": None, "profitInv": None,
            "effectiveRate": None, "worthItCount": None,
        }
        if counted:
            row.update({
                "amount": sum(b["amount"] for b in counted),
                "avgEarlyDays": sum(b["earlyDays"] for b in counted) / len(counted),
                "odCost": sum(b["odCost"] for b in counted),
                "discCost": sum(b["discCost"] for b in counted),
                "profitOd": sum(b["profitOd"] for b in counted),
                "invBenefit": sum(b["invBenefit"] for b in counted),
                "profitInv": sum(b["profitInv"] for b in counted),
                "effectiveRate": max(b["effectiveRate"] for b in counted),
                "worthItCount": sum(1 for b in counted if b["worthIt"]),
            })
        apply_overrides(row, cfg.get("overrides") or {}, loan, roi)
        rows.append(row)

    rows.sort(key=lambda r: (-(r["amount"] or 0), -r["notDueAmount"], r["customerName"].lower()))
    return {"settings": settings, "rows": rows}


# ---------------------------------------------------------------------------------------------
# Matching an uploaded list (workbook `eligible` sheet, C2FO export, LC register ...) to bills
# ---------------------------------------------------------------------------------------------
_NAME_NOISE = {"LTD", "LIMITED", "PVT", "PRIVATE", "P", "THE", "LC", "AND", "CO", "COMPANY"}


def _name_tokens(name) -> frozenset:
    text = str(name or "").upper().replace("&", " AND ")
    cleaned = "".join(ch if ch.isalnum() else " " for ch in text)
    return frozenset(tok for tok in cleaned.split() if tok not in _NAME_NOISE)


def names_match(a, b) -> bool:
    """Company-name comparison ignoring LC prefix, punctuation and legal suffixes: 'LC WESTIN RESINS AND POLYMERS PRIVATE LIMITED' ~ 'WESTIN RESINS & POLYMERS PVT LTD'."""
    ta, tb = _name_tokens(a), _name_tokens(b)
    return bool(ta) and ta == tb


def match_rows(file_rows: list[dict], universe: list[dict], amount_tolerance: float = 2.0) -> list[dict]:
    """Match each uploaded row to ONE unpaid bill.

    file_rows: [{customer, invoiceNumber, amount, dueDate}]; universe: [{id, customerId, customerName,
    invoiceNumber, dueDate, amount}]. A row is matched by invoice number first (several numbers may be
    given, separated by '|'), then by amount (+/- tolerance) narrowed by customer name and due date.
    Rows that fit more than one bill are reported as 'ambiguous' and are never guessed.
    """
    by_number: dict[str, list[dict]] = {}
    for inv in universe:
        number = str(inv.get("invoiceNumber") or "").strip().upper()
        if number:
            by_number.setdefault(number, []).append(inv)

    results = []
    for index, row in enumerate(file_rows):
        customer, amount = row.get("customer"), row.get("amount")
        file_due = to_date(row.get("dueDate"))
        result = {"index": index, "status": "not_found", "matchedBy": None, "invoiceId": None, "reason": None}

        def narrow(cands):
            if customer and len(cands) > 1:
                named = [c for c in cands if names_match(customer, c["customerName"])]
                cands = named or cands
            if amount is not None and len(cands) > 1:
                near = [c for c in cands if abs(float(c["amount"]) - float(amount)) <= max(amount_tolerance, 0.0)]
                cands = near or cands
            return cands

        candidates, matched_by = [], None
        numbers = [n.strip().upper() for n in str(row.get("invoiceNumber") or "").split("|") if len(n.strip()) >= 4]
        for number in reversed(numbers):             # portal ids end with the supplier's own invoice number
            if number in by_number:
                candidates, matched_by = narrow(by_number[number]), "invoice"
                break
        if not candidates and amount is not None:
            near = [c for c in universe if abs(float(c["amount"]) - float(amount)) <= amount_tolerance]
            if customer:
                near = [c for c in near if names_match(customer, c["customerName"])]
            if len(near) > 1 and file_due:
                near = [c for c in near if to_date(c["dueDate"]) == file_due] or near
            candidates, matched_by = near, "amount"

        if len(candidates) == 1:
            bill = candidates[0]
            result.update(status="matched", matchedBy=matched_by, invoiceId=str(bill["id"]),
                          customerId=str(bill["customerId"]), customerName=bill["customerName"],
                          invoiceNumber=bill.get("invoiceNumber"), amount=float(bill["amount"]),
                          erpDueDate=to_date(bill["dueDate"]).isoformat() if to_date(bill["dueDate"]) else None)
        elif len(candidates) > 1:
            result.update(status="ambiguous", reason=f"{len(candidates)} bills fit this line")
        else:
            result["reason"] = "no unpaid bill with this invoice number or amount"
        results.append(result)
    return results


def validate_rate(value, *, allow_zero=False, label="Rate") -> float | None:
    """Parse a percentage coming from the browser. None / '' clears the value."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    try:
        number = float(str(value).replace("%", "").replace(",", "").strip())
    except (TypeError, ValueError):
        raise ValueError(f"{label} must be a number")
    if not isfinite(number) or number > 100 or number < 0 or (number == 0 and not allow_zero):
        raise ValueError(f"{label} must be greater than 0 and at most 100" if not allow_zero
                         else f"{label} must be between 0 and 100")
    return round(number, 4)


def validate_iso_date(value, label="Date") -> str | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    parsed = to_date(value)
    if parsed is None or not (2000 <= parsed.year <= 2100):
        raise ValueError(f"{label} must be YYYY-MM-DD")
    return parsed.isoformat()


def validate_override(field, value) -> float | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if field not in OVERRIDE_FIELDS:
        raise ValueError(f"{field} cannot be typed in")
    try:
        number = float(str(value).replace("%", "").replace(",", "").replace("₹", "").strip())
    except (TypeError, ValueError):
        raise ValueError(f"{field} must be a number")
    limit = {"avgEarlyDays": 3650}.get(field, 1e13)
    if not isfinite(number) or number > limit or number < 0:
        raise ValueError(f"{field} is out of range")
    return round(number, 4)


def validate_delay(value) -> int | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    try:
        number = float(str(value).replace(",", "").strip())
    except (TypeError, ValueError):
        raise ValueError("Delay days must be a number")
    if not isfinite(number) or number < 0 or number > 365:
        raise ValueError("Delay days must be between 0 and 365")
    return int(round(number))
