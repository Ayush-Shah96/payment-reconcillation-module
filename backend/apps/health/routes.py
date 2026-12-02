"""Implemented health API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Health'])

@router.get("/health/schema")
def schema_health(db: Session = Depends(get_db)):
    rows=_rows(db,"SELECT tablename FROM pg_tables WHERE schemaname='public'")
    actual={r["tablename"] for r in rows}
    optional={"CollectionsForecastRun","CollectionsForecastLine"}; missing=sorted((EXPECTED_TABLES-actual)-optional); extra=sorted(actual-EXPECTED_TABLES)
    return {"ok":not missing and not extra,"expectedTableCount":23,"actualTableCount":len(actual),"missingTables":missing,"extraTables":extra}
