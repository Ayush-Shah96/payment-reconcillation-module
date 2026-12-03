"""Storage and reads for bank receipts (the Reconcillation tab).

Approved receipts add to Collected on their receipt date. A receipt marked against an invoice also records a
manual payment on that invoice, so the invoice's outstanding falls. Collected from the
outstanding snapshots is kept as it is; approved receipts are an extra layer.
"""
from __future__ import annotations

from datetime import date

from sqlalchemy import text

from apps.legacy_api.common import _id, _one, _rows, _num

TABLE = 'public."PaymentReceipt"'

_DDL = [
    '''CREATE TABLE IF NOT EXISTS public."PaymentReceipt" (
        id text PRIMARY KEY,
        "receiptDate" date NOT NULL,
        bank text,
        particulars text NOT NULL,
        amount numeric(16,2) NOT NULL,
        "companyName" text,
        "customerId" text,
        salesman text,
        "invoiceRefs" text,
        "statementType" text,
        "sourceFile" text,
        status text NOT NULL DEFAULT 'PENDING',
        "dedupeKey" text NOT NULL UNIQUE,
        "uploadedById" text,
        "decidedById" text,
        "decidedByName" text,
        "decidedAt" timestamp,
        "createdAt" timestamp NOT NULL DEFAULT now())''',
    'CREATE INDEX IF NOT EXISTS "PaymentReceipt_date_status_idx" ON public."PaymentReceipt" ("receiptDate", status)',
    'ALTER TABLE public."PaymentReceipt" ADD COLUMN IF NOT EXISTS "allocatedInvoiceNumber" text',
    'ALTER TABLE public."PaymentReceipt" ADD COLUMN IF NOT EXISTS "allocatedAmount" numeric(16,2)',
    'ALTER TABLE public."PaymentReceipt" ADD COLUMN IF NOT EXISTS "allocatedPaymentId" text',
]


def table_exists(db) -> bool:
    return bool(_one(db, "SELECT to_regclass('public.\"PaymentReceipt\"') IS NOT NULL AS ok")["ok"])


def ensure_table(db) -> None:
    for statement in _DDL:
        db.execute(text(statement))


def approved_totals(db, user, scope_sql: str, scope_params: dict, start: date, end: date) -> dict[date, float]:
    """Approved receipt amounts per day, limited to the salesmen this login can see."""
    if not table_exists(db):
        return {}
    rows = _rows(db, f'''SELECT r."receiptDate" AS day, SUM(r.amount) AS amount
            FROM {TABLE} r
            WHERE r.status='APPROVED' AND r."receiptDate" BETWEEN :start AND :end AND {scope_sql}
            GROUP BY 1''', {**scope_params, "start": start, "end": end})
    return {r["day"]: _num(r["amount"]) for r in rows}
