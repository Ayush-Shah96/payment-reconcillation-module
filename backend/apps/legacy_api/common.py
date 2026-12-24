"""Compatibility API for the original Collections Prisma schema.

Core persistence targets the original 23 public tables. Forecasting and bank-
reconciliation extensions use separately managed optional tables. The module
uses quoted PostgreSQL identifiers and avoids ORM metadata-driven migrations.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from uuid import uuid4
import json
import re

import bcrypt
from fastapi import APIRouter, Depends, HTTPException, Request, Response, UploadFile, File
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session
from zoneinfo import ZoneInfo

from config.settings import settings as app_settings


def business_today() -> date:
    """Today's date in the configured business timezone (BUSINESS_TIMEZONE, normally Asia/Kolkata)."""
    return datetime.now(ZoneInfo(app_settings.business_timezone)).date()


from infrastructure.database.session import get_db
from config.security import create_token, decode_token


bearer = HTTPBearer(auto_error=False)

EXPECTED_TABLES = {
    "Account", "Action", "AppSetting", "AutomationConfig", "AutomationRule",
    "Commitment", "Customer", "CustomerStaff", "EmailTemplate", "Invoice",
    "InvoiceAudit", "Payment", "Reminder", "ReportConfig", "SalesmanMapping",
    "Session", "Snapshot", "Staff", "User", "UserActionLog",
    "VerificationToken", "_SalesmenVisibility", "_prisma_migrations",
}

# These are application extensions, not part of the original 23-table schema.
# They can be created by the relevant feature flows and must not be reported as
# unexpected tables by health/readiness checks.
OPTIONAL_TABLES = {
    "CollectionsCollectedSnapshot", "CollectionsForecastLine",
    "CollectionsForecastMonth", "CollectionsForecastRun", "OutstandingLedger", "CollectionsCollectedEntry",
    "PaymentReceipt", "sales_settings", "sales_roles", "sales_customer", "sales_product", "sales_customer_product", "sales_offer", "sales_offer_line", "sales_meeting", "sales_draft", "sales_template", "sales_pref", "sales_day", "sales_offer_dismissal", "sales_offer_event", "sales_offer_format", "UserOsSalesman",
}

def _id() -> str:
    return "c" + uuid4().hex[:24]

def _dict(row):
    if row is None:
        return None
    return dict(row._mapping if hasattr(row, "_mapping") else row)

def _rows(db, sql, params=None):
    return [_dict(r) for r in db.execute(text(sql), params or {}).fetchall()]

def _one(db, sql, params=None):
    return _dict(db.execute(text(sql), params or {}).first())

def _json(value, default=None):
    if value is None:
        return default
    if isinstance(value, (dict, list)):
        return value
    try:
        return json.loads(value)
    except Exception:
        return default

def _next_reminder_date(base, recurrence):
    if not isinstance(recurrence,dict): return base+timedelta(days=7)
    interval=max(1,int(recurrence.get("interval") or 1))
    kind=recurrence.get("type") or "weekly"
    if kind=="daily": return base+timedelta(days=interval)
    if kind=="weekly":
        targets=recurrence.get("daysOfWeek") or []
        if not targets: return base+timedelta(days=7*interval)
        current=(base.weekday()+1)%7
        diffs=[(int(d)-current+7)%7 for d in targets]
        diffs=[d for d in diffs if d>0]
        return base+timedelta(days=min(diffs) if diffs else 7*interval)
    if kind=="monthly":
        month_index=base.year*12+(base.month-1)+interval
        year,month0=divmod(month_index,12); month=month0+1
        day=min(int(recurrence.get("dayOfMonth") or base.day),28)
        return base.replace(year=year,month=month,day=day)
    if kind=="yearly":
        try: return base.replace(year=base.year+interval)
        except ValueError: return base.replace(year=base.year+interval,month=2,day=28)
    return base+timedelta(days=7*interval)

def _iso(value):
    return value.isoformat() if hasattr(value, "isoformat") else value

def _num(value):
    return float(value or 0)

def _require_user(request: Request, credentials: HTTPAuthorizationCredentials | None = Depends(bearer), db: Session = Depends(get_db)):
    # An administrator's signed impersonation cookie may temporarily select a
    # target account while preserving the real bearer token for exit.
    impersonation = request.cookies.get("impersonate_token")
    payload = None
    if impersonation:
        # A stale/invalid impersonation cookie must not mask a valid login
        # bearer token. This can happen when an impersonation session expires
        # or the browser retains its cookie after a frontend sign-out.
        try:
            payload = decode_token(impersonation)
        except HTTPException:
            payload = None
    if payload is None:
        if not credentials:
            raise HTTPException(401, "Unauthorized")
        payload = decode_token(credentials.credentials)
    uid = str(payload.get("sub") or "")
    user = _one(db, '''SELECT id,name,email,username,alias,role::text AS role,"isActive" AS is_active,
        "createdById" AS created_by_id FROM public."User" WHERE id=:id''', {"id": uid})
    if not user or not user["is_active"]:
        raise HTTPException(401, "Account is inactive or session has expired")
    return user

def _admin(user):
    if user["role"] not in ("SUPER_ADMIN", "ADMIN", "SUPERADMIN"):
        raise HTTPException(403, "Administrator access required")

def _upload_admin(user):
    """Uploading files is limited to administrators and super administrators."""
    if str(user.get("role") or "").upper() not in ("ADMIN", "SUPER_ADMIN", "SUPERADMIN"):
        raise HTTPException(403, "Uploading files is limited to administrators and super administrators.")


ACCOUNTS_UPLOAD_ROLES = ("ADMIN", "SUPER_ADMIN", "SUPERADMIN", "ACCOUNTANT", "ACCOUNTS")


def _upload_accounts(user):
    """Bank statements, ledgers and cheque entries: administrators and every accountant may upload them."""
    if str(user.get("role") or "").upper() not in ACCOUNTS_UPLOAD_ROLES:
        raise HTTPException(403, "Uploading bank statements, ledgers and cheques is limited to accountants and administrators.")


def _audit(db, user, action, details=""):
    db.execute(text('''INSERT INTO public."UserActionLog" (id,"userId",action,details,"createdAt")
        VALUES (:id,:uid,:action,:details,now())'''),
        {"id": _id(), "uid": user["id"], "action": str(action)[:120], "details": str(details)[:10000]})

def _setting(db, key, default=None):
    row = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:key LIMIT 1', {"key": key})
    return row["value"] if row else default

def _customer(db, cid):
    return _one(db, '''SELECT id,name,key,email1,email2,email3,phone,phone2,note,
        "isSnoozed" AS is_snoozed,"snoozedUntil" AS snoozed_until,"isPaid" AS is_paid,
        "creditLimit" AS credit_limit,"originalCreditLimit" AS original_credit_limit,
        "isPinned" AS is_pinned,emails,"toMails" AS to_mails,"ccMails" AS cc_mails,
        "parentId" AS parent_id,"locationTags" AS location_tags
        FROM public."Customer" WHERE id=:id''', {"id": cid})

def _invoice(db, iid):
    row=_one(db, '''SELECT i.id,i."invoiceNumber" AS "invoiceNumber",i."invoiceDate" AS "invoiceDate",
        i."dueDate" AS "dueDate",i."creditPeriod" AS "creditPeriod",i."invoiceAmount" AS "invoiceAmount",
        i."outstandingAmount" AS "outstandingAmount",i."daysOverdue" AS "daysOverdue",i."isPaid" AS "isPaid",
        i.note,i."extraFields" AS "extraFields",i."snapshotId" AS "snapshotId",i."customerId" AS "customerId",
        i."prevOutstanding" AS "prevOutstanding",i.location,c.name AS "customerName"
        FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId" WHERE i.id=:id''', {"id": iid})
    if row:
        row["customer"]={"id":row["customerId"],"name":row["customerName"]}
        row["invoiceAmount"]=_num(row["invoiceAmount"]); row["outstandingAmount"]=_num(row["outstandingAmount"])
        row["extraFields"]=_json(row.get("extraFields"),{})
    return row

def _customer_payload(db, c):
    invoices = _rows(db, '''SELECT id,"invoiceNumber" AS "invoiceNumber","invoiceDate" AS "invoiceDate",
        "dueDate" AS "dueDate","invoiceAmount" AS "invoiceAmount","outstandingAmount" AS "outstandingAmount",
        "daysOverdue" AS "daysOverdue","isPaid" AS "isPaid",note,"extraFields" AS "extraFields",location
        FROM public."Invoice" WHERE "customerId"=:cid ORDER BY "dueDate" NULLS LAST,"invoiceDate" DESC''', {"cid": c["id"]})
    total = sum((_num(i["outstandingAmount"]) for i in invoices if not i["isPaid"]), 0.0)
    overdue = sum((_num(i["outstandingAmount"]) for i in invoices if not i["isPaid"] and i["dueDate"] and i["dueDate"].date() < business_today()), 0.0)
    payments = _rows(db, '''SELECT p.id,p.amount,p."paymentDate" AS "paymentDate",p.source::text AS source,p.note,
        p."invoiceId" AS "invoiceId" FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId"
        WHERE i."customerId"=:cid ORDER BY p."paymentDate" DESC''', {"cid": c["id"]})
    commitments = _rows(db, '''SELECT id,amount,"promisedDate" AS "promisedDate",status::text AS status,
        "fulfilledAmount" AS "fulfilledAmount",note,"invoiceId" AS "invoiceId"
        FROM public."Commitment" WHERE "customerId"=:cid ORDER BY "promisedDate"''', {"cid": c["id"]})
    d = dict(c)
    d.update({"invoices": invoices, "payments": payments, "commitments": commitments,
              "outstanding": total, "totalOutstanding": total, "overdue": overdue,
              "invoiceCount": len(invoices), "totalInvoices": len(invoices),
              "email": c.get("email1"), "isSnoozed": c.get("is_snoozed"),
              "snoozedUntil": _iso(c.get("snoozed_until")), "isPaid": c.get("is_paid"),
              "creditLimit": _num(c.get("credit_limit")), "originalCreditLimit": _num(c.get("original_credit_limit")),
              "isPinned": c.get("is_pinned"), "toMails": _json(c.get("to_mails"), []),
              "ccMails": _json(c.get("cc_mails"), []), "locationTags": _json(c.get("location_tags"), [])})
    return d

def _salesman_identity_key(value):
    """Normalise a salesperson label for matching User identities to Staff."""
    key = re.sub(r"[^a-z0-9]+", "", str(value or "").casefold())     # quotes, spaces, dashes do not matter
    return key[:-4] if key.endswith("bulk") and len(key) > 4 else key   # 'AARTI KATKE- BULK' and '"AARTI KATKE"' are the same person


def _visible_salesman_names(db, user):
    # Return names visible to a SALESMAN login; None means unrestricted.
    if user.get("role") != "SALESMAN":
        return None
    # Staff.name is the canonical identity used by invoice extraFields.Salesman.
    # Match User.alias, then username, then display name. This avoids treating
    # a shortened display name (e.g. "Samik") as the identity of a distinct
    # account whose username is "SAMIK -BULK".
    staff_rows = _rows(db, '''SELECT name FROM public."Staff"
        WHERE role::text IN ('SALES_TEAM','SREP1','SREP2','SREP3')''')
    staff_by_key = {}
    for staff in staff_rows:
        staff_name = str(staff.get("name") or "").strip()
        key = _salesman_identity_key(staff_name)
        if key:
            staff_by_key.setdefault(key, set()).add(staff_name)

    # Inactive salesmen are loaded too: a mapping to a salesman who has left
    # the company must keep showing that salesman's invoices, forecast and
    # companies to the successor. Only active logins take part in the
    # reporting-line traversal below.
    users = _rows(db, '''SELECT id,alias,name,username,"isActive" AS is_active,
        "reportingToId" AS reporting_to_id FROM public."User"
        WHERE role::text='SALESMAN' ''')
    mappings = _rows(db, '''SELECT "handlerId" AS handler_id,
        "salesmanId" AS salesman_id FROM public."SalesmanMapping"''')
    by_id = {str(row["id"]): row for row in users}
    if not by_id.get(str(user["id"]), {}).get("is_active"):
        return []
    # Map OS: when an administrator has ticked OS salesman entries for this login, exactly those entries are visible.
    try:
        with db.begin_nested():
            ticked = [str(r["label"]).strip().lower() for r in _rows(db, 'SELECT label FROM public."UserOsSalesman" WHERE "userId"=:u', {"u": str(user["id"])})]
    except Exception:
        ticked = []
    if ticked:
        return sorted(set(ticked))

    def identity_name(row):
        if not row:
            return ""
        # Prefer a Staff match from any reliable identity field. Username must
        # be considered before display name: legacy users may have a shortened
        # display name while their username retains the full Staff identity.
        for field in ("alias", "username", "name"):
            key = _salesman_identity_key(row.get(field))
            matches = staff_by_key.get(key, set())
            if len(matches) == 1:
                return next(iter(matches)).strip().lower()
        fallback = str(row.get("alias") or row.get("name") or row.get("username") or "").strip()
        return fallback.lower()

    juniors = {}
    for row in users:
        manager = row.get("reporting_to_id")
        if manager and row.get("is_active"):
            juniors.setdefault(str(manager), []).append(str(row["id"]))
    scope = [str(user["id"])]
    seen = set(scope)
    for current in scope:
        for junior in juniors.get(current, []):
            if junior not in seen:
                seen.add(junior)
                scope.append(junior)
    mapped = {}
    for row in mappings:
        mapped.setdefault(str(row["handler_id"]), []).append(str(row["salesman_id"]))
    names = set()
    for uid in scope:
        row = by_id.get(uid)
        own = identity_name(row)
        if own:
            names.add(own)
        for mapped_id in mapped.get(uid, []):
            mapped_name = identity_name(by_id.get(mapped_id))
            if mapped_name:
                names.add(mapped_name)
    return sorted(names)

def _customer_scope_sql(db, user, alias="c"):
    # Scope customer rows to direct, parent, and location-group invoices.
    names = _visible_salesman_names(db, user)
    if names is None:
        return "TRUE", {}
    if not names:
        return "FALSE", {}
    predicate = (
        f'(EXISTS (SELECT 1 FROM public."Invoice" si WHERE si."customerId"={alias}.id '
        "AND lower(COALESCE(si.\"extraFields\"->>'Salesman',''))=ANY(:salesman_names)) "
        f'OR EXISTS (SELECT 1 FROM public."Customer" child JOIN public."Invoice" si ON si."customerId"=child.id '
        f'WHERE child."parentId"={alias}.id AND lower(COALESCE(si."extraFields"->>\'Salesman\',\'\'))=ANY(:salesman_names)) '
        f'OR EXISTS (SELECT 1 FROM public."Customer" parent JOIN public."Invoice" si ON si."customerId"=parent.id '
        f'WHERE parent.id={alias}."parentId" AND lower(COALESCE(si."extraFields"->>\'Salesman\',\'\'))=ANY(:salesman_names)))'
    )
    return predicate, {"salesman_names": names}

def _customer_visible(db, user, customer_id):
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    if scope_sql == "TRUE":
        return True
    if scope_sql == "FALSE":
        return False
    params = {"id": str(customer_id), **scope_params}
    return bool(_one(db, f'SELECT c.id FROM public."Customer" c WHERE c.id=:id AND {scope_sql}', params))

def _invoice_visible(db, user, invoice_id):
    names = _visible_salesman_names(db, user)
    if names is None:
        return True
    if not names:
        return False
    sql = "SELECT id FROM public.\"Invoice\" WHERE id=:id AND lower(COALESCE(\"extraFields\"->>'Salesman',''))=ANY(:names)"
    return bool(_one(db, sql, {"id": str(invoice_id), "names": names}))

class LoginBody(BaseModel):
    username: str | None = None
    login: str | None = None
    email: str | None = None
    password: str
