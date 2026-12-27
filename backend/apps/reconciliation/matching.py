"""Which open invoices one bank receipt pays (pure functions, no database).

Invoices are dicts with at least ``invoiceNumber``, ``dueDate``, ``invoiceDate`` (ISO strings or None) and ``outstanding``.
Both methods return ``{invoiceNumber: amount}``; the person can change the proposal before saving it. All sums are done in
whole paise so that rupee amounts add up exactly.
"""
from __future__ import annotations

import re

METHODS = ("BEST", "FIFO", "MANUAL")
_ELECTRONIC = re.compile(r"\bNEFT\b|\bRTGS\b|\bIMPS\b|\bUPI\b", re.I)
_CHEQUE_WORDS = re.compile(r"\bCHQ|CHEQUE|\bCLG\b|CLEARING|\bCTS\b|\bMICR\b|\bBY\s+INST\b|\bINST(?:RUMENT)?\s*NO\b", re.I)


def is_cheque(particulars, utr=None) -> bool:
    """A cheque deposit: the narration says so, or the only reference is a 6-digit cheque number. An electronic transfer
    (NEFT / RTGS / IMPS / UPI) is never a cheque, whatever the payer is called."""
    text = str(particulars or "")
    if _ELECTRONIC.search(text):
        return False
    return bool(_CHEQUE_WORDS.search(text)) or bool(re.fullmatch(r"0*\d{6}", str(utr or "").strip()))


CHEQUE_SHORT = 0.03        # a cheque may pay the invoices its register entry names up to 3% short (tax or discount taken off)
TOLERANCE = 100            # paise: totals within one rupee of the receipt count as an exact match
TDS_RATE = 0.001           # tax deducted at source: 0.1% of the invoice's TAXABLE value (the amount without GST)
GST_RATE = 0.18            # taxable value = invoice amount / 1.18
SEARCH_LIMIT = 300_000     # bounded search; if exhausted without proving uniqueness, fail closed


def oldest_first(invoices: list[dict]) -> list[dict]:
    """Oldest due date first, then oldest invoice date; invoices without a date go last."""
    return sorted(invoices, key=lambda i: (i.get("dueDate") or "9999-12-31", i.get("invoiceDate") or "9999-12-31", i["invoiceNumber"]))


def _paise(value) -> int:
    return int(round(float(value or 0) * 100))


def real_refs(refs, invoices: list[dict]) -> set[str]:
    """The narration references that can be invoice numbers of this customer: an open one, or one in the same series (same
    leading letters, so it may be an already settled bill). Bank codes such as "NR1234" or "P2M123" are ignored."""
    numbers = {str(i["invoiceNumber"]).upper() for i in invoices}
    series = {re.match(r"[A-Z]*", n).group() for n in numbers} - {""}
    found = {str(r).strip().upper() for r in refs or () if str(r).strip()}
    return {r for r in found if r in numbers or re.match(r"[A-Z]*", r).group() in series}


def tds_paise(invoice_amount, taxable_value=None) -> int:
    """TDS in paise: 0.1% of the explicit OS taxable-value field, or invoice / 1.18 when absent."""
    base = float(taxable_value) if taxable_value not in (None, "") else float(invoice_amount or 0) / (1 + GST_RATE)
    return int(round(base * TDS_RATE * 100))


def expected_receipt(invoice_amount, taxable_value=None) -> float:
    """Expected bank receipt for a whole invoice after 0.1% TDS on taxable value excluding GST."""
    return round(float(invoice_amount or 0) - tds_paise(invoice_amount, taxable_value) / 100, 2)


def tds_allowance(invoice: dict, outstanding_paise: int | None = None) -> int:
    """Paise by which this invoice may end up short because of TDS.

    Customers deduct 0.1% of the taxable value (invoice / 1.18, see ``tds_paise``) - or, some of them, 0.1% of the whole invoice -
    so the allowance is the larger, 0.1% of the invoice amount, and a payment short by exactly the taxable-value TDS sits inside it.
    It is worked out on the WHOLE invoice, so the last part payment of an invoice paid in several receipts (40 + 30 + 30 lakh) may be
    short by the full TDS, not by 0.1% of what is left. When the invoice amount is unknown the open balance stands in for it."""
    out = outstanding_paise if outstanding_paise is not None else _paise(invoice.get("outstanding"))
    base = invoice.get("invoiceAmount") or invoice.get("amount")
    cap = int(round(float(base) * 100 * TDS_RATE)) if base else int(out * TDS_RATE)
    return max(0, min(cap, out))


def _apply(chosen: list[tuple[dict, int]], target: int) -> dict[str, float]:
    """Pay the chosen invoices in order without ever going over the receipt."""
    out, left = {}, target
    for invoice, amount in chosen:
        part = min(amount, left)
        if part <= 0:
            break
        out[invoice["invoiceNumber"]] = part / 100
        left -= part
    return out


def fifo(invoices: list[dict], amount) -> dict[str, float]:
    return _apply([(i, _paise(i["outstanding"])) for i in oldest_first(invoices) if _paise(i["outstanding"]) > 0], _paise(amount))


def _unique_combinations(items: list[tuple[dict, int]], low: int, high: int, max_size: int = 8, accept=None) -> list[list[tuple[dict, int]]]:
    """Find at most two distinct invoice combinations in a money band.

    Invoice identity matters here: two different invoices with the same outstanding are
    ambiguous, not interchangeable. Returning two results is enough to reject ambiguity.
    """
    ordered = sorted(items, key=lambda x: (-x[1], x[0].get("dueDate") or "9999-12-31", x[0]["invoiceNumber"]))
    found: list[list[tuple[dict, int]]] = []
    steps = 0

    def walk(start: int, total: int, chosen: list[tuple[dict, int]]):
        nonlocal steps
        if len(found) >= 2 or steps >= SEARCH_LIMIT:
            return
        if chosen and low <= total <= high and (accept is None or accept(chosen, total)):
            found.append(chosen.copy())
            if len(found) >= 2:
                return
            # Keep exploring while there is room below the upper bound. A smaller
            # invoice may create a second valid run, which makes the match ambiguous.
        if len(chosen) >= max_size or total >= high:
            return
        for pos in range(start, len(ordered)):
            steps += 1
            if steps >= SEARCH_LIMIT:
                return
            item = ordered[pos]
            if total + item[1] > high:
                continue
            walk(pos + 1, total + item[1], chosen + [item])
            if len(found) >= 2:
                return

    walk(0, 0, [])
    # The cap is a safety bound, not proof that the only result found is unique.
    # Never auto-map if the search space could not be fully checked.
    if steps >= SEARCH_LIMIT and len(found) < 2:
        return []
    return found


def _tds_combinations(items: list[tuple[dict, int]], target: int) -> list[list[tuple[dict, int]]]:
    """Invoice runs whose open balances exceed the receipt by no more than the TDS those invoices allow (each worked out on
    its whole invoice amount, see ``tds_allowance``)."""
    caps = {id(i): tds_allowance(i, v) for i, v in items}
    high = target + sum(sorted(caps.values(), reverse=True)[:8]) + TOLERANCE
    return _unique_combinations(items, target - TOLERANCE, high, max_size=8,
                                accept=lambda chosen, total: total - target <= sum(caps[id(i)] for i, _v in chosen) + TOLERANCE)


def best_case(invoices: list[dict], amount, refs: tuple[str, ...] | list[str] = (), cheque: bool = False) -> dict[str, float]:
    """Return only high-confidence, unambiguous invoice proposals.

    A proposal is made only when the narration explicitly names invoice(s), one invoice
    matches the receipt, one invoice matches within the configured TDS tolerance, or one
    unique invoice combination matches. There is deliberately no "largest amount below
    the receipt" fallback: that heuristic was selecting arbitrary invoice sets and often
    appeared to select every open invoice for a customer.
    """
    target = _paise(amount)
    items = [(i, _paise(i.get("outstanding"))) for i in oldest_first(invoices) if _paise(i.get("outstanding")) > 0]
    if target <= 0 or not items:
        return {}

    # Explicit invoice references from the bank narration take precedence. A reference
    # set is used only if every referenced invoice is present and their total fits the
    # receipt. If the receipt is smaller than the referenced total, ask the user instead.
    wanted = real_refs(refs, invoices)
    named = [item for item in items if str(item[0]["invoiceNumber"]).upper() in wanted]
    if wanted:
        # An explicit invoice reference that is absent / already settled / not open is
        # not permission to fall back to an unrelated invoice with a coincidental amount.
        if len(named) != len(wanted):
            return {}
        named_total = sum(v for _i, v in named)
        # One explicit invoice reference can identify a part-payment. Several
        # referenced invoices cannot be split safely when their combined balance
        # is greater than the credit, so that case stays for manual mapping.
        if len(named) == 1 or named_total <= target + TOLERANCE:
            return _apply(named, target)
        # A cheque's invoices come from the accounts team's own bank book, so they are the invoices that cheque paid. When the
        # cheque is a little short of their total (tax or discount taken off), pay them oldest first; the last one is part-paid.
        if cheque and named_total - target <= named_total * CHEQUE_SHORT:
            return _apply(named, target)
        return {}

    # Treat a single invoice and an invoice run as the same search space. If both
    # explain this credit, the result is ambiguous and nothing is preselected.
    exact_combos = _unique_combinations(items, target - TOLERANCE, target + TOLERANCE, max_size=8)
    if len(exact_combos) == 1:
        return _apply(exact_combos[0], target)
    if len(exact_combos) > 1:
        return {}

    # TDS: net credit can be up to 0.1% below the invoice / invoice-run total.
    tds_combos = _tds_combinations(items, target)
    if len(tds_combos) == 1:
        return _apply(tds_combos[0], target)
    return {}


def suggest(invoices: list[dict], amount, refs: tuple[str, ...] | list[str] = ()) -> tuple[dict[str, float], str]:
    """Open invoices for a credit nobody has linked yet, only when something specific points at them. Never saved.

    In order: invoice numbers in the narration, one unique exact invoice run (up to eight invoices),
    or one unique invoice run within the 0.1% TDS tolerance. Otherwise nothing: no guess is better than a wrong one.
    """
    target = _paise(amount)
    items = [(i, _paise(i["outstanding"])) for i in oldest_first(invoices) if _paise(i["outstanding"]) > 0]
    if target <= 0 or not items:
        return {}, ""
    wanted = real_refs(refs, invoices)
    named = [x for x in items if x[0]["invoiceNumber"].upper() in wanted]
    if wanted:
        if len(named) != len(wanted):
            return {}, ""
        if len(named) == 1 or sum(v for _i, v in named) <= target + TOLERANCE:
            return _apply(named, target), "Invoice number in narration"
        return {}, ""
    exact = _unique_combinations(items, target - TOLERANCE, target + TOLERANCE, max_size=8)
    if len(exact) == 1:
        return _apply(exact[0], target), "Same amount" if len(exact[0]) == 1 else "Invoices add up"
    if len(exact) > 1:
        return {}, ""
    near = _tds_combinations(items, target)
    if len(near) == 1:
        basis = "Amount less TDS" if len(near[0]) == 1 else "Invoices add up less TDS"
        return _apply(near[0], target), basis
    return {}, ""


# ---------------------------------------------------------------------------------------------
# Bank credits against collected invoices
# ---------------------------------------------------------------------------------------------
def _subsets(values: list[int], low: int, high: int, max_size: int, min_size: int = 1) -> list[list[int]]:
    """Up to two DIFFERENT (by amounts) sets of positions whose values add up to between ``low`` and ``high``.

    Equal amounts are interchangeable and count as one answer (the earliest positions are used).
    """
    order = sorted(range(len(values)), key=lambda k: (-values[k], k))
    suffix = [0] * (len(order) + 1)
    for n in range(len(order) - 1, -1, -1):
        suffix[n] = suffix[n + 1] + values[order[n]]
    found: list[list[int]] = []
    steps = 0

    def walk(start, total, chosen):
        nonlocal steps
        if low <= total <= high and len(chosen) >= min_size:
            found.append(sorted(chosen))
            return
        if len(chosen) >= max_size or total + suffix[start] < low:
            return
        tried = set()
        for n in range(start, len(order)):
            value = values[order[n]]
            if value in tried or total + value > high:
                continue
            tried.add(value)
            steps += 1
            if steps > 20_000 or len(found) >= 2:
                return
            walk(n + 1, total + value, chosen + [order[n]])

    walk(0, 0, [])
    return found[:2]


def match_collected(credits: list[dict], rows: list[dict], before_days: int = 3, after_days: int = 45) -> dict[str, dict]:
    """Which bank credits paid which collected invoices. Pure; returns ``{row id: {"credits": [credit ids], "basis": str}}``.

    ``credits``: id, cid, date, amount, refs (invoice numbers read from the narration), allocated (invoice ids Sales picked).
    ``rows``: id, cid, date (upload that showed the collection), amount, invoiceId, number.

    A link is made only on evidence, strongest first, and an ambiguous combination is left unmatched:
    Sales' selection, invoice number in the narration, same amount, amount less TDS, one combination of invoices adding up to
    the credit, one combination of credits adding up to an invoice, and finally the customer's remaining totals agreeing.
    """
    result: dict[str, dict] = {}
    used: set = set()
    by_cid: dict = {}
    for r in sorted(rows, key=lambda r: (r["date"], str(r["number"]), r["id"])):
        by_cid.setdefault(r["cid"], ([], []))[0].append(r)
    for c in sorted(credits, key=lambda c: (c["date"], c["id"])):
        if c["cid"] in by_cid:
            by_cid[c["cid"]][1].append(c)

    def near(c, r):
        return -before_days <= (r["date"] - c["date"]).days <= after_days

    def link(cs, rs, basis):
        for r in rs:
            result[r["id"]] = {"credits": [c["id"] for c in cs], "basis": basis}
        used.update(c["id"] for c in cs)

    for items, pays in by_cid.values():
        def free_rows(c):
            found = [r for r in items if r["id"] not in result and near(c, r)]
            return sorted(found, key=lambda r: (abs((r["date"] - c["date"]).days), r["date"], str(r["number"])))

        def free_credits():
            return [c for c in pays if c["id"] not in used]

        for c in pays:
            picked = [r for r in free_rows(c) if r["invoiceId"] and r["invoiceId"] in c.get("allocated", ())]
            if picked:
                link([c], picked, "Selected by Sales")
            elif c.get("allocated"):
                used.add(c["id"])               # Sales has said what it pays; do not attach it to something else
        for c in free_credits():
            refs = {x.upper() for x in c.get("refs") or ()}
            named = [r for r in free_rows(c) if str(r["number"]).upper() in refs]
            if named:
                link([c], named, "Invoice number in narration")
        for basis, fits in (("Same amount", lambda diff, value: abs(diff) <= TOLERANCE),
                            ("Amount less TDS", lambda diff, value: 0 < diff <= value * TDS_RATE)):
            for c in free_credits():
                target = _paise(c["amount"])
                match = next((r for r in free_rows(c) if fits(_paise(r["amount"]) - target, _paise(r["amount"]))), None)
                if match:
                    link([c], [match], basis)
        for tds in (False, True):               # exact combinations first, then ones short by TDS
            for c in free_credits():
                target = _paise(c["amount"])
                high = target + (int(target * TDS_RATE / (1 - TDS_RATE)) if tds else 0) + TOLERANCE
                candidates = free_rows(c)
                same_day = sorted({r["date"] for r in candidates}, key=lambda d: abs((d - c["date"]).days))
                groups = [[r for r in candidates if r["date"] == d] for d in same_day] + [candidates[:30]]
                for group in groups:
                    found = _subsets([_paise(r["amount"]) for r in group], target - TOLERANCE, high, max_size=12, min_size=2) if len(group) > 1 else []
                    if len(found) == 1:
                        link([c], [group[k] for k in found[0]], "Invoices add up (less TDS)" if tds else "Invoices add up")
                        break
        for r in items:                          # an invoice paid in two or three credits
            if r["id"] in result:
                continue
            group = [c for c in free_credits() if near(c, r)][:20]
            value = _paise(r["amount"])
            found = _subsets([_paise(c["amount"]) for c in group], value - TOLERANCE - int(value * TDS_RATE), value + TOLERANCE,
                             max_size=3, min_size=2) if len(group) > 1 else []
            if len(found) == 1:
                link([group[k] for k in found[0]], [r], "Credits add up")
        rest_credits = free_credits()
        rest_rows = [r for r in items if r["id"] not in result and any(near(c, r) for c in rest_credits)]
        rest_credits = [c for c in rest_credits if any(near(c, r) for r in rest_rows)]
        if rest_credits and rest_rows:
            paid = sum(_paise(c["amount"]) for c in rest_credits)
            booked = sum(_paise(r["amount"]) for r in rest_rows)
            if -TOLERANCE <= booked - paid <= max(TOLERANCE, booked * TDS_RATE):
                link(rest_credits, rest_rows, "Totals agree")
    return result


def propose(method: str, invoices: list[dict], amount, refs: tuple[str, ...] | list[str] = (), cheque: bool = False) -> dict[str, float]:
    if method == "BEST":
        return best_case(invoices, amount, refs=refs, cheque=cheque)
    if method == "FIFO":
        return fifo(invoices, amount)
    return {}


def settled_count(invoices: list[dict], picks: dict[str, float]) -> int:
    """How many invoices a proposal pays off completely (a shortfall of up to the TDS allowance still counts as paid off)."""
    by_number = {str(i["invoiceNumber"]).upper(): i for i in invoices}
    done = 0
    for number, value in picks.items():
        inv = by_number.get(str(number).upper())
        due = _paise(inv.get("outstanding")) if inv else 0
        if due and due - _paise(value) <= TOLERANCE + tds_allowance(inv, due):
            done += 1
    return done


def auto_choose(invoices: list[dict], amount, refs: tuple[str, ...] | list[str] = (), cheque: bool = False) -> dict:
    """Pick between Best Case and FIFO the way a person would: the one that pays off the most invoices.

    * Invoice numbers named by the payer (the bank narration, or the cheque register) are the payer's own instruction, so a
      Best Case built on them is kept.
    * Otherwise the proposal that settles more invoices wins; on a tie Best Case wins, because it rests on evidence (a unique
      amount or invoice run) whereas FIFO only follows the age of the invoices.
    * When neither pays off a single invoice (for example a part payment with nothing to point at the invoice), the system does
      not decide: ``method`` is MANUAL and nothing is selected.

    Returns {method, picks, basis, decided, best: {...}, fifo: {...}} - the figures of both are returned so the screen can show why.
    """
    best = best_case(invoices, amount, refs=refs, cheque=cheque)
    first = fifo(invoices, amount)
    n_best, n_fifo = settled_count(invoices, best), settled_count(invoices, first)
    named = bool(real_refs(refs, invoices)) and bool(best)
    if best and (named or n_best >= n_fifo):
        method, picks = "BEST", best
    elif first and n_fifo > n_best:
        method, picks = "FIFO", first
    elif best:
        method, picks = "BEST", best
    else:
        method, picks = "MANUAL", {}
    if method == "BEST":
        reason = (("Invoices named on the cheque" if cheque else "Invoice number in narration") if named else suggest(invoices, amount, refs)[1] or "Unique match")
        basis = f"Best Case: {reason}. Pays off {n_best} invoice{'' if n_best == 1 else 's'}" + (f" (FIFO would pay off {n_fifo})" if first else "")
    elif method == "FIFO":
        basis = f"FIFO: pays off {n_fifo} invoice{'' if n_fifo == 1 else 's'}" + (f" (Best Case would pay off {n_best})" if best else " (Best Case found no unique match)")
    else:
        basis = "No unique match and no invoice can be paid off in full - select the invoices manually."
    return {"method": method, "picks": picks, "basis": basis, "decided": method != "MANUAL",
            "best": {"invoices": n_best, "selected": len(best)}, "fifo": {"invoices": n_fifo, "selected": len(first)}}
