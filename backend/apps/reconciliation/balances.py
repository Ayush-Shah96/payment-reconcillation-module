"""Date-wise order of bank statement lines and each bank's closing balance (pure, no database).

A statement may list the newest or the oldest transaction first, and re-uploads add lines later, so the Excel row order says
nothing about which line came last in a day. The running balance does: each line starts from ``balance - deposit + withdrawal``,
which is the balance the previous line ended on. Following that chain gives the true order, and its end is the day's closing.
"""
from __future__ import annotations

from collections import defaultdict


def _paise(value) -> int:
    return int(round(float(value or 0) * 100))


def _day_order(lines: list[dict], previous: int | None, newest_first: bool) -> list[dict]:
    """Lines of one bank and day, first transaction first."""
    ordered = sorted(lines, key=lambda r: -r["seq"] if newest_first else r["seq"])       # only used to break ties
    chain = [r for r in ordered if r["balance"] is not None]
    edges = defaultdict(list)               # opening balance -> lines that start there
    balance_change = defaultdict(int)       # lines leaving minus lines arriving
    for r in chain:
        r["_open"] = _paise(r["balance"]) - _paise(r["deposit"]) + _paise(r["withdrawal"])
        edges[r["_open"]].append(r)
        balance_change[r["_open"]] += 1
        balance_change[_paise(r["balance"])] -= 1
    for bucket in edges.values():
        bucket.reverse()                    # pop() then takes them in file order
    result: list[dict] = []

    def walk(start):                        # Hierholzer: use every line that can be reached from this balance exactly once
        stack, path = [(start, None)], []
        while stack:
            node, line = stack[-1]
            if edges.get(node):
                step = edges[node].pop()
                stack.append((_paise(step["balance"]), step))
            else:
                stack.pop()
                if line is not None:
                    path.append(line)
        result.extend(reversed(path))

    starts = [node for node, change in balance_change.items() if change > 0]
    if previous is not None and edges.get(previous) and (not starts or previous in starts):
        starts = [previous] + [s for s in starts if s != previous]
    for node in starts:
        walk(node)
    for r in chain:                         # days whose lines net to zero have no obvious start
        if edges.get(r["_open"]):
            walk(r["_open"])
    return result + [r for r in ordered if r["balance"] is None]


def order_by_date(lines: list[dict], reference_date=None) -> tuple[dict, list[dict]]:
    """lines: {id, bank, d, seq, withdrawal, deposit, balance}.

    reference_date (date | None): the date the user selected at upload time.
      - closing  = last balance of the day BEFORE reference_date  (previous day's end-of-business)
      - opening  = last balance ON reference_date (latest transaction of that day, updated on every re-upload)
      When reference_date is None both fall back to the previous behaviour (last date in the data).

    Returns ({id: position}, closing) where positions run newest date first (then bank, then latest
    transaction first), and closing is [{bank, date, closing, opening, closingDate, openingDate}]."""
    days: dict = defaultdict(lambda: defaultdict(list))
    for r in lines:
        days[r["bank"]][r["d"]].append(dict(r))
    ordered_days: dict = {}
    # last_balance_per_day[bank][day] = last balance paise of that day
    last_balance_per_day: dict = defaultdict(dict)
    for bank in sorted(days):
        dates = sorted(days[bank])
        first, last = days[bank][dates[0]], days[bank][dates[-1]]
        newest_first = len(dates) > 1 and min(r["seq"] for r in last) < min(r["seq"] for r in first)
        previous = None
        for day in dates:
            run = _day_order(days[bank][day], previous, newest_first)
            ordered_days[(day, bank)] = run
            with_balance = [r for r in run if r["balance"] is not None]
            if with_balance:
                previous = _paise(with_balance[-1]["balance"])
                last_balance_per_day[bank][day] = previous

    closing = []
    for bank in sorted(last_balance_per_day):
        day_balances = last_balance_per_day[bank]       # {date: paise}
        all_dates = sorted(day_balances)
        if not all_dates:
            continue
        if reference_date is not None:
            # closing = last balance of the day strictly before reference_date
            prev_dates = [d for d in all_dates if d < reference_date]
            closing_paise = day_balances[prev_dates[-1]] if prev_dates else None
            closing_date = prev_dates[-1].isoformat() if prev_dates else None
            # opening = last balance ON reference_date (last transaction of today)
            opening_paise = day_balances.get(reference_date)
            opening_date = reference_date.isoformat() if opening_paise is not None else None
        else:
            # fallback: closing = last day overall, opening = balance before first txn of that day
            closing_paise = day_balances[all_dates[-1]]
            closing_date = all_dates[-1].isoformat()
            opening_paise, opening_date = None, None
        closing.append({
            "bank": bank,
            "date": closing_date or (opening_date or all_dates[-1].isoformat()),
            "balance": closing_paise / 100 if closing_paise is not None else None,   # closing = prev day end
            "opening": opening_paise / 100 if opening_paise is not None else None,   # opening = today's last
            "closingDate": closing_date,
            "openingDate": opening_date,
        })

    position, n = {}, 0
    for key in sorted(ordered_days, key=lambda k: (-k[0].toordinal(), k[1])):
        for r in reversed(ordered_days[key]):
            position[r["id"]] = n
            n += 1
    return position, closing
