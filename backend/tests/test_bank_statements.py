"""Bank-statement parsing: detection from contents, credits only, ZIP intake, rules."""
import io
import zipfile
from datetime import date
from decimal import Decimal

import openpyxl

from apps.reconciliation import banks


def yes_grid():
    return [["Account Statement"], [],
            ["Transaction Date", "Value Date", "Description", "Debit/Credit", "Transaction Amount", "Balance"],
            ["07/12/2026", "07/12/2026", "RTGS-HDFCR52026-GUJARAT FLUOROCHEMICALS LTD-CHEMNINE", "C", "1,25,000.50", "9"],
            ["07/12/2026", "07/12/2026", "NEFT TO VENDOR", "D", "5,000.00", "9"],
            ["08-12-2026", "", "IMPS FROM X", "C", "2000", "9"]]


def kotak_grid():
    return [["Sl. No.", "Transaction Date", "Narration", "Chq/Ref No", "Amount", "Dr / Cr", "Balance", "Dr / Cr"],
            [1, "07-12-2026", "NEFT-AXISP0012-ASIAN PAINTS LIMITED-CHEMNINE", "UTRK1", "5,00,000.00", "CR", "1,00,00,000.00", "DR"],
            [2, "07-12-2026", "TO VENDOR", "R2", "100", "DR", "50", "CR"],       # debit although the balance flag says CR
            [3, "07-12-2026", "CASH DEPOSIT", "R3", "700", "CR", "50", "DR"]]


def rbl_grid():
    return [["RBL Bank statement"], ["Transaction Date", "Value Date", "Transaction Details", "Chq No", "Withdrawl Amt", "Deposit Amt", "Balance"],
            [date(2026, 12, 7), None, "NEFT-PIDILITE INDUSTRIES LTD", "", "", 250000.0, 5],
            [date(2026, 12, 7), None, "CHQ ISSUED", "", 9000.0, "", 5]]


def icici_grid():
    return [["Detailed Statement"], ["Account No: 123"], ["S No.", "Value Date", "Transaction Date", "Transaction Remarks", "Withdrawal Amt (INR)", "Deposit Amt (INR)", "Balance (INR)"],
            [1, "07/Dec/2026", "07/Dec/2026", "RTGS/UTIB1234/GRASIM INDUSTRIES LTD", None, "4,59,30,000.00", 1],
            [2, "07/Dec/2026", "07/Dec/2026", "BIL/ELEC", "1,000.00", None, 1]]


def hsbc_grid():
    return [["Account name", "Account number", "Transaction date", "Transaction narrative", "Debit amount", "Credit amount"],
            ["CHEMNINE", "1", date(2026, 12, 7), "RTGS DR REDDYS LABORATORIES", None, "7,50,000.00"],
            ["CHEMNINE", "1", date(2026, 12, 7), "FEE", "10.00", None]]


def test_detects_each_bank_from_contents_not_names():
    assert banks.detect_bank(yes_grid())[0] == "YES"
    assert banks.detect_bank(kotak_grid())[0] == "KOTAK"
    assert banks.detect_bank(rbl_grid())[0] == "RBL"
    assert banks.detect_bank(icici_grid())[0] == "ICICI"
    assert banks.detect_bank(hsbc_grid())[0] == "HSBC"
    assert banks.detect_bank([["a", "b"], [1, 2]]) == (None, None)


def test_credits_only_and_standardised():
    yes = banks.parse_statement(yes_grid())
    assert [c["amount"] for c in yes["credits"]] == [Decimal("125000.50"), Decimal("2000.00")]
    assert yes["credits"][0]["date"] == date(2026, 12, 7) and yes["credits"][1]["date"] == date(2026, 12, 8)
    assert yes["credits"][0]["bank"] == "YES BANK" and "GUJARAT FLUOROCHEMICALS" in yes["credits"][0]["particulars"]

    kotak = banks.parse_statement(kotak_grid())                      # first Dr / Cr describes the transaction
    assert [c["amount"] for c in kotak["credits"]] == [Decimal("500000.00"), Decimal("700.00")]
    assert kotak["credits"][0]["utr"] == "UTRK1"

    assert [c["amount"] for c in banks.parse_statement(rbl_grid())["credits"]] == [Decimal("250000.00")]
    icici = banks.parse_statement(icici_grid())["credits"]
    assert [c["amount"] for c in icici] == [Decimal("45930000.00")] and icici[0]["date"] == date(2026, 12, 7)   # lakh commas, 07/Dec/2026
    hsbc = banks.parse_statement(hsbc_grid())["credits"]
    assert [c["amount"] for c in hsbc] == [Decimal("750000.00")]


def test_dates_and_amounts():
    assert banks.to_date("07/Dec/2026") == date(2026, 12, 7)
    assert banks.to_date("7-Dec-26") == date(2026, 12, 7)
    assert banks.to_date(46363) == date(2026, 12, 7)
    assert banks.to_date("garbage") is None and banks.to_date("07/12/0026") is None
    assert banks.to_amount("1,23,456.50") == Decimal("123456.50") and banks.to_amount("") is None and banks.to_amount("-5") == Decimal("-5.00")


def test_zip_intake_and_wrong_dimension_xlsx():
    from apps.uploads.routes import _read_spreadsheet_raw
    wb = openpyxl.Workbook()
    ws = wb.active
    for row in icici_grid():
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    # make the worksheet claim a one-cell dimension, as the ICICI export does
    src = zipfile.ZipFile(io.BytesIO(buf.getvalue()))
    fixed = io.BytesIO()
    with zipfile.ZipFile(fixed, "w") as out:
        for item in src.infolist():
            data = src.read(item)
            if item.filename == "xl/worksheets/sheet1.xml":
                import re
                data = re.sub(rb'<dimension ref="[^"]*"', b'<dimension ref="A1"', data)
            out.writestr(item, data)
    icici_xlsx = fixed.getvalue()
    grid = _read_spreadsheet_raw("a.xlsx", icici_xlsx)
    assert len(grid) >= 5                                              # not just one empty row
    csv_bytes = "\n".join(",".join(str(c) for c in r) for r in [["Transaction Date", "Description", "Debit/Credit", "Transaction Amount"], ["07/12/2026", "X", "C", "10"]]).encode()
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("Account Statement/yes_0712.csv", csv_bytes)
        z.writestr("Account Statement/icici.xlsx", icici_xlsx)
        z.writestr("__MACOSX/._icici.xlsx", b"x")
    files = banks.expand_uploads([("Account Statement.zip", archive.getvalue()), ("plain.xlsx", icici_xlsx)])
    assert sorted(n for n, _ in files) == ["icici.xlsx", "plain.xlsx", "yes_0712.csv"]      # workbook zips are not unpacked
    parsed = banks.parse_statement(grid)
    assert parsed["bank"] == "ICICI" and len(parsed["credits"]) == 1


def test_rules_start_empty_and_match_by_text_or_regex():
    assert banks.classify("ANYTHING", banks.clean_rules(None)) == (None, "REGULAR")
    rules = banks.clean_rules({"exclude": ["own transfer", "re:^LOAN\\s+\\d+"], "discountingPayers": "C2FO\nKANSAI NEROLAC"})
    assert banks.classify("NEFT Own  Transfer to X", rules) == ("own transfer", "REGULAR")
    assert banks.classify("LOAN 12345 DRAWDOWN", rules)[0] == "re:^LOAN\\s+\\d+"
    assert banks.classify("RTGS KANSAI NEROLAC PAINTS", rules) == (None, "DISCOUNTING")
    assert banks.week_label(date(2026, 12, 8)) == "07 TO 13"
