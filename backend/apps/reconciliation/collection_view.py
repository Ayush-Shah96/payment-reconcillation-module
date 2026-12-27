"""Payments > Payment Collection (administrators only): the bank collections the accounts team uploads, with the customer of
each one, that customer's open invoices (due and not yet due) and an Excel download.  READ ONLY: nothing here writes.

The figures are the credits of the uploaded bank statements (recon.receipt), without internal transfers and other excluded
lines, so they are current as soon as an upload finishes.
"""
from __future__ import annotations

import io
from datetime import date, datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy.orm import Session

from apps.reconciliation.matching import is_cheque
from core.common import _require_user, _rows, _upload_admin, business_today, get_db
from apps.reconciliation.banks import week_label
from apps.reconciliation.consolidated import CRORE, bank_code
from apps.reconciliation.store import TABLE, table_exists
from apps.reconciliation.document_types import invoice_document_type_sql
from apps.reports.os_reports import _with_values

router = APIRouter(tags=["Payments"])
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
COLUMNS = ["BANK", "Date", "Particulars", "UTR", "AMT", "IN CR", "Month", "Weekly", "TYPE", "CUSTOMER"]
# A credit split across customers is shown as its parts, never also as the whole.
COUNTED = 'r.excluded=false AND COALESCE(r."isSplitParent",false)=false'


def _day(v):
    return v.date() if isinstance(v, datetime) else v


def _parse(value: str) -> date | None:
    try:
        return date.fromisoformat(value) if value else None
    except ValueError:
        raise HTTPException(400, "Dates must be YYYY-MM-DD")


def collections(db, start: str = "", end: str = "") -> dict:
    """The rows between the two dates. With no dates: the month of the newest collection."""
    empty = {"rows": [], "start": start or None, "end": end or None, "lastDate": None, "lastUploaded": None}
    s, e = _parse(start), _parse(end)
    if not table_exists(db):
        return empty
    latest = _rows(db, f'SELECT MAX(r."receiptDate") AS d, MAX(r."createdAt") AS u FROM {TABLE} r WHERE {COUNTED}')[0]
    if not latest["d"]:
        return empty
    if not s and not e:
        e = _day(latest["d"])
        s = e.replace(day=1)
    s, e = s or date(2000, 1, 1), e or date(2100, 1, 1)
    found = _rows(db, f'''SELECT r.id, r."receiptDate" AS date, r.bank, r.particulars, r.utr, r.amount,
            COALESCE(r."paymentKind", r."receiptType", 'REGULAR') AS type, r."customerKey" AS "customerId",
            COALESCE(c.name, r."customerName") AS customer,
            EXISTS (SELECT 1 FROM recon.cheque q WHERE q."receiptId"=r.id) AS is_cheque
        FROM {TABLE} r LEFT JOIN public."Customer" c ON c.id = r."customerKey"
        WHERE {COUNTED} AND r."receiptDate" BETWEEN :s AND :e
        ORDER BY r."receiptDate" DESC, r.bank, r.amount DESC, r.id''', {"s": s, "e": e})
    rows = []
    for r in found:
        day = _day(r["date"])
        cheque = bool(r.get("is_cheque")) or is_cheque(r["particulars"], r["utr"])
        rows.append({"id": r["id"], "bank": bank_code(r["bank"]), "date": day.isoformat(), "particulars": r["particulars"] or "",
                     "utr": r["utr"] or "", "amount": float(r["amount"] or 0), "month": f"{day:%b}'{day:%y}", "weekly": week_label(day),
                     "type": "CHEQUE" if r["type"] == "REGULAR" and cheque else r["type"], "isCheque": cheque,
                     "customer": r["customer"] or "", "customerId": r["customerId"] or None})
    return {"rows": rows, "start": s.isoformat(), "end": e.isoformat(), "lastDate": _day(latest["d"]).isoformat(),
            "lastUploaded": latest["u"].isoformat() if latest["u"] else None}


def open_invoices(db, customer_ids: list[str]) -> list[dict]:
    """Every open invoice of these customers, due and not yet due, as of the latest outstanding upload."""
    if not customer_ids:
        return []
    today = business_today()
    out = []
    for r in _rows(db, f'''SELECT i."customerId" AS cid, c.name AS customer, i."invoiceNumber" AS number, i."invoiceDate" AS "invoiceDate",
            i."dueDate" AS "dueDate", i."invoiceAmount" AS amount, i."outstandingAmount" AS outstanding
            FROM public."Invoice" i JOIN public."Customer" c ON c.id = i."customerId"
            WHERE i."customerId" = ANY(:ids) AND i."isPaid"=false AND i."outstandingAmount" > 0
              AND {invoice_document_type_sql("i")}
            ORDER BY c.name, i."dueDate" NULLS LAST, i."invoiceNumber"''', {"ids": customer_ids}):
        due, issued = _day(r["dueDate"]), _day(r["invoiceDate"])
        days = (today - due).days if due else None          # negative: not yet due
        out.append({"customerId": r["cid"], "customer": r["customer"], "number": r["number"],
                    "invoiceDate": issued.isoformat() if issued else None, "dueDate": due.isoformat() if due else None,
                    "amount": float(r["amount"] or 0), "outstanding": float(r["outstanding"] or 0), "days": days,
                    "status": "No due date" if days is None else "Due" if days >= 0 else "Not due"})
    return out


# ---------- Excel ----------
def _sheet(ws, titles, widths):
    from openpyxl.styles import Alignment, Font, PatternFill
    ws.append(titles)
    for cell in ws[1]:
        cell.font, cell.fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="1F3864")
        cell.alignment = Alignment(horizontal="center", vertical="center")
    for letter, width in zip("ABCDEFGHIJ", widths):
        ws.column_dimensions[letter].width = width
    ws.freeze_panes = "A2"


def _write(ws, row, values, formats):
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
    for col, value in enumerate(values, 1):
        if isinstance(value, str):
            value = ILLEGAL_CHARACTERS_RE.sub("", value)
        cell = ws.cell(row=row, column=col, value=value)
        if isinstance(value, str) and value.startswith("="):     # text from a bank file is never a formula
            cell.data_type = "s"
        if col in formats:
            cell.number_format = formats[col]


def _invoice_sheet(ws, invoices):
    _sheet(ws, ["CUSTOMER", "INV NO", "INV DATE", "DUE DATE", "INV AMT", "OS AMT", "OVER DUE DAYS", "STATUS"], (44, 16, 13, 13, 17, 17, 16, 12))
    for n, i in enumerate(invoices, 2):
        _write(ws, n, [i["customer"], i["number"], date.fromisoformat(i["invoiceDate"]) if i["invoiceDate"] else None,
                       date.fromisoformat(i["dueDate"]) if i["dueDate"] else None, i["amount"], i["outstanding"], i["days"], i["status"]],
               {3: "dd-mmm-yyyy", 4: "dd-mmm-yyyy", 5: "#,##0.00", 6: "#,##0.00", 7: "0"})
    ws.auto_filter.ref = f"A1:H{max(len(invoices) + 1, 1)}"


def build_workbook(rows: list[dict], invoices: list[dict]) -> bytes:
    """Sheet1 is laid out like the accounts team's own collection workbook, plus the customer; then the open invoices."""
    from openpyxl import Workbook
    from openpyxl.styles import Font

    wb = Workbook()
    ws = wb.active
    ws.title = "Sheet1"
    _sheet(ws, COLUMNS, (9, 13, 70, 24, 17, 13, 9, 11, 14, 44))
    results = {}
    for n, r in enumerate(sorted(rows, key=lambda x: (x["date"], x["bank"])), 2):
        type_label = f'{r["type"]} / CHEQUE' if r.get("isCheque") and r["type"] != "CHEQUE" else r["type"]
        _write(ws, n, [r["bank"], date.fromisoformat(r["date"]), r["particulars"], r["utr"] or None, r["amount"], None,
                       r["month"], r["weekly"], type_label, r["customer"] or None],
               {2: "dd-mmm-yyyy", 5: "#,##0.00", 6: "0.0000000"})
        ws.cell(row=n, column=6, value=f"=E{n}/{CRORE}")
        results[f"F{n}"] = r["amount"] / CRORE
    last = len(rows) + 1
    total = last + 2                                             # one blank row before the totals, as in their file
    ws.cell(row=total, column=1, value="TOTAL").font = Font(bold=True)
    amount = sum(r["amount"] for r in rows)
    for col, letter, value, fmt in ((5, "E", amount, "#,##0.00"), (6, "F", amount / CRORE, "0.0000000")):
        cell = ws.cell(row=total, column=col, value=f"=SUM({letter}2:{letter}{max(last, 2)})")
        cell.font, cell.number_format = Font(bold=True), fmt
        results[f"{letter}{total}"] = value
    ws.auto_filter.ref = f"A1:J{max(last, 1)}"
    _invoice_sheet(wb.create_sheet("Open Invoices"), invoices)
    buf = io.BytesIO()
    wb.save(buf)
    return _with_values(buf.getvalue(), {1: results})


def _file(body: bytes, name: str) -> Response:
    return Response(body, media_type=XLSX, headers={"Content-Disposition": f'attachment; filename="{name}"'})


# ---------- API (GET only) ----------
@router.get("/payment-collection")
def listing(start: str = "", end: str = "", db: Session = Depends(get_db), user=Depends(_require_user)):
    _upload_admin(user)
    return collections(db, start, end)


@router.get("/payment-collection/invoices")
def invoices(customer_id: str = Query(..., alias="customerId"), db: Session = Depends(get_db), user=Depends(_require_user)):
    _upload_admin(user)
    return {"invoices": open_invoices(db, [customer_id])}


@router.get("/payment-collection/download")
def download(start: str = "", end: str = "", bank: str = "", kind: str = Query("", alias="type"), q: str = "",
             company: str = "", utr: str = "", customer_id: str = Query("", alias="customerId"),
             db: Session = Depends(get_db), user=Depends(_require_user)):
    """With ``customerId``: that customer's open invoices. Otherwise the collections as filtered on screen."""
    _upload_admin(user)
    if customer_id:
        from openpyxl import Workbook
        wb = Workbook()
        wb.active.title = "Open Invoices"
        _invoice_sheet(wb.active, open_invoices(db, [customer_id]))
        buf = io.BytesIO()
        wb.save(buf)
        return _file(buf.getvalue(), "Open_Invoices.xlsx")
    data = collections(db, start, end)
    needle = q.strip().lower()
    rows = [r for r in data["rows"] if (not bank or r["bank"] == bank) and
            (not kind or (not r["customerId"] if kind == "UNMATCHED" else (r["type"] == "CHEQUE" or r["isCheque"] if kind == "CHEQUE" else r["type"] == kind)))
            and (not company or (r["customer"] or "Not matched") == company)
            and (not utr or (r["utr"] or "No UTR") == utr)
            and (not needle or needle in f'{r["customer"] or "not matched"} {r["particulars"]} {r["utr"]}'.lower())]
    if not rows:
        raise HTTPException(404, "There are no collections for this choice.")
    ids = sorted({r["customerId"] for r in rows if r["customerId"]})
    return _file(build_workbook(rows, open_invoices(db, ids)), f'Payment_Collection_{data["start"]}_to_{data["end"]}.xlsx')
