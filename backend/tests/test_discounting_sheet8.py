"""Sheet 8 (bill discounting) calculations.

Golden numbers come from the "Dec 26 Discounting" workbook (`eligible` sheet and its PivotTable,
discount date 08-Dec-2026, loan rate 10.8 %, ROI 7 %).
"""
from datetime import date

import pytest

from apps.analytics import discounting as disc

AS_ON = date(2026, 12, 8)


def bill(amount, due, rate, delay):
    early = (due - AS_ON).days
    return early, disc.cost_bill(amount, rate, early, delay, 10.8, 7.0, 2000)


def test_single_bill_matches_workbook_row():
    # eligible row 13: ASIAN PAINTS M09332, 9.1 %, due 08-Jan-2027, delay 3 (amount 46,82,372)
    early, cost = bill(4682372, date(2027, 1, 8), 9.1, 3)
    assert early == 31
    assert cost["discCost"] == pytest.approx(36188.9627726, abs=0.01)
    assert cost["odCost"] == pytest.approx(47105.945, abs=0.01)
    assert cost["profitOd"] == pytest.approx(10916.982, abs=0.01)
    assert cost["profitInv"] == pytest.approx(-5657.332, abs=0.01)
    assert cost["effectiveRate"] == pytest.approx(0.08297058, abs=1e-6)
    assert cost["daysGroup"] == "31-60 Days"
    assert cost["worthIt"] is True


def test_days_group_bands():
    assert disc.days_group(29) == disc.GROUP_UNDER_30
    assert disc.days_group(30) == disc.GROUP_31_60
    assert disc.days_group(60) == disc.GROUP_31_60
    assert disc.days_group(61) == disc.GROUP_OVER_60


def test_break_even_rule():
    # Discounting beats the loan only when delay > early * (rate / loan - 1)
    early = 40
    for rate, delay, expected in ((12.0, 5, True), (12.0, 4, False), (10.8, 0, False)):
        cost = disc.cost_bill(1_000_000, rate, early, delay, 10.8, 7.0, 0)
        threshold_delay = early * (rate / 10.8 - 1)
        assert (cost["profitOd"] > 0) == (delay > threshold_delay)
        assert (cost["profitOd"] > 0) == expected


def customers():
    return [{"id": "a", "name": "ASIAN PAINTS", "delayDays": 15, "delaySource": "default"},
            {"id": "b", "name": "OTHER", "delayDays": 15, "delaySource": "default"}]


def invoices():
    return [
        {"id": "i1", "customerId": "a", "invoiceNumber": "M1", "dueDate": date(2027, 1, 8), "amount": 4682372},
        {"id": "i2", "customerId": "a", "invoiceNumber": "M2", "dueDate": date(2026, 12, 20), "amount": 1000000},
        {"id": "i3", "customerId": "a", "invoiceNumber": "M3", "dueDate": date(2026, 12, 8), "amount": 500000},   # due today
        {"id": "i4", "customerId": "a", "invoiceNumber": "M4", "dueDate": date(2026, 12, 1), "amount": 700000},   # overdue
        {"id": "i5", "customerId": "b", "invoiceNumber": "N1", "dueDate": date(2027, 2, 1), "amount": 100000},
    ]


def build(config, **kw):
    return disc.build_sheet(customers(), invoices(), config, AS_ON, **kw)


def row(sheet, cid):
    return next(r for r in sheet["rows"] if r["customerId"] == cid)


def test_overdue_and_due_today_bills_are_not_discountable():
    a = row(build({}), "a")
    assert [b["invoiceNumber"] for b in a["bills"]] == ["M2", "M1"]      # lowest early days first
    assert a["notDueAmount"] == 5682372


def test_no_rate_means_no_costs():
    a = row(build({}), "a")
    assert a["rate"] is None and a["amount"] is None and a["profitOd"] is None


def test_rate_and_delay_flow_into_the_summary():
    cfg = {"customers": {"a": {"rate": 9.1, "delayDays": 3}}, "picked": ["i1", "i2"]}
    a = row(build(cfg), "a")
    assert a["amount"] == 5682372 and a["billCount"] == 2 and a["delayDaysSource"] == "custom"
    assert a["avgEarlyDays"] == pytest.approx((12 + 31) / 2)
    assert a["profitOd"] == pytest.approx(sum(b["profitOd"] for b in a["bills"]))
    assert a["effectiveRate"] == pytest.approx(max(b["effectiveRate"] for b in a["bills"]))
    assert row(build(cfg), "b")["amount"] is None


def test_only_picked_bills_are_costed():
    cfg = {"customers": {"a": {"rate": 9.1, "delayDays": 3}}}
    a = row(build(cfg), "a")
    assert a["amount"] is None and a["pickedCount"] == 0 and a["notDueCount"] == 2        # nothing ticked yet
    cfg["picked"] = ["i1"]
    a = row(build(cfg), "a")
    assert a["amount"] == 4682372 and a["billCount"] == 1 and a["pickedCount"] == 1
    assert next(b for b in a["bills"] if b["id"] == "i2")["included"] is False


def test_due_date_override_replaces_the_erp_due_date():
    # workbook column "DUE DATE AS PER BROKER": the portal's due date is used instead of the ERP's
    cfg = {"customers": {"a": {"rate": 9.1, "delayDays": 3}}, "picked": ["i1"], "billDueDates": {"i1": "2026-12-28"}}
    bill_ = row(build(cfg), "a")["bills"][-1]
    assert bill_["dueDateSource"] == "custom" and bill_["erpDueDate"] == "2027-01-08"
    assert bill_["earlyDays"] == 20 and bill_["payDate"] == "2026-12-31"
    # an override into the past removes the bill from the sheet (nothing to discount)
    cfg["billDueDates"] = {"i1": "2026-12-01"}
    assert [b["id"] for b in row(build(cfg), "a")["bills"]] == ["i2"]


def test_profit_and_group_filters():
    cfg = {"customers": {"a": {"rate": 9.1, "delayDays": 3}}, "settings": {"profitThreshold": 10000}, "picked": ["i1", "i2"]}
    only_worth = row(build(cfg, profit_filter="yes"), "a")
    assert [b["invoiceNumber"] for b in only_worth["bills"] if b["counted"]] == ["M1"]     # M2 earns < 10,000
    under30 = row(build(cfg, group_filter="under30"), "a")
    assert [b["invoiceNumber"] for b in under30["bills"] if b["counted"]] == ["M2"]


def test_saved_pay_out_dates_are_not_used():
    for saved in ("2026-12-10", "2026-11-17", "0026-12-08"):
        cfg = {"customers": {"a": {"rate": 9.1, "payoutDate": saved}}, "picked": ["i1"]}
        a = row(build(cfg), "a")
        assert a["payoutDate"] == AS_ON.isoformat() and a["bills"][-1]["earlyDays"] == 31     # always the sheet date


def test_matching_uploaded_lines_to_bills():
    universe = [
        {"id": "i1", "customerId": "a", "customerName": "ASIAN PAINTS LIMITED", "invoiceNumber": "M10234", "dueDate": date(2027, 2, 26), "amount": 3565508},
        {"id": "i2", "customerId": "a", "customerName": "ASIAN PAINTS LIMITED", "invoiceNumber": "M09332", "dueDate": date(2027, 2, 14), "amount": 4703385},
        {"id": "i3", "customerId": "b", "customerName": "WESTIN RESINS & POLYMERS PRIVATE LIMITED", "invoiceNumber": "H07221", "dueDate": date(2027, 1, 14), "amount": 4652782},
        {"id": "i4", "customerId": "c", "customerName": "OTHER LTD", "invoiceNumber": "X1", "dueDate": date(2027, 1, 1), "amount": 4652782},
    ]
    lines = [
        {"invoiceNumber": "APIL|0180573144|001|2026|M10234", "amount": 3565507},        # C2FO invoice_id ends with our number
        {"invoiceNumber": "m09332", "amount": 4682372},                                  # workbook line (amount adjusted by hand)
        {"customer": "LC WESTIN RESINS AND POLYMERS PRIVATE LIMITED", "amount": 4652782},   # no number: amount + name
        {"amount": 4652782},                                                              # amount fits two customers
        {"invoiceNumber": "NOPE", "amount": 1},
    ]
    res = disc.match_rows(lines, universe)
    assert [r["status"] for r in res] == ["matched", "matched", "matched", "ambiguous", "not_found"]
    assert [r.get("invoiceId") for r in res[:3]] == ["i1", "i2", "i3"]
    assert res[2]["matchedBy"] == "amount" and res[0]["matchedBy"] == "invoice"


def test_name_matching_is_loose_but_not_sloppy():
    assert disc.names_match("LC WESTIN RESINS AND POLYMERS PRIVATE LIMITED", "WESTIN RESINS & POLYMERS PVT LTD")
    assert disc.names_match("ASIAN PAINTS", "ASIAN PAINTS LIMITED")
    assert not disc.names_match("ASIAN PAINTS", "ASIAN PAINTS PPG P.LTD.")
    assert not disc.names_match("PIDILITE INDUSTRIES LTD", "ICA PIDILITE PRIVATE LIMITED")


def test_validation():
    assert disc.validate_rate("9.1%") == 9.1
    assert disc.validate_rate("") is None
    assert disc.validate_rate(0, allow_zero=True) == 0
    for bad in (0, -1, 101, "abc", float("nan")):
        with pytest.raises(ValueError):
            disc.validate_rate(bad)
    assert disc.validate_delay("3.4") == 3
    for bad in (-1, 366, "x"):
        with pytest.raises(ValueError):
            disc.validate_delay(bad)


def test_typed_amount_and_early_days_drive_every_other_column():
    # Finorchem LC bill typed by hand: AMT 8,94,625, 7.55 %, delay 0, early 69 -> workbook-style row figures
    cfg = {"customers": {"a": {"rate": 7.55, "delayDays": 0, "overrides": {"amount": 894625, "avgEarlyDays": 69}}}, "picked": ["i1"]}
    a = row(build(cfg), "a")
    assert a["amount"] == 894625 and a["avgEarlyDays"] == 69
    assert round(a["discCost"], 2) == 12768.63
    assert round(a["odCost"], 2) == round(894625 * 0.108 * 69 / 365, 2)
    assert round(a["invBenefit"], 2) == round(894625 * 0.07 * 69 / 365, 2)
    assert abs(a["profitOd"] - (a["odCost"] - a["discCost"])) < 1e-6 and abs(a["profitInv"] - (a["invBenefit"] - a["discCost"])) < 1e-6
    assert abs(a["effectiveRate"] - 0.0755) < 1e-9
    assert set(a["overrides"]) == {"amount", "avgEarlyDays"}
    # delay days and the loan rate flow through
    cfg["customers"]["a"]["delayDays"] = 10
    cfg["settings"] = {"loanRate": 12.0}
    b = row(build(cfg), "a")
    assert round(b["odCost"], 2) == round(894625 * 0.12 * 79 / 365, 2)
    assert abs(b["effectiveRate"] - 0.0755 * 69 / 79) < 1e-9
    # only AMT typed: early days stay what the bills give, everything is recomputed from the typed AMT
    c = row(build({"customers": {"a": {"rate": 9.1, "overrides": {"amount": 1000000}}}, "picked": ["i1"]}), "a")
    base = row(build({"customers": {"a": {"rate": 9.1}}, "picked": ["i1"]}), "a")
    assert c["amount"] == 1000000 and c["avgEarlyDays"] == base["avgEarlyDays"]
    assert round(c["discCost"], 2) == round(1000000 * 0.091 * base["avgEarlyDays"] / 365, 2)
    # clearing returns to the bills' own figures
    d = row(build({"customers": {"a": {"rate": 9.1, "overrides": {"amount": None}}}, "picked": ["i1"]}), "a")
    assert d["amount"] == base["amount"]


def test_override_validation():
    import pytest
    assert disc.validate_override("amount", "1,00,000") == 100000
    assert disc.validate_override("amount", "") is None
    for field, bad in (("amount", "-1"), ("amount", "abc"), ("bogus", "1"), ("avgEarlyDays", "99999"), ("profitOd", "5")):
        with pytest.raises(ValueError):
            disc.validate_override(field, bad)


def test_workbook_costing_dates_disc_from_one_date_benefits_from_another():
    c = d = None
    out = disc.cost_bill(894625, 7.55, 69, 0, 10.8, 7, 1000, benefit_days=118)       # LC row: due 25-Jan-2027, 17-Nov vs 29-Sep
    assert round(out["discCost"], 2) == 12768.63 and round(out["odCost"], 2) == 31235.89
    assert round(out["invBenefit"], 2) == 20245.49 and round(out["profitOd"], 2) == 18467.27
    cfg = {"customers": {"a": {"rate": 7.55, "delayDays": 0, "discDate": "2026-11-17", "benefitFrom": "2026-09-29"}}, "picked": ["i1"]}
    a = row(build(cfg), "a")
    b = a["bills"][-1]
    assert a["discDateCustom"] and a["benefitFromCustom"] and b["benefitDays"] == (date.fromisoformat(b["dueDate"]) - date(2026, 9, 29)).days
    plain = row(build({"customers": {"a": {"rate": 7.55}}, "picked": ["i1"]}), "a")["bills"][-1]
    assert plain["benefitDays"] == plain["earlyDays"] + 3 or plain["benefitDays"] == plain["earlyDays"] + row(build({"customers": {"a": {"rate": 7.55}}}), "a")["delayDays"]
