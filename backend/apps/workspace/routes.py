"""Workspace API: the role-aware "My queue", global search and the Customer overview.

Everything here is READ-ONLY and is built from tables that already exist. It never writes to Invoice, Payment or the reconciliation
tables. Each answer is limited to what the logged-in user may see: the salesman scope is applied in SQL and every block is skipped
when the user's tab access does not include the section it comes from.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import text
from sqlalchemy.orm import Session

from apps.legacy_api.common import (_require_user, get_db, _rows, _one, _num, _iso, _customer, _customer_payload,
                                    _customer_scope_sql, _customer_visible, _visible_salesman_names, _salesman_identity_key as _salesman_key)
from apps.reconciliation.store import TABLE, table_exists
from config.tab_access import FULL_ACCESS_ROLES, TAB_ACCESS_SETTING_PREFIX, normalize_tab_access

router = APIRouter(tags=["Workspace"])

ADMIN_ROLES = {"ADMIN", "SUPER_ADMIN", "SUPERADMIN"}
CUSTOMER_TABS = ("dashboard", "follow-up", "invoices", "payments", "credit-limit")


def _role(user) -> str:
    return str(user.get("role") or "").upper()


def _tabs(db: Session, user) -> dict[str, bool]:
    """The user's effective tab access (administrators see everything)."""
    if _role(user) in FULL_ACCESS_ROLES:
        return normalize_tab_access({})
    value = _one(db, 'SELECT value FROM public."AppSetting" WHERE key=:k LIMIT 1', {"k": TAB_ACCESS_SETTING_PREFIX + str(user["id"])})
    return normalize_tab_access(value["value"] if value else None)


def _any(tabs, *keys) -> bool:
    return any(tabs.get(k, False) for k in keys)


def _receipt_scope(db, user):
    names = _visible_salesman_names(db, user)
    if names is None:
        return "TRUE", {}
    if not names:
        return "FALSE", {}
    key = "regexp_replace(regexp_replace(lower(COALESCE(r.salesman,'')),'[^a-z0-9]+','','g'),'(.)bulk$','\\1')"
    return f"{key} = ANY(:names)", {"names": sorted({_salesman_key(n) for n in names} - {""})}


def _stage(row) -> str:
    if row.get("excluded"):
        return "Not a customer payment"
    if not row.get("customerKey"):
        return "Customer needed"
    if row.get("status") == "APPROVED":
        return "Updated in outstanding"
    if row.get("salespersonStatus") == "REJECTED":
        return "Not paid"
    if row.get("salespersonStatus") == "ACCEPTED":
        return "Paid by sales"
    return "With salesman"


# ---------------------------------------------------------------------------------------------
# My queue
# ---------------------------------------------------------------------------------------------
@router.get("/work/queue")
def work_queue(db: Session = Depends(get_db), user=Depends(_require_user)):
    role, tabs = _role(user), _tabs(db, user)
    is_admin, is_sales, is_accounts = role in ADMIN_ROLES, role == "SALESMAN", role in ("ACCOUNTS", "ACCOUNTANT")
    items: list[dict] = []

    def add(key, label, hint, href, tone, count, amount=None, rows=None):
        items.append({"key": key, "label": label, "hint": hint, "href": href, "tone": tone, "count": int(count or 0),
                      "amount": _num(amount) if amount is not None else None, "rows": rows or []})

    if table_exists(db) and _any(tabs, "payments", "reconciliation"):
        scope, sp = _receipt_scope(db, user)
        base = f'FROM {TABLE} r WHERE {scope} AND r.excluded=false'

        if is_sales or is_admin:
            where = f"{base} AND r.\"customerKey\" IS NOT NULL AND r.status<>'REJECTED' AND COALESCE(r.\"salespersonStatus\",'PENDING')='PENDING'"
            total = _one(db, f'SELECT COUNT(*) AS n, COALESCE(SUM(r.amount),0) AS a {where}', sp)
            rows = _rows(db, f'''SELECT r.id, r."customerName" AS name, r.amount, r."receiptDate" AS d, r.bank, r."customerKey" AS cid
                {where} ORDER BY r."receiptDate" DESC, r.amount DESC LIMIT 5''', sp)
            add("bank-receipts", "Bank receipts to review", "Mark each Paid or Not paid against the customer's invoices",
                "/work/bank-receipts", "action", total["n"], total["a"],
                [{"title": r["name"] or "Customer", "subtitle": f'{r["bank"]} · {_iso(r["d"])[:10] if r["d"] else ""}', "amount": _num(r["amount"]),
                  "href": f'/customers/{r["cid"]}' if r["cid"] else "/work/bank-receipts"} for r in rows])

        if (is_accounts or is_admin) and _any(tabs, "reconciliation"):
            where = f"{base} AND r.status='PENDING' AND r.\"salespersonStatus\"='ACCEPTED'"
            total = _one(db, f'SELECT COUNT(*) AS n, COALESCE(SUM(r.amount),0) AS a {where}', sp)
            rows = _rows(db, f'''SELECT r.id, r."customerName" AS name, r.amount, r.utr, r.salesman, r."customerKey" AS cid
                {where} ORDER BY r."receiptDate" DESC LIMIT 5''', sp)
            add("approved-invoices", "Approved invoices to update in outstanding", "Marked paid by salesmen. Update the outstanding, then Mark updated",
                "/reconciliation", "action", total["n"], total["a"],
                [{"title": r["name"] or "Customer", "subtitle": f'UTR {r["utr"] or "-"} · {r["salesman"] or ""}', "amount": _num(r["amount"]),
                  "href": f'/customers/{r["cid"]}' if r["cid"] else "/reconciliation"} for r in rows])

        if is_admin and _any(tabs, "reconciliation"):
            where = f"{base} AND r.\"customerKey\" IS NULL AND r.status='PENDING'"
            total = _one(db, f'SELECT COUNT(*) AS n, COALESCE(SUM(r.amount),0) AS a {where}', sp)
            rows = _rows(db, f'SELECT r.id, r.particulars, r.amount, r.bank {where} ORDER BY r.amount DESC LIMIT 5', sp)
            add("customer-needed", "Credits needing a customer", "Assign a customer, or mark Not a customer payment",
                "/reconciliation", "warn", total["n"], total["a"],
                [{"title": (r["particulars"] or "Bank credit")[:70], "subtitle": r["bank"], "amount": _num(r["amount"]), "href": "/reconciliation"} for r in rows])

    if _any(tabs, "follow-up"):
        due = _one(db, '''SELECT COUNT(*) AS n FROM public."Reminder" WHERE "createdById"=:uid AND "isDone"=false AND "dueAt"<=now()''', {"uid": user["id"]})
        rows = _rows(db, '''SELECT r.title, r."dueAt" AS due, c.name, c.id AS cid FROM public."Reminder" r JOIN public."Customer" c ON c.id=r."customerId"
            WHERE r."createdById"=:uid AND r."isDone"=false AND r."dueAt"<=now() ORDER BY r."dueAt" LIMIT 5''', {"uid": user["id"]})
        add("reminders", "Reminders due", "Your reminders that have come due", "/reminders", "action", due["n"], None,
            [{"title": r["name"], "subtitle": r["title"] or "", "href": f'/customers/{r["cid"]}'} for r in rows])

    if _any(tabs, "follow-up", "dashboard"):
        scope, sp = _customer_scope_sql(db, user, "cu")
        where = f'''FROM public."Commitment" c JOIN public."Customer" cu ON cu.id=c."customerId"
            WHERE {scope} AND c.status::text IN ('PENDING','PARTIAL','BROKEN') AND c."promisedDate"<now()'''
        total = _one(db, f'SELECT COUNT(*) AS n, COALESCE(SUM(c.amount-COALESCE(c."fulfilledAmount",0)),0) AS a {where}', sp)
        rows = _rows(db, f'''SELECT cu.id AS cid, cu.name, c.amount-COALESCE(c."fulfilledAmount",0) AS amt, c."promisedDate" AS d
            {where} ORDER BY c."promisedDate" LIMIT 5''', sp)
        add("promises", "Overdue promises", "Customers who promised to pay and have not", "/commitments", "warn", total["n"], total["a"],
            [{"title": r["name"], "subtitle": f'Promised {_iso(r["d"])[:10] if r["d"] else ""}', "amount": _num(r["amt"]), "href": f'/customers/{r["cid"]}'} for r in rows])

    return {"role": role, "items": items, "open": sum(i["count"] for i in items)}


# ---------------------------------------------------------------------------------------------
# Global search
# ---------------------------------------------------------------------------------------------
@router.get("/search")
def global_search(q: str = Query("", max_length=80), db: Session = Depends(get_db), user=Depends(_require_user)):
    term = q.strip()
    out = {"query": term, "customers": [], "invoices": [], "receipts": []}
    if len(term) < 2:
        return out
    tabs, like = _tabs(db, user), f"%{term}%"
    if _any(tabs, *CUSTOMER_TABS):
        scope, sp = _customer_scope_sql(db, user, "c")
        out["customers"] = [{"id": r["id"], "name": r["name"], "outstanding": _num(r["outstanding"])} for r in _rows(db, f'''
            SELECT c.id, c.name, COALESCE((SELECT SUM(i."outstandingAmount") FROM public."Invoice" i WHERE i."customerId"=c.id AND i."isPaid"=false),0) AS outstanding
            FROM public."Customer" c WHERE {scope} AND c.name ILIKE :like AND COALESCE(c.note,'') NOT LIKE 'Merged into:%'
            ORDER BY (lower(c.name) LIKE lower(:starts)) DESC, c.name LIMIT 8''', {**sp, "like": like, "starts": f"{term}%"})]
        out["invoices"] = [{"id": r["id"], "number": r["number"], "customerId": r["cid"], "customerName": r["name"],
                            "outstanding": _num(r["outstanding"]), "due": _iso(r["due"])[:10] if r["due"] else None, "isPaid": r["is_paid"]}
                           for r in _rows(db, f'''SELECT i.id, i."invoiceNumber" AS number, i."customerId" AS cid, c.name, i."outstandingAmount" AS outstanding,
                i."dueDate" AS due, i."isPaid" AS is_paid FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId"
                WHERE {scope} AND i."invoiceNumber" ILIKE :like ORDER BY i."isPaid", i."dueDate" DESC NULLS LAST LIMIT 8''', {**sp, "like": like})]
    if _any(tabs, "payments", "reconciliation") and table_exists(db):
        scope, sp = _receipt_scope(db, user)
        out["receipts"] = [{"id": r["id"], "utr": r["utr"], "bank": r["bank"], "date": _iso(r["d"])[:10] if r["d"] else None, "amount": _num(r["amount"]),
                            "customerId": r["customerKey"], "customerName": r["customerName"], "stage": _stage(r)}
                           for r in _rows(db, f'''SELECT r.id, r.utr, r.bank, r."receiptDate" AS d, r.amount, r."customerKey", r."customerName", r.excluded, r.status,
                r."salespersonStatus" FROM {TABLE} r WHERE {scope} AND (r.utr ILIKE :like OR r.particulars ILIKE :like)
                ORDER BY r."receiptDate" DESC LIMIT 8''', {**sp, "like": like})]
    return out


# ---------------------------------------------------------------------------------------------
# Customer overview ("Customer 360")
# ---------------------------------------------------------------------------------------------
@router.get("/customers/{cid}/overview")
def customer_overview(cid: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    tabs = _tabs(db, user)
    if not _any(tabs, *CUSTOMER_TABS):
        raise HTTPException(403, "You do not have access to this section")
    c = _customer(db, cid)
    if not c or not _customer_visible(db, user, cid):
        raise HTTPException(404, "Customer not found")
    p = _customer_payload(db, c)

    invoices = []
    salesmen: dict[str, int] = {}
    for i in p["invoices"]:
        extra = i.get("extraFields") or {}
        who = (extra.get("Salesman") if isinstance(extra, dict) else None) or ""
        if who:
            salesmen[who] = salesmen.get(who, 0) + 1
        invoices.append({"id": i["id"], "number": i["invoiceNumber"], "date": _iso(i["invoiceDate"])[:10] if i["invoiceDate"] else None,
                         "due": _iso(i["dueDate"])[:10] if i["dueDate"] else None, "amount": _num(i["invoiceAmount"]),
                         "outstanding": _num(i["outstandingAmount"]), "daysOverdue": i.get("daysOverdue"), "isPaid": bool(i["isPaid"]), "salesman": who})
    open_invoices = [i for i in invoices if not i["isPaid"]]
    limit = _num(p.get("creditLimit"))

    receipts = []
    if _any(tabs, "payments", "reconciliation") and table_exists(db):
        scope, sp = _receipt_scope(db, user)
        receipts = [{"id": r["id"], "date": _iso(r["d"])[:10] if r["d"] else None, "bank": r["bank"], "utr": r["utr"], "amount": _num(r["amount"]),
                     "salesman": r["salesman"], "stage": _stage(r)} for r in _rows(db, f'''SELECT r.id, r."receiptDate" AS d, r.bank, r.utr, r.amount, r.salesman,
            r.excluded, r.status, r."salespersonStatus", r."customerKey" FROM {TABLE} r WHERE {scope} AND r."customerKey"=:cid
            ORDER BY r."receiptDate" DESC LIMIT 30''', {**sp, "cid": cid})]

    reminders = _rows(db, '''SELECT id, title, "dueAt" AS due, "isDone" AS done FROM public."Reminder"
        WHERE "customerId"=:cid AND "createdById"=:uid ORDER BY "isDone", "dueAt" LIMIT 10''', {"cid": cid, "uid": user["id"]}) if _any(tabs, "follow-up") else []
    actions = _rows(db, '''SELECT type::text AS type, description, "createdAt" AS at FROM public."Action" WHERE "customerId"=:cid
        ORDER BY "createdAt" DESC LIMIT 15''', {"cid": cid}) if _any(tabs, "follow-up", "dashboard") else []
    staff = _rows(db, '''SELECT cs.role::text AS role, s.name, s.email FROM public."CustomerStaff" cs JOIN public."Staff" s ON s.id=cs."staffId"
        WHERE cs."customerId"=:cid''', {"cid": cid})

    return {
        "customer": {"id": cid, "name": p["name"], "email": p.get("email1"), "phone": p.get("phone"), "phone2": p.get("phone2"), "note": p.get("note"),
                     "isSnoozed": bool(p.get("isSnoozed")), "creditLimit": limit, "parentId": p.get("parent_id"),
                     "salesman": max(salesmen, key=salesmen.get) if salesmen else None},
        "summary": {"outstanding": _num(p["outstanding"]), "overdue": _num(p["overdue"]), "openInvoices": len(open_invoices), "totalInvoices": len(invoices),
                    "creditLimit": limit, "creditUsedPct": round(_num(p["outstanding"]) / limit * 100, 1) if limit else None,
                    "oldestDue": min((i["due"] for i in open_invoices if i["due"]), default=None)},
        "invoices": invoices[:80],
        "payments": [{"id": x["id"], "amount": _num(x["amount"]), "date": _iso(x["paymentDate"])[:10] if x["paymentDate"] else None,
                      "source": x["source"], "note": x["note"]} for x in p["payments"][:20]],
        "commitments": [{"id": x["id"], "amount": _num(x["amount"]), "promisedDate": _iso(x["promisedDate"])[:10] if x["promisedDate"] else None,
                         "status": x["status"], "fulfilled": _num(x["fulfilledAmount"]), "note": x["note"]} for x in p["commitments"][-15:]],
        "receipts": receipts,
        "reminders": [{"id": r["id"], "title": r["title"], "due": _iso(r["due"]), "done": bool(r["done"])} for r in reminders],
        "activity": [{"type": a["type"], "text": a["description"], "at": _iso(a["at"])} for a in actions],
        "staff": staff,
    }
