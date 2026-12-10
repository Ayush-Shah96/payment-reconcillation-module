"""Excel builders for the Reconcillation / Payments tabs (pure: no database, no web framework).

* ``build_consolidated_workbook`` - the accounts team's consolidated credit statement, in the same layout as the workbook they
  keep by hand: BANK | Date | Particulars | UTR | AMT | IN CR | Month | Weekly | TYPE, a blank row, then a TOTAL row.
* ``build_statement_workbook``    - the Payments > Bank Statement table: BANK | TRANSACTION ID | DATE | UTR / REMARK |
  WITHDRAWAL AMOUNT | DEPOSIT AMOUNT | BALANCE INR.
"""
from __future__ import annotations

from io import BytesIO

from apps.reconciliation.banks import BANK_LABEL, week_label

CONSOLIDATED_COLUMNS = ["BANK", "Date", "Particulars", "UTR", "AMT", "IN CR", "Month", "Weekly", "TYPE"]
STATEMENT_COLUMNS = ["BANK", "TRANSACTION ID", "DATE", "UTR / REMARK", "WITHDRAWAL AMOUNT", "DEPOSIT AMOUNT", "BALANCE INR"]
_CODE_BY_LABEL = {label: code for code, label in BANK_LABEL.items()}
CRORE = 10_000_000


def bank_code(label: str | None) -> str:
    """'YES BANK' -> 'YES' (the short names used in the consolidated file); unknown labels are kept as they are."""
    return _CODE_BY_LABEL.get(str(label or "").strip().upper(), str(label or "").strip().upper())


def utr_or_remark(utr: str | None, particulars: str | None) -> str:
    """One cell holding the remark, with the UTR in front when the remark does not already contain it."""
    text = (particulars or "").strip()
    utr = (utr or "").strip()
    if utr and utr.upper() not in text.upper():
        return f"{utr} | {text}" if text else utr
    return text


def _number(value):
    return None if value is None else float(value)


def build_consolidated_workbook(rows: list[dict]) -> bytes:
    """rows: [{bank, date, particulars, utr, amount, type}] already filtered (credits only, internal ones removed) and ordered."""
    from openpyxl import Workbook
    from openpyxl.styles import Font

    wb = Workbook()
    ws = wb.active
    ws.title = "Sheet1"
    ws.append(CONSOLIDATED_COLUMNS)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    for n, r in enumerate(rows, start=2):
        day = r["date"]
        ws.append([bank_code(r["bank"]), day, r["particulars"], r.get("utr") or None, _number(r["amount"]), f"=E{n}/{CRORE}",
                   f"{day:%b}'{day:%y}", week_label(day), r.get("type") or "REGULAR"])
        ws.cell(row=n, column=2).number_format = "dd-mmm-yyyy"
        ws.cell(row=n, column=5).number_format = "#,##0.00"
        ws.cell(row=n, column=6).number_format = "0.0000000"
    last = len(rows) + 1
    total_row = last + 2                       # the sample leaves one blank row before the totals
    ws.cell(row=total_row, column=1, value="TOTAL").font = Font(bold=True)
    for col, letter in ((5, "E"), (6, "F")):
        cell = ws.cell(row=total_row, column=col, value=f"=SUM({letter}2:{letter}{max(last, 2)})")
        cell.font = Font(bold=True)
        cell.number_format = "#,##0.00" if col == 5 else "0.0000000"
    for letter, width in zip("ABCDEFGHI", (9, 13, 62, 26, 17, 12, 9, 10, 13)):
        ws.column_dimensions[letter].width = width
    ws.freeze_panes = "A2"
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def build_statement_workbook(rows: list[dict]) -> bytes:
    """rows: [{bank, txnId, date, utr, particulars, withdrawal, deposit, balance}] in display order."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    wb = Workbook()
    ws = wb.active
    ws.title = "Bank Statement"
    ws.append(STATEMENT_COLUMNS)
    for cell in ws[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="1F3864")
        cell.alignment = Alignment(horizontal="center", wrap_text=True)
    for n, r in enumerate(rows, start=2):
        ws.append([bank_code(r["bank"]), r.get("txnId") or "", r["date"], utr_or_remark(r.get("utr"), r.get("particulars")),
                   _number(r.get("withdrawal")), _number(r.get("deposit")), _number(r.get("balance"))])
        ws.cell(row=n, column=3).number_format = "dd-mmm-yyyy"
        for col in (5, 6, 7):
            ws.cell(row=n, column=col).number_format = "#,##0.00"
    last = len(rows) + 1
    total_row = last + 2
    ws.cell(row=total_row, column=1, value="TOTAL").font = Font(bold=True)
    for col, letter in ((5, "E"), (6, "F")):               # a running balance is not summed
        cell = ws.cell(row=total_row, column=col, value=f"=SUM({letter}2:{letter}{max(last, 2)})")
        cell.font = Font(bold=True)
        cell.number_format = "#,##0.00"
    for letter, width in zip("ABCDEFG", (9, 22, 13, 70, 20, 20, 20)):
        ws.column_dimensions[letter].width = width
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:G{max(last, 1)}"
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()
