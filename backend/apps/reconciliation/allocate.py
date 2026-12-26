"""Which invoices each bank credit of one customer is offered (pure functions, no database).

The rules, in order, for every credit nobody has worked on:

1. EVIDENCE: invoice numbers in the narration, an exact amount / invoice run, an amount less TDS or the customer's usual discount.
2. FILL: whatever the evidence does not explain goes to the oldest due invoices, the last one part paid. Only invoices raised on
   or before the payment date are filled; money left after that is an advance.
3. NO INVOICE TWICE: all of the customer's waiting credits are planned together. Evidence is claimed first (oldest credit first),
   then the rest is filled, so two payments are never offered the same rupee of the same invoice.

Nothing here saves anything. The salesman sees why each invoice was chosen ("Matched" or "Oldest first") and approves.
"""
from __future__ import annotations

from apps.reconciliation import matching, utrflow, utrmap

SLACK = 100          # paise
_memo: dict = {}


def _p(value) -> int:
    return int(round(float(value or 0) * 100))


def eligible(invoice: dict, pay_date) -> bool:
    """An invoice raised after the money arrived is not filled automatically (it can still be ticked by hand)."""
    return not (pay_date and invoice.get("invoiceDate") and invoice["invoiceDate"] > pay_date.isoformat()[:10])


def evidence(invoices: list[dict], amount, refs=(), cheque=False, profile=None, pay_date=None) -> tuple[dict, str, str]:
    """(picks, rule, confidence) only when something specific points at the invoices; otherwise ({}, why, "")."""
    wanted = {str(r).strip().upper() for r in refs if str(r).strip()}
    pool = [i for i in invoices if eligible(i, pay_date) or str(i["invoiceNumber"]).upper() in wanted]
    if not pool or _p(amount) <= 0:
        return {}, "", ""
    key = (tuple((i["invoiceNumber"], _p(i["outstanding"]), i.get("dueDate"), i.get("invoiceAmount"), i.get("taxableValue")) for i in pool),
           _p(amount), tuple(sorted(wanted)), bool(cheque), repr(sorted((profile or {}).items())), str(pay_date))
    if key in _memo:
        return _memo[key]
    found = utrflow.suggest(pool, amount, refs=refs, profile=profile, pay_date=pay_date, cheque=cheque)
    if found["picks"] and found["confidence"] in ("HIGH", "MEDIUM"):
        out = (found["picks"], found["rule"], found["confidence"])
    else:
        best = matching.best_case(pool, amount, refs=refs, cheque=cheque)
        if best:
            out = (best, "Unique amount match", "MEDIUM")
        else:
            why = "More than one way to make this amount" if found.get("alternatives") else "No amount or invoice number points at particular bills"
            out = ({}, why, "")
    if len(_memo) > 5000:
        _memo.clear()
    _memo[key] = out
    return out


def fill(left: int, open_paise: dict, ordered: list[dict], pay_date, profile=None) -> dict:
    """Put ``left`` paise against the oldest due invoices. ``open_paise`` (what is still unclaimed) is reduced."""
    out = {}
    for invoice in ordered:
        if left <= SLACK:
            break
        number = invoice["invoiceNumber"]
        due = open_paise.get(number, 0)
        if due <= 0 or not eligible(invoice, pay_date):
            continue
        take = due
        if (profile or {}).get("tds"):          # this customer deducts TDS: a whole invoice is paid short by it
            tds = matching.tds_paise(invoice.get("invoiceAmount") or invoice["outstanding"], invoice.get("taxableValue"))
            take = due - tds if due > tds else due
        part = min(take, left)
        out[number] = part
        left -= part
        open_paise[number] -= due if part == take else part
    return out


def plan(invoices: list[dict], receipts: list[dict], profile=None, fifo_only=()) -> dict:
    """``receipts``: [{id, date, amount, refs, cheque}] - every waiting credit of one customer, any order.

    Returns {id: {picks, basis: {number: "MATCH"|"FIFO"}, rule, confidence, matched, filled, unallocated, setAside}}.
    ``fifo_only`` ids skip the evidence step (the FIFO button)."""
    ordered = matching.oldest_first(invoices)
    open_paise = {i["invoiceNumber"]: _p(i["outstanding"]) for i in ordered}
    queue = sorted(receipts, key=lambda r: (str(r.get("date") or ""), r["id"]))
    out = {}
    for r in queue:                                   # evidence first, for everyone
        available = [{**i, "outstanding": open_paise[i["invoiceNumber"]] / 100} for i in ordered if open_paise[i["invoiceNumber"]] > 0]
        picks, rule, confidence = ({}, "", "") if r["id"] in fifo_only else evidence(
            available, r["amount"], r.get("refs") or (), r.get("cheque"), profile, r.get("date"))
        taken = {}
        for number, value in picks.items():
            paid = min(_p(value), open_paise.get(number, 0))
            if paid > 0:
                taken[number] = paid
                short = open_paise[number] - paid
                # A shortfall that is only TDS settles the invoice; a larger one is a part payment and the rest stays open.
                invoice = next(i for i in ordered if i["invoiceNumber"] == number)
                open_paise[number] = 0 if short <= matching.tds_allowance(invoice, open_paise[number]) + SLACK else short
        out[r["id"]] = {"picks": taken, "basis": {n: "MATCH" for n in taken}, "rule": rule, "confidence": confidence}
    for r in queue:                                   # then whatever is left, oldest bills first
        entry = out[r["id"]]
        matched = sum(entry["picks"].values())
        setaside = sum(1 for i in ordered if open_paise[i["invoiceNumber"]] < _p(i["outstanding"]) and i["invoiceNumber"] not in entry["picks"])
        rest = fill(_p(r["amount"]) - matched, open_paise, [i for i in ordered if i["invoiceNumber"] not in entry["picks"]], r.get("date"), profile)
        for number, value in rest.items():
            entry["picks"][number] = value
            entry["basis"][number] = "FIFO"
        filled = sum(rest.values())
        entry.update(matched=matched / 100, filled=filled / 100, unallocated=max(0, _p(r["amount"]) - matched - filled) / 100, setAside=setaside,
                     picks={n: v / 100 for n, v in entry["picks"].items()})
    return out


def describe(entry: dict) -> str:
    """One line for the screen saying where the suggestion came from."""
    matched = sum(1 for v in entry["basis"].values() if v == "MATCH")
    filled = len(entry["basis"]) - matched
    parts = []
    if matched:
        parts.append(f"{matched} matched ({entry['rule']})")
    elif entry.get("rule"):
        parts.append(entry["rule"])
    if filled:
        parts.append(f"{filled} filled oldest due first - check {'it' if filled == 1 else 'them'}")
    if entry["unallocated"] > 1:
        parts.append(f"₹{entry['unallocated']:,.2f} left over - put it ON ACC")
    if entry.get("setAside"):
        parts.append(f"{entry['setAside']} invoice(s) set aside for this customer's other waiting payments")
    return ". ".join(parts) + "." if parts else "No open invoice: advance."
