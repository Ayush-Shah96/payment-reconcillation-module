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

_CREATE_TABLE = """CREATE TABLE IF NOT EXISTS public."PaymentReceipt" (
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
        "createdAt" timestamp NOT NULL DEFAULT now())"""

# A transaction-scoped advisory lock serializes schema initialization across
# multiple Uvicorn workers/processes. DDL is run at application startup only,
# never while handling a user request.
_SCHEMA_LOCK_NAMESPACE = 741206
_SCHEMA_LOCK_ID = 20261205
_SCHEMA_COLUMNS = {
    "allocatedInvoiceNumber": '"allocatedInvoiceNumber" text',
    "allocatedAmount": '"allocatedAmount" numeric(16,2)',
    "allocatedPaymentId": '"allocatedPaymentId" text',
}


def table_exists(db) -> bool:
    return bool(_one(db, "SELECT to_regclass('public.\"PaymentReceipt\"') IS NOT NULL AS ok")["ok"])


def ensure_table(db) -> None:
    """Create/upgrade reconciliation storage safely (call only during startup).

    ``db`` must be an SQLAlchemy Connection inside an active transaction.
    The transaction-scoped advisory lock makes concurrent app-worker startups
    serialize before they inspect or mutate PaymentReceipt. Avoid running DDL
    in request handlers: concurrent ALTER TABLE statements can deadlock.
    """
    db.execute(
        text("SELECT pg_advisory_xact_lock(:namespace, :lock_id)"),
        {"namespace": _SCHEMA_LOCK_NAMESPACE, "lock_id": _SCHEMA_LOCK_ID},
    )
    db.execute(text(_CREATE_TABLE))

    existing_columns = set(db.execute(text("""
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema='public' AND table_name='PaymentReceipt'
    """)).scalars())
    missing = [definition for name, definition in _SCHEMA_COLUMNS.items() if name not in existing_columns]
    if missing:
        db.execute(text('ALTER TABLE public."PaymentReceipt" ' + ', '.join(f'ADD COLUMN {column}' for column in missing)))

    db.execute(text("""CREATE INDEX IF NOT EXISTS "PaymentReceipt_date_status_idx"
        ON public."PaymentReceipt" ("receiptDate", status)"""))


def approved_totals(db, user, scope_sql: str, scope_params: dict, start: date, end: date) -> dict[date, float]:
    """Approved receipt amounts per day, limited to the salesmen this login can see."""
    if not table_exists(db):
        return {}
    rows = _rows(db, f'''SELECT r."receiptDate" AS day, SUM(r.amount) AS amount
            FROM {TABLE} r
            WHERE r.status='APPROVED' AND r."receiptDate" BETWEEN :start AND :end AND {scope_sql}
            GROUP BY 1''', {**scope_params, "start": start, "end": end})
    return {r["day"]: _num(r["amount"]) for r in rows}
