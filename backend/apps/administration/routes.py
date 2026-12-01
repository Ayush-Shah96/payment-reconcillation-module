"""Implemented administration API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Administration'])

@router.post("/seed")
def seed_legacy_database(db: Session = Depends(get_db)):
    existing=_one(db,'SELECT COUNT(*) AS n FROM public."User"')
    if existing and existing["n"]:
        return {"message":"Already seeded"}
    raise HTTPException(409,"Automatic seeding is disabled for the protected legacy database. Restore the approved original backup or create the first user through a reviewed administrative procedure.")

@router.post("/reset")
@router.post("/admin/reset")
def reset_data(db: Session = Depends(get_db), user=Depends(_require_user)):
    # Never truncate the legacy database from a compatibility API. This endpoint
    # exists to keep the route stable but requires a separate, explicit backup
    # and reset procedure rather than silently destroying restored production data.
    if user['role'] not in ('SUPER_ADMIN','SUPERADMIN'):
        raise HTTPException(403,"Only SUPER_ADMIN can reset data")
    raise HTTPException(409,"Database reset is disabled for the protected legacy 23-table database. No data was changed.")
