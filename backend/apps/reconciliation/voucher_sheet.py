"""The voucher, laid out exactly like the accounts team's own voucher sheet: one block per bank credit.

    date      | SALESMAN   | CHEMNINE | YES BANK   | RTGS dd.mm.yy
    CD NO     | PARTY NAME | BILL NO  | BILL DATE  | BILL AMT | 01 % TDS ON AMOUNT | TDS DEDUCTED | RTGS RECD AMT
    ...one line per bill...                                                        TOTAL          | =SUM

A payment that names no bill (ON ACC) uses the sheet's shorter form without BILL DATE. "01 % TDS ON AMOUNT" is the taxable value
(bill x 100 / 118) and TDS DEDUCTED is 0.1% of it, kept as formulas as the team writes them. A NOTE column is added to a block
only when the salesman wrote a note. ``blocks`` describes the sheet once; the Excel file and the email both draw from it.
"""
from __future__ import annotations

from io import BytesIO

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, Side

from apps.reconciliation import matching
from apps.reconciliation.store import CHEQUE, num, rows_of

COMPANY = "CHEMNINE"
# Column widths of the team's sheet.
WIDTHS = {"A": 16.86, "B": 54.14, "C": 65.29, "D": 20.14, "E": 35.43, "F": 35.43, "G": 35.43, "H": 26.0, "I": 26.0}
_THIN = Side(style="thin")
_BOX = Border(left=_THIN, right=_THIN, top=_THIN, bottom=_THIN)
_CENTER = Alignment(horizontal="center", vertical="center")


def _safe(value) -> str:
    """Text typed by people or taken from a bank narration must never open as a formula."""
    s = str(value or "")
    return "'" + s if s[:1] in ("=", "+", "-", "@", "\t", "\r") else s


def _taxable(extra: dict):
    raw = next((extra.get(k) for k in ("Taxable Value", "Taxable Amount", "Assessable Value") if extra.get(k)), None)
    try:
        return float(raw) if raw else None
    except (TypeError, ValueError):
        return None


def _bill_line(a: dict, inv: dict) -> dict:
    """BILL DATE, BILL AMT, taxable value, TDS and the amount received for one bill. The amount received is always the real one."""
    paid, bill = num(a["amount"]), num(inv.get("bill"))
    given = _taxable(inv.get("extra") or {})
    base = given if given is not None else (bill * 100 / 118 if bill else None)
    tds = base * matching.TDS_RATE if base else None
    line = {"billNo": a["number"], "billDate": inv.get("inv_date"), "billAmt": bill or None, "taxable": None, "tds": None, "received": paid,
            "formula": False, "given": given is not None, "note": a.get("note")}
    if bill and tds:
        line["taxable"] = base              # always shown, as on the team's sheet; TDS only when it was actually deducted
        short = round(bill - paid, 2)
        if abs(short - tds) <= 1:                   # paid in full less TDS: the sheet's own formulas
            line.update(taxable=base, tds=tds, formula=True)
        elif 1 < short <= bill * matching.TDS_RATE + 1:      # a slightly different TDS figure: show what was actually short
            line.update(taxable=base, tds=short)
    return line


def blocks(db, receipts: list[dict], allocations: dict[str, list[dict]]) -> list[dict]:
    receipt_ids = [r["id"] for r in receipts]
    # A cheque can be identified from the Cheque Entries register even when
    # the bank narration itself contains only a clearing / deposit reference.
    # Carry that classification into the voucher sent by Sales to Accounts.
    cheque_receipts = {r["rid"] for r in rows_of(db, f'''SELECT DISTINCT "receiptId" AS rid FROM {CHEQUE}
            WHERE "receiptId" = ANY(:ids)''', {"ids": receipt_ids})} if receipt_ids else set()
    invoice_ids = [a["iid"] for r in receipts for a in allocations.get(r["id"], [])]
    invoices = {r["id"]: r for r in rows_of(db, '''SELECT id, "invoiceDate" AS inv_date, "invoiceAmount" AS bill, "extraFields" AS extra
            FROM public."Invoice" WHERE id = ANY(:ids)''', {"ids": invoice_ids})}
    codes = {str(r["cid"]): r["code"] for r in rows_of(db, '''SELECT DISTINCT ON ("customerId") "customerId" AS cid, "extraFields"->>'Customer Code' AS code
            FROM public."Invoice" WHERE "customerId" = ANY(:ids) AND COALESCE("extraFields"->>'Customer Code','') <> ''
            ORDER BY "customerId", "invoiceDate" DESC NULLS LAST''', {"ids": [str(r["ck"]) for r in receipts]})}
    out = []
    for receipt in receipts:
        day = receipt["d"].strftime("%d.%m.%y")
        cheque = receipt["id"] in cheque_receipts or matching.is_cheque(receipt.get("particulars"), receipt.get("utr"))
        bank = str(receipt["bank"] or "").upper()
        lines = [_bill_line(a, invoices.get(a["iid"], {})) for a in allocations.get(receipt["id"], [])]
        left = round(num(receipt["amount"]) - sum(x["received"] for x in lines), 2)
        if left > 0.004 and (receipt.get("on_account") or not lines):
            label = f"ON ACC {receipt['on_account']}" if receipt.get("on_account") else "ON ACC"
            lines.append({"billNo": label, "billDate": None, "billAmt": left, "taxable": None, "tds": None, "received": left,
                          "formula": False, "given": False, "note": receipt.get("on_account_note"), "onAccount": True})
        code = codes.get(str(receipt["ck"]))
        out.append({"head": [day, str(receipt["salesman"] or "").upper(), COMPANY, bank if "BANK" in bank else f"{bank} BANK".strip(),
                             f"{'CHQ' if cheque else 'RTGS'} {day}"],
                    "code": int(code) if str(code or "").isdigit() else code or None,
                    "party": str(receipt["cname"] or "").upper(), "lines": lines,
                    "hasBills": any(not x.get("onAccount") for x in lines), "hasNotes": any(x.get("note") for x in lines),
                    "total": round(sum(x["received"] for x in lines), 2)})
    return out


def columns(block: dict) -> list[str]:
    cols = ["CD NO", "PARTY NAME", "BILL NO", "BILL DATE", "BILL AMT", "01 % TDS ON AMOUNT", "TDS DEDUCTED", "RTGS RECD AMT"]
    if not block["hasBills"]:
        cols.remove("BILL DATE")
    return cols + (["NOTE"] if block["hasNotes"] else [])


def as_json(block: dict) -> dict:
    """The same block with plain values, for the email."""
    return {**block, "columns": columns(block),
            "lines": [{**x, "billDate": x["billDate"].strftime("%d-%m-%y") if x["billDate"] else None} for x in block["lines"]]}


def build(db, receipts: list[dict], allocations: dict[str, list[dict]]) -> bytes:
    book = Workbook()
    sheet = book.active
    sheet.title = "Sheet1"
    for letter, width in WIDTHS.items():
        sheet.column_dimensions[letter].width = width
    row_no = 1

    def cell(col, value, bold=False, fmt=None, font="Calibri"):
        c = sheet.cell(row=row_no, column=col, value=value)
        c.border, c.alignment = _BOX, _CENTER
        c.font = Font(name=font, size=12, bold=bold)
        if fmt and value is not None:
            c.number_format = fmt
        sheet.row_dimensions[row_no].height = 15.75
        return c

    for block in blocks(db, receipts, allocations):
        for col, value in enumerate(block["head"], start=1):
            cell(col, _safe(value), bold=True)
        row_no += 1
        names = columns(block)
        for col, value in enumerate(names, start=1):
            cell(col, value, bold=True)
        row_no += 1
        at = {name: i + 1 for i, name in enumerate(names)}
        letter = {name: chr(64 + i) for name, i in at.items()}
        first = row_no
        for line in block["lines"]:
            bill = not line.get("onAccount")
            code = block["code"] if isinstance(block["code"], int) else _safe(block["code"]) or None
            cell(at["CD NO"], code)
            cell(at["PARTY NAME"], _safe(block["party"]))
            cell(at["BILL NO"], _safe(line["billNo"]), font="Arial" if bill else "Calibri")
            if "BILL DATE" in at:
                cell(at["BILL DATE"], line["billDate"], fmt="mm-dd-yy", font="Arial")
            cell(at["BILL AMT"], line["billAmt"], fmt="#,##0" if bill else "#,##0.00", font="Arial" if bill else "Calibri")
            taxable, tds, received = line["taxable"], line["tds"], line["received"]
            if taxable is not None and not line["given"]:
                taxable = f'=+{letter["BILL AMT"]}{row_no}*100/118'
            if line["formula"]:
                tds = f'=+{letter["01 % TDS ON AMOUNT"]}{row_no}*0.1%'
                received = f'=+{letter["BILL AMT"]}{row_no}-{letter["TDS DEDUCTED"]}{row_no}'
            cell(at["01 % TDS ON AMOUNT"], taxable, fmt="0")
            cell(at["TDS DEDUCTED"], tds, fmt="0")
            cell(at["RTGS RECD AMT"], received, fmt="#,##0" if bill else "#,##0.00")
            if "NOTE" in at:
                cell(at["NOTE"], _safe(line.get("note")) or None)
            row_no += 1
        if len(block["lines"]) > 1:
            total = letter["RTGS RECD AMT"]
            cell(at["RTGS RECD AMT"] - 1, "TOTAL", bold=True)
            cell(at["RTGS RECD AMT"], f"=SUM({total}{first}:{total}{row_no - 1})", fmt="#,##0")
            row_no += 1
        row_no += 1                                  # one empty line between vouchers

    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    out = BytesIO()
    book.save(out)
    return out.getvalue()
