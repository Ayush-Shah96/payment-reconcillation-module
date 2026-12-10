"""Snapshot history and safe rollback operations compatible with Collections."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _rows, _one, _require_user, _audit

router = APIRouter(tags=["Snapshots"])


@router.get("/snapshots")
def list_snapshots(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    try:
        page = max(1, int(request.query_params.get("page", "1")))
        size = max(1, min(500, int(request.query_params.get("pageSize", "50"))))
    except ValueError:
        raise HTTPException(400, "page and pageSize must be integers")
    total = int(_one(db, 'SELECT COUNT(*) AS n FROM public."Snapshot"')["n"] or 0)
    rows = _rows(db, '''SELECT s.id,s.filename,s.label,s."asOn" AS "asOn",s."uploadedAt" AS "uploadedAt",
        s."rowCount" AS "rowCount",s."isActive" AS "isActive",s."uploadedById" AS "uploadedById",
        u.name AS "uploadedBy" FROM public."Snapshot" s LEFT JOIN public."User" u ON u.id=s."uploadedById"
        ORDER BY s."uploadedAt" DESC LIMIT :limit OFFSET :offset''',
        {"limit": size, "offset": (page - 1) * size})
    for snap in rows:
        snap["invoiceCount"] = int(_one(db, 'SELECT COUNT(*) AS n FROM public."Invoice" WHERE "snapshotId"=:id', {"id": snap["id"]})["n"] or 0)
        snap["paymentCount"] = int(_one(db, '''SELECT COUNT(*) AS n FROM public."Payment" p JOIN public."Invoice" i ON i.id=p."invoiceId"
            WHERE i."snapshotId"=:id OR (p.source::text='SNAPSHOT_INFERRED' AND p.note ILIKE :marker)''',
            {"id": snap["id"], "marker": f"%[snapshot:{snap['id']}]%"})["n"] or 0)
    return {"snapshots": rows, "total": total, "page": page, "pageSize": size,
            "totalPages": (total + size - 1) // size}


@router.patch("/snapshots")
def patch_snapshot(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    sid = body.get("id")
    if not sid:
        raise HTTPException(400, "Snapshot id required")
    _admin(user)
    sets, params = [], {"id": sid}
    for key in ("label", "isActive"):
        if key in body:
            sets.append(f'"{key}"=:{key}')
            params[key] = body[key]
    if sets:
        result = db.execute(text(f'UPDATE public."Snapshot" SET {",".join(sets)} WHERE id=:id'), params)
        if not result.rowcount:
            db.rollback()
            raise HTTPException(404, "Snapshot not found")
        db.commit()
    return _one(db, '''SELECT id,filename,label,"asOn" AS "asOn","uploadedAt" AS "uploadedAt",
        "rowCount" AS "rowCount","isActive" AS "isActive" FROM public."Snapshot" WHERE id=:id''', {"id": sid})


@router.delete("/snapshots")
def delete_snapshots(request: Request, db: Session = Depends(get_db), user=Depends(_require_user)):
    raw_ids = request.query_params.get("ids") or request.query_params.get("id") or ""
    ids = list(dict.fromkeys(x.strip() for x in raw_ids.split(",") if x.strip()))
    mode = (request.query_params.get("mode") or "smart").lower()
    if not ids:
        raise HTTPException(400, "Snapshot id(s) required")
    if mode not in ("record", "smart", "full"):
        raise HTTPException(400, "mode must be record, smart or full")

    try:
        snapshots = _rows(db, '''SELECT id,"uploadedById" AS "uploadedById" FROM public."Snapshot"
            WHERE id=ANY(:ids) FOR UPDATE''', {"ids": ids})
        found_ids = [s["id"] for s in snapshots]
        if not found_ids:
            raise HTTPException(404, "No matching snapshots found")

        if user.get("role") == "SALESMAN":
            found_ids = [s["id"] for s in snapshots if s.get("uploadedById") == user["id"]]
            if not found_ids:
                raise HTTPException(403, "You can only delete your own uploads")

        if mode == "record":
            result = db.execute(text('DELETE FROM public."Snapshot" WHERE id=ANY(:ids)'), {"ids": found_ids})
            _audit(db, user, "SNAPSHOT_RECORDS_DELETED", f"{len(found_ids)} snapshot record(s); data retained")
            db.commit()
            return {"ok": True, "deleted": result.rowcount, "message": f"{result.rowcount} snapshot record(s) deleted; underlying data retained"}

        snap_ids = [r["id"] for r in _rows(db, '''SELECT id FROM public."Snapshot" WHERE id=ANY(:ids)
            ORDER BY "asOn" ASC''', {"ids": found_ids})]
        remaining_ids = [r["id"] for r in _rows(db, 'SELECT id FROM public."Snapshot" WHERE id<>ALL(:ids)', {"ids": snap_ids})]
        touched = _rows(db, '''SELECT id,"customerId" AS "customerId","snapshotId" AS "snapshotId"
            FROM public."Invoice" WHERE "snapshotId"=ANY(:ids) FOR UPDATE''', {"ids": snap_ids})
        affected_customers = {r["customerId"] for r in touched}
        deleted_invoices = deleted_payments = kept_invoices = deleted_customers = 0

        if mode == "smart":
            for inv in touched:
                payment_count = int(_one(db, 'SELECT COUNT(*) AS n FROM public."Payment" WHERE "invoiceId"=:iid', {"iid": inv["id"]})["n"] or 0)
                commitment_count = int(_one(db, 'SELECT COUNT(*) AS n FROM public."Commitment" WHERE "invoiceId"=:iid', {"iid": inv["id"]})["n"] or 0)
                if payment_count or commitment_count:
                    db.execute(text('UPDATE public."Invoice" SET "snapshotId"=NULL,"updatedAt"=now() WHERE id=:iid'), {"iid": inv["id"]})
                    kept_invoices += 1
                else:
                    db.execute(text('DELETE FROM public."InvoiceAudit" WHERE "invoiceId"=:iid'), {"iid": inv["id"]})
                    db.execute(text('DELETE FROM public."Invoice" WHERE id=:iid'), {"iid": inv["id"]})
                    deleted_invoices += 1

        elif mode == "full":
            touched_ids = [r["id"] for r in touched]
            if touched_ids:
                deleted_payments += int(db.execute(text('DELETE FROM public."Payment" WHERE "invoiceId"=ANY(:ids)'), {"ids": touched_ids}).rowcount or 0)
                db.execute(text('DELETE FROM public."Commitment" WHERE "invoiceId"=ANY(:ids)'), {"ids": touched_ids})
                db.execute(text('DELETE FROM public."InvoiceAudit" WHERE "invoiceId"=ANY(:ids)'), {"ids": touched_ids})
                deleted_invoices = int(db.execute(text('DELETE FROM public."Invoice" WHERE id=ANY(:ids)'), {"ids": touched_ids}).rowcount or 0)

            # Inferred payments created because of a snapshot may be attached to invoices
            # from older snapshots. Remove only those explicitly tagged with this snapshot.
            markers = [f"%[snapshot:{sid}]%" for sid in snap_ids]
            for marker in markers:
                orphaned = _rows(db, '''DELETE FROM public."Payment" WHERE source::text='SNAPSHOT_INFERRED'
                    AND note ILIKE :marker RETURNING id,"invoiceId" AS "invoiceId"''', {"marker": marker})
                deleted_payments += len(orphaned)
                invoice_ids = list({r["invoiceId"] for r in orphaned})
                for iid in invoice_ids:
                    inv = _one(db, 'SELECT "invoiceAmount" AS amount,"customerId" AS cid FROM public."Invoice" WHERE id=:id', {"id": iid})
                    if not inv:
                        continue
                    paid = _one(db, 'SELECT COALESCE(SUM(amount),0) AS total FROM public."Payment" WHERE "invoiceId"=:id', {"id": iid})
                    outstanding = max(Decimal("0"), Decimal(str(inv["amount"] or 0)) - Decimal(str(paid["total"] or 0)))
                    db.execute(text('UPDATE public."Invoice" SET "outstandingAmount"=:out,"isPaid"=:paid,"updatedAt"=now() WHERE id=:id'),
                               {"out": outstanding, "paid": outstanding <= Decimal("0.004"), "id": iid})
                    affected_customers.add(inv["cid"])

            # Delete only customers that have no invoices left and are not parent groups.
            for cid in sorted(affected_customers):
                remaining = _one(db, 'SELECT COUNT(*) AS n FROM public."Invoice" WHERE "customerId"=:cid', {"cid": cid})
                child_count = _one(db, 'SELECT COUNT(*) AS n FROM public."Customer" WHERE "parentId"=:cid', {"cid": cid})
                if int(remaining["n"] or 0) or int(child_count["n"] or 0):
                    continue
                customer_exists = _one(db, 'SELECT id FROM public."Customer" WHERE id=:cid', {"cid": cid})
                if not customer_exists:
                    continue
                db.execute(text('UPDATE public."Customer" SET note=NULL,"isPaid"=false WHERE note=:note'), {"note": f"Merged into: {cid}"})
                db.execute(text('DELETE FROM public."Reminder" WHERE "customerId"=:cid'), {"cid": cid})
                db.execute(text('DELETE FROM public."Commitment" WHERE "customerId"=:cid'), {"cid": cid})
                db.execute(text('DELETE FROM public."Action" WHERE "customerId"=:cid'), {"cid": cid})
                db.execute(text('DELETE FROM public."CustomerStaff" WHERE "customerId"=:cid'), {"cid": cid})
                db.execute(text('DELETE FROM public."Customer" WHERE id=:cid'), {"cid": cid})
                deleted_customers += 1
                affected_customers.discard(cid)

        db.execute(text('DELETE FROM public."Snapshot" WHERE id=ANY(:ids)'), {"ids": snap_ids})
        # The deleted uploads no longer count as collections anywhere (Forecast, Collected, Payments).
        from apps.analytics.outstanding_ledger import remove_uploads
        from apps.reconciliation.collected import sync_register
        remove_uploads(db, snap_ids)
        sync_register(db)
        for cid in sorted(affected_customers):
            paid_row = _one(db, '''SELECT COUNT(*) FILTER (WHERE "isPaid"=false AND "outstandingAmount">0.004) AS open
                FROM public."Invoice" WHERE "customerId"=:cid''', {"cid": cid})
            db.execute(text('UPDATE public."Customer" SET "isPaid"=:paid,"updatedAt"=now() WHERE id=:cid'),
                       {"paid": int(paid_row["open"] or 0) == 0, "cid": cid})

        _audit(db, user, "SNAPSHOT_DELETED", f"mode={mode}, snapshots={len(snap_ids)}, invoices={deleted_invoices}, kept={kept_invoices}")
        db.commit()
        return {"ok": True, "deleted": len(snap_ids), "deletedInvoices": deleted_invoices,
                "deletedPayments": deleted_payments, "keptInvoices": kept_invoices,
                "deletedCustomers": deleted_customers,
                "message": f"{len(snap_ids)} snapshot(s) deleted; {deleted_invoices} invoice(s) removed, {kept_invoices} retained, {deleted_payments} inferred/linked payment(s) removed, {deleted_customers} customer(s) removed"}
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        raise
