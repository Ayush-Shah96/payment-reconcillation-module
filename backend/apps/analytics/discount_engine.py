"""Discounting v2 - "upload the bill files, get Sheet 8".

Pure functions (no database, no web framework). The person uploads the day's bill lists (C2FO exports, the LC register, ...);
every line carries what Sheet 8 needs: invoice number, amount, due date and - for C2FO - the day the early payment was sent.
Rates and delay days come from the rate master (seeded from the "Dec 26 Discounting" workbook, edited in the app); the loan
rate, ROI and profit threshold are settings. Nothing has to be ticked or saved first: the lines in, the sheet out.

Per bill (same formulas as the workbook, see apps/analytics/discounting.cost_bill):

    early days  = due date - pay-out date            (pay-out date = the C2FO "early_payment_sent" day, else the sheet's date)
    delay days  = days the buyer pays after the due date
    disc cost   = amount * rate / 100 * early days / 365
    OD benefit  = amount * loan rate / 100 * (early + delay days) / 365
    INV benefit = amount * ROI / 100 * (early + delay days) / 365
    profit      = benefit - disc cost;     worth it when profit on OD >= threshold
    effective   = disc cost / amount / (early + delay days) * 365

Per company: amounts and costs are summed, early days are averaged, effective rate is the highest of its bills.
"""
from __future__ import annotations

import json
import os
from datetime import date, timedelta

from apps.analytics import discounting as disc

DEFAULT_SETTINGS = {"loanRate": 10.8, "roiRate": 7.0, "profitThreshold": 1000.0, "lcRate": 7.55, "defaultDelay": 15}
KINDS = ("C2FO", "LC", "OTHER")
_SEED_PATH = os.path.join(os.path.dirname(__file__), "discount_seed_rates.json")


# ---------------------------------------------------------------------------------------------
# names
# ---------------------------------------------------------------------------------------------
def tokens(name) -> frozenset:
    return disc._name_tokens(name)


def name_key(name) -> str:
    return " ".join(sorted(tokens(name)))


def _same_company(a: frozenset, b: frozenset) -> bool:
    return bool(a) and bool(b) and a == b


def _contained(a: frozenset, b: frozenset) -> bool:
    """One name is the other plus extra words ('ASIAN PAINTS' in 'ASIAN PAINTS LIMITED KANDLA'): needs 2+ words so that
    'LUPIN' never matches 'LUPIN MANUFACTURING SOLUTIONS'."""
    small, big = (a, b) if len(a) <= len(b) else (b, a)
    return len(small) >= 2 and small <= big


# ---------------------------------------------------------------------------------------------
# rate master
# ---------------------------------------------------------------------------------------------
def load_seed() -> list[dict]:
    try:
        with open(_SEED_PATH, encoding="utf-8") as handle:
            return json.load(handle).get("rates", [])
    except (OSError, ValueError):
        return []


def merge_rate_master(saved: dict | None) -> list[dict]:
    """Seed entries, with the person's saved edits laid over them (and the ones they added).

    saved = {key: {name, programme, rate, delayDays, aliases}}  where key = name_key(name)."""
    merged: dict[str, dict] = {}
    for entry in load_seed():
        merged[f"{entry['programme']}|{name_key(entry['name'])}"] = {**entry, "source": "seed", "aliases": list(entry.get("aliases") or [])}
    for key, entry in (saved or {}).items():
        if not isinstance(entry, dict) or not entry.get("name"):
            continue
        programme = "LC" if entry.get("programme") == "LC" else "REG"
        k = f"{programme}|{name_key(entry['name'])}"
        base = merged.get(k, {})
        merged[k] = {"name": entry["name"], "programme": programme, "rate": entry.get("rate"), "delayDays": entry.get("delayDays"),
                     "aliases": list(entry.get("aliases") or base.get("aliases") or []), "source": "saved"}
    return sorted(merged.values(), key=lambda e: (e["programme"], e["name"].upper()))


def find_entry(names: list, programme: str, entries: list[dict]) -> dict | None:
    """The rate-master entry of a company, by any of the given names (file name, ERP name)."""
    pool = [e for e in entries if e["programme"] == programme]
    for name in names:
        t = tokens(name)
        if not t:
            continue
        exact = [e for e in pool if any(_same_company(t, tokens(k)) for k in [e["name"], *e.get("aliases", [])])]
        if exact:
            return exact[0]
        near = [e for e in pool if any(_contained(t, tokens(k)) for k in [e["name"], *e.get("aliases", [])])]
        if len(near) == 1:
            return near[0]
    return None


# ---------------------------------------------------------------------------------------------
# the run
# ---------------------------------------------------------------------------------------------
def clean_settings(raw: dict | None) -> dict:
    out = {**DEFAULT_SETTINGS}
    for key, value in (raw or {}).items():
        if key in out and value not in (None, ""):
            try:
                out[key] = float(value)
            except (TypeError, ValueError):
                pass
    out["defaultDelay"] = int(out["defaultDelay"])
    return out


def clean_lines(raw_lines) -> list[dict]:
    lines = []
    for item in raw_lines or []:
        if not isinstance(item, dict):
            continue
        try:
            amount = float(item.get("amount"))
        except (TypeError, ValueError):
            amount = None
        kind = item.get("kind") if item.get("kind") in KINDS else "OTHER"
        lines.append({
            "source": str(item.get("source") or "")[:120], "kind": kind,
            "customer": str(item.get("customer") or "").strip()[:200],
            "invoiceNumber": str(item.get("invoiceNumber") or "").strip()[:200],
            "amount": amount, "dueDate": disc.to_date(item.get("dueDate")), "payoutDate": disc.to_date(item.get("discDate") or item.get("payoutDate")),
        })
    return lines


def build_run(lines: list[dict], as_on: date, settings: dict, entries: list[dict],
              erp: dict | None = None, erp_delay: dict | None = None) -> dict:
    """lines: clean_lines() output. erp: {INVOICE NO: {customerId, customerName}} (optional enrichment, never required).
    erp_delay: {customerId: days} from the customer payment-days master (used when the rate master has no delay)."""
    erp, erp_delay = erp or {}, erp_delay or {}
    loan, roi, threshold = settings["loanRate"], settings["roiRate"], settings["profitThreshold"]
    groups: dict[str, dict] = {}
    skipped: list[dict] = []
    seen: set[tuple] = set()
    duplicates = 0

    for line in lines:
        number, kind = line["invoiceNumber"], line["kind"]
        # an invoice listed in two files is costed once; the same number may be listed for LC and for C2FO, so the kind is part of the key
        if number:
            sig = (number.upper(), kind)
            if sig in seen:
                duplicates += 1
                continue
            seen.add(sig)
        problem = None
        if not number:
            problem = "no invoice number"
        elif line["amount"] is None or line["amount"] <= 0:
            problem = "no amount"
        elif line["dueDate"] is None:
            problem = "no due date"
        if problem:
            skipped.append({"invoiceNumber": number or None, "customer": line["customer"] or None, "source": line["source"], "reason": problem})
            continue

        in_erp = erp.get(number.upper())
        programme = "LC" if kind == "LC" else "REG"
        names = [line["customer"], (in_erp or {}).get("customerName")]
        entry = find_entry([n for n in names if n], programme, entries)
        if entry:
            display = entry["name"]
        elif kind == "LC":
            display = ("LC " + line["customer"]).upper() if line["customer"] and not line["customer"].upper().startswith("LC ") else line["customer"].upper()
        else:
            display = ((in_erp or {}).get("customerName") or line["customer"] or "UNKNOWN").upper()

        # rate and delay
        rate, rate_source = (entry or {}).get("rate"), (entry or {}).get("source")
        if rate in (None, "") and kind == "LC":
            rate, rate_source = settings["lcRate"], "LC default"
        delay = (entry or {}).get("delayDays")
        if delay not in (None, ""):
            delay_source = "master"
        elif kind == "LC":
            delay, delay_source = 0, "LC"
        elif in_erp and in_erp.get("customerId") in erp_delay:
            delay, delay_source = erp_delay[in_erp["customerId"]], "payment days"
        else:
            delay, delay_source = settings["defaultDelay"], "default"

        key = f"{programme}|{name_key(display)}|{kind}"
        group = groups.setdefault(key, {"name": display, "kind": kind, "entry": entry, "rate": None if rate in (None, "") else float(rate),
                                        "rateSource": rate_source, "delay": int(round(float(delay))), "delaySource": delay_source, "bills": []})
        payout = line["payoutDate"] or as_on
        early = (line["dueDate"] - payout).days
        if early <= 0:
            skipped.append({"invoiceNumber": number, "customer": display, "source": line["source"],
                            "reason": f"already due on the pay-out date ({payout.isoformat()}), nothing to discount"})
            continue
        group["bills"].append({
            "invoiceNumber": number, "source": line["source"], "amount": line["amount"],
            "dueDate": line["dueDate"].isoformat(), "payoutDate": payout.isoformat(), "payoutFromFile": line["payoutDate"] is not None,
            "earlyDays": early, "payDate": (line["dueDate"] + timedelta(days=group["delay"])).isoformat(),
            "inErp": (number.upper() in erp) if erp else None,
        })

    rows = []
    for group_key, group in groups.items():
        bills, rate, delay = group["bills"], group["rate"], group["delay"]
        if not bills:
            continue
        for bill in bills:
            if rate is not None:
                bill.update(disc.cost_bill(bill["amount"], rate, bill["earlyDays"], delay, loan, roi, threshold))
                bill["calculated"] = True
            else:
                bill["daysGroup"] = disc.days_group(bill["earlyDays"])
                bill["calculated"] = False
            bill["counted"] = True
            bill["erpDueDate"], bill["dueDateSource"] = bill["dueDate"], "file"
        bills.sort(key=lambda b: (b["dueDate"], b["invoiceNumber"]))
        payouts = sorted({b["payoutDate"] for b in bills})
        row = {
            "customerName": group["name"], "customerId": group_key, "kind": group["kind"],
            "rate": rate, "rateSource": group["rateSource"], "needsRate": rate is None,
            "delayDays": delay, "delayDaysSource": group["delaySource"],
            "payoutDate": payouts[0] if len(payouts) == 1 else None, "payoutDates": payouts,
            "amount": sum(b["amount"] for b in bills), "billCount": len(bills), "bills": bills,
            "avgEarlyDays": sum(b["earlyDays"] for b in bills) / len(bills),
            "odCost": None, "discCost": None, "profitOd": None, "invBenefit": None, "profitInv": None,
            "effectiveRate": None, "worthItCount": None, "worthIt": None,
        }
        if rate is not None:
            row.update({
                "odCost": sum(b["odCost"] for b in bills), "discCost": sum(b["discCost"] for b in bills),
                "profitOd": sum(b["profitOd"] for b in bills), "invBenefit": sum(b["invBenefit"] for b in bills),
                "profitInv": sum(b["profitInv"] for b in bills), "effectiveRate": max(b["effectiveRate"] for b in bills),
                "worthItCount": sum(1 for b in bills if b["worthIt"]),
            })
            row["worthIt"] = row["profitOd"] >= threshold
        rows.append(row)

    rows.sort(key=lambda r: (r["needsRate"], r["kind"] == "LC", -r["amount"], r["customerName"]))
    rated = [r for r in rows if not r["needsRate"]]
    total = lambda key, pool: sum(r[key] or 0 for r in pool)
    totals = {
        "amount": total("amount", rated), "odCost": total("odCost", rated), "discCost": total("discCost", rated),
        "profitOd": total("profitOd", rated), "invBenefit": total("invBenefit", rated), "profitInv": total("profitInv", rated),
        "effectiveRate": max((r["effectiveRate"] for r in rated), default=None),
        "companies": len(rated), "bills": sum(r["billCount"] for r in rated),
        "unratedCompanies": len(rows) - len(rated), "unratedAmount": total("amount", [r for r in rows if r["needsRate"]]),
    }
    not_in_erp = [b["invoiceNumber"] for r in rows for b in r["bills"] if b.get("inErp") is False]
    return {"asOn": as_on.isoformat(), "settings": settings, "rows": rows, "totals": totals, "skipped": skipped,
            "duplicates": duplicates, "notInErp": not_in_erp, "lineCount": len(lines)}
