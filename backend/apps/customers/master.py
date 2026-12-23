"""Customer Master: the one list of customers every part of the application can read.

Columns (exactly the master sheet): Customer Name, Payment Terms, Salesman, Reviewer, Average Early Days, Average Delay Days, Status.

* The master rows live in recon.customer_master (this module's own table; the original tables are not altered).
* Average delay / early days (and the salesman and reviewer text) are ALSO written into the average-payment-days list the forecast and the
  outstanding upload already read (AppSetting customer_average_payment_days), so nothing that reads it needs to change.
* A customer that is only in the directory (public."Customer") or only in the average-payment-days list is shown too, with what is known,
  until someone saves it; nothing is lost and nothing has to be uploaded first.
* ``master_index(db)`` / ``lookup`` are the read side for other modules: look a customer up by name and get terms, salesman, reviewer,
  average days and status.
"""
from __future__ import annotations

import csv
import io
import re
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response
from sqlalchemy import text
from sqlalchemy.orm import Session

from apps.analytics.payment_days import normalize_customer_name
from apps.customers.salesman_alias import LABELS, NONE_LABEL, canonical
from apps.legacy_api.common import _audit, _id, _json, _one, _require_user, _rows, _upload_admin, get_db

router = APIRouter(tags=["Customers"])

HEADERS = ["Customer Name", "Payment Terms", "Salesman", "Reviewer", "Average Early Days", "Average Delay Days", "Status"]
STATUSES = ("Active", "Not Active")
AVG_SETTING = "customer_average_payment_days"
_READY = {"done": False}
_ALNUM = re.compile(r"[^a-z0-9]")


def _h(v: Any) -> str:
    return _ALNUM.sub("", str(v or "").lower())


def ensure_table(db) -> None:
    if _READY["done"]:
        return
    # Two requests can arrive together on first use: a transaction-level advisory lock makes the second one wait, then find the table.
    from sqlalchemy.exc import IntegrityError, ProgrammingError
    for attempt in (1, 2):
        try:
            db.execute(text("SELECT pg_advisory_xact_lock(747310021)"))
            db.execute(text("CREATE SCHEMA IF NOT EXISTS recon"))
            db.execute(text('''CREATE TABLE IF NOT EXISTS recon.customer_master (
                "nameKey" text PRIMARY KEY, name text NOT NULL, "paymentTerms" text, salesman text, reviewer text,
                "avgEarly" numeric, "avgDelay" numeric, status text NOT NULL DEFAULT 'Active',
                "updatedAt" timestamp NOT NULL DEFAULT now(), "updatedByName" text)'''))
            db.commit()
            break
        except (IntegrityError, ProgrammingError):
            db.rollback()
            if attempt == 2:
                raise
    _READY["done"] = True


def _not_salesperson(user) -> None:
    if str(user.get("role") or "").upper() in ("SALESMAN", "SALES_REP"):
        raise HTTPException(403, "Changing the customer master is not available to salespeople.")


def clean_status(v: Any) -> str:
    s = _h(v)
    if s in ("", "active", "yes", "y", "true", "1", "live"):
        return "Active"
    if s in ("notactive", "inactive", "no", "n", "false", "0", "closed", "dormant", "disabled"):
        return "Not Active"
    raise ValueError(f"Status must be Active or Not Active (not '{v}')")


def _number(v: Any, label: str):
    if v in (None, ""):
        return None
    try:
        n = float(str(v).replace(",", "").strip()) if not isinstance(v, (int, float)) else float(v)
    except ValueError:
        raise ValueError(f"{label} must be a number") from None
    if n < 0 or n > 9999:
        raise ValueError(f"{label} must be between 0 and 9999")
    return round(n, 2)


def clean_row(body: dict, *, keep_custom: bool = False) -> dict:
    """One master row from user input (screen or file). Raises ValueError with a sentence a person can act on.
    keep_custom: a salesman typed on the screen is kept as written when it is not on the list (an uploaded sheet saves Unassigned)."""
    name = re.sub(r"\s+", " ", str(body.get("name") or body.get("customerName") or "")).strip()
    if not name:
        raise ValueError("Customer name is required")
    pick = lambda *keys: next((body[k] for k in keys if k in body), None)  # noqa: E731
    return {
        "name": name[:200], "nameKey": normalize_customer_name(name),
        "paymentTerms": (str(pick("paymentTerms", "Payment Terms") or "").strip() or None),
        "salesman": canonical(pick("salesman", "Salesman")) or (str(pick("salesman", "Salesman")).strip()[:120] if keep_custom else NONE_LABEL),
        "reviewer": (str(pick("reviewer", "Reviewer") or "").strip()[:120] or None),
        "avgEarly": _number(pick("avgEarly", "Average Early Days"), "Average early days"),
        "avgDelay": _number(pick("avgDelay", "Average Delay Days"), "Average delay days"),
        "status": clean_status(pick("status", "Status")),
    }


# ---------- reading ----------
def _avg_rows(db) -> list[dict]:
    row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:k LIMIT 1', {"k": AVG_SETTING})
    payload = _json(row.get("value") if row else None, {}) or {}
    if isinstance(payload, list):
        return payload
    rows = payload.get("rows") if isinstance(payload, dict) else []
    return rows if isinstance(rows, list) else []


def master_rows(db) -> list[dict]:
    """Every customer the application knows, one row each: saved master rows first, then what the average-payment-days list and the
    customer directory add for names that have no master row yet."""
    ensure_table(db)
    out: dict[str, dict] = {}
    for r in _rows(db, 'SELECT "nameKey", name, "paymentTerms", salesman, reviewer, "avgEarly", "avgDelay", status FROM recon.customer_master'):
        out[r["nameKey"]] = {"key": r["nameKey"], "name": r["name"], "paymentTerms": r["paymentTerms"] or "", "salesman": r["salesman"] or "",
                             "reviewer": r["reviewer"] or "", "avgEarly": None if r["avgEarly"] is None else float(r["avgEarly"]),
                             "avgDelay": None if r["avgDelay"] is None else float(r["avgDelay"]), "status": r["status"] or "Active", "saved": True}
    if out:                      # a saved master (an uploaded sheet) is the whole list: nothing else is added to it
        return _with_ids(db, out)
    for a in _avg_rows(db):
        if not isinstance(a, dict):
            continue
        k = normalize_customer_name(a.get("customerName"))
        if k and k not in out:
            out[k] = {"key": k, "name": a.get("customerName"), "paymentTerms": "", "salesman": a.get("salesman") or "", "reviewer": a.get("reviewer") or "",
                      "avgEarly": a.get("averageEarlyDays"), "avgDelay": a.get("averageDaysToPay"), "status": "Active", "saved": False}
    staff: dict[str, str] = {}
    for s in _rows(db, '''SELECT cs."customerId" AS cid, cs.role::text AS role, s.name FROM public."CustomerStaff" cs JOIN public."Staff" s ON s.id=cs."staffId"
            WHERE cs.role::text IN ('SREP1','SALES_TEAM') ORDER BY CASE cs.role::text WHEN 'SREP1' THEN 0 ELSE 1 END'''):
        staff.setdefault(s["cid"], s["name"])
    ids: dict[str, str] = {}
    for c in _rows(db, 'SELECT id, name FROM public."Customer"'):
        k = normalize_customer_name(c["name"])
        if not k:
            continue
        ids.setdefault(k, c["id"])
        if k not in out:
            out[k] = {"key": k, "name": c["name"], "paymentTerms": "", "salesman": staff.get(c["id"], ""), "reviewer": "", "avgEarly": None,
                      "avgDelay": None, "status": "Active", "saved": False}
    return _with_ids(db, out)


def _with_ids(db, out: dict) -> list[dict]:
    ids: dict[str, str] = {}
    for c in _rows(db, 'SELECT id, name FROM public."Customer"'):
        k = normalize_customer_name(c["name"])
        if k:
            ids.setdefault(k, c["id"])
    for k, row in out.items():
        row["customerId"] = ids.get(k)
        row["inDirectory"] = k in ids
    return sorted(out.values(), key=lambda r: str(r["name"]).lower())


def lookup(db) -> dict[str, dict]:
    """{normalised customer name: row} for other modules."""
    return {r["key"]: r for r in master_rows(db)}


def master_of(index: dict, name: Any) -> dict | None:
    return index.get(normalize_customer_name(name))


# ---------- writing ----------
def _blob_sync(db, user, rows: list[dict], old_names: dict[str, str], clear_blank: bool, audit_text: str) -> dict:
    """Mirror delay / early / salesman / reviewer into the average-payment-days list (see module docstring) and save once."""
    from apps.uploads.routes import _avg_payload, _avg_save_and_apply
    blob, meta = _avg_payload(db)
    by_key = {normalize_customer_name(b.get("customerName")): i for i, b in enumerate(blob)}
    now = datetime.utcnow().isoformat() + "Z"
    who = user.get("name") or user.get("email") or ""
    changed = 0
    for r in rows:
        k = r["nameKey"]
        old = old_names.get(k)                                    # a rename: the row used to be called something else
        idx = by_key.get(normalize_customer_name(old)) if old else by_key.get(k)
        has_avg = r["avgDelay"] is not None or r["avgEarly"] is not None
        if idx is None and not has_avg:
            continue
        if idx is None:
            blob.append({"customerName": r["name"], "averageDaysToPay": r["avgDelay"], "averageEarlyDays": r["avgEarly"], "source": "manual",
                         **({"salesman": r["salesman"]} if r["salesman"] else {}), **({"reviewer": r["reviewer"]} if r["reviewer"] else {}),
                         "editedAt": now, "editedBy": who})
            by_key[k] = len(blob) - 1
            changed += 1
            continue
        cur = blob[idx]
        if not has_avg and clear_blank:                            # both numbers cleared by hand: back to the default assumption
            blob.pop(idx)
            by_key = {normalize_customer_name(b.get("customerName")): i for i, b in enumerate(blob)}
            changed += 1
            continue
        new = {**cur, "customerName": r["name"]}
        for field, val in (("averageDaysToPay", r["avgDelay"]), ("averageEarlyDays", r["avgEarly"])):
            if val is not None or clear_blank:
                new[field] = val
        for field, val in (("salesman", r["salesman"]), ("reviewer", r["reviewer"])):
            if val:
                new[field] = val
            elif clear_blank:
                new.pop(field, None)
        if new != cur:
            new.update({"editedAt": now, "editedBy": who})
            blob[idx] = new
            changed += 1
    if not changed:
        db.commit()
        return {}
    return _avg_save_and_apply(db, user, blob, meta, audit_text)


def save_rows(db, user, rows: list[dict], *, old_names: dict[str, str] | None = None, clear_blank: bool, audit_text: str, sync_offers: bool = True) -> dict:
    """Upsert cleaned rows (table first, then the mirror), in one transaction."""
    ensure_table(db)
    who = (user.get("name") or user.get("email") or "")[:120]
    old_names = old_names or {}
    if not db_saved(db):
        # First edit before any sheet was uploaded: keep the customers that were listed from the directory, or the master would shrink to this one row.
        for r in master_rows(db):
            if r["key"] not in {x["nameKey"] for x in rows}:
                db.execute(text('''INSERT INTO recon.customer_master ("nameKey",name,"paymentTerms",salesman,reviewer,"avgEarly","avgDelay",status,"updatedAt","updatedByName")
                    VALUES (:k,:n,:t,:s,:r,:e,:d,:st,now(),:w) ON CONFLICT ("nameKey") DO NOTHING'''),
                    {"k": r["key"], "n": r["name"], "t": r["paymentTerms"] or None, "s": r["salesman"] or None, "r": r["reviewer"] or None,
                     "e": r["avgEarly"], "d": r["avgDelay"], "st": r["status"], "w": who})
    for r in rows:
        old = old_names.get(r["nameKey"])
        if old and normalize_customer_name(old) != r["nameKey"]:
            db.execute(text('DELETE FROM recon.customer_master WHERE "nameKey"=:k'), {"k": normalize_customer_name(old)})
        db.execute(text('''INSERT INTO recon.customer_master ("nameKey",name,"paymentTerms",salesman,reviewer,"avgEarly","avgDelay",status,"updatedAt","updatedByName")
                VALUES (:nameKey,:name,:paymentTerms,:salesman,:reviewer,:avgEarly,:avgDelay,:status,now(),:who)
                ON CONFLICT ("nameKey") DO UPDATE SET name=EXCLUDED.name, "paymentTerms"=EXCLUDED."paymentTerms", salesman=EXCLUDED.salesman,
                    reviewer=EXCLUDED.reviewer, "avgEarly"=EXCLUDED."avgEarly", "avgDelay"=EXCLUDED."avgDelay", status=EXCLUDED.status,
                    "updatedAt"=now(), "updatedByName"=:who'''), {**r, "who": who})
    _audit(db, user, "CUSTOMER_MASTER_SAVED", audit_text)
    if sync_offers:
        _offers_sync(db, user, rows, create=True)
    try:
        return _blob_sync(db, user, rows, {k: v for k, v in old_names.items()}, clear_blank, audit_text)
    except Exception:
        db.rollback()
        raise


def _offers_sync(db, user, rows: list[dict], *, create: bool) -> dict:
    """Salesman, status and (blank) terms of these master rows also reach the matching Offers customers. Never blocks the master save."""
    try:
        from apps.sales.sync import push_master_to_offers
        with db.begin_nested():
            return push_master_to_offers(db, rows, create=create, user=user)
    except Exception:
        import logging
        logging.getLogger(__name__).exception("Customer master -> Offers sync failed")
        return {}


def db_saved(db) -> list[dict]:
    ensure_table(db)
    return _rows(db, 'SELECT "nameKey", name FROM recon.customer_master')


def replace_master(db, user, rows: list[dict], *, audit_text: str) -> None:
    """The uploaded sheet becomes the master, and the forecast's average-days list is rebuilt from it in the same transaction."""
    from apps.uploads.routes import _avg_payload, _avg_save_and_apply
    ensure_table(db)
    who = (user.get("name") or user.get("email") or "")[:120]
    db.execute(text("DELETE FROM recon.customer_master"))
    for r in rows:
        db.execute(text('''INSERT INTO recon.customer_master ("nameKey",name,"paymentTerms",salesman,reviewer,"avgEarly","avgDelay",status,"updatedAt","updatedByName")
            VALUES (:nameKey,:name,:paymentTerms,:salesman,:reviewer,:avgEarly,:avgDelay,:status,now(),:who)'''), {**r, "who": who})
    synced = _offers_sync(db, user, rows, create=False)
    old, meta = _avg_payload(db)
    old_by = {normalize_customer_name(b.get("customerName")): b for b in old}
    now = datetime.utcnow().isoformat() + "Z"
    blob = []
    for r in rows:
        if r["avgDelay"] is None and r["avgEarly"] is None:
            continue
        keep = old_by.get(r["nameKey"], {})
        blob.append({**keep, "customerName": r["name"], "averageDaysToPay": r["avgDelay"], "averageEarlyDays": r["avgEarly"],
                     "salesman": r["salesman"] or None, "reviewer": r["reviewer"] or None, "source": "master", "editedAt": now, "editedBy": who})
    blob = [{k: v for k, v in b.items() if v is not None or k in ("averageDaysToPay", "averageEarlyDays")} for b in blob]
    meta = {**meta, "uploadedAt": now, "filename": "Customer Master"}
    _audit(db, user, "CUSTOMER_MASTER_REPLACED", audit_text)
    _avg_save_and_apply(db, user, blob, meta, audit_text)
    return synced


def _summary(db) -> dict:
    rows = master_rows(db)
    return {"rows": rows, "headers": HEADERS, "count": len(rows),
            "options": {"salesman": LABELS, "reviewer": sorted({r["reviewer"] for r in rows if r["reviewer"]}),
                        "paymentTerms": sorted({r["paymentTerms"] for r in rows if r["paymentTerms"]}), "status": list(STATUSES)}}


# ---------- routes ----------
@router.get("/master-data/customer-master")
def get_master(db: Session = Depends(get_db), user=Depends(_require_user)):
    return _summary(db)


@router.put("/master-data/customer-master/row")
def put_row(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Add or change one customer. originalName: what the row was called before, for a rename."""
    _not_salesperson(user)
    try:
        row = clean_row(body, keep_custom=True)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    existing = lookup(db)
    original = str(body.get("originalName") or "").strip()
    okey = normalize_customer_name(original) if original else None
    if (not original or okey != row["nameKey"]) and row["nameKey"] in existing:
        raise HTTPException(409, "A customer with that name is already in the master. Edit that row instead.")
    save_rows(db, user, [row], old_names={row["nameKey"]: original} if original and okey != row["nameKey"] else {}, clear_blank=True,
              audit_text=f"Customer master: {row['name']}")
    return {"success": True, **_summary(db)}


@router.delete("/master-data/customer-master/row")
def delete_row(name: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Remove the saved master row (and the average-days row) of a customer. A customer that is still in the directory stays listed, unsaved."""
    _not_salesperson(user)
    ensure_table(db)
    key = normalize_customer_name(name)
    gone = db.execute(text('DELETE FROM recon.customer_master WHERE "nameKey"=:k'), {"k": key}).rowcount
    from apps.uploads.routes import _avg_payload, _avg_save_and_apply
    blob, meta = _avg_payload(db)
    left = [b for b in blob if normalize_customer_name(b.get("customerName")) != key]
    if not gone and len(left) == len(blob):
        raise HTTPException(404, "Customer not in the master")
    _audit(db, user, "CUSTOMER_MASTER_REMOVED", name)
    if len(left) != len(blob):
        _avg_save_and_apply(db, user, left, meta, f"Removed {name} from the customer master")
    else:
        db.commit()
    return {"success": True, **_summary(db)}


def _parse_upload(filename: str, content: bytes) -> list[list[Any]]:
    if filename.lower().endswith(".csv"):
        text_ = content.decode("utf-8-sig", errors="replace")
        return [row for row in csv.reader(io.StringIO(text_))]
    from apps.uploads.routes import _read_spreadsheet_raw
    return _read_spreadsheet_raw(filename, content)


def parse_master_sheet(raw: list[list[Any]]) -> tuple[list[dict], list[str], list[str]]:
    """Rows of the master sheet -> (cleaned rows, problems, columns found). Columns are found by name; extra columns are ignored."""
    raw = [r for r in raw if r and any(v not in (None, "") for v in r)]
    head_at = next((i for i, r in enumerate(raw[:15]) if any(_h(c) in ("customername", "customer", "name", "party", "partyname") for c in r)), None)
    if head_at is None:
        raise HTTPException(400, "The first row must have the column names: " + ", ".join(HEADERS) + ".")
    names = [_h(c) for c in raw[head_at]]
    want = {"name": ("customername", "customer", "name", "party", "partyname"), "paymentTerms": ("paymentterms", "terms", "payment", "paymentterm", "creditterms"),
            "salesman": ("salesman", "salesperson", "salesrep", "salesmanname"), "reviewer": ("reviewer", "reviewedby", "collectionowner"),
            "avgEarly": ("averageearlydays", "avgearlydays", "earlydays", "averageearly"),
            "avgDelay": ("averagedelaydays", "avgdelaydays", "delaydays", "averagedelay", "averagedaystopay"), "status": ("status", "active", "activestatus")}
    col = {f: next((i for i, n in enumerate(names) if n in opts), None) for f, opts in want.items()}
    if col["name"] is None:
        raise HTTPException(400, "No Customer Name column found.")
    rows, problems, seen = [], [], {}
    for n, r in enumerate(raw[head_at + 1:], start=head_at + 2):
        get = lambda f: (r[col[f]] if col[f] is not None and col[f] < len(r) else None)  # noqa: E731
        try:
            row = clean_row({"name": get("name"), "paymentTerms": get("paymentTerms"), "salesman": get("salesman"), "reviewer": get("reviewer"),
                             "avgEarly": get("avgEarly"), "avgDelay": get("avgDelay"), "status": get("status")})
        except ValueError as exc:
            if str(get("name") or "").strip():
                problems.append(f"Row {n} ({str(get('name'))[:40]}): {exc}")
            continue
        said = str(get("salesman") or "").strip()
        if said and canonical(said) is None:
            problems.append(f"Row {n} ({row['name'][:40]}): salesman \"{said[:40]}\" is not on the salesman list, saved as Unassigned.")
        if row["nameKey"] in seen:
            problems.append(f"Row {n} ({row['name'][:40]}) repeats an earlier customer; the later row is used.")
        seen[row["nameKey"]] = row
    found = [HEADERS[i] for i, f in enumerate(("name", "paymentTerms", "salesman", "reviewer", "avgEarly", "avgDelay", "status")) if col[f] is not None]
    return list(seen.values()), problems, found


@router.post("/master-data/customer-master/upload")
def upload_master(file: UploadFile = File(...), db: Session = Depends(get_db), user=Depends(_require_user)):
    """The master sheet, as downloaded.
    The file REPLACES the master: customers not in it are removed, and what a cell holds (blank included) is what is saved."""
    _upload_admin(user)
    name, content = (file.filename or ""), file.file.read()
    if not name.lower().endswith((".xlsx", ".xlsm", ".xls", ".csv")):
        raise HTTPException(400, "Upload an .xlsx, .xlsm, .xls or .csv file.")
    if not content:
        raise HTTPException(400, "The uploaded file is empty.")
    try:
        raw = _parse_upload(name, content)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(400, f"Could not read the file: {exc}") from exc
    rows, problems, found = parse_master_sheet(raw)
    if not rows:
        raise HTTPException(400, "No customer rows were found. " + (problems[0] if problems else ""))
    ensure_table(db)
    before = {r["nameKey"] for r in db_saved(db)}
    new = sum(1 for r in rows if r["nameKey"] not in before)
    dropped = len(before - {r["nameKey"] for r in rows})
    synced = replace_master(db, user, rows, audit_text=f"Customer master replaced by upload: {name}, {len(rows)} customers ({new} new, {dropped} removed)") or {}
    offers = f" Offers customers updated to match (salesman, active / not active): {synced['updated']}." if synced.get("updated") else ""
    return {"success": True, "message": f"The master now has exactly the {len(rows)} customers in the file ({new} new, {len(rows) - new} updated, {dropped} not in the file removed)." + offers, "problems": problems[:50],
            "problemCount": len(problems), "columns": found, **_summary(db)}


@router.get("/master-data/customer-master/download")
def download_master(status: str = "", db: Session = Depends(get_db), user=Depends(_require_user)):
    """The master as an Excel sheet with the same seven columns the upload reads."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
    rows = master_rows(db)
    if status in STATUSES:
        rows = [r for r in rows if r["status"] == status]
    wb = Workbook()
    ws = wb.active
    ws.title = "Customer Master"
    ws.append(HEADERS)
    for r in rows:
        ws.append([r["name"], r["paymentTerms"] or None, r["salesman"] or None, r["reviewer"] or None, r["avgEarly"], r["avgDelay"], r["status"]])
    for c in ws[1]:
        c.font, c.fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="1B2943")
        c.alignment = Alignment(vertical="center")
    for i, w in enumerate((46, 16, 20, 16, 18, 18, 12), start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    for row in ws.iter_rows(min_row=2, min_col=5, max_col=6):
        for c in row:
            c.number_format = "0.0"
    ws.freeze_panes = "B2"
    ws.auto_filter.ref = ws.dimensions
    buf = io.BytesIO()
    wb.save(buf)
    stamp = datetime.now().strftime("%Y%m%d")
    return Response(buf.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="Customer_Master_{stamp}.xlsx"'})


@router.get("/customers/master/lookup")
def master_lookup(db: Session = Depends(get_db), user=Depends(_require_user)):
    """For every screen: a light list of the master (name, terms, salesman, reviewer, average days, status). Any signed-in user."""
    rows = master_rows(db)
    return {"customers": [{k: r[k] for k in ("key", "name", "customerId", "paymentTerms", "salesman", "reviewer", "avgEarly", "avgDelay", "status")} for r in rows]}