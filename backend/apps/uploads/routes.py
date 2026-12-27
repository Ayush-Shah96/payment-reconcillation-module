"""Master-data ingestion and reconciliation compatible with the Collections workflow.

The importer intentionally keeps the public /upload contract used by the React UI,
while making parsing, matching and financial reconciliation explicit and auditable.
"""
from __future__ import annotations

import csv
import io
import json
import logging
import math
import re
import time
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, HTTPException, Request, UploadFile, Depends
from sqlalchemy import text

from core.common import *
from core.common import (
    _upload_admin,
    _id, _rows, _one, _json, _num, _require_user, _admin, _audit,
    _customer, _invoice, _customer_visible, _invoice_visible,
)
from core.settings import settings as app_settings
from zoneinfo import ZoneInfo

router = APIRouter(tags=["Uploads"])
logger = logging.getLogger(__name__)


def _norm(value: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value or "").strip().lower())


def _number(value: Any, default: Decimal = Decimal("0")) -> Decimal:
    if value is None or value == "":
        return default
    if isinstance(value, Decimal):
        return value
    if isinstance(value, (int, float)):
        return Decimal(str(value))
    raw = str(value).strip().replace(",", "")
    raw = re.sub(r"[^0-9.()\-]", "", raw)
    if raw.startswith("(") and raw.endswith(")"):
        raw = "-" + raw[1:-1]
    try:
        return Decimal(raw or "0")
    except InvalidOperation:
        return default


def _parse_date(value: Any) -> date | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, (int, float)):
        # Excel serial date (1900 date system).
        if value > 10000:
            return (datetime(1899, 12, 30) + timedelta(days=float(value))).date()
        return None
    raw = str(value).strip()
    for fmt in ("%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y", "%Y-%m-%d", "%Y/%m/%d",
                "%m/%d/%Y", "%d/%m/%y", "%d-%b-%Y", "%d %b %Y"):
        try:
            return datetime.strptime(raw[:20], fmt).date()
        except ValueError:
            continue
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).date()
    except ValueError:
        return None


def _header_score(row: list[Any]) -> int:
    cells = {_norm(x) for x in row if x not in (None, "")}
    patterns = (
        ("customer", "customername", "partyname", "nameofparty", "name"),
        ("invoiceno", "invoicenumber", "documentnumber", "docnumber", "number"),
        ("invoiceamount", "documentamount", "amount", "total"),
        ("outstandingamount", "outstanding", "balance", "pendingamount", "osamt"),
        ("duedate", "invoicedate", "date", "documentdate"),
        ("salesman", "salesmanname", "salesrep", "location", "branch", "creditlimit"),
    )
    score = 0
    for group in patterns:
        if any(any(alias in cell for alias in group) for cell in cells):
            score += 1
    return score


def _read_spreadsheet_raw(filename: str, content: bytes) -> list[list[Any]]:
    """Read XLS, XLSX/XLSM or delimited text by inspecting file bytes first.

    Excel files are frequently exported with a misleading extension (for example,
    an XLSX workbook renamed to .xls). Selecting a parser from the extension alone
    sends XLSX bytes to xlrd and produces: "Excel xlsx file; not supported".
    """
    if not content:
        raise HTTPException(400, "The uploaded file is empty.")

    import zipfile
    from io import BytesIO

    # OOXML workbooks (.xlsx/.xlsm) are ZIP containers. Verify workbook markers,
    # rather than trusting the browser-provided filename or MIME type.
    is_zip = zipfile.is_zipfile(BytesIO(content))
    if is_zip:
        try:
            with zipfile.ZipFile(BytesIO(content)) as archive:
                names = set(archive.namelist())
                is_ooxml = "[Content_Types].xml" in names and any(
                    name.startswith("xl/worksheets/") for name in names
                ) and "xl/workbook.xml" in names
            if not is_ooxml:
                raise HTTPException(400, "The uploaded ZIP file is not a valid Excel XLSX/XLSM workbook.")
            from openpyxl import load_workbook
            workbook = load_workbook(BytesIO(content), read_only=True, data_only=True)
            try:
                worksheet = workbook.active
                # Some banks (e.g. ICICI) write a wrong worksheet dimension such as A1; in read-only mode
                # openpyxl then sees a single empty row. Reset it so every row is read.
                reset = getattr(worksheet, "reset_dimensions", None)
                if callable(reset):
                    reset()
                return [list(row) for row in worksheet.iter_rows(values_only=True)]
            finally:
                workbook.close()
        except HTTPException:
            raise
        except ImportError as exc:
            raise HTTPException(500, "Missing dependency: install openpyxl with `python -m pip install openpyxl`.") from exc
        except Exception as exc:
            raise HTTPException(400, f"Could not read this XLSX/XLSM workbook: {exc}") from exc

    # OLE Compound File signature identifies the legacy binary .xls format.
    if content.startswith(bytes.fromhex("D0CF11E0A1B11AE1")):
        try:
            import xlrd
            workbook = xlrd.open_workbook(file_contents=content)
            worksheet = workbook.sheet_by_index(0)
            raw: list[list[Any]] = []
            for row_idx in range(worksheet.nrows):
                values = []
                for col_idx in range(worksheet.ncols):
                    cell = worksheet.cell(row_idx, col_idx)
                    if cell.ctype == xlrd.XL_CELL_DATE:
                        values.append(xlrd.xldate_as_datetime(cell.value, workbook.datemode))
                    elif cell.ctype in (xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK):
                        values.append(None)
                    else:
                        values.append(cell.value)
                raw.append(values)
            return raw
        except ImportError as exc:
            raise HTTPException(500, "Missing dependency: install xlrd with `python -m pip install xlrd==2.0.1`.") from exc
        except Exception as exc:
            raise HTTPException(400, f"Could not read this legacy XLS workbook: {exc}") from exc

    # Otherwise treat the payload as delimited text, regardless of extension.
    # This also accepts CSV files saved with an accidental .xls/.xlsx suffix.
    text_data = None
    for encoding in ("utf-8-sig", "utf-16", "cp1252", "latin-1"):
        try:
            text_data = content.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if text_data is None:
        raise HTTPException(400, "Unrecognized file format. Upload a valid .xls, .xlsx, .xlsm or .csv file.")
    sample = text_data[:8192]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    try:
        rows = list(csv.reader(io.StringIO(text_data), dialect))
    except Exception as exc:
        raise HTTPException(400, f"Could not read the delimited text file: {exc}") from exc
    if not any(any(str(cell).strip() for cell in row) for row in rows):
        raise HTTPException(400, "The uploaded file contains no readable rows.")
    return rows


def _read_rows(filename: str, content: bytes) -> tuple[list[str], list[dict[str, Any]]]:
    suffix = Path(filename).suffix.lower()
    supported = {".xlsx", ".xlsm", ".xls", ".csv"}
    if suffix and suffix not in supported:
        raise HTTPException(400, f"Unsupported file extension '{suffix}'. Supported formats: .xls, .xlsx, .xlsm and .csv.")

    raw = _read_spreadsheet_raw(filename, content)
    raw = [list(row) for row in raw if row and any(cell not in (None, "") for cell in row)]
    if len(raw) < 2:
        raise HTTPException(400, "No data rows found in the uploaded file.")
    header_index = max(range(min(15, len(raw) - 1)), key=lambda i: _header_score(raw[i]))
    if _header_score(raw[header_index]) < 2:
        header_index = 0
    first = raw[header_index]
    second = raw[header_index + 1] if header_index + 1 < len(raw) else []
    second_text = " ".join(_norm(x) for x in second if x not in (None, ""))
    split_header = bool(second_text) and not any(isinstance(x, (int, float)) for x in second) and _header_score(second) >= 1
    headers = []
    seen_headers: set[str] = set()
    for idx, item in enumerate(first):
        top = str(item or "").strip()
        sub = str(second[idx] or "").strip() if split_header and idx < len(second) else ""
        header = " ".join(x for x in (top, sub) if x).strip()
        if not header and idx == 0:
            header = "Branch"
        # Some reports have two columns called "Amount": the document amount, then the pending balance.
        # Keep both: the second one is the outstanding (pending) amount.
        if header.casefold() in seen_headers and header.casefold() == "amount":
            header = "Pending Amount"
        seen_headers.add(header.casefold())
        headers.append(header)
    data_start = header_index + (2 if split_header else 1)
    result = []
    for row in raw[data_start:]:
        if any(re.match(r"^(grand\s+total|sub\s*total|total\s*[:\-]?)$", str(x or "").strip(), re.I) for x in row):
            continue
        item = {}
        for idx, header in enumerate(headers):
            if header and idx < len(row):
                item[header] = row[idx]
        if item:
            result.append(item)
    return headers, result


def _find(headers: list[str], aliases: tuple[str, ...]) -> str | None:
    norm = {_norm(h): h for h in headers}
    for alias in aliases:
        if _norm(alias) in norm:
            return norm[_norm(alias)]
    for alias in aliases:
        needle = _norm(alias)
        if len(needle) >= 4:
            for key, value in norm.items():
                if needle in key:
                    return value
    return None


def _get(row: dict[str, Any], headers: list[str], *aliases: str) -> Any:
    col = _find(headers, tuple(aliases))
    return row.get(col) if col else None


def _slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or _id()


def _get_or_create_customer(db, name: str) -> dict[str, Any]:
    # A name the admin mapped to an existing customer (Settings -> Mapping) is that customer.
    try:
        from apps.users.mapping import company_aliases, name_key
        cache = db.info.setdefault("company_alias_cache", None) or db.info.setdefault("company_alias_cache", company_aliases(db))
        target = cache.get(name_key(name))
        if target:
            mapped = _one(db, 'SELECT id,name,"creditLimit" AS "creditLimit","originalCreditLimit" AS "originalCreditLimit" FROM public."Customer" WHERE id=:id', {"id": target})
            if mapped:
                return mapped
    except Exception:
        pass
    row = _one(db, 'SELECT id,name,"creditLimit" AS "creditLimit","originalCreditLimit" AS "originalCreditLimit" FROM public."Customer" WHERE lower(name)=lower(:name) ORDER BY "createdAt" LIMIT 1', {"name": name})
    if row:
        return row
    cid = _id()
    key = _slug(name)
    if _one(db, 'SELECT id FROM public."Customer" WHERE key=:key', {"key": key}):
        key = f"{key}-{cid[-6:]}"
    db.execute(text('INSERT INTO public."Customer" (id,name,key,"createdAt","updatedAt") VALUES (:id,:name,:key,now(),now())'),
               {"id": cid, "name": name, "key": key})
    return {"id": cid, "name": name, "creditLimit": None, "originalCreditLimit": None}


def _staff_role(value: Any, fallback: str = "SALES_TEAM") -> str:
    raw = re.sub(r"[^A-Z0-9]", "_", str(value or "").strip().upper()).strip("_")
    aliases = {"SALES": "SALES_TEAM", "SALESMAN": "SALES_TEAM", "SALES_REP": "SALES_TEAM",
               "COLLN_HEAD": "COLLECTION_HEAD", "COLLECTIONS_HEAD": "COLLECTION_HEAD",
               "OPS": "OPS_HEAD", "OPERATIONS_HEAD": "OPS_HEAD"}
    raw = aliases.get(raw, raw)
    return raw if raw in {"SREP1", "SREP2", "SREP3", "SALES_TEAM", "COLLECTION_HEAD", "OPS_HEAD"} else fallback


def _get_or_create_staff(db, name: str, role: str, email: str | None = None, phone: str | None = None) -> str:
    existing = _one(db, 'SELECT id FROM public."Staff" WHERE lower(name)=lower(:name) ORDER BY "createdAt" LIMIT 1',
                    {"name": name})
    if existing:
        db.execute(text('''UPDATE public."Staff" SET role=CAST(:role AS public."StaffRole"),
            email=COALESCE(NULLIF(:email,''),email),phone=COALESCE(NULLIF(:phone,''),phone) WHERE id=:id'''),
                   {"email": email or "", "phone": phone or "", "role": role, "id": existing["id"]})
        return existing["id"]
    sid = _id()
    db.execute(text('INSERT INTO public."Staff" (id,name,email,phone,role,"createdAt") VALUES (:id,:name,:email,:phone,CAST(:role AS public."StaffRole"),now())'),
               {"id": sid, "name": name, "email": email or None, "phone": phone or None, "role": role})
    return sid


def _link_staff(db, customer_id: str, staff_name: str, role: str, email: str | None = None,
                phone: str | None = None, staff_role: str | None = None):
    sid = _get_or_create_staff(db, staff_name, staff_role or role, email, phone)
    db.execute(text('INSERT INTO public."CustomerStaff" (id,role,"customerId","staffId") VALUES (:id,CAST(:role AS public."StaffRole"),:cid,:sid) ON CONFLICT ("customerId","staffId",role) DO NOTHING'),
               {"id": _id(), "role": role, "cid": customer_id, "sid": sid})


def _recalc_customer_paid(db, customer_id: str):
    # Customer.isPaid is a customer-wide balance flag, so keep non-INV Tally
    # documents in this aggregate even though Sales can only allocate INV rows.
    row = _one(db, '''SELECT COUNT(*) AS n,COUNT(*) FILTER (WHERE i."isPaid"=false AND i."outstandingAmount">0.004) AS open
        FROM public."Invoice" i WHERE i."customerId"=:cid''', {"cid": customer_id})
    if int(row["n"] or 0):
        db.execute(text('UPDATE public."Customer" SET "isPaid"=:paid,"updatedAt"=now() WHERE id=:id'),
                   {"paid": int(row["open"] or 0) == 0, "id": customer_id})


def _not_salesperson(user):
    """Uploading data is for accounts users and administrators, never for salespeople."""
    if str(user.get("role") or "").upper() in ("SALESMAN", "SALES_REP"):
        raise HTTPException(403, "Uploading and changing master data is not available to salespeople.")


@router.get("/upload/history")
def upload_history(limit: int = 200, db=Depends(get_db), user=Depends(_require_user)):
    """Every outstanding-invoice file uploaded: when, by whom, what was in it, and how the balance moved."""
    limit = max(1, min(1000, limit))
    rows = _rows(db, '''
        SELECT s.id, s.filename, s."asOn" AS "asOn", s."uploadedAt" AS "uploadedAt", s."rowCount" AS "rowCount",
               s."isActive" AS "isActive", u.name AS "uploadedBy",
               COUNT(i.id) AS "invoices",
               COUNT(i.id) FILTER (WHERE i."isPaid"=false) AS "openInvoices",
               COUNT(DISTINCT i."customerId") AS "customers",
               COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false), 0) AS "outstanding",
               COALESCE(SUM(i."outstandingAmount") FILTER (WHERE i."isPaid"=false AND i."dueDate"::date < s."asOn"::date), 0) AS "overdue"
        FROM public."Snapshot" s
        LEFT JOIN public."User" u ON u.id = s."uploadedById"
        LEFT JOIN public."Invoice" i ON i."snapshotId" = s.id
        GROUP BY s.id, u.name
        ORDER BY s."uploadedAt" DESC
        LIMIT :limit''', {"limit": limit})
    # Change = this file's outstanding minus the previous file's (rows are newest first).
    for r in rows:
        r["outstanding"] = _num(r["outstanding"])
        r["overdue"] = _num(r["overdue"])
    for n, r in enumerate(rows):
        r["change"] = round(r["outstanding"] - rows[n + 1]["outstanding"], 2) if n + 1 < len(rows) and rows[n + 1].get("outstanding") is not None else None
    return {"uploads": rows}


@router.post("/upload")
def upload_file(request: Request, file: UploadFile = File(...), db: Session = Depends(get_db), user=Depends(_require_user)):
    _upload_admin(user)     # every kind of upload (outstanding, customers, contacts, people, payments) is for administrators
    # This endpoint performs synchronous SQLAlchemy work. Declaring it as a sync
    # FastAPI route runs it in the worker threadpool instead of blocking the ASGI
    # event loop while a large workbook is parsed/imported.
    started_at = time.perf_counter()
    filename = file.filename or "upload.xlsx"
    content = file.file.read()
    read_at = time.perf_counter()
    headers, rows = _read_rows(filename, content)
    parsed_at = time.perf_counter()
    logger.info("Upload received: filename=%s bytes=%d read=%.2fs parse=%.2fs rows=%d",
                filename, len(content), read_at - started_at, parsed_at - read_at, len(rows))
    kind = (request.query_params.get("type") or request.query_params.get("kind") or "outstanding").lower()
    if kind not in {"outstanding", "payments", "payment", "contacts", "contact", "people", "person", "staff"}:
        raise HTTPException(400, "Unsupported upload type")
    if not rows:
        raise HTTPException(400, "No data rows found after header detection")

    imported = skipped = 0
    inferred_payments = disappeared_invoices = 0
    errors: list[dict[str, Any]] = []

    if kind in {"people", "person", "staff"}:
        col_name = _find(headers, ("Staff Name", "Person Name", "Employee Name", "Name"))
        col_role = _find(headers, ("Role", "Designation", "Position"))
        col_email = _find(headers, ("Email", "Email Address"))
        col_phone = _find(headers, ("Phone", "Mobile", "Mobile Number"))
        # A staff directory is distinguished by an explicit role/designation column.
        if col_name and col_role:
            for row in rows:
                name = str(row.get(col_name) or "").strip()
                if not name:
                    skipped += 1
                    continue
                role = _staff_role(row.get(col_role), "SALES_TEAM")
                _get_or_create_staff(db, name, role,
                    str(row.get(col_email) or "").strip() or None if col_email else None,
                    str(row.get(col_phone) or "").strip() or None if col_phone else None)
                imported += 1
        else:
            # Legacy mapping sheet: customer name with Salesman / SREP assignments.
            col_customer = _find(headers, ("Customer Name", "Customer", "Party Name", "Name of the Party"))
            if not col_customer:
                raise HTTPException(400, "People upload requires either Staff Name + Role or Customer Name + staff mapping columns")
            mapping_columns = [
                ("SALES_TEAM", _find(headers, ("Salesman", "Salesman Name", "Sales Rep", "SR1", "SR1 Name", "SR1Name"))),
                ("SREP1", _find(headers, ("SREP1", "SREP 1", "SREP1 Name", "Sales Rep 1"))),
                ("SREP2", _find(headers, ("SREP2", "SREP 2", "SREP2 Name", "Sales Rep 2"))),
                ("SREP3", _find(headers, ("SREP3", "SREP 3", "SREP3 Name", "Sales Rep 3"))),
            ]
            mapping_columns = [(role, column) for role, column in mapping_columns if column]
            if not mapping_columns:
                raise HTTPException(400, "No Salesman/SREP mapping columns found")
            for row in rows:
                customer_name = str(row.get(col_customer) or "").strip()
                if not customer_name:
                    skipped += 1
                    continue
                customer = _one(db, 'SELECT id FROM public."Customer" WHERE lower(name)=lower(:name) LIMIT 1', {"name": customer_name})
                if not customer:
                    skipped += 1
                    continue
                for role, column in mapping_columns:
                    db.execute(text('DELETE FROM public."CustomerStaff" WHERE "customerId"=:cid AND role::text=:role'),
                               {"cid": customer["id"], "role": role})
                    staff_name = str(row.get(column) or "").strip()
                    if staff_name:
                        _link_staff(db, customer["id"], staff_name, role, staff_role="SALES_TEAM")
                imported += 1
        _audit(db, user, "PEOPLE_UPLOAD", f"{filename}: imported={imported}, skipped={skipped}")
        db.commit()
        return {"imported": imported, "skipped": skipped, "failed": 0, "filename": filename}

    # Customer / invoice matching is shared by outstanding, contacts and payment uploads.
    col_customer = _find(headers, ("Customer Name", "Customer", "Party Name", "Name of the Party", "Party", "Name"))
    if not col_customer:
        raise HTTPException(400, "Customer Name column not found")

    if kind in {"contacts", "contact"}:
        for idx, row in enumerate(rows, start=1):
            name = str(row.get(col_customer) or "").strip()
            if not name:
                skipped += 1; continue
            customer = _get_or_create_customer(db, name)
            emails = []
            for alias in ("Email", "Email 1", "Email1", "Email 2", "Email2", "Email 3", "Email3"):
                value = _get(row, headers, alias)
                if value and str(value).strip() and str(value).strip() not in emails:
                    emails.append(str(value).strip())
            phone = _get(row, headers, "Phone", "Mobile", "Mobile Number")
            phone2 = _get(row, headers, "Phone 2", "Phone2", "Alternate Phone")
            cc = _get(row, headers, "CC", "CC Email", "CC Mails")
            cc_emails = [x.strip() for x in re.split(r"[,;]", str(cc or "")) if x.strip()]
            has_emails = bool(emails)
            has_cc = _find(headers, ("CC", "CC Email", "CC Mails", "CC Emails")) is not None
            db.execute(text('''UPDATE public."Customer" SET
                email1=COALESCE(NULLIF(:e1,''),email1),email2=COALESCE(NULLIF(:e2,''),email2),email3=COALESCE(NULLIF(:e3,''),email3),
                phone=COALESCE(NULLIF(:phone,''),phone),phone2=COALESCE(NULLIF(:phone2,''),phone2),
                emails=CASE WHEN :has_emails THEN CAST(:emails AS jsonb) ELSE emails END,
                toMails=CASE WHEN :has_emails THEN CAST(:to AS jsonb) ELSE toMails END,
                ccMails=CASE WHEN :has_cc THEN CAST(:cc AS jsonb) ELSE ccMails END,
                "updatedAt"=now() WHERE id=:id'''),
                {"e1": emails[0] if len(emails)>0 else "", "e2": emails[1] if len(emails)>1 else "",
                 "e3": emails[2] if len(emails)>2 else "", "phone": str(phone or ""), "phone2": str(phone2 or ""),
                 "emails": json.dumps(emails), "to": json.dumps(emails), "cc": json.dumps(cc_emails),
                 "has_emails": has_emails, "has_cc": has_cc, "id": customer["id"]})
            staff_specs = [
                ("SREP1", "SREP1", "SALES_TEAM", ("SREP1", "SREP 1", "SREP1 Name", "Sales Rep 1")),
                ("SREP2", "SREP2", "SALES_TEAM", ("SREP2", "SREP 2", "SREP2 Name", "Sales Rep 2")),
                ("SREP3", "SREP3", "SALES_TEAM", ("SREP3", "SREP 3", "SREP3 Name", "Sales Rep 3")),
                ("Salesman", "SALES_TEAM", "SALES_TEAM", ("Salesman", "Salesman Name", "Sales Rep")),
            ]
            for _label, role, staff_role, aliases in staff_specs:
                staff_col = _find(headers, aliases)
                if not staff_col:
                    continue
                db.execute(text('DELETE FROM public."CustomerStaff" WHERE "customerId"=:cid AND role::text=:role'),
                           {"cid": customer["id"], "role": role})
                staff_name = str(row.get(staff_col) or "").strip()
                if staff_name:
                    _link_staff(db, customer["id"], staff_name, role, staff_role=staff_role)
            imported += 1
        _audit(db, user, "CONTACTS_UPLOAD", f"{filename}: imported={imported}, skipped={skipped}")
        db.commit()
        return {"imported": imported, "skipped": skipped, "failed": 0, "filename": filename}

    col_invoice = _find(headers, ("Invoice No", "Invoice Number", "Invoice", "Document Number", "Doc No", "Number"))
    if not col_invoice:
        raise HTTPException(400, "Invoice No / Invoice Number column not found")

    if kind in {"payments", "payment"}:
        col_amount = _find(headers, ("Payment Amount", "Paid Amount", "Amount", "Payment"))
        col_date = _find(headers, ("Payment Date", "Date", "Receipt Date"))
        if not col_amount or not col_date:
            raise HTTPException(400, "Payment upload requires Payment Amount and Payment Date columns")
        col_note = _find(headers, ("Note", "Reference", "Remarks", "Narration"))
        for idx, row in enumerate(rows, start=1):
            customer_name = str(row.get(col_customer) or "").strip()
            invoice_number = str(row.get(col_invoice) or "").strip()
            amount = _number(row.get(col_amount))
            paid_date = _parse_date(row.get(col_date))
            if not customer_name or not invoice_number or amount <= 0 or not paid_date:
                skipped += 1; continue
            customer = _one(db, 'SELECT id FROM public."Customer" WHERE lower(name)=lower(:name) LIMIT 1', {"name": customer_name})
            if not customer:
                skipped += 1; continue
            invoice = _one(db, 'SELECT id,"invoiceAmount" AS amount FROM public."Invoice" WHERE "customerId"=:cid AND lower("invoiceNumber")=lower(:num) LIMIT 1',
                           {"cid": customer["id"], "num": invoice_number})
            if not invoice:
                skipped += 1; continue
            exists = _one(db, 'SELECT id FROM public."Payment" WHERE "invoiceId"=:iid AND "paymentDate"::date=:dt AND amount=:amount LIMIT 1',
                          {"iid": invoice["id"], "dt": paid_date, "amount": amount})
            if not exists:
                db.execute(text('INSERT INTO public."Payment" (id,amount,"paymentDate",source,note,"createdAt","invoiceId") VALUES (:id,:amount,:dt,CAST(:source AS public."PaymentSource"),:note,now(),:iid)'),
                           {"id": _id(), "amount": amount, "dt": paid_date, "source": "FILE_UPLOAD",
                            "note": str(row.get(col_note) or f"Imported from {filename}"), "iid": invoice["id"]})
                imported += 1
            else:
                skipped += 1
            paid = _one(db, 'SELECT COALESCE(SUM(amount),0) AS total FROM public."Payment" WHERE "invoiceId"=:iid', {"iid": invoice["id"]})
            remaining = max(Decimal("0"), Decimal(str(invoice["amount"] or 0)) - Decimal(str(paid["total"] or 0)))
            db.execute(text('UPDATE public."Invoice" SET "outstandingAmount"=:out,"isPaid"=:paid,"updatedAt"=now() WHERE id=:id'),
                       {"out": remaining, "paid": remaining <= Decimal("0.004"), "id": invoice["id"]})
            _recalc_customer_paid(db, customer["id"])
        _audit(db, user, "PAYMENTS_UPLOAD", f"{filename}: imported={imported}, skipped={skipped}")
        db.commit()
        return {"imported": imported, "skipped": skipped, "failed": 0, "filename": filename}

    # Outstanding master snapshot: keep the previous snapshot identifier before deactivation.
    as_on_col = _find(headers, ("As On Date", "Report Date", "As Of", "Data Date"))
    as_on = _parse_date(rows[0].get(as_on_col)) if as_on_col else None
    as_on = as_on or datetime.now(ZoneInfo(app_settings.business_timezone)).date()
    snapshot_id = _id()
    db.execute(text('UPDATE public."Snapshot" SET "isActive"=false'))
    db.execute(text('INSERT INTO public."Snapshot" (id,filename,label,"asOn","uploadedAt","rowCount","isActive","uploadedById") VALUES (:id,:filename,:label,:as_on,now(),0,true,:uid)'),
               {"id": snapshot_id, "filename": filename, "label": filename, "as_on": as_on, "uid": user["id"]})

    col_invoice_amount = _find(headers, ("Invoice Amount", "Document Amount", "Doc Amount", "Amount", "Total"))
    # The Chemnine daily Outstanding export labels the live invoice balance
    # "Pending/On A/C Amount".  "Document Amount" is the original invoice
    # value, not the amount still due.  Missing this alias silently turns every
    # partially/fully settled invoice back into its full face value.
    col_outstanding = _find(headers, ("Outstanding Amount", "Outstanding", "Pending Amount", "Pending On Account",
                                     "Pending/On A/C Amount", "Pending On A/C Amount", "Balance", "OS Amt"))
    col_taxable_value = _find(headers, ("Taxable Value", "Taxable Amount", "Assessable Value", "Value Excluding GST", "Basic Amount"))
    col_invoice_date = _find(headers, ("Invoice Date", "Document Date", "Doc Date", "Date"))
    col_due_date = _find(headers, ("Due Date",))
    col_credit_period = _find(headers, ("Credit Period", "Credit Terms", "CRP"))
    col_days_overdue = _find(headers, ("Overdue Days", "Days Overdue", "Overdue"))
    col_credit_limit = _find(headers, ("Credit Limit", "Cr Limit", "Credit Lim"))
    col_original_credit = _find(headers, ("Original Credit Limit", "Org Cr Limit", "Orig Credit Limit"))
    col_salesman = _find(headers, ("Salesman", "Salesman Name", "Sales Rep", "SREP1 Name"))
    col_location = _find(headers, ("Location", "Place", "Branch Location"))
    col_doc_type = _find(headers, ("Document Type", "Doc Type", "Voucher Type", "Type"))

    core_cols = {x for x in (col_customer, col_invoice, col_invoice_amount, col_outstanding, col_taxable_value, col_invoice_date,
                            col_due_date, col_credit_period, col_days_overdue, col_credit_limit, col_original_credit, col_doc_type) if x}
    extra_columns = [h for h in headers if h and h not in core_cols]
    extra_name_map = {
        "branch": "Branch", "salesman": "Salesman", "salesmanname": "Salesman", "salesrep": "Salesman",
        "doctype": "Document Type", "documenttype": "Document Type", "type": "Document Type",
        "location": "Location", "place": "Location", "partycode": "Customer Code", "customercode": "Customer Code",
        "poreference": "PO Number", "ponumber": "PO Number", "podate": "PO Date", "productmanager": "Product Manager",
        "itemcode": "Item Code", "itemdescription": "Item Description", "quantity": "Quantity",
        "shortage": "Shortage / Deduction?", "deduction": "Shortage / Deduction?",
    }
    seen_customer_ids: set[str] = set()
    seen_invoice_numbers: dict[str, set[str]] = {}
    ledger_lines: list[dict[str, Any]] = []  # one entry per accepted row, for the daily outstanding ledger
    held_rows: set[tuple[str, str]] = set()  # rows in the file that could not be imported (never read as paid)
    # Guard against mis-keyed amounts (e.g. a x1000 typo): a single invoice above this cap is rejected
    # and reported instead of silently entering Outstanding (and later being "collected" when corrected).
    try:
        _cap_row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=\'upload_max_invoice_amount\' LIMIT 1')
        max_invoice_amount = Decimal(str(_json(_cap_row.get("value"), None) if _cap_row else "")) if _cap_row else Decimal("500000000")
    except Exception:
        max_invoice_amount = Decimal("500000000")  # Rs 50 crore default
    # Cache lookups for the duration of this upload. Large exports often contain
    # hundreds of invoices for the same customer; querying Customer and Invoice
    # separately for every row made the importer perform thousands of redundant
    # database round-trips.
    customer_cache: dict[str, dict[str, Any]] = {}
    invoice_cache_by_customer: dict[str, dict[str, dict[str, Any]]] = {}
    # Salesman is repeated on nearly every invoice row in typical AR exports.
    # Cache Staff lookups and avoid repeatedly inserting the same CustomerStaff link.
    staff_cache: dict[str, str] = {}
    staff_link_cache: set[tuple[str, str, str]] = set()

    def link_staff_cached(customer_id: str, staff_name: str, role: str):
        staff_key = staff_name.casefold()
        staff_id = staff_cache.get(staff_key)
        if staff_id is None:
            staff_row = _one(db, 'SELECT id FROM public."Staff" WHERE lower(name)=lower(:name) ORDER BY "createdAt" LIMIT 1',
                             {"name": staff_name})
            if staff_row:
                staff_id = staff_row["id"]
                db.execute(text('UPDATE public."Staff" SET role=CAST(:role AS public."StaffRole") WHERE id=:id'),
                           {"role": "SALES_TEAM", "id": staff_id})
            else:
                staff_id = _id()
                db.execute(text('INSERT INTO public."Staff" (id,name,email,phone,role,"createdAt") VALUES (:id,:name,NULL,NULL,CAST(:role AS public."StaffRole"),now())'),
                           {"id": staff_id, "name": staff_name, "role": "SALES_TEAM"})
            staff_cache[staff_key] = staff_id
        link_key = (customer_id, staff_id, role)
        if link_key not in staff_link_cache:
            db.execute(text('INSERT INTO public."CustomerStaff" (id,role,"customerId","staffId") VALUES (:id,CAST(:role AS public."StaffRole"),:cid,:sid) ON CONFLICT ("customerId","staffId",role) DO NOTHING'),
                       {"id": _id(), "role": role, "cid": customer_id, "sid": staff_id})
            staff_link_cache.add(link_key)

    for idx, row in enumerate(rows, start=1):
        customer_name = str(row.get(col_customer) or "").strip()
        invoice_number = str(row.get(col_invoice) or "").strip()
        if not customer_name or not invoice_number:
            skipped += 1; continue
        # Isolate each imported row in a SAVEPOINT. A failed SQL statement must
        # roll back only this row; otherwise PostgreSQL marks the entire outer
        # transaction as aborted and later queries fail with InFailedSqlTransaction.
        row_savepoint = db.begin_nested()
        try:
            customer_key = customer_name.casefold()
            customer = customer_cache.get(customer_key)
            if customer is None:
                customer = _get_or_create_customer(db, customer_name)
            cid = customer["id"]

            invoice_amount = _number(row.get(col_invoice_amount)) if col_invoice_amount else Decimal("0")
            if col_outstanding and row.get(col_outstanding) not in (None, ""):
                outstanding = _number(row.get(col_outstanding))
            else:
                outstanding = invoice_amount
            outstanding = max(Decimal("0"), outstanding) if abs(outstanding) <= Decimal("0.004") else outstanding
            if max_invoice_amount > 0 and (abs(outstanding) > max_invoice_amount or abs(invoice_amount) > max_invoice_amount):
                # Treat the invoice as "seen" so a rejected row is never inferred as paid.
                seen_customer_ids.add(cid)
                seen_invoice_numbers.setdefault(cid, set()).add(invoice_number.lower())
                raise ValueError(f"Amount {outstanding} for invoice {invoice_number} exceeds the sanity cap {max_invoice_amount}; "
                                 "row rejected (fix the source amount or raise AppSetting upload_max_invoice_amount)")
            due_date = _parse_date(row.get(col_due_date)) if col_due_date else None
            invoice_date = _parse_date(row.get(col_invoice_date)) if col_invoice_date else None
            try:
                credit_period = int(_number(row.get(col_credit_period))) if col_credit_period else 0
            except (ValueError, TypeError):
                credit_period = 0
            days_overdue = int(_number(row.get(col_days_overdue))) if col_days_overdue else max(0, (as_on - due_date).days) if due_date else 0

            invoice_map = invoice_cache_by_customer.get(cid)
            if invoice_map is None:
                invoice_rows = _rows(db, '''SELECT id,"invoiceNumber" AS "invoiceNumber",
                    "invoiceAmount" AS "invoiceAmount","outstandingAmount" AS "outstandingAmount",
                    "isPaid" AS "isPaid","extraFields" AS "extraFields",location
                    FROM public."Invoice" WHERE "customerId"=:cid''', {"cid": cid})
                invoice_map = {str(item.get("invoiceNumber") or "").casefold(): item for item in invoice_rows}
            existing = invoice_map.get(invoice_number.casefold())
            previous_outstanding = Decimal(str(existing["outstandingAmount"])) if existing else None
            extras = _json(existing.get("extraFields") if existing else None, {}) or {}
            if col_taxable_value and row.get(col_taxable_value) not in (None, ""):
                extras["Taxable Value"] = str(_number(row.get(col_taxable_value)))
            # This is not a display-only extra: Tally's Doc. Type distinguishes
            # customer sales invoices (INV) from receipt/adjustment/journal rows.
            # Keep one canonical key so legacy conflicting extras cannot mask it.
            if col_doc_type and row.get(col_doc_type) not in (None, ""):
                extras["Document Type"] = str(row.get(col_doc_type)).strip().upper()
            for header in extra_columns:
                value = row.get(header)
                if value in (None, ""):
                    continue
                key_norm = _norm(header)
                clean_name = extra_name_map.get(key_norm, re.sub(r"\s+", " ", str(header).strip()))
                if isinstance(value, (datetime, date)):
                    value = value.strftime("%d/%m/%Y")
                elif isinstance(value, str):
                    value = value.strip()
                if value not in (None, ""):
                    key = clean_name
                    if key in extras and extras[key] != value:
                        key = f"{clean_name} (2)"
                    extras[key] = value
            if col_salesman and row.get(col_salesman):
                extras["Salesman"] = str(row[col_salesman]).strip()
            if col_location and row.get(col_location):
                extras["Location"] = str(row[col_location]).strip()
            location = str(row.get(col_location) or extras.get("Location") or extras.get("Branch") or "").strip() or None
            salesman = str(row.get(col_salesman) or extras.get("Salesman") or "").strip()

            # Master data takes precedence over a manual/inferred paid flag. Remove only
            # placeholder payments created by a previous upload or the explicit mark-paid action.
            if existing and outstanding > Decimal("0.004") and bool(existing["isPaid"]):
                db.execute(text('''DELETE FROM public."Payment" WHERE "invoiceId"=:iid AND
                    (source::text='MANUAL' AND note='Marked as paid manually')'''), {"iid": existing["id"]})
                db.execute(text('UPDATE public."Customer" SET "isPaid"=false,"updatedAt"=now() WHERE id=:cid'), {"cid": cid})
            elif existing and outstanding > Decimal("0.004"):
                db.execute(text('''DELETE FROM public."Payment" WHERE "invoiceId"=:iid AND
                    (source::text='MANUAL' AND note='Marked as paid manually')'''), {"iid": existing["id"]})

            iid = existing["id"] if existing else _id()
            params = {"id": iid, "num": invoice_number, "invdate": invoice_date, "due": due_date,
                      "period": credit_period, "amount": invoice_amount, "outstanding": outstanding,
                      "days": max(0, days_overdue), "paid": outstanding <= Decimal("0.004"),
                      "note": None, "extra": json.dumps(extras), "snapshot": snapshot_id,
                      "cid": cid, "location": location}
            if existing:
                db.execute(text('''UPDATE public."Invoice" SET "invoiceNumber"=:num,"invoiceDate"=:invdate,"dueDate"=:due,
                    "creditPeriod"=:period,"invoiceAmount"=:amount,"prevOutstanding"=:prev,"outstandingAmount"=:outstanding,
                    "daysOverdue"=:days,"isPaid"=:paid,"extraFields"=CAST(:extra AS jsonb),"snapshotId"=:snapshot,
                    location=COALESCE(:location,location),"updatedAt"=now() WHERE id=:id'''), {**params, "prev": previous_outstanding, "outstanding": outstanding})
            else:
                db.execute(text('''INSERT INTO public."Invoice" (id,"invoiceNumber","invoiceDate","dueDate","creditPeriod","invoiceAmount",
                    "outstandingAmount","daysOverdue","isPaid",note,"extraFields","createdAt","updatedAt","customerId","prevOutstanding","snapshotId",location)
                    VALUES (:id,:num,:invdate,:due,:period,:amount,:outstanding,:days,:paid,:note,CAST(:extra AS jsonb),now(),now(),:cid,NULL,:snapshot,:location)'''), params)

            if outstanding <= Decimal("0.004"):
                db.execute(text('UPDATE public."Invoice" SET "outstandingAmount"=0,"isPaid"=true,"updatedAt"=now() WHERE id=:id'), {"id": iid})
            if salesman:
                link_staff_cached(cid, salesman, "SALES_TEAM")
            if col_credit_limit and row.get(col_credit_limit) not in (None, ""):
                db.execute(text('UPDATE public."Customer" SET "creditLimit"=:v,"updatedAt"=now() WHERE id=:id'), {"v": _number(row[col_credit_limit]), "id": cid})
            if col_original_credit and row.get(col_original_credit) not in (None, ""):
                db.execute(text('UPDATE public."Customer" SET "originalCreditLimit"=:v,"updatedAt"=now() WHERE id=:id'), {"v": _number(row[col_original_credit]), "id": cid})
            row_savepoint.commit()
            # Publish cache entries only after the row savepoint commits. If a row
            # fails, a newly-created customer/invoice may have been rolled back.
            customer_cache[customer_key] = customer
            if cid not in invoice_cache_by_customer:
                invoice_cache_by_customer[cid] = invoice_map
            if existing:
                existing["invoiceNumber"] = invoice_number
                existing["invoiceAmount"] = invoice_amount
                existing["outstandingAmount"] = outstanding
                existing["isPaid"] = outstanding <= Decimal("0.004")
                existing["extraFields"] = extras
                existing["location"] = location or existing.get("location")
                invoice_cache_by_customer[cid][invoice_number.casefold()] = existing
            else:
                invoice_cache_by_customer[cid][invoice_number.casefold()] = {
                    "id": iid, "invoiceNumber": invoice_number, "invoiceAmount": invoice_amount,
                    "outstandingAmount": outstanding, "isPaid": outstanding <= Decimal("0.004"),
                    "extraFields": extras, "location": location,
                }
            seen_customer_ids.add(cid)
            seen_invoice_numbers.setdefault(cid, set()).add(invoice_number.lower())
            ledger_lines.append({"customerId": cid, "customerName": customer_name, "invoiceNumber": invoice_number,
                                 "dueDate": due_date, "outstanding": outstanding, "salesman": salesman})
            imported += 1
        except Exception as exc:
            if row_savepoint.is_active:
                row_savepoint.rollback()
            # A staff/customer link may have been created inside the rolled-back
            # savepoint. Clear caches to avoid reusing IDs that no longer exist.
            staff_cache.clear()
            staff_link_cache.clear()
            skipped += 1
            errors.append({"row": idx, "error": str(exc)[:500]})
            failed = customer_cache.get(customer_name.casefold()) or _one(
                db, 'SELECT id FROM public."Customer" WHERE lower(name)=lower(:name) ORDER BY "createdAt" LIMIT 1', {"name": customer_name})
            if failed:
                seen_customer_ids.add(failed["id"])
                seen_invoice_numbers.setdefault(failed["id"], set()).add(invoice_number.lower())
                held_rows.add((str(failed["id"]), invoice_number.strip().casefold()))

    db.execute(text('UPDATE public."Snapshot" SET "rowCount"=:count WHERE id=:id'), {"count": imported, "id": snapshot_id})
    # One collection rule (apps/analytics/outstanding_ledger): compare this file with the previous upload, book what is
    # missing or reduced as collected, and let invoice status and Payment rows follow that booking. Same transaction.
    from apps.reports.outstanding_ledger import record_day, write_collected_payments
    forecast_run = record_day(db, as_on, ledger_lines, snapshot_id, held_rows)
    quarantined_keys = forecast_run.pop("quarantinedKeys")
    booked_days = forecast_run.pop("bookedDays")
    is_latest = forecast_run.pop("isLatest")
    partial_file = bool(forecast_run["collected"].get("partialFileSuspected"))
    for day in booked_days:
        inferred_payments += write_collected_payments(db, day)
    # An invoice that is not in the latest full file is paid. A partial or back-dated file closes nothing.
    if is_latest and not partial_file and seen_customer_ids:
        affected: set[str] = set()
        for inv in _rows(db, '''SELECT i.id,i."customerId" AS cid,i."invoiceNumber" AS num FROM public."Invoice" i
                WHERE i."isPaid"=false'''):
            number = str(inv["num"] or "")
            if number.lower() in seen_invoice_numbers.get(inv["cid"], set()) or (str(inv["cid"]), number.strip().casefold()) in quarantined_keys:
                continue
            db.execute(text('UPDATE public."Invoice" SET "outstandingAmount"=0,"isPaid"=true,"updatedAt"=now() WHERE id=:iid'), {"iid": inv["id"]})
            affected.add(inv["cid"])
            disappeared_invoices += 1
        for cid in affected - seen_customer_ids:
            _recalc_customer_paid(db, cid)
    for cid in seen_customer_ids:
        _recalc_customer_paid(db, cid)
    from apps.reconciliation.collected import sync_register
    sync_register(db)
    _audit(db, user, "DATA_UPLOAD", f"{filename}: imported={imported}, skipped={skipped}, inferredPayments={inferred_payments}")
    db.commit()
    committed_at = time.perf_counter()
    logger.info("Upload rows committed: filename=%s imported=%d skipped=%d row_errors=%d db_phase=%.2fs",
                filename, imported, skipped, len(errors), committed_at - parsed_at)
    logger.info("Upload finished: filename=%s total=%.2fs forecast=%s",
                filename, time.perf_counter() - started_at, "failed" if isinstance(forecast_run, dict) and forecast_run.get("error") else "ok")
    reconciliation_message = (
        f"{inferred_payments} invoice(s) recorded as collected; "
        f"{disappeared_invoices} invoice(s) no longer in the file marked paid."
    )
    if partial_file:
        reconciliation_message += (" This file is much smaller than the last full one, so missing invoices were NOT marked paid. "
                                   "Upload the full outstanding file.")
    return {"imported": imported, "skipped": skipped, "failed": len(errors), "reasons": errors[:100],
            "extraCount": len(extra_columns), "message": reconciliation_message,
            "inferredPayments": inferred_payments, "disappearedInvoices": disappeared_invoices,
            "filename": filename, "snapshotId": snapshot_id, "forecastRun": forecast_run,
            "columnMap": {"customer": col_customer, "invoice": col_invoice, "invoiceAmount": col_invoice_amount, "taxableValue": col_taxable_value,
                          "outstanding": col_outstanding, "documentType": col_doc_type, "dueDate": col_due_date, "salesman": col_salesman,
                          "location": col_location, "creditLimit": col_credit_limit}}


@router.get("/master-data/customer-average-payment-days")
def get_customer_average_payment_days(db: Session = Depends(get_db), user=Depends(_require_user)):
    row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key LIMIT 1',
               {"key": "customer_average_payment_days"})
    payload = _json(row.get("value") if row else None, {}) or {}
    from apps.reports.payment_days import load_customer_delay_profiles
    _, mapping = load_customer_delay_profiles(db)
    if isinstance(payload, dict):
        rows, meta = payload.get("rows", []), payload.get("meta", {})
    elif isinstance(payload, list):
        rows, meta = payload, {}
    else:
        rows, meta = [], {}
    return {"rows": rows if isinstance(rows, list) else [],
            "meta": meta if isinstance(meta, dict) else {}, "mapping": mapping}


AVG_SETTING = "customer_average_payment_days"


def _avg_payload(db):
    row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key LIMIT 1', {"key": AVG_SETTING})
    payload = _json(row.get("value") if row else None, {}) or {}
    if isinstance(payload, list):
        payload = {"rows": payload, "meta": {}}
    rows = payload.get("rows") if isinstance(payload.get("rows"), list) else []
    meta = payload.get("meta") if isinstance(payload.get("meta"), dict) else {}
    return rows, meta


def _avg_save_and_apply(db, user, rows, meta, audit_text):
    """Store the list, then apply it to the latest outstanding upload in the same transaction.
    Earlier upload dates stay frozen; a failure rolls back both steps."""
    from apps.reports.payment_days import normalize_customer_name
    counts: dict[str, int] = {}
    for r in rows:
        k = normalize_customer_name(r.get("customerName"))
        counts[k] = counts.get(k, 0) + 1
    seen: set[str] = set()
    for r in rows:
        k = normalize_customer_name(r.get("customerName"))
        r["duplicate"] = counts[k] > 1 and k in seen
        seen.add(k)
    meta["recordCount"] = len(rows)
    meta["duplicateCount"] = sum(1 for r in rows if r.get("duplicate"))
    value = json.dumps({"rows": rows, "meta": meta}, ensure_ascii=False, separators=(",", ":"))
    existing = _one(db, 'SELECT id FROM public."AppSetting" WHERE key=:key LIMIT 1', {"key": AVG_SETTING})
    if existing:
        db.execute(text('UPDATE public."AppSetting" SET value=:value,"updatedAt"=now() WHERE id=:id'), {"value": value, "id": existing["id"]})
    else:
        db.execute(text('INSERT INTO public."AppSetting" (id,key,value,"updatedAt") VALUES (:id,:key,:value,now())'), {"id": _id(), "key": AVG_SETTING, "value": value})
    _audit(db, user, "CUSTOMER_AVG_PAYMENT_DAYS_UPLOADED", audit_text)
    from apps.reports.outstanding_ledger import restamp_latest_avg_days, latest_upload_summary
    from apps.reports.payment_days import load_customer_delay_profiles
    try:
        restamped = restamp_latest_avg_days(db)
        _, mapping = load_customer_delay_profiles(db)
        latest_summary = latest_upload_summary(db, user, business_today())
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {"rows": rows, "meta": meta, "restampedInvoices": restamped, "mapping": mapping, "latestUploadCoverage": latest_summary}


@router.post("/master-data/customer-average-payment-days")
def upload_customer_average_payment_days(file: UploadFile = File(...),
                                         db: Session = Depends(get_db),
                                         user=Depends(_require_user)):
    _upload_admin(user)
    # Keep synchronous parsing and SQLAlchemy work off the ASGI event loop.
    filename = (file.filename or "").lower()
    content = file.file.read()
    if not filename.endswith((".xlsx", ".xlsm", ".xls", ".csv")):
        raise HTTPException(400, "Upload an .xlsx, .xlsm, .xls or .csv file.")
    if not content:
        raise HTTPException(400, "The uploaded file is empty.")
    from apps.reports.payment_days import normalize_customer_name
    from apps.uploads import avg_days as AD
    try:
        raw, early, early_sheet = AD.read_workbook(content, filename, _read_spreadsheet_raw)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(400, f"Could not parse the spreadsheet: {exc}") from exc
    raw = [r for r in raw if r and any(v not in (None, "") for v in r)]
    if len(raw) < 2:
        raise HTTPException(400, "No customer rows found in the spreadsheet.")
    records, duplicates, skipped, found = AD.parse_rows(raw, normalize_customer_name, early)
    if records is None:
        raise HTTPException(400, "Could not identify the Customer column and an average delay days (or average early days) column.")
    if not records:
        raise HTTPException(400, "No valid customer records were found.")
    # Hand-typed rows for customers that are not in this file stay; customers in the file take the file's figures.
    old_rows, _ = _avg_payload(db)
    in_file = {normalize_customer_name(r["customerName"]) for r in records}
    kept = [r for r in old_rows if r.get("source") == "manual" and normalize_customer_name(r.get("customerName")) not in in_file]
    meta = {"uploadedAt": datetime.utcnow().isoformat() + "Z", "filename": file.filename, "skippedRows": skipped,
            "columns": found, "earlyFrom": early_sheet, "keptManualRows": len(kept)}
    out = _avg_save_and_apply(db, user, records + kept, meta, f"Imported {len(records)} customer average payment-day records")
    out["message"] = ("Customer average payment days saved." + (f" Average early days were worked out from the '{early_sheet}' sheet." if early_sheet else "")
                      + (f" {len(kept)} hand-typed row(s) not in the file were kept." if kept else "")
                      + " The latest outstanding upload was updated; earlier upload assumptions remain unchanged.")
    return out


@router.post("/master-data/customer-average-payment-days/row")
def save_customer_average_payment_row(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _not_salesperson(user)
    """Add or change one customer by hand. originalName is the name the row had before (for a rename)."""
    from apps.reports.payment_days import normalize_customer_name
    from apps.uploads import avg_days as AD
    try:
        row = AD.clean_manual(body)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    rows, meta = _avg_payload(db)
    is_new = not body.get("originalName")
    orig = normalize_customer_name(body.get("originalName") or row["customerName"])
    new_key = normalize_customer_name(row["customerName"])
    if (is_new or new_key != orig) and any(normalize_customer_name(r.get("customerName")) == new_key for r in rows):
        raise HTTPException(409, "A customer with that name is already in the list. Use Edit on that row.")
    row.update({"source": "manual", "editedAt": datetime.utcnow().isoformat() + "Z", "editedBy": user.get("name") or user.get("email") or ""})
    idx = next((i for i, r in enumerate(rows) if normalize_customer_name(r.get("customerName")) == orig), None)
    if idx is None:
        rows.append(row)
    else:
        rows[idx] = {**rows[idx], **row}
    meta.setdefault("uploadedAt", datetime.utcnow().isoformat() + "Z")
    out = _avg_save_and_apply(db, user, rows, meta, f"Edited average payment days for {row['customerName']}")
    out["message"] = "Saved. The latest outstanding upload was updated."
    return out


@router.delete("/master-data/customer-average-payment-days/row")
def delete_customer_average_payment_row(name: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    _not_salesperson(user)
    from apps.reports.payment_days import normalize_customer_name
    rows, meta = _avg_payload(db)
    key = normalize_customer_name(name)
    left = [r for r in rows if normalize_customer_name(r.get("customerName")) != key]
    if len(left) == len(rows):
        raise HTTPException(404, "Customer not in the list")
    out = _avg_save_and_apply(db, user, left, meta, f"Removed {name} from average payment days")
    out["message"] = "Removed. The latest outstanding upload was updated."
    return out
