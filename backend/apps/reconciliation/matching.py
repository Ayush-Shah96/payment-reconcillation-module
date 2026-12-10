"""Which open invoices one bank receipt pays (pure functions, no database).

Invoices are dicts with at least ``invoiceNumber``, ``dueDate``, ``invoiceDate`` (ISO strings or None) and ``outstanding``.
Both methods return ``{invoiceNumber: amount}``; the person can change the proposal before saving it. All sums are done in
whole paise so that rupee amounts add up exactly.
"""
from __future__ import annotations

METHODS = ("BEST", "FIFO", "MANUAL")
TOLERANCE = 100            # paise: totals within one rupee of the receipt count as an exact match
TDS_RATE = 0.002           # a receipt may be short of the invoice by this much (tax deducted by the customer)
SEARCH_LIMIT = 300_000     # combinations tried before Best Case settles for the closest total found


def oldest_first(invoices: list[dict]) -> list[dict]:
    """Oldest due date first, then oldest invoice date; invoices without a date go last."""
    return sorted(invoices, key=lambda i: (i.get("dueDate") or "9999-12-31", i.get("invoiceDate") or "9999-12-31", i["invoiceNumber"]))


def _paise(value) -> int:
    return int(round(float(value or 0) * 100))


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


def best_case(invoices: list[dict], amount) -> dict[str, float]:
    """The set of whole invoices that adds up to the receipt, or else comes closest from below.

    Preference: one invoice of that amount, then two, then any combination. Where several single invoices or pairs match,
    the oldest wins. If every invoice is bigger than the receipt, the smallest one is part-paid.
    """
    target = _paise(amount)
    items = [(i, _paise(i["outstanding"])) for i in oldest_first(invoices) if _paise(i["outstanding"]) > 0]
    if target <= 0 or not items:
        return {}
    for invoice, value in items:
        if abs(value - target) <= TOLERANCE:
            return _apply([(invoice, value)], target)

    first_by_value: dict[int, list[int]] = {}
    for index, (_invoice, value) in enumerate(items):
        first_by_value.setdefault(value, []).append(index)
    for index, (invoice, value) in enumerate(items):
        wanted = target - value
        for difference in range(-TOLERANCE, TOLERANCE + 1):
            other = next((j for j in first_by_value.get(wanted + difference, ()) if j > index), None)
            if other is not None:
                return _apply([(invoice, value), items[other]], target)

    # Depth-first search, biggest first, skipping branches that cannot beat the best total so far.
    pool = sorted((x for x in items if x[1] <= target + TOLERANCE), key=lambda x: -x[1])
    if not pool:
        invoice, value = min(items, key=lambda x: x[1])
        return _apply([(invoice, value)], target)
    suffix = [0] * (len(pool) + 1)
    for k in range(len(pool) - 1, -1, -1):
        suffix[k] = suffix[k + 1] + pool[k][1]

    best_total, best_set, steps = 0, [], 0
    chosen: list[int] = []
    total, k = 0, 0
    while steps < SEARCH_LIMIT:
        steps += 1
        if total > best_total:
            best_total, best_set = total, chosen.copy()
            if best_total >= target - TOLERANCE:
                break
        if k < len(pool) and total + suffix[k] > best_total:
            if total + pool[k][1] <= target + TOLERANCE:
                chosen.append(k)
                total += pool[k][1]
            k += 1
            continue
        if not chosen:
            break
        k = chosen.pop()
        total -= pool[k][1]
        k += 1
    picked = {pool[k][0]["invoiceNumber"] for k in best_set}
    return _apply([x for x in items if x[0]["invoiceNumber"] in picked], target)


def suggest(invoices: list[dict], amount, refs: tuple[str, ...] | list[str] = ()) -> tuple[dict[str, float], str]:
    """Open invoices for a credit nobody has linked yet, only when something specific points at them. Never saved.

    In order: invoice number in the narration, an invoice of that amount, an invoice less a small deduction (TDS, up to 0.2%),
    the one and only pair adding up to it. Otherwise nothing: no guess is better than a wrong one.
    """
    target = _paise(amount)
    items = [(i, _paise(i["outstanding"])) for i in oldest_first(invoices) if _paise(i["outstanding"]) > 0]
    if target <= 0 or not items:
        return {}, ""
    wanted = {r.upper() for r in refs}
    named = [x for x in items if x[0]["invoiceNumber"].upper() in wanted]
    if named:
        return _apply(named, target), "Invoice number in narration"
    for invoice, value in items:
        if abs(value - target) <= TOLERANCE:
            return _apply([(invoice, value)], target), "Same amount"
    near = [x for x in items if x[1] > target and (x[1] - target) <= x[1] * TDS_RATE]
    if near:
        return _apply([min(near, key=lambda x: x[1] - target)], target), "Amount less TDS"
    found = _subsets([v for _i, v in items], target - TOLERANCE, target + TOLERANCE, max_size=2, min_size=2)
    if len(found) == 1:
        return _apply([items[k] for k in found[0]], target), "Two invoices add up"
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


def propose(method: str, invoices: list[dict], amount) -> dict[str, float]:
    if method == "BEST":
        return best_case(invoices, amount)
    if method == "FIFO":
        return fifo(invoices, amount)
    return {}
