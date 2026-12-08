"""Storage for the Reconcillation tab - an accounts-team module with its own schema.

Everything the module WRITES lives in its own PostgreSQL schema, ``recon``:

    recon.receipt   one row per bank credit, with its accounts decision, salesperson acknowledgement and allocation
    recon.setting   exclusion patterns and the discounting payer list
    recon.audit     who did what

Invoices are the system's own (public."Invoice" / "Customer"), read-only - so they are the same as everywhere else in the
application. Accepting a receipt records an allocation in recon.receipt only: nothing is written to Invoice, Payment or
any other Collections table.
"""
from __future__ import annotations

from uuid import uuid4

from sqlalchemy import text

SCHEMA = "recon"
RECEIPT = "recon.receipt"
SETTING = "recon.setting"
AUDIT = "recon.audit"
ALLOCATION = "recon.allocation"
TABLE = RECEIPT                                   # kept for the routes' f-strings

RULES_KEY = "rules"


# Small local helpers: this module does not import anything from the Collections code base.
def new_id() -> str:
    return "r" + uuid4().hex[:24]


def _dict(row):
    if row is None:
        return None
    return dict(row._mapping if hasattr(row, "_mapping") else row)


def rows_of(db, sql, params=None):
    return [_dict(r) for r in db.execute(text(sql), params or {}).fetchall()]


def one_of(db, sql, params=None):
    return _dict(db.execute(text(sql), params or {}).first())


def num(value) -> float:
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


_CREATE = [
    "CREATE SCHEMA IF NOT EXISTS recon",
    """CREATE TABLE IF NOT EXISTS recon.receipt (
        id text PRIMARY KEY,
        "receiptDate" date NOT NULL,
        bank text,
        particulars text NOT NULL,
        amount numeric(16,2) NOT NULL,
        utr text,
        "companyName" text,
        "customerKey" text,
        "customerName" text,
        salesman text,
        "invoiceRefs" text,
        "receiptType" text,
        "statementType" text,
        "sourceFile" text,
        "importBatch" text,
        excluded boolean NOT NULL DEFAULT false,
        "excludeReason" text,
        status text NOT NULL DEFAULT 'PENDING',
        "decidedById" text,
        "decidedByName" text,
        "decidedAt" timestamp,
        "salespersonStatus" text NOT NULL DEFAULT 'PENDING',
        "salespersonById" text,
        "salespersonByName" text,
        "salespersonAt" timestamp,
        "allocatedInvoiceId" text,
        "allocatedInvoiceNumber" text,
        "allocatedAmount" numeric(16,2),
        "dedupeKey" text NOT NULL UNIQUE,
        "uploadedById" text,
        "createdAt" timestamp NOT NULL DEFAULT now())""",
    'CREATE INDEX IF NOT EXISTS receipt_date_idx ON recon.receipt ("receiptDate", excluded)',
    'CREATE INDEX IF NOT EXISTS receipt_customer_idx ON recon.receipt ("customerKey")',
    """CREATE TABLE IF NOT EXISTS recon.allocation (
        id text PRIMARY KEY,
        "receiptId" text NOT NULL REFERENCES recon.receipt(id) ON DELETE CASCADE,
        "invoiceId" text NOT NULL,
        "invoiceNumber" text NOT NULL,
        amount numeric(18,2) NOT NULL,
        "mappedById" text,
        "mappedByName" text,
        "mappedAt" timestamp NOT NULL DEFAULT now())""",
    'CREATE INDEX IF NOT EXISTS allocation_receipt_idx ON recon.allocation ("receiptId")',
    'CREATE INDEX IF NOT EXISTS allocation_invoice_idx ON recon.allocation ("invoiceId")',
    """CREATE TABLE IF NOT EXISTS recon.setting (
        key text PRIMARY KEY,
        value text NOT NULL,
        "updatedAt" timestamp NOT NULL DEFAULT now())""",
    """CREATE TABLE IF NOT EXISTS recon.audit (
        id text PRIMARY KEY,
        "userId" text,
        "userName" text,
        action text NOT NULL,
        details text,
        "createdAt" timestamp NOT NULL DEFAULT now())""",
]

# A transaction-scoped advisory lock serializes schema initialization across multiple Uvicorn workers.
# DDL runs at application startup only, never while handling a user request.
_SCHEMA_LOCK_NAMESPACE = 741206
_SCHEMA_LOCK_ID = 20261205


def ensure_table(db) -> None:
    """Create the recon schema and tables (call only during startup; ``db`` is a Connection in a transaction)."""
    db.execute(text("SELECT pg_advisory_xact_lock(:namespace, :lock_id)"),
               {"namespace": _SCHEMA_LOCK_NAMESPACE, "lock_id": _SCHEMA_LOCK_ID})
    for statement in _CREATE:
        db.execute(text(statement))


def table_exists(db) -> bool:
    return bool(one_of(db, "SELECT to_regclass('recon.receipt') IS NOT NULL AS ok")["ok"])


def audit(db, user, action: str, details: str = "") -> None:
    db.execute(text('INSERT INTO recon.audit (id,"userId","userName",action,details,"createdAt") VALUES (:id,:uid,:name,:a,:d,now())'),
               {"id": new_id(), "uid": str(user.get("id") or ""), "name": str(user.get("name") or user.get("username") or "")[:120],
                "a": str(action)[:120], "d": str(details)[:10000]})


def load_rules(db) -> dict:
    """Exclusion patterns and the discounting payer list (both start empty; the business owns them)."""
    import json
    from apps.reconciliation.banks import clean_rules
    row = one_of(db, "SELECT value FROM recon.setting WHERE key=:k", {"k": RULES_KEY})
    value = None
    if row:
        try:
            value = json.loads(row["value"])
        except (ValueError, TypeError):
            value = None
    return clean_rules(value)


def save_rules(db, rules: dict) -> None:
    import json
    db.execute(text('''INSERT INTO recon.setting (key,value,"updatedAt") VALUES (:k,:v,now())
            ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, "updatedAt"=now()'''), {"k": RULES_KEY, "v": json.dumps(rules)})
