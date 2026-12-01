"""Implemented workflow API handlers using the original 23-table PostgreSQL schema."""
from fastapi import APIRouter
from apps.legacy_api.common import *
from apps.legacy_api.common import _id, _dict, _rows, _one, _json, _next_reminder_date, _iso, _num, _require_user, _admin, _audit, _setting, _customer, _invoice, _customer_payload, _visible_salesman_names, _customer_scope_sql, _customer_visible, _invoice_visible, EXPECTED_TABLES, bearer
router = APIRouter(tags=['Workflow'])

@router.get("/workflow/notifications")
def workflow_notifications(user=Depends(_require_user)):
    return []

@router.post("/workflow/notifications/{notification_id}/read")
def mark_workflow_notification_read(notification_id: str, user=Depends(_require_user)):
    raise HTTPException(404,"Notifications are not stored in the original 23-table schema")
