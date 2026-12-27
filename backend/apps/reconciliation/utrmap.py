"""UTR -> customer -> invoice: the rules that say which invoices one bank credit pays (pure functions, no database).

Learned from the accounts team's own books (Tally bank book, voucher sheet, daily outstanding files). What those show:

* A credit usually pays one invoice in full, several invoices, or one invoice in parts (several credits). Customers also pay money
  ON ACCOUNT with no bill named; accounts posts that against the customer and knocks it off to bills later.
* TDS (Section 393(1) of the Income-tax Act, 2025; formerly section 194Q) is 0.1% of the invoice's TAXABLE value, i.e. bill / 1.18 x 0.1%, deducted from the payment. It is not deducted
  every time and not by every customer: the shortfall is anything from nothing up to 0.1% of the bill, and a customer who has
  deducted before is likely to do it again.
* Some customers pay early and take a discount: a flat percentage (for example 1.48%) or a yearly rate for the days paid early
  (net = invoice x (1 - rate x days / 365)). Both repeat from one payment to the next, so they can be learned per customer.
* Never treat a large shortfall as TDS: a part payment is a part payment.

``profile`` (per customer, learned from earlier receipts): {"tds": bool, "flatPct": [..], "yearlyRate": float|None}.
Every suggestion carries the rule that produced it and a confidence (HIGH / MEDIUM / LOW); the salesman approves or changes it.
"""
from __future__ import annotations

from apps.reconciliation.matching import real_refs
import datetime as dt

from apps.reconciliation.matching import _unique_combinations, oldest_first

GST_RATE = 0.18            # taxable value = bill / 1.18 (an exact taxable-value column in the outstanding file would replace this)
TDS_PCT = 0.001            # 0.1%
TOLERANCE = 200            # paise: totals within two rupees count as exact (Tally rounding lines are 0.52, 0.04 ...)
SMALL_BALANCE = 1000.0     # outstanding below this is left out of matching and reminders (a setting)
MAX_COMBO = 8


def paise(value) -> int:
    return int(round(float(value or 0) * 100))


def tds_on(bill, gst: float = GST_RATE, taxable_value=None) -> float:
    """TDS on taxable value excluding GST; prefer the explicit OS taxable-value field when supplied."""
    base = float(taxable_value) if taxable_value not in (None, "") else float(bill or 0) / (1 + gst)
    return round(base * TDS_PCT, 2)


def _day(value):
    if isinstance(value, dt.datetime):
        return value.date()
    if isinstance(value, dt.date):
        return value
    try:
        return dt.date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def scenarios(profile: dict | None) -> list[tuple[str, str]]:
    """(name, label) in the order they are tried. Learned behaviour of this customer comes before the general rules."""
    profile = profile or {}
    out = [("exact", "Exact amount")]
    out.append(("tds", "Amount less TDS"))
    for pct in profile.get("flatPct") or []:
        out.append((f"flat:{pct}", f"Amount less the customer's usual {pct}% discount"))
        out.append((f"flat_tds:{pct}", f"Amount less {pct}% customer discount and TDS"))
    if profile.get("yearlyRate"):
        out.append(("early", f"Amount less early-payment discount ({profile['yearlyRate']}% a year)"))
        out.append(("early_tds", f"Amount less early-payment discount and TDS ({profile['yearlyRate']}% a year)"))
    return out


def net_of(invoice: dict, scenario: str, pay_date, profile: dict | None) -> int:
    """What the customer is expected to pay (paise) for this invoice under one scenario."""
    out = paise(invoice["outstanding"])
    if scenario == "exact":
        return out
    if scenario == "tds":
        return out - paise(tds_on(invoice.get("invoiceAmount") or invoice["outstanding"], taxable_value=invoice.get("taxableValue")))
    if scenario.startswith("flat:") or scenario.startswith("flat_tds:"):
        pct = float(scenario.split(":", 1)[1])
        net = int(round(out * (1 - pct / 100)))
        return net - (paise(tds_on(invoice.get("invoiceAmount") or invoice["outstanding"], taxable_value=invoice.get("taxableValue"))) if scenario.startswith("flat_tds:") else 0)
    if scenario in ("early", "early_tds"):
        due, paid = _day(invoice.get("dueDate")), _day(pay_date)
        days = max((due - paid).days, 0) if due and paid else 0
        net = int(round(out * (1 - float((profile or {}).get("yearlyRate") or 0) / 100 * days / 365)))
        return net - (paise(tds_on(invoice.get("invoiceAmount") or invoice["outstanding"], taxable_value=invoice.get("taxableValue"))) if scenario == "early_tds" else 0)
    return out


def _runs(items: list[tuple[dict, int]], target: int) -> list[list[tuple[dict, int]]]:
    """Runs of consecutive invoices (oldest due date first) that add up to the target, within the tolerance."""
    found = []
    for start in range(len(items)):
        total = 0
        for end in range(start, len(items)):
            total += items[end][1]
            if total > target + TOLERANCE:
                break
            if total >= target - TOLERANCE:
                found.append(items[start:end + 1])
                break
    return found


def _candidate_sets(items: list[tuple[dict, int]], target: int, any_combination: bool = True) -> list[list[tuple[dict, int]]]:
    """Distinct invoice sets worth showing for this target (singles, consecutive runs, then any combination), at most a few.

    TDS and discount amounts are not exact, so for them only singles and runs are allowed: with a few rupees of tolerance, free
    combinations of many invoices fit by coincidence (measured: 0 of 9 such matches were right)."""
    seen, out = set(), []

    def add(combo):
        key = frozenset(i["invoiceNumber"] for i, _v in combo)
        if key not in seen:
            seen.add(key)
            out.append(combo)

    for item in items:
        if abs(item[1] - target) <= TOLERANCE:
            add([item])
    for run in _runs(items, target):
        add(run)
    if any_combination and len(out) < 2:
        for combo in _unique_combinations(items, target - TOLERANCE, target + TOLERANCE, MAX_COMBO):
            add(combo)
    return out[:6]


def _tds_candidate_sets(items: list[tuple[dict, int]], target: int) -> list[list[tuple[dict, int]]]:
    """A TDS match accepts any deduction from zero through 0.1% of taxable value, not only the exact maximum."""
    found = []
    for invoice, gross in items:
        gross_invoice = float(invoice.get("invoiceAmount") or invoice.get("outstanding") or 0)
        maximum = max(paise(tds_on(gross_invoice, taxable_value=invoice.get("taxableValue"))), paise(gross_invoice * TDS_PCT))
        if gross - maximum - TOLERANCE <= target <= gross + TOLERANCE:
            found.append([(invoice, gross)])
    # Consecutive oldest-first invoices may be settled together; aggregate the maximum permitted TDS.
    ordered = items
    for start in range(len(ordered)):
        gross_total = 0
        max_tds = 0
        for end in range(start, len(ordered)):
            inv, gross = ordered[end]
            gross_total += gross
            gross_invoice = float(inv.get("invoiceAmount") or inv.get("outstanding") or 0)
            max_tds += max(paise(tds_on(gross_invoice, taxable_value=inv.get("taxableValue"))), paise(gross_invoice * TDS_PCT))
            if end > start and gross_total - max_tds - TOLERANCE <= target <= gross_total + TOLERANCE:
                found.append(ordered[start:end + 1])
                break
            if gross_total - max_tds > target + TOLERANCE:
                break
    unique, out = set(), []
    for combo in found:
        key = tuple(i["invoiceNumber"] for i, _ in combo)
        if key not in unique:
            unique.add(key); out.append(combo)
    return out[:6]


def _near_sets(pool: list[dict], target: int) -> dict | None:
    """One invoice (or one run) that the credit is within 0.5% short of, or a little over (a rounded-up payment)."""
    items = [(i, paise(i["outstanding"])) for i in pool]
    singles = [i for i, v in items if target <= v <= target / 0.995 + TOLERANCE]
    runs = [r for r in _runs_band(items, target)]
    if len(singles) == 1 and not runs:
        i = singles[0]
        return {"picks": {i["invoiceNumber"]: target / 100}, "rule": "Slightly short of one invoice (a deduction not recognised as TDS)", "confidence": "MEDIUM",
                "alternatives": [], "note": "Short by %.2f%%: ask what was deducted." % ((paise(i["outstanding"]) - target) / paise(i["outstanding"]) * 100), "scenario": "short"}
    over = [i for i, v in items if v < target <= v * 1.005 + 500_00]
    if len(over) == 1 and len(singles) == 0:
        i = over[0]
        return {"picks": {i["invoiceNumber"]: paise(i["outstanding"]) / 100}, "rule": "Pays one invoice with a little over (excess is on account)", "confidence": "MEDIUM",
                "alternatives": [], "note": "Excess Rs %.2f is money on account." % ((target - paise(i["outstanding"])) / 100), "scenario": "over"}
    return None


def _runs_band(items, target):
    found = []
    for start in range(len(items)):
        total = 0
        for end in range(start, len(items)):
            total += items[end][1]
            if total >= target and total <= target / 0.995 + TOLERANCE and end > start:
                found.append(items[start:end + 1])
                break
            if total > target / 0.995 + TOLERANCE:
                break
    return found


def suggest_allocation(invoices: list[dict], amount, refs=(), profile: dict | None = None, pay_date=None, cheque: bool = False) -> dict:
    """The invoices one credit most likely pays.

    Returns {"picks": {invoiceNumber: amount}, "rule": str, "confidence": HIGH|MEDIUM|LOW|NONE, "alternatives": [...], "note": str}.
    Order (stops at the first rule that gives ONE answer):
      1 invoice numbers named in the narration / payment advice            HIGH
      2 one invoice, or one set of invoices, that adds up exactly           HIGH (one invoice) / MEDIUM (a set)
      3 the same, less TDS (exact 0.1% of taxable value)                    HIGH (one invoice) / MEDIUM (a set)
      4 the same, less this customer's learned discount                     MEDIUM
      5 more than one way to make the amount                                LOW - the choices are returned
      6 nothing fits: pay the oldest invoices first, the last one part paid LOW
    """
    target = paise(amount)
    pool = [i for i in oldest_first(invoices) if paise(i["outstanding"]) > paise(SMALL_BALANCE)]
    if target <= 0 or not pool:
        return {"picks": {}, "rule": "", "confidence": "NONE", "alternatives": [], "note": "No open invoice to pay."}

    # 1. Invoice numbers the payer wrote down
    wanted = real_refs(refs, invoices)
    if wanted:
        named = [i for i in pool if str(i["invoiceNumber"]).upper() in wanted]
        if len(named) == len(wanted):
            picks, left = {}, target
            for i in named:                                   # oldest first; the last may be part paid
                part = min(paise(i["outstanding"]), left)
                if part <= 0:
                    break
                picks[i["invoiceNumber"]] = part / 100
                left -= part
            return {"picks": picks, "rule": "Invoice number in narration", "confidence": "HIGH", "alternatives": [], "note": ""}
        # The payer named a bill that is not open: do not put the money on other bills just because an amount fits.
        missing = ", ".join(sorted(wanted - {str(i["invoiceNumber"]).upper() for i in named}))
        return {"picks": {}, "rule": f"Narration names {missing}, which is not open", "confidence": "LOW", "alternatives": [],
                "note": "Check whether that invoice is already settled."}

    # 2-4. Exact, less TDS, less the customer's usual discount. Each scenario looks for single invoices, then runs of consecutive
    # invoices (customers pay in order), then any combination; the simplest explanation wins when it is the only one of its size.
    alternatives = []
    for name, label in scenarios(profile):
        items = [(i, paise(i["outstanding"])) for i in pool] if name == "tds" else [(i, net_of(i, name, pay_date, profile)) for i in pool]
        items = [(i, v) for i, v in items if v > 0]
        sets = _tds_candidate_sets(items, target) if name == "tds" else _candidate_sets(items, target, any_combination=(name == "exact"))
        if not sets:
            continue
        smallest = min(len(c) for c in sets)
        best = [c for c in sets if len(c) == smallest]
        if len(best) > 1:                              # customers pay in order: one run of consecutive invoices beats free combinations
            runs = [c for c in best if c in _runs(items, target)]
            if len(runs) == 1:
                best = runs
        if len(sets) == 1 or len(best) == 1:
            chosen = best[0]
            single = len(chosen) == 1
            picks = {i["invoiceNumber"]: paise(i["outstanding"]) / 100 for i, _v in chosen}
            clear = len(sets) == 1
            if name == "exact":
                conf = "HIGH" if single else ("MEDIUM" if clear else "LOW")
            else:
                conf = ("MEDIUM" if (clear or (single and name == "tds")) else "LOW")
                if single and name == "tds" and clear:
                    conf = "HIGH"
            word = {"exact": "", "tds": " less up to 0.1% TDS on taxable value"}.get(name, " less the customer's usual discount")
            rule = (("Same amount" if single else "Invoices add up") if name == "exact" else ("Amount within TDS deduction range" if single else "Invoices add up within TDS deduction range")) if name in ("exact", "tds") else label
            if not clear:
                rule += " (simplest of several ways)"
            return {"picks": picks, "rule": rule, "confidence": conf, "alternatives": [], "note": "", "scenario": name}
        alternatives.append({"scenario": name, "label": label, "options": [[i["invoiceNumber"] for i, _v in combo] for combo in sets[:4]]})
    if alternatives:
        return {"picks": {}, "rule": "More than one way to make this amount", "confidence": "LOW", "alternatives": alternatives,
                "note": "Choose the invoices; the system learns from it."}

    # 5. Slightly short or slightly over, one answer only: a deduction we cannot name, or a rounded-up payment
    close = _near_sets(pool, target)
    if close:
        return close

    # 6. Part payment: oldest first, last one part paid (never called TDS)
    picks, left = {}, target
    for i in pool:
        part = min(paise(i["outstanding"]), left)
        if part <= 0:
            break
        picks[i["invoiceNumber"]] = part / 100
        left -= part
    return {"picks": picks, "rule": "Oldest invoices first (nothing fits exactly)", "confidence": "LOW", "alternatives": [],
            "note": "Part payment or money on account: check before approving.", "scenario": "fifo"}


def fit_to_amount(picks: dict, amount) -> dict:
    """Never allocate more than the credit. A TDS or discount match is made against the full outstanding, but the money received is
    smaller: the shortfall comes off the newest invoice (then earlier ones), which is then part paid within the deduction. A credit
    larger than the invoices (excess on account) is left as it is."""
    target = paise(amount)
    out = {k: paise(v) for k, v in picks.items()}
    excess = sum(out.values()) - target
    for number in reversed(list(out)):
        if excess <= 0:
            break
        cut = min(out[number], excess)
        out[number] -= cut
        excess -= cut
    return {k: v / 100 for k, v in out.items() if v > 0}


def learn_profile(history: list[dict]) -> dict:
    """A customer's habits from earlier receipts: [{"paid": x, "pending": y, "bill": z, "due": date, "date": date}] (one per invoice).

    tds: at least half the full-invoice receipts were short by exactly the 0.1%-of-taxable-value TDS.
    flatPct: a discount percentage that repeated (rounded to 0.05) at least three times.
    yearlyRate: the yearly rate that explains at least three early payments with discount (one value, rounded to 0.5)."""
    full = tds = 0
    flats: dict[float, int] = {}
    rates: list[float] = []
    for h in history:
        pending, paid = float(h["pending"]), float(h["paid"])
        if pending <= 0:
            continue
        short = pending - paid
        if abs(short) <= 2:
            full += 1
        elif abs(short - tds_on(h.get("bill") or pending)) <= 2:
            tds += 1
        elif 0.0012 < short / pending < 0.06:
            pct = round(short / pending * 100 / 0.05) * 0.05
            flats[round(pct, 2)] = flats.get(round(pct, 2), 0) + 1
            due, day = _day(h.get("due")), _day(h.get("date"))
            if due and day and (due - day).days > 5:
                rates.append(short / pending * 365 / (due - day).days * 100)
    profile: dict = {"tds": bool(tds) and tds >= max(1, (full + tds) // 2), "flatPct": [p for p, n in flats.items() if n >= 3 and p >= 0.25][:3]}
    if len(rates) >= 3:
        rates.sort()
        median = rates[len(rates) // 2]
        near = [r for r in rates if abs(r - median) <= 1.0]
        if len(near) >= 3:
            profile["yearlyRate"] = round(median * 2) / 2
    return profile


# ---------------------------------------------------------------------------------------------
# Customer identification: what to remember about a sender
# ---------------------------------------------------------------------------------------------
import re

from apps.reconciliation.namematch import loose_key

_ACCOUNT = re.compile(r"(?:^\s*/|\bFROM\s+)(\d{9,16})(?!\d)")    # the remitter's account as banks print it: "/50200059987142 NAME", "GBO FT FROM 8153082508"
_PROGRAMME = re.compile(r"\b(GCP/FSC/[A-Z]+\s+\d{6,10}|CHAS0INBX\d+|CMS/[A-Z]+)\b")


def sender_keys(particulars: str | None, company: str | None, bank: str | None) -> list[tuple[str, str]]:
    """Everything in a narration that can identify the same sender next time, strongest first.

    * ``prog``  a finance-programme or collection code (the payer is a bank or a programme, not the customer);
    * ``acct``  the remitter's account number, per bank (HSBC and ICICI print it): it never changes, the spelling of the name does;
    * ``name``  the cleaned sender name (corporate suffixes and punctuation removed).

    The first confirmed mapping (by the salesman or accounts) is remembered under all of them (recon.alias), so a cut-off name, a new
    spelling or a new reference number still finds the customer. One key naming two different customers is never used."""
    text = str(particulars or "").upper()
    # our own name is not a payer code ("CMS/IFTCHEMNINE LLP")
    keys = [("prog", m.group(1)) for m in _PROGRAMME.finditer(text) if "CHEMNIN" not in m.group(1)]
    keys += [("acct", f"{bank or ''}:{m.group(1)}") for m in _ACCOUNT.finditer(text)]
    name = loose_key(company or "")
    if len(name) >= 6:
        keys.append(("name", name))
    return keys


def resolve_by_memory(memory: dict, keys: list[tuple[str, str]]) -> str | None:
    """The customer remembered for these keys. ``memory``: {"kind:key": [customer ids that were confirmed]}. If any key was ever
    confirmed for two different customers (a shared account, a group payer) nothing is decided: a person chooses."""
    found = None
    for kind, key in keys:
        owners = set(memory.get(f"{kind}:{key}") or [])
        if len(owners) > 1:
            return None
        if owners and found is None:
            found = next(iter(owners))
    return found


def remember(memory: dict, keys: list[tuple[str, str]], customer_id: str) -> None:
    for kind, key in keys:
        owners = memory.setdefault(f"{kind}:{key}", [])
        if customer_id not in owners:
            owners.append(customer_id)
