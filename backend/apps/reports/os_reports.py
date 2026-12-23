"""Master Data > Reports (administrators only): the salesman-wise outstanding workbooks (due and not yet due) and the exposure sheet.

The outstanding workbooks are built afresh from the invoices of the newest upload, in the look of the team's own workbook.
In the workbook the overdue days are formulas on the date in cell J1 of the first sheet (negative: not yet due), so
changing that date updates every sheet, the Due / Not Due split of the Exposure sheet included.
The upload before it can be downloaded too: its open balances are read from the daily outstanding ledger.
The delay baseline is a fixed reference file (weighted_delay_baseline.xlsx, next to this module): replace the file to update it.
"""
from __future__ import annotations

import io
import re
import zipfile
from copy import copy
from datetime import date, datetime
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy.orm import Session

from apps.analytics.outstanding_ledger import invoice_key, table_exists
from apps.analytics.payment_days import normalize_customer_name
from apps.customers import master as M
from apps.customers.salesman_alias import NONE_LABEL, SALESMEN, canonical
from apps.legacy_api.common import _json, _require_user, _rows, _setting, _upload_admin, get_db

router = APIRouter(tags=["Reports"])
TEMPLATE = Path(__file__).with_name("os_template.xlsx")
BASELINE = Path(__file__).with_name("weighted_delay_baseline.xlsx")


def _day(v) -> date | None:
    return v.date() if isinstance(v, datetime) else v


def upload_date(db) -> date:
    """The date of the newest outstanding file: every report is as on that day."""
    rows = _rows(db, 'SELECT "asOn" FROM public."Snapshot" WHERE "isActive" ORDER BY "uploadedAt" DESC LIMIT 1')
    if not rows:
        raise HTTPException(404, "No outstanding file has been uploaded yet.")
    return _day(rows[0]["asOn"])


INVOICES = '''SELECT i."customerId" AS cid, c.name AS customer, i."invoiceNumber" AS number, i."invoiceDate" AS "invoiceDate",
    i."dueDate" AS "dueDate", i."invoiceAmount" AS amount, i."outstandingAmount" AS os, i."creditPeriod" AS terms, i."extraFields" AS extra
    FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId" '''


def _line(customer, number, invoice_date, due, amount, os_amount, terms, extra) -> dict:
    extra = _json(extra, {}) or {}
    due, invoice_date = _day(due), _day(invoice_date)
    terms = int(terms or 0) or ((due - invoice_date).days if due and invoice_date else 0) or "(blank)"
    return {"customer": customer, "number": number, "invoiceDate": invoice_date, "due": due, "amount": float(amount or 0),
            "os": float(os_amount or 0), "terms": terms, "item": str(extra.get("Item Description") or "")}


def open_lines(db) -> list[dict]:
    """Every invoice that is open now."""
    rows = _rows(db, INVOICES + 'WHERE i."isPaid"=false AND c."isPaid"=false ORDER BY i."invoiceDate", i."invoiceNumber"')
    return [_line(r["customer"], r["number"], r["invoiceDate"], r["dueDate"], r["amount"], r["os"], r["terms"], r["extra"]) for r in rows]


def previous_date(db, as_on: date) -> date | None:
    """The upload day before the newest one, if the ledger holds it."""
    if not table_exists(db):
        return None
    rows = _rows(db, 'SELECT MAX("asOn") AS d FROM public."OutstandingLedger" WHERE "asOn" < :d', {"d": as_on})
    return _day(rows[0]["d"]) if rows and rows[0]["d"] else None


def lines_on(db, day: date) -> list[dict]:
    """Every invoice that was open in the upload of ``day``: the balance and due date as that file had them, the other
    details (invoice date, amount, terms, item) from the invoice itself."""
    ledger = _rows(db, '''SELECT l."customerId" AS cid, COALESCE(c.name, l."customerName") AS customer, l."invoiceKey" AS ikey,
        l."invoiceNumber" AS number, l."dueDate" AS due, l.outstanding AS os
        FROM public."OutstandingLedger" l LEFT JOIN public."Customer" c ON c.id=l."customerId" WHERE l."asOn"=:d''', {"d": day})
    details = {}
    for r in _rows(db, INVOICES + '''WHERE i."customerId" IN (SELECT "customerId" FROM public."OutstandingLedger" WHERE "asOn"=:d)
                    ORDER BY i."updatedAt"''', {"d": day}):
        details[(str(r["cid"]), invoice_key(r["number"]))] = r
    out = []
    for r in ledger:
        d = details.get((str(r["cid"]), r["ikey"])) or {}
        out.append(_line(r["customer"], r["number"], d.get("invoiceDate"), r["due"], d.get("amount"), r["os"], d.get("terms"), d.get("extra")))
    out.sort(key=lambda x: (x["invoiceDate"] or date.min, str(x["number"])))
    return out


def assign(db, lines: list[dict]) -> list[str]:
    """Puts the Customer Master's salesman and reviewer on every line; returns the reviewers the master names."""
    index = M.lookup(db)
    for l in lines:
        m = index.get(normalize_customer_name(l["customer"])) or {}
        name = str(m.get("salesman") or "").strip()
        l["salesman"] = (canonical(name) or name) if name else NONE_LABEL
        l["reviewer"] = str(m.get("reviewer") or "").strip()
    names = {}
    for m in index.values():
        v = str(m.get("reviewer") or "").strip()
        if v:
            names.setdefault(v.lower(), v)
    return sorted(names.values(), key=str.lower)


def by_salesman_customer(lines: list[dict], as_on: date, reviewer: str = "") -> dict[str, dict[str, list[dict]]]:
    """{salesman: {customer: [every open invoice, due or not yet due, oldest first]}}.
    ``days`` is the number of days overdue: negative for an invoice not yet due, empty when there is no due date."""
    out: dict[str, dict[str, list[dict]]] = {}
    for l in lines:
        if l["os"] <= 0 or (reviewer and l["reviewer"].lower() != reviewer.lower()):
            continue
        days = (as_on - l["due"]).days if l["due"] else None
        out.setdefault(l["salesman"], {}).setdefault(l["customer"], []).append({**l, "days": days})
    for customers in out.values():
        for invoices in customers.values():
            invoices.sort(key=lambda x: x["invoiceDate"] or date.min)
    return dict(sorted(out.items(), key=lambda kv: _sheet_order(kv[0])))


def _sheet_order(salesman: str):
    """The order of the sheets in the workbook the team already uses; others follow by name, Unassigned last."""
    usual = ["AARTI-BULK", "AMIT-BULK", "SAMIK-BULK", "RAGINI-BULK"]
    return (salesman == NONE_LABEL, usual.index(salesman) if salesman in usual else len(usual), salesman.lower())


def exposure(lines: list[dict], as_on: date) -> list[dict]:
    by: dict[str, dict] = {}
    for l in lines:
        x = by.setdefault(l["customer"], {"customer": l["customer"], "due": 0.0, "notDue": 0.0})
        x["due" if l["due"] and l["due"] <= as_on else "notDue"] += l["os"]
    for x in by.values():
        x["total"] = x["due"] + x["notDue"]
    return sorted(by.values(), key=lambda x: (-x["total"], x["customer"]))


# ---------- Excel ----------
# column widths that differ from the template on a salesman's own sheet
WIDTHS = {'AMIT-BULK': {'A': 49.85546875, 'C': 42.85546875}, 'SAMIK-BULK': {'A': 44.42578125, 'D': 7.7109375}, 'RAGINI-BULK': {'C': 42.85546875}}


def _sheet_title(name: str, used: set) -> str:
    base = re.sub(r"[\[\]:*?/\\]", " ", re.sub(r"[\s-]*BULK$", "", name, flags=re.I)).strip()[:28] or "Sheet"
    title, n = base, 2
    while title.lower() in used:
        title, n = f"{base} {n}", n + 1
    used.add(title.lower())
    return title


def _heading(salesman: str) -> str:
    """The name in the top corner, written as the team writes it ("AARTI KATKE- BULK")."""
    others = SALESMEN.get(salesman, ("", ()))[1]
    return others[0] if others and "BULK" in others[0].upper() else salesman


def _quoted(title: str) -> str:
    return "'" + title.replace("'", "''") + "'"


def _with_values(body: bytes, values: dict[int, dict[str, object]]) -> bytes:
    """openpyxl saves formulas without their results, so a file opened in Protected View or previewed on a phone would show
    empty cells. This writes the result beside each formula. ``values`` is {sheet number (1 first): {cell: result}}."""
    def fill(xml: str, cells: dict) -> str:
        def one(m):
            v = cells.get(m["ref"])
            if v is None:
                return m[0]
            attrs = re.sub(r' t="[^"]*"', "", m["attrs"])
            if isinstance(v, str):
                attrs, v = attrs + ' t="str"', v.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            return f'<c r="{m["ref"]}"{attrs}><f>{m["f"]}</f><v>{v}</v></c>'
        return re.sub(r'<c r="(?P<ref>[A-Z]+[0-9]+)"(?P<attrs>[^>]*)><f>(?P<f>[^<]*)</f><v\s*(?:/>|></v>)</c>', one, xml)

    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(body)) as src, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
        for item in src.infolist():
            data = src.read(item.filename)
            m = re.fullmatch(r"xl/worksheets/sheet(\d+)\.xml", item.filename)
            if m and int(m[1]) in values:
                data = fill(data.decode("utf-8"), values[int(m[1])]).encode("utf-8")
            dst.writestr(item, data)
    return out.getvalue()


def build_workbook(company: str, as_on: date, by_salesman: dict, expo: list[dict]) -> bytes:
    """Fills os_template.xlsx, which holds the look of the team's own workbook: one example of every kind of row."""
    from openpyxl import load_workbook
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE

    wb = load_workbook(TEMPLATE)
    proto, expo_ws = wb["SALESMAN"], wb["EXPOSURE"]
    looks = [[copy(proto.cell(r, c)._style) for c in range(1, 11)] for r in (3, 4, 5)]     # invoice, customer total, grand total
    rules = [rule for rng in proto.conditional_formatting for rule in rng.rules]
    total_expo = {x["customer"]: x["total"] / 1e7 for x in expo}
    company_expo = sum(total_expo.values())

    def put(ws, row, col, value, look=None):
        if isinstance(value, str):
            value = ILLEGAL_CHARACTERS_RE.sub("", value)
        c = ws.cell(row=row, column=col)
        c.value = value
        if isinstance(value, str) and value.startswith("="):     # names from uploaded files are text, never formulas
            c.data_type = "s"
        if look is not None:
            c._style = copy(look)

    used: set = set()
    serial = (as_on - date(1899, 12, 30)).days       # the date as Excel stores it
    master = ""                                      # the date cell every other sheet follows
    results: dict[str, dict[str, object]] = {}       # sheet -> cell -> result of its formula
    sheet_of: dict[str, str] = {}                    # customer -> the sheet holding its invoices

    def formula(ws, ref, text, result, look=None):
        c = ws[ref]
        c.value = text
        if look is not None:
            c._style = copy(look)
        results.setdefault(ws.title, {})[ref] = result

    for salesman, customers in by_salesman.items():
        ws = wb.copy_worksheet(proto)
        ws.title = _sheet_title(salesman, used)
        for column, width in WIDTHS.get(salesman, {}).items():
            ws.column_dimensions[column].width = width
        put(ws, 1, 1, _heading(salesman))
        put(ws, 1, 2, f"{company} OUTSTANDING AS ON ")
        if master:
            formula(ws, "J1", f"={master}", serial)
        else:
            put(ws, 1, 10, as_on)
            master = f"{_quoted(ws.title)}!$J$1"
        ws.delete_rows(3, 3)
        r, grand_amount, grand_os = 3, 0.0, 0.0
        for customer in sorted(customers, key=str.upper):
            amount = os_total = 0.0
            for inv in customers[customer]:
                values = (customer, inv["invoiceDate"], inv["item"], inv["number"], inv["due"], inv["terms"], inv["days"],
                          inv["amount"] or None, inv["os"], total_expo.get(customer, 0))
                for col, value in enumerate(values, 1):
                    put(ws, r, col, value, looks[0][col - 1])
                if inv["due"]:
                    formula(ws, f"G{r}", f"=$J$1-E{r}", inv["days"])
                    ws[f"G{r}"].number_format = "0"
                sheet_of[customer] = ws.title
                amount += inv["amount"]
                os_total += inv["os"]
                r += 1
            for col in range(1, 11):
                put(ws, r, col, {1: f"{customer} Total", 8: amount, 9: os_total, 10: 0}.get(col), looks[1][col - 1])
            r += 1
            grand_amount, grand_os = grand_amount + amount, grand_os + os_total
        for col in range(1, 11):
            put(ws, r, col, {1: "Grand Total", 8: grand_amount, 9: grand_os, 10: company_expo}.get(col), looks[2][col - 1])
        for rule in rules:                                       # overdue days above 10 are highlighted
            ws.conditional_formatting.add(f"G3:G{r}", copy(rule))
    wb.remove(proto)
    wb.move_sheet(expo_ws, len(wb.sheetnames) - 1 - wb.sheetnames.index(expo_ws.title))

    looks = [[copy(expo_ws.cell(r, c)._style) for c in range(1, 5)] for r in (4, 5)]
    expo_ws.delete_rows(4, 2)
    heading = f"{company} EXPOSURE AS ON {as_on:%d/%m/%Y}"
    if master:
        quoted = company.replace('"', '""')
        formula(expo_ws, "A1", f'="{quoted} EXPOSURE AS ON "&TEXT({master},"dd/mm/yyyy")', heading)
    else:
        put(expo_ws, 1, 1, heading)
    r = 4
    for x in expo:
        for col, value in enumerate((x["customer"], x["due"] or None, x["notDue"] or None, x["total"]), 1):
            put(expo_ws, r, col, value, looks[0][col - 1])
        sheet = sheet_of.get(x["customer"])
        if sheet:                                        # due = what is 0 or more days overdue on that customer's sheet
            q, name = _quoted(sheet), x["customer"]
            criteria = f"$A{r}"
            if re.search(r"[*?~]|^[<>=]", name):          # characters SUMIFS would read as a pattern
                criteria = '"=' + re.sub(r"([*?~])", r"~\1", name).replace('"', '""') + '"'
            formula(expo_ws, f"B{r}", f'=SUMIFS({q}!$I:$I,{q}!$A:$A,{criteria},{q}!$G:$G,">=0")', x["due"])
            formula(expo_ws, f"C{r}", f"=D{r}-B{r}", x["notDue"])
            for ref in (f"B{r}", f"C{r}"):                # nothing shows as an empty cell, as before
                fmt = expo_ws[ref].number_format
                fmt = "#,##0.00" if fmt == "General" else fmt.split(";")[0]
                expo_ws[ref].number_format = f"{fmt};-{fmt};"
        r += 1
    for col, value in enumerate(("Grand Total", *(sum(x[k] for x in expo) for k in ("due", "notDue", "total"))), 1):
        put(expo_ws, r, col, value, looks[1][col - 1])
    if master and r > 4:
        for letter, key in (("B", "due"), ("C", "notDue")):
            formula(expo_ws, f"{letter}{r}", f"=SUM({letter}4:{letter}{r - 1})", sum(x[key] for x in expo))
    wb.active = 0

    buf = io.BytesIO()
    wb.save(buf)
    by_number = {i: results[ws.title] for i, ws in enumerate(wb.worksheets, 1) if ws.title in results}
    return _with_values(buf.getvalue(), by_number)


# ---------- API ----------
def _collect(db, day: str = "latest"):
    as_on = upload_date(db)
    if day == "previous":
        as_on = previous_date(db, as_on)
        if not as_on:
            raise HTTPException(404, "There is no earlier upload to report on.")
        lines = lines_on(db, as_on)
    else:
        lines = open_lines(db)
    reviewers = assign(db, lines)
    return as_on, lines, reviewers


@router.get("/master-data/reports")
def cards(db: Session = Depends(get_db), user=Depends(_require_user)):
    """What the outstanding workbooks hold right now."""
    _upload_admin(user)
    as_on, lines, _reviewers = _collect(db)
    by = by_salesman_customer(lines, as_on)
    expo = exposure(lines, as_on)
    invoices = [i for c in by.values() for v in c.values() for i in v]
    previous = previous_date(db, as_on)
    return {"as_on": as_on.isoformat(), "previous": previous.isoformat() if previous else None,
            "all": {"salesmen": len(by), "outstanding": sum(i["os"] for i in invoices),
                    "overdue": sum(i["os"] for i in invoices if i["days"] is not None and i["days"] >= 0)},
            "exposure": {"customers": len(expo), "total": sum(x["total"] for x in expo)}}


@router.get("/master-data/reports/baseline")
def baseline(user=Depends(_require_user)):
    """The Baseline sheet of the weighted delay workbook: a fixed reference, served as saved."""
    _upload_admin(user)
    if not BASELINE.exists():
        raise HTTPException(404, "The baseline file is not on the server.")
    return Response(BASELINE.read_bytes(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": 'attachment; filename="Weighted_Delay_Baseline.xlsx"'})


@router.get("/master-data/reports/download")
def download(report: str = Query("os", pattern="^(os|exposure)$"), reviewer: str = "",
             day: str = Query("latest", pattern="^(latest|previous)$"),
             db: Session = Depends(get_db), user=Depends(_require_user)):
    _upload_admin(user)
    as_on, lines, _reviewers = _collect(db, day)
    company = str(_setting(db, "company_name", "") or "").strip()
    company = (company if company and company != "Your Company" else "CHEMNINE LLP").upper()
    by = by_salesman_customer(lines, as_on, reviewer) if report == "os" else {}
    if report == "os" and not by:
        raise HTTPException(404, "Nothing is outstanding for this choice.")
    body = build_workbook(company, as_on, by, exposure(lines, as_on))
    who = re.sub(r"[^A-Za-z0-9]+", "_", reviewer).strip("_").upper() or "ALL"
    stamp = f"_{as_on:%d-%m-%Y}"
    name = f"{who}_OS{stamp}.xlsx" if report == "os" else f"EXPOSURE{stamp}.xlsx"
    return Response(body, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})