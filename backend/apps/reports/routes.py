"""Collections-compatible reports API backed by the Corporate PostgreSQL layer."""
from zoneinfo import ZoneInfo
from config.settings import settings as app_settings
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import (
    _id, _dict, _rows, _one, _json, _iso, _num, _require_user, _admin,
    _audit, _setting, _customer_scope_sql,
)

router = APIRouter(tags=["Reports"])
from apps.reports.os_reports import router as os_reports_router   # Master Data > Reports
router.include_router(os_reports_router)


def _today():
    return datetime.now(ZoneInfo(app_settings.business_timezone)).date()


def _date(value):
    return value.date() if isinstance(value, datetime) else value


def _date_label(value):
    value = _date(value)
    return value.strftime("%d/%m/%Y") if value else ""


def _base_invoice_query(extra=""):
    return '''SELECT i.id,i."invoiceNumber" AS "invoiceNumber",i."invoiceDate" AS "invoiceDate",
        i."dueDate" AS "dueDate",i."invoiceAmount" AS "invoiceAmount",
        i."outstandingAmount" AS "outstandingAmount",i."daysOverdue" AS "daysOverdue",
        i."isPaid" AS "isPaid",i."customerId" AS "customerId",c.name AS "customerName",
        c.email1 AS "customerEmail",c."isPaid" AS "customerPaid",c."isSnoozed" AS "customerSnoozed",
        i."extraFields" AS "extraFields"
        FROM public."Invoice" i JOIN public."Customer" c ON c.id=i."customerId" ''' + extra


@router.get("/reports")
def reports(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    kind = (request.query_params.get("type") or "overdue").lower()
    today = _today()
    scope_sql, scope_params = _customer_scope_sql(db, user, "c")
    hide_negative = str(_setting(db, "hide_negative_invoices", "true")).lower() != "false"
    common_params = {**scope_params, "today": today, "hide_negative": hide_negative}
    negative_clause = '(:hide_negative=false OR i."outstandingAmount">=0)'

    if kind in ("overdue", "aging", "outstanding", "srep15", "head20", "not_due", "watchlist"):
        where = [
            'i."isPaid"=false', 'c."isPaid"=false', scope_sql, negative_clause,
        ]
        if kind in ("overdue", "aging", "outstanding", "srep15", "head20", "watchlist"):
            where.append('c."isSnoozed"=false')
        if kind in ("overdue", "aging", "outstanding"):
            where.append('i."dueDate" IS NOT NULL AND i."dueDate"::date<:today')
            min_days = 1
        elif kind == "srep15":
            where.append('i."dueDate" IS NOT NULL AND i."dueDate"::date<=:today-15')
            min_days = 15
        elif kind == "head20":
            where.append('i."dueDate" IS NOT NULL AND i."dueDate"::date<=:today-20')
            min_days = 20
        elif kind == "not_due":
            where.append('i."dueDate" IS NOT NULL AND i."dueDate"::date>=:today')
            min_days = 0
        else:
            where.append('(i."dueDate"::date<:today OR i."dueDate"::date BETWEEN :today AND :today+7)')
            min_days = 0
        rows = _rows(db, _base_invoice_query("WHERE " + " AND ".join(where) + ' ORDER BY c.name,i."dueDate" NULLS LAST'), common_params)
        output = []
        for row in rows:
            due = _date(row.get("dueDate"))
            days = (today - due).days if due else int(row.get("daysOverdue") or 0)
            if kind in ("overdue", "aging", "outstanding", "srep15", "head20") and days < min_days:
                continue
            extra = _json(row.get("extraFields"), {}) or {}
            base = {
                "Customer": row["customerName"], "Email": row.get("customerEmail") or "",
                "InvoiceNo": row["invoiceNumber"], "InvoiceDate": _date_label(row.get("invoiceDate")),
                "DueDate": _date_label(row.get("dueDate")), "InvoiceAmount": _num(row.get("invoiceAmount")),
                "Outstanding": _num(row.get("outstandingAmount")), "DaysOverdue": days,
            }
            if kind == "watchlist":
                base = {"Customer": row["customerName"], "Email": row.get("customerEmail") or "",
                        "InvoiceNo": row["invoiceNumber"], "DueDate": _date_label(row.get("dueDate")),
                        "Outstanding": _num(row.get("outstandingAmount")), "DaysOverdue": days,
                        "Status": "Upcoming" if due and due >= today else "Overdue"}
            else:
                base.update({f"Extra_{key}": str(value if value is not None else "") for key, value in extra.items()})
            output.append(base)
        return {"rows": output}

    if kind == "commitments":
        rows = _rows(db, '''SELECT c.amount,c."promisedDate" AS "promisedDate",c.status::text AS status,
            c."fulfilledAmount" AS "fulfilledAmount",c.note,c."committedBy" AS "committedBy",
            cu.name AS "customerName",i."invoiceNumber" AS "invoiceNumber"
            FROM public."Commitment" c JOIN public."Customer" cu ON cu.id=c."customerId"
            LEFT JOIN public."Invoice" i ON i.id=c."invoiceId"
            WHERE ''' + scope_sql + ' ORDER BY c."promisedDate"', scope_params)
        return {"rows": [{"Customer": r["customerName"], "InvoiceNo": r.get("invoiceNumber") or "",
                          "Amount": _num(r["amount"]), "PromisedDate": _date_label(r["promisedDate"]),
                          "CommittedBy": r.get("committedBy") or "", "Status": r["status"],
                          "FulfilledAmount": _num(r["fulfilledAmount"]), "Note": r.get("note") or ""} for r in rows]}

    if kind in ("payments", "realisations"):
        clauses = [scope_sql]
        params = dict(scope_params)
        if kind == "realisations":
            from_value = request.query_params.get("from")
            to_value = request.query_params.get("to")
            if from_value:
                try:
                    params["from_date"] = date.fromisoformat(from_value)
                except ValueError:
                    raise HTTPException(400, "from must be YYYY-MM-DD")
                clauses.append('p."paymentDate"::date>=:from_date')
            if to_value:
                try:
                    params["to_date"] = date.fromisoformat(to_value)
                except ValueError:
                    raise HTTPException(400, "to must be YYYY-MM-DD")
                clauses.append('p."paymentDate"::date<=:to_date')
        rows = _rows(db, '''SELECT p.amount,p."paymentDate" AS "paymentDate",p.source::text AS source,
            p.note,i."invoiceNumber" AS "invoiceNumber",cu.name AS "customerName"
            FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId"
            JOIN public."Customer" cu ON cu.id=i."customerId"
            WHERE ''' + " AND ".join(clauses) + ' ORDER BY cu.name,p."paymentDate" ' + ("ASC" if kind == "realisations" else "DESC"), params)
        if kind == "payments":
            return {"rows": [{"Customer": r["customerName"], "InvoiceNo": r["invoiceNumber"],
                              "Amount": _num(r["amount"]), "PaymentDate": _date_label(r["paymentDate"]),
                              "Source": r["source"], "Note": r.get("note") or ""} for r in rows]}
        return {"rows": [{"Customer": r["customerName"], "InvoiceNo": r["invoiceNumber"],
                          "PaymentDate": _date_label(r["paymentDate"]), "AmountCollected": _num(r["amount"]),
                          "Source": "Manual" if r["source"] == "MANUAL" else "Inferred" if r["source"] == "SNAPSHOT_INFERRED" else "Imported",
                          "Reference": r.get("note") or ""} for r in rows]}

    if kind in ("srep", "srep_shortage"):
        invoices = _rows(db, _base_invoice_query('''WHERE i."isPaid"=false AND c."isPaid"=false AND c."isSnoozed"=false
            AND (:hide_negative=false OR i."outstandingAmount">=0) AND ''' + scope_sql + ' ORDER BY i."dueDate" NULLS LAST'), common_params)
        staff_cache = {}
        groups = {}
        for inv in invoices:
            extras = _json(inv.get("extraFields"), {}) or {}
            if kind == "srep_shortage":
                is_shortage = any(re.match(r"^(shortage|deduction)\??$", str(k), re.I) and str(v).strip().lower() in ("y", "yes")
                                  for k, v in extras.items() if isinstance(v, str))
                if not is_shortage:
                    continue
            cid = inv["customerId"]
            if cid not in staff_cache:
                link = _one(db, '''SELECT st.name FROM public."CustomerStaff" cs JOIN public."Staff" st ON st.id=cs."staffId"
                    WHERE cs."customerId"=:cid AND cs.role::text IN ('SALES_TEAM','SREP1','SREP2','SREP3')
                    ORDER BY CASE cs.role::text WHEN 'SALES_TEAM' THEN 0 WHEN 'SREP1' THEN 1 WHEN 'SREP2' THEN 2 ELSE 3 END,cs.id LIMIT 1''', {"cid": cid})
                staff_cache[cid] = (link or {}).get("name") or "UNASSIGNED"
            manager = staff_cache[cid]
            customer = inv["customerName"]
            group = groups.setdefault(manager, {})
            data = group.setdefault(customer, {"totalOverdue": 0.0, "oldestDue": None, "totalOutstanding": 0.0})
            outstanding = _num(inv["outstandingAmount"])
            due = _date(inv.get("dueDate"))
            data["totalOutstanding"] += outstanding
            if due and due < today:
                data["totalOverdue"] += outstanding
            if due and (data["oldestDue"] is None or due < data["oldestDue"]):
                data["oldestDue"] = due
        sheets = []
        for manager, customers in sorted(groups.items(), key=lambda item: (item[0] == "UNASSIGNED", item[0].lower())):
            out_rows = [{"customerName": name, "totalOverdue": values["totalOverdue"],
                         "oldestDueDate": values["oldestDue"].isoformat() if values["oldestDue"] else "",
                         "totalOutstanding": values["totalOutstanding"],
                         "oldestOverdueDays": max(0, (today - values["oldestDue"]).days) if values["oldestDue"] and values["oldestDue"] < today else 0}
                        for name, values in customers.items()]
            out_rows.sort(key=lambda x: x["totalOverdue"], reverse=True)
            sheets.append({"srepName": manager, "rows": out_rows})
        return {"sheets": sheets, "companyName": _setting(db, "company_name", "Your Company") or "Your Company"}

    if kind == "customer_summary":
        rows = _rows(db, _base_invoice_query('''WHERE i."isPaid"=false AND c."isPaid"=false
            AND (:hide_negative=false OR i."outstandingAmount">=0) AND ''' + scope_sql + ' ORDER BY i."dueDate" NULLS LAST'), common_params)
        by_customer = {}
        for row in rows:
            customer = row["customerName"]
            data = by_customer.setdefault(customer, {"due": 0.0, "notDue": 0.0})
            due = _date(row.get("dueDate"))
            if due and due < today:
                data["due"] += _num(row["outstandingAmount"])
            else:
                data["notDue"] += _num(row["outstandingAmount"])
        result = [{"customerName": name, "due": values["due"], "notDue": values["notDue"],
                   "total": values["due"] + values["notDue"]} for name, values in by_customer.items()]
        result.sort(key=lambda x: x["total"], reverse=True)
        return {"rows": result, "companyName": _setting(db, "company_name", "Your Company") or "Your Company"}

    if kind in ("disputes", "refunds", "adjustments", "reconciliation"):
        return {"rows": []}
    if kind in ("audit", "activity"):
        _admin(user)
        rows = _rows(db, '''SELECT l.id,l.action,l.details,l."createdAt" AS "createdAt",u.name AS "userName"
            FROM public."UserActionLog" l LEFT JOIN public."User" u ON u.id=l."userId"
            ORDER BY l."createdAt" DESC LIMIT 2000''')
        return {"rows": rows}
    return {"rows": []}


@router.get("/report-configs")
def report_configs(db: Session = Depends(get_db), user=Depends(_require_user)):
    return _rows(db, '''SELECT id,name,config,"userId" AS "userId","createdAt" AS "createdAt"
        FROM public."ReportConfig" WHERE "userId" IN ('',:uid) ORDER BY "createdAt" DESC''', {"uid": user["id"]})


@router.post("/report-configs")
def save_report_config(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    rid = _id()
    db.execute(text('''INSERT INTO public."ReportConfig" (id,name,config,"userId","createdAt")
        VALUES (:id,:name,CAST(:config AS jsonb),:uid,now())'''),
        {"id": rid, "name": body.get("name") or "Saved report", "config": json.dumps(body.get("config") or {}), "uid": user["id"]})
    db.commit()
    return _one(db, 'SELECT id,name,config,"userId" AS "userId","createdAt" AS "createdAt" FROM public."ReportConfig" WHERE id=:id', {"id": rid})


@router.delete("/report-configs")
def delete_report_config(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    rid = request.query_params.get("id")
    if not rid:
        raise HTTPException(400, "Missing id")
    result = db.execute(text('DELETE FROM public."ReportConfig" WHERE id=:id AND "userId"=:uid'), {"id": rid, "uid": user["id"]})
    if not result.rowcount:
        raise HTTPException(404, "Report config not found")
    db.commit()
    return {"ok": True}