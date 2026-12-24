"""A whole month of the Forecast calendar, invoice by invoice (READ ONLY)."""
from __future__ import annotations

from datetime import date, timedelta

from apps.analytics.outstanding_ledger import daily_series, forecast_detail_for_day
from apps.legacy_api.common import _num, _one, _rows, _visible_salesman_names


def _statement_lines(db, user, start: date, end: date) -> list[dict] | None:
    """Every bank statement line of the month. None for logins limited to their own customers, who may not see statements."""
    if _visible_salesman_names(db, user) is not None or user.get("role") == "SALESMAN":
        return None
    if not _one(db, "SELECT to_regclass('recon.statement_line') IS NOT NULL AS ok")["ok"]:
        return []
    rows = _rows(db, '''SELECT bank, "lineDate" AS day, "txnId" AS txn, particulars, utr, withdrawal, deposit, balance
            FROM recon.statement_line WHERE "lineDate" BETWEEN :start AND :end ORDER BY "lineDate", bank, seq''', {"start": start, "end": end})
    money = lambda v: None if v is None else round(_num(v), 2)
    return [{"date": r["day"].isoformat(), "bank": r["bank"], "txnId": r["txn"], "particulars": r["particulars"], "utr": r["utr"],
             "withdrawal": money(r["withdrawal"]), "deposit": money(r["deposit"]), "balance": money(r["balance"])} for r in rows]


def forecast_month(db, user, year: int, month: int, today: date, collection_source: str) -> dict:
    """Each day is taken from the same function as the day pop-up, so the workbook agrees with what is on screen."""
    start = date(year, month, 1)
    end = date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)
    series = daily_series(db, user, start, end, today, collection_source)
    days, due, forecast, collected = [], [], [], []
    for day in sorted(series):
        detail = forecast_detail_for_day(db, user, day, today, collection_source)
        values = series[day]
        days.append({"date": day.isoformat(), **{k: None if values[k] is None else round(values[k]) for k in ("due", "forecast", "collected")}})
        for target, key in ((due, "dueLines"), (forecast, "forecastLines"), (collected, "collectedLines")):
            target.extend({**line, "date": day.isoformat()} for line in detail[key])
    return {"month": f"{year}-{month:02d}", "days": days, "due": due, "forecast": forecast, "collected": collected,
            "statements": _statement_lines(db, user, start, end)}
