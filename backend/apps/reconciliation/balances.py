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


def order_by_date(lines: list[dict]) -> tuple[dict, list[dict]]:
    """lines: {id, bank, d, seq, withdrawal, deposit, balance}.

    Returns ({id: position}, closing) where positions run newest date first (then bank, then latest transaction first), and
    closing is [{bank, date, balance}] for the latest date of each bank."""
    days: dict = defaultdict(lambda: defaultdict(list))
    for r in lines:
        days[r["bank"]][r["d"]].append(dict(r))
    ordered_days: dict = {}
    closing = []
    for bank in sorted(days):
        # Which way this bank's file runs: compare the row order of the earliest and the latest date.
        dates = sorted(days[bank])
        first, last = days[bank][dates[0]], days[bank][dates[-1]]
        newest_first = len(dates) > 1 and min(r["seq"] for r in last) < min(r["seq"] for r in first)
        previous, latest, opening = None, None, None
        for day in dates:
            run = _day_order(days[bank][day], previous, newest_first)
            ordered_days[(day, bank)] = run
            with_balance = [r for r in run if r["balance"] is not None]
            if with_balance:
                if opening is None:
                    first_line = with_balance[0]
                    opening = _paise(first_line["balance"]) - _paise(first_line["deposit"]) + _paise(first_line["withdrawal"])
                previous = _paise(with_balance[-1]["balance"])
                latest = {"bank": bank, "date": day.isoformat(), "balance": previous / 100, "opening": opening / 100}
        if latest:
            closing.append(latest)
    position, n = {}, 0
    for key in sorted(ordered_days, key=lambda k: (-k[0].toordinal(), k[1])):
        for r in reversed(ordered_days[key]):
            position[r["id"]] = n
            n += 1
    return position, closing
