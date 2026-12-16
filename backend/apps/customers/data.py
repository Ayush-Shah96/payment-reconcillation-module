"""Master Data -> Customer Data: one view of the customer directory and the customer payment-days list.

The directory is public."Customer"; days to pay, early days and TDS % stay in the AppSetting the forecast already reads,
joined by the same exact (normalised) name rule the forecast uses. Columns a person adds are kept in
recon.customer_field / recon.customer_field_value, so the original tables are not altered.
"""
from __future__ import annotations

import re

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from apps.analytics.payment_days import load_global_tds_percent, normalize_customer_name
from apps.legacy_api.common import _id, _json, _one, _require_user, _rows, get_db

router = APIRouter(tags=["Customers"])
PAY_FIELDS = ("averageDaysToPay", "averageEarlyDays", "tdsPercent")
RESERVED = {"customer", "customername", "name", "phone", "phone2", "tomails", "ccmails", "srep1", "srep2", "srep3", "creditlimit",
            "avgdelaydays", "averagedelaydays", "avgearlydays", "averageearlydays", "tds", "tdspercent", "locationgroups"}


def _plain(value) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def _no_salesman(user):
    if user.get("role") == "SALESMAN":
        raise HTTPException(403, "Only accounts users or administrators can change customer data.")


def _pay_index(db) -> tuple[dict, dict]:
    """{normalised name: {"name", field: value, "conflicts": {field: [values]}}} and the file's details."""
    from apps.uploads.routes import _customer_data_payload
    rows, meta = _customer_data_payload(db)
    index: dict = {}
    for row in rows:
        key = normalize_customer_name(row.get("customerName"))
        if not key:
            continue
        entry = index.setdefault(key, {"name": row.get("customerName"), "seen": {f: [] for f in PAY_FIELDS}})
        for field in PAY_FIELDS:
            value = row.get(field)
            if value not in (None, "") and round(float(value), 6) not in entry["seen"][field]:
                entry["seen"][field].append(round(float(value), 6))
    for entry in index.values():
        seen = entry.pop("seen")
        entry.update({f: v[0] if len(v) == 1 else None for f, v in seen.items()})
        entry["conflicts"] = {f: v for f, v in seen.items() if len(v) > 1}
    return index, meta


def _fields(db) -> list[dict]:
    return _rows(db, 'SELECT id, label FROM recon.customer_field ORDER BY "createdAt", label')


@router.get("/customers/directory/data")
def customer_data(db: Session = Depends(get_db), user=Depends(_require_user)):
    customers = _rows(db, '''SELECT id, name, phone, email1, "creditLimit" AS "creditLimit", emails, "toMails" AS "toMails",
        "ccMails" AS "ccMails", "locationTags" AS "locationTags", "parentId" AS "parentId" FROM public."Customer" ORDER BY name''')
    staff: dict = {}
    for s in _rows(db, '''SELECT cs."customerId" AS cid, cs.role::text AS role, s.id, s.name FROM public."CustomerStaff" cs
            JOIN public."Staff" s ON s.id=cs."staffId"'''):
        staff.setdefault((s["cid"], s["role"]), {"id": s["id"], "name": s["name"], "role": s["role"]})
    groups: dict = {}
    for c in customers:
        if c["parentId"]:
            groups.setdefault(c["parentId"], []).append({"id": c["id"], "name": c["name"], "locationTags": _json(c["locationTags"], [])})
    values: dict = {}
    for v in _rows(db, 'SELECT "customerId" AS cid, "fieldId" AS fid, value FROM recon.customer_field_value'):
        values.setdefault(v["cid"], {})[v["fid"]] = v["value"]
    pay, meta = _pay_index(db)
    same_name: dict = {}
    for c in customers:
        same_name[normalize_customer_name(c["name"])] = same_name.get(normalize_customer_name(c["name"]), 0) + 1

    out, listed = [], set()
    for c in customers:
        key = normalize_customer_name(c["name"])
        entry = pay.get(key) or {}
        listed.add(key)
        out.append({"id": c["id"], "name": c["name"], "inDirectory": True, "phone": c["phone"], "email1": c["email1"],
                    "creditLimit": None if c["creditLimit"] is None else float(c["creditLimit"]),
                    "emails": _json(c["emails"], []), "toMails": _json(c["toMails"], []), "ccMails": _json(c["ccMails"], []),
                    "locationTags": _json(c["locationTags"], []), "groups": groups.get(c["id"], []),
                    "srep1": staff.get((c["id"], "SREP1")), "srep2": staff.get((c["id"], "SREP2")), "srep3": staff.get((c["id"], "SREP3")),
                    **{f: entry.get(f) for f in PAY_FIELDS}, "conflicts": entry.get("conflicts") or {},
                    "sameName": same_name[key] > 1 and key in pay, "custom": values.get(c["id"], {})})
    unlisted = [{"id": None, "name": e["name"], "inDirectory": False, **{f: e[f] for f in PAY_FIELDS}, "conflicts": e["conflicts"], "custom": {}}
                for key, e in sorted(pay.items(), key=lambda kv: str(kv[1]["name"]).lower()) if key not in listed]
    return {"customers": out, "unlisted": unlisted, "fields": _fields(db), "meta": meta, "globalTdsPercent": load_global_tds_percent(db)}


@router.post("/customers/directory/fields")
def add_field(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    _no_salesman(user)
    label = " ".join(str(body.get("label") or "").split())
    if not label or len(label) > 60:
        raise HTTPException(400, "Give the column a name of up to 60 characters.")
    if not _plain(label) or _plain(label) in RESERVED or any(_plain(f["label"]) == _plain(label) for f in _fields(db)):
        raise HTTPException(409, f'A column called "{label}" already exists.')
    fid = _id()
    db.execute(text('INSERT INTO recon.customer_field (id, label, "createdByName") VALUES (:id, :label, :by)'),
               {"id": fid, "label": label, "by": user.get("name") or user.get("username")})
    db.commit()
    return {"id": fid, "label": label}


@router.delete("/customers/directory/fields/{field_id}")
def delete_field(field_id: str, db: Session = Depends(get_db), user=Depends(_require_user)):
    if str(user.get("role") or "").upper() not in ("ADMIN", "SUPER_ADMIN", "SUPERADMIN"):
        raise HTTPException(403, "Only an administrator can delete a column and its values.")
    if not db.execute(text("DELETE FROM recon.customer_field WHERE id=:id"), {"id": field_id}).rowcount:
        raise HTTPException(404, "Column not found.")
    db.commit()
    return {"success": True}


def save_values(db, user, customer_id: str, values: dict) -> None:
    """Set (or clear, when blank) added-column values for one customer. The caller commits."""
    known = {f["id"] for f in _fields(db)}
    for field_id, value in (values or {}).items():
        if field_id not in known:
            continue
        value = str(value if value is not None else "").strip()[:500]
        params = {"c": customer_id, "f": field_id, "v": value, "by": user.get("name") or user.get("username")}
        if value:
            db.execute(text('''INSERT INTO recon.customer_field_value ("customerId","fieldId",value,"updatedByName") VALUES (:c,:f,:v,:by)
                ON CONFLICT ("customerId","fieldId") DO UPDATE SET value=:v, "updatedByName"=:by, "updatedAt"=now()'''), params)
        else:
            db.execute(text('DELETE FROM recon.customer_field_value WHERE "customerId"=:c AND "fieldId"=:f'), params)


def sheet_columns(db, header: list) -> dict:
    """{column index: field id} for the spreadsheet headings that name an added column."""
    by_label = {_plain(f["label"]): f["id"] for f in _fields(db)}
    return {i: by_label[_plain(h)] for i, h in enumerate(header) if _plain(h) in by_label}


def import_sheet_columns(db, user, columns: dict, customer_idx: int, rows: list) -> int:
    """Copy the added columns of an uploaded sheet to the directory customers named in it. Blank cells change nothing."""
    ids: dict = {}
    for c in _rows(db, 'SELECT id, name FROM public."Customer"'):
        ids.setdefault(normalize_customer_name(c["name"]), []).append(c["id"])
    done = set()
    for values in rows:
        name = values[customer_idx] if customer_idx < len(values) else None
        found = ids.get(normalize_customer_name(name), [])
        if len(found) != 1:                       # not in the directory, or two customers share the name: do not guess
            continue
        cells = {fid: values[i] for i, fid in columns.items() if i < len(values) and values[i] not in (None, "")}
        if cells:
            save_values(db, user, found[0], cells)
            done.add(found[0])
    return len(done)


@router.post("/customers/directory/add-listed")
def add_listed(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """Create directory customers for names that are on the payment-days list but not yet in the directory."""
    _no_salesman(user)
    pay, _meta = _pay_index(db)
    wanted = None if body.get("all") else {normalize_customer_name(n) for n in (body.get("names") or [])}
    have = {normalize_customer_name(c["name"]) for c in _rows(db, 'SELECT name FROM public."Customer"')}
    added = 0
    for key, entry in pay.items():
        if key in have or (wanted is not None and key not in wanted):
            continue
        name, cid = str(entry["name"]).strip(), _id()
        slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or cid
        if _one(db, 'SELECT 1 AS x FROM public."Customer" WHERE key=:k', {"k": slug}):
            slug = f"{slug}-{cid[-6:]}"
        db.execute(text('''INSERT INTO public."Customer" (id,name,key,"isPaid",emails,"toMails","ccMails","createdAt","updatedAt")
            VALUES (:id,:name,:key,true,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb,now(),now())'''), {"id": cid, "name": name, "key": slug})
        added += 1
    db.commit()
    return {"added": added}
