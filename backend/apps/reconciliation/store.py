"""Storage for the Reconcillation tab - an accounts-team module with its own schema.

Everything the module WRITES lives in its own PostgreSQL schema, ``recon``:

    recon.statement_line  every line of the uploaded bank statements (credits AND debits, with balance) - the Payments > Bank Statement view
    recon.receipt   one row per bank credit that is not internal, with its accounts decision, salesperson acknowledgement and allocation
    recon.collected every invoice collection since go-live, with the matched bank credit - the Collected tab
    recon.setting   exclusion patterns and the discounting payer list
    recon.audit     who did what

Invoices are the system's own (public."Invoice" / "Customer"), read-only - so they are the same as everywhere else in the
application. Accepting a receipt records an allocation in recon.receipt only: nothing is written to Invoice, Payment or
any other Collections table.
"""
from __future__ import annotations

import hashlib
from uuid import uuid4

from sqlalchemy import text

SCHEMA = "recon"
RECEIPT = "recon.receipt"
SETTING = "recon.setting"
AUDIT = "recon.audit"
ALLOCATION = "recon.allocation"
COLLECTED = "recon.collected"
CHEQUE = "recon.cheque"
LEDGER = "recon.ledger_entry"
LINE = "recon.statement_line"
TABLE = RECEIPT                                   # kept for the routes' f-strings

RULES_KEY = "rules"
OWN_NAMES_KEY = "ownNames"
STATEMENT_RANGE_KEY = "statementRange"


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
    # A hand-made include/exclude must survive re-saving the rules and the internal-transfer check.
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS overridden boolean NOT NULL DEFAULT false',
    'CREATE INDEX IF NOT EXISTS receipt_utr_idx ON recon.receipt (upper(utr))',
    # The kind of payment (REGULAR / CHEQUE / ADVANCE / DISCOUNTING / LC / OTHER) an administrator set, and what the system remembers per payer.
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "paymentKind" text',
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "paymentKindBy" text',
    "ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS \"reviewStatus\" text NOT NULL DEFAULT 'REVIEWED'",
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "reviewedBy" text',
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "reviewedAt" timestamp',
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "reviewReason" text',
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "discountRate" numeric(8,4) NOT NULL DEFAULT 0',
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "parentReceiptId" text',
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "isSplitParent" boolean NOT NULL DEFAULT false',
    'CREATE INDEX IF NOT EXISTS receipt_parent_idx ON recon.receipt ("parentReceiptId") WHERE "parentReceiptId" IS NOT NULL',
    "UPDATE recon.receipt SET \"reviewStatus\"='REVIEWED', \"paymentKind\"=COALESCE(\"paymentKind\",'REGULAR') WHERE \"reviewStatus\" IS NULL",
    """CREATE TABLE IF NOT EXISTS recon.daily_review (
        id text PRIMARY KEY, "reviewDate" date NOT NULL UNIQUE, status text NOT NULL DEFAULT 'PENDING',
        "discountingCount" integer NOT NULL DEFAULT 0, "discountingAmount" numeric(18,2) NOT NULL DEFAULT 0,
        "regularCount" integer NOT NULL DEFAULT 0, "regularAmount" numeric(18,2) NOT NULL DEFAULT 0,
        "createdById" text, "createdByName" text, "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedById" text, "updatedByName" text, "updatedAt" timestamp)""",
    """CREATE TABLE IF NOT EXISTS recon.discount_voucher_line (
        id text PRIMARY KEY, "receiptId" text NOT NULL REFERENCES recon.receipt(id) ON DELETE CASCADE,
        "invoiceId" text NOT NULL, "invoiceNumber" text NOT NULL, "invoiceAmount" numeric(18,2) NOT NULL DEFAULT 0,
        "taxableValue" numeric(18,2), "discountRate" numeric(8,4) NOT NULL DEFAULT 0,
        "discountAmount" numeric(18,2) NOT NULL DEFAULT 0, "tdsAmount" numeric(18,2) NOT NULL DEFAULT 0,
        "netAmount" numeric(18,2) NOT NULL DEFAULT 0, "dueDate" date, "earlyDays" integer NOT NULL DEFAULT 0,
        "createdById" text, "createdByName" text, "createdAt" timestamp NOT NULL DEFAULT now(),
        UNIQUE ("receiptId","invoiceId"))""",
    'CREATE INDEX IF NOT EXISTS discount_voucher_receipt_idx ON recon.discount_voucher_line ("receiptId")',
    """CREATE TABLE IF NOT EXISTS recon.payment_hold (
        id text PRIMARY KEY, "receiptId" text NOT NULL REFERENCES recon.receipt(id) ON DELETE CASCADE,
        "customerKey" text, amount numeric(18,2) NOT NULL, "activeAmount" numeric(18,2) NOT NULL,
        "createdAt" timestamp NOT NULL DEFAULT now(), "releasedAt" timestamp, "releaseNote" text,
        UNIQUE ("receiptId", "customerKey"))""",
    'ALTER TABLE recon.payment_hold ALTER COLUMN "customerKey" DROP NOT NULL',
    'CREATE INDEX IF NOT EXISTS payment_hold_customer_active_idx ON recon.payment_hold ("customerKey", "createdAt") WHERE "activeAmount" > 0',
    'CREATE UNIQUE INDEX IF NOT EXISTS payment_hold_unassigned_receipt_idx ON recon.payment_hold ("receiptId") WHERE "customerKey" IS NULL',
    """CREATE TABLE IF NOT EXISTS recon.payer_kind (
        key text PRIMARY KEY, kind text NOT NULL, "createdByName" text, "createdAt" timestamp NOT NULL DEFAULT now())""",
    # UTR -> customer -> invoice memory (apps/reconciliation/utrmap.py). A sender (programme code, remitter account, cleaned name) can be
    # confirmed for several customers; such a key is never used to decide (shared account, group payer).
    """CREATE TABLE IF NOT EXISTS recon.sender_memory (
        kind text NOT NULL, key text NOT NULL, "customerKey" text NOT NULL,
        confirmations integer NOT NULL DEFAULT 1, "createdByName" text, "lastAt" timestamp NOT NULL DEFAULT now(),
        PRIMARY KEY (kind, key, "customerKey"))""",
    'CREATE INDEX IF NOT EXISTS sender_memory_customer_idx ON recon.sender_memory ("customerKey")',
    # What each customer's earlier payments show (TDS deducted, flat or yearly discount), refreshed from recon.collected.
    """CREATE TABLE IF NOT EXISTS recon.utr_profile (
        "customerKey" text PRIMARY KEY, profile jsonb NOT NULL DEFAULT '{}'::jsonb, samples integer NOT NULL DEFAULT 0,
        "learnedAt" timestamp NOT NULL DEFAULT now())""",
    # What the engine suggested for a receipt and what the salesman finally saved: the system's own accuracy record.
    """CREATE TABLE IF NOT EXISTS recon.suggestion_log (
        "receiptId" text PRIMARY KEY, rule text, confidence text, scenario text, suggested jsonb, final jsonb, outcome text NOT NULL,
        "createdAt" timestamp NOT NULL DEFAULT now())""",
    # How the salesman picked the invoices (BEST / FIFO / MANUAL), and whether he changed the proposal before saving.
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "matchMethod" text',
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "matchEdited" boolean NOT NULL DEFAULT false',
    """CREATE TABLE IF NOT EXISTS recon.statement_line (
        id text PRIMARY KEY,
        seq bigserial,
        bank text NOT NULL,
        "lineDate" date NOT NULL,
        "txnId" text,
        particulars text NOT NULL DEFAULT '',
        utr text,
        withdrawal numeric(18,2),
        deposit numeric(18,2),
        balance numeric(18,2),
        direction text NOT NULL,
        "sourceFile" text,
        "importBatch" text,
        "dedupeKey" text NOT NULL UNIQUE,
        "uploadedById" text,
        "createdAt" timestamp NOT NULL DEFAULT now())""",
    'CREATE INDEX IF NOT EXISTS line_date_idx ON recon.statement_line ("lineDate", bank)',
    'CREATE INDEX IF NOT EXISTS line_utr_idx ON recon.statement_line (upper(utr)) WHERE direction = \'DR\'',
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
    # Remitter names an administrator assigned to a customer, so the next credit with that name is matched by itself.
    """CREATE TABLE IF NOT EXISTS recon.alias (
        "nameKey" text PRIMARY KEY,
        "customerKey" text NOT NULL,
        "createdByName" text,
        "createdAt" timestamp NOT NULL DEFAULT now())""",
    # Everything collected since this feature went live: one row per invoice collection booked from the outstanding uploads
    # (or entered by hand), with the bank credit it was matched to. See apps/reconciliation/collected.py.
    """CREATE TABLE IF NOT EXISTS recon.collected (
        "entryId" text PRIMARY KEY,
        "collectedOn" date NOT NULL,
        source text NOT NULL,
        "customerId" text,
        "customerName" text,
        "invoiceId" text,
        "invoiceNumber" text,
        "invoiceKey" text,
        "dueDate" date,
        "dueAmount" numeric(16,2),
        "collectedAmount" numeric(16,2) NOT NULL,
        salesman text,
        "receiptIds" text,
        "receiptDate" date,
        bank text,
        utr text,
        "matchBasis" text,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now())""",
    'CREATE INDEX IF NOT EXISTS collected_date_idx ON recon.collected ("collectedOn")',
    'CREATE INDEX IF NOT EXISTS collected_customer_idx ON recon.collected ("customerId")',
    # Cheques entered through Master Data; each is paired with at most one statement credit (apps/reconciliation/cheques.py).
    """CREATE TABLE IF NOT EXISTS recon.cheque (
        id text PRIMARY KEY,
        "chequeNo" text NOT NULL,
        "chequeKey" text NOT NULL,
        "customerKey" text,
        "customerName" text NOT NULL,
        amount numeric(16,2) NOT NULL,
        "chequeDate" date,
        bank text,
        invoices text,
        "receiptId" text,
        "sourceFile" text,
        "uploadedByName" text,
        "createdAt" timestamp NOT NULL DEFAULT now())""",
    'CREATE INDEX IF NOT EXISTS cheque_key_idx ON recon.cheque ("chequeKey")',
    # DEPOSIT = banked now (direct deposit); PDC = post-dated cheque banked on its cheque date.
    'ALTER TABLE recon.cheque ADD COLUMN IF NOT EXISTS "chequeType" text NOT NULL DEFAULT \'DEPOSIT\'',
    # The accounts team's own receipt book (Master Data -> Bank Statements -> Ledgers): one row per receipt voucher, paired with a bank credit.
    """CREATE TABLE IF NOT EXISTS recon.ledger_entry (
        id text PRIMARY KEY,
        "dedupeKey" text NOT NULL UNIQUE,
        bank text,
        "bankAccount" text,
        branch text,
        "voucherNo" text NOT NULL,
        "voucherDate" date NOT NULL,
        party text,
        kind text NOT NULL DEFAULT 'OTHER',
        bills text,
        refs text,
        "chequeNo" text,
        "refKey" text,
        amount numeric(16,2) NOT NULL,
        cleared boolean,
        "receiptId" text,
        "matchState" text NOT NULL DEFAULT 'UNMATCHED',
        "matchNote" text,
        "matchedAt" timestamp,
        "sourceFile" text,
        "uploadedByName" text,
        "createdAt" timestamp NOT NULL DEFAULT now())""",
    'CREATE INDEX IF NOT EXISTS ledger_entry_ref_idx ON recon.ledger_entry ("refKey")',
    'CREATE INDEX IF NOT EXISTS ledger_entry_receipt_idx ON recon.ledger_entry ("receiptId")',
    'CREATE INDEX IF NOT EXISTS ledger_entry_date_idx ON recon.ledger_entry ("voucherDate")',
    # Where a receipt's customer came from (CHEQUE = the cheque register) and the bank's own reference, besides the UTR.
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "customerSource" text',
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "bankRef" text',
    # ON ACC: money (all of it, or what the chosen invoices leave) that Accounts posts to the customer without a bill.
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "onAccount" text',
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "onAccountNote" text',
    'ALTER TABLE recon.receipt ADD COLUMN IF NOT EXISTS "adminNote" text',
    # Why each rupee of a hold was released (apps/reconciliation/holds.py).
    """CREATE TABLE IF NOT EXISTS recon.hold_release (
        id text PRIMARY KEY, "holdId" text REFERENCES recon.payment_hold(id) ON DELETE CASCADE, "receiptId" text,
        "customerKey" text NOT NULL, "invoiceKey" text NOT NULL, "invoiceId" text, amount numeric(18,2) NOT NULL,
        "uploadDate" date, kind text NOT NULL, "byName" text, note text, "createdAt" timestamp NOT NULL DEFAULT now())""",
    'CREATE INDEX IF NOT EXISTS hold_release_hold_idx ON recon.hold_release ("holdId")',
    'CREATE INDEX IF NOT EXISTS hold_release_reduction_idx ON recon.hold_release ("uploadDate", "customerKey", "invoiceKey")',
    'CREATE INDEX IF NOT EXISTS hold_release_receipt_idx ON recon.hold_release ("receiptId", "invoiceId")',
    # A note the salesman writes for Accounts against one invoice.
    'ALTER TABLE recon.allocation ADD COLUMN IF NOT EXISTS note text',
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
    _start_hold_ledger(db)
    repair_imported_text(db)


def _start_hold_ledger(db) -> None:
    """One-time: outstanding reductions from before this ledger are history, and what was already released stays released."""
    if db.execute(text("SELECT 1 FROM recon.setting WHERE key='holdReleaseFrom'")).first():
        return
    since = None
    if db.execute(text("""SELECT to_regclass('public."CollectionsCollectedEntry"')""")).scalar():
        since = db.execute(text('SELECT MAX("uploadDate") FROM public."CollectionsCollectedEntry"')).scalar()
    db.execute(text("INSERT INTO recon.setting (key,value,\"updatedAt\") VALUES ('holdReleaseFrom',:v,now()) ON CONFLICT (key) DO NOTHING"),
               {"v": str(since or "2000-01-01")})
    db.execute(text(f'''INSERT INTO recon.hold_release (id,"holdId","receiptId","customerKey","invoiceKey",amount,kind,"createdAt")
        SELECT 'legacy-' || h.id, h.id, h."receiptId", h."customerKey", '', h.amount - h."activeAmount", 'LEGACY', now()
        FROM recon.payment_hold h JOIN {TABLE} r ON r.id=h."receiptId"
        WHERE r.excluded=false AND h."customerKey" IS NOT NULL AND h.amount - h."activeAmount" > 0.004
        ON CONFLICT (id) DO NOTHING'''))


_REAL_UTR = ("NONREF", "NA", "N/A", "NIL", "NULL", "")


def repair_imported_text(db) -> dict:
    """Put right rows stored by an earlier import: Kotak's ="..." wrapper left around the narration or UTR, and "NONREF" saved as a UTR
    although the narration carries the real one. A credit that exists both wrapped and clean was imported twice: the extra copy is
    excluded (not deleted, so it can be included again). Safe to run any number of times."""
    from apps.reconciliation.banks import _clean, extract_utr
    from apps.reconciliation.parser import dedupe_key, extract_company

    def free_key(table, row_id, base):
        """The key a fresh upload of the clean statement would produce, so that it is recognised as already present."""
        for n in range(1, 20):
            key = hashlib.sha1(f"{base}#{n}".encode()).hexdigest()
            if not one_of(db, f'SELECT 1 AS x FROM {table} WHERE "dedupeKey"=:k AND id <> :id', {"k": key, "id": row_id}):
                return key
        return None

    def better_utr(utr, particulars):
        value = _clean(utr)
        if value.upper() in _REAL_UTR:
            return extract_utr(particulars)
        return value

    done = {"receipts": 0, "duplicates": 0, "lines": 0, "duplicateLines": 0}
    dirty = """particulars LIKE '="%' OR utr LIKE '="%' OR upper(utr) = 'NONREF'"""
    for r in rows_of(db, f'''SELECT id, "receiptDate" AS d, bank, particulars, amount, utr, "companyName" AS company, excluded, overridden,
            status, "allocatedInvoiceId" AS alloc FROM {RECEIPT} WHERE {dirty}'''):
        particulars, utr = _clean(r["particulars"]), better_utr(r["utr"], _clean(r["particulars"]))
        wrapped = particulars != r["particulars"]
        if wrapped and not r["excluded"] and not r["overridden"] and r["status"] == "PENDING" and not r["alloc"]:
            twin = one_of(db, f'''SELECT id FROM {RECEIPT} WHERE id <> :id AND "receiptDate"=:d AND bank=:bank AND amount=:amt
                    AND particulars=:p AND excluded=false LIMIT 1''', {"id": r["id"], "d": r["d"], "bank": r["bank"], "amt": r["amount"], "p": particulars})
            if twin:
                db.execute(text(f'''UPDATE {RECEIPT} SET excluded=true, "excludeReason"='Duplicate import of the same bank credit' WHERE id=:id'''),
                           {"id": r["id"]})
                done["duplicates"] += 1
        company = extract_company(particulars)[0] if wrapped else None
        key = free_key(RECEIPT, r["id"], dedupe_key(r["d"], r["bank"], particulars, r["amount"])) if wrapped else None
        db.execute(text(f'UPDATE {RECEIPT} SET particulars=:p, utr=:u, "companyName"=COALESCE(:c, "companyName"), "dedupeKey"=COALESCE(:k, "dedupeKey") WHERE id=:id'),
                   {"p": particulars, "u": utr, "c": company, "k": key, "id": r["id"]})
        done["receipts"] += 1
    for r in rows_of(db, f'SELECT id, bank, "lineDate" AS d, particulars, utr, withdrawal, deposit, balance FROM {LINE} WHERE {dirty}'):
        particulars = _clean(r["particulars"])
        if particulars != r["particulars"] and r["balance"] is not None:
            # Same bank, day, amounts AND running balance: the very same transaction, so one copy is enough.
            twin = one_of(db, f'''SELECT id FROM {LINE} WHERE id <> :id AND bank=:bank AND "lineDate"=:d AND particulars=:p AND balance=:bal
                    AND withdrawal IS NOT DISTINCT FROM :w AND deposit IS NOT DISTINCT FROM :dep LIMIT 1''',
                          {"id": r["id"], "bank": r["bank"], "d": r["d"], "p": particulars, "bal": r["balance"], "w": r["withdrawal"], "dep": r["deposit"]})
            if twin:
                db.execute(text(f"DELETE FROM {LINE} WHERE id=:id"), {"id": r["id"]})
                done["duplicateLines"] += 1
                continue
        base = "|".join([r["bank"], r["d"].isoformat(), particulars, str(r["withdrawal"] or ""), str(r["deposit"] or ""),
                         str(r["balance"] if r["balance"] is not None else "")])
        key = free_key(LINE, r["id"], base) if particulars != r["particulars"] else None
        db.execute(text(f'UPDATE {LINE} SET particulars=:p, utr=:u, "dedupeKey"=COALESCE(:k, "dedupeKey") WHERE id=:id'),
                   {"p": particulars, "u": better_utr(r["utr"], particulars), "k": key, "id": r["id"]})
        done["lines"] += 1
    return done


def table_exists(db) -> bool:
    return bool(one_of(db, "SELECT to_regclass('recon.receipt') IS NOT NULL AS ok")["ok"])


def audit(db, user, action: str, details: str = "") -> None:
    db.execute(text('INSERT INTO recon.audit (id,"userId","userName",action,details,"createdAt") VALUES (:id,:uid,:name,:a,:d,now())'),
               {"id": new_id(), "uid": str(user.get("id") or ""), "name": str(user.get("name") or user.get("username") or "")[:120],
                "a": str(action)[:120], "d": str(details)[:10000]})



def create_payment_hold(db, receipt_id: str, customer_id: str | None, amount) -> None:
    """Create/update a bank-backed hold. Unmapped credits get an unassigned hold that reduces no customer balance."""
    if float(amount or 0) <= 0:
        return
    if not customer_id:
        existing = one_of(db, 'SELECT id FROM recon.payment_hold WHERE "receiptId"=:rid AND "customerKey" IS NULL', {"rid": receipt_id})
        if existing:
            db.execute(text('UPDATE recon.payment_hold SET amount=:amt,"activeAmount"=:amt,"releasedAt"=NULL,"releaseNote"=NULL WHERE id=:id'),
                       {"amt": amount, "id": existing["id"]})
        else:
            db.execute(text('''INSERT INTO recon.payment_hold (id,"receiptId","customerKey",amount,"activeAmount","createdAt")
                VALUES (:id,:rid,NULL,:amt,:amt,now())'''), {"id": new_id(), "rid": receipt_id, "amt": amount})
        return
    db.execute(text('''INSERT INTO recon.payment_hold (id,"receiptId","customerKey",amount,"activeAmount","createdAt")
        VALUES (:id,:rid,:ck,:amt,:amt,now())
        ON CONFLICT ("receiptId","customerKey") DO UPDATE SET amount=EXCLUDED.amount,
          "activeAmount"=GREATEST(EXCLUDED.amount - COALESCE((SELECT SUM(x.amount) FROM recon.hold_release x WHERE x."holdId"=recon.payment_hold.id),0),0),
          "releasedAt"=NULL, "releaseNote"=NULL'''),
        {"id": new_id(), "rid": receipt_id, "ck": str(customer_id), "amt": amount})

def active_holds_by_customer(db, customer_ids=None) -> dict[str, float]:
    where = 'WHERE "activeAmount" > 0'
    params = {}
    if customer_ids is not None:
        if not customer_ids:
            return {}
        where += ' AND "customerKey" = ANY(:ids)'
        params['ids'] = [str(x) for x in customer_ids]
    return {str(r['customerKey']): num(r['amount']) for r in rows_of(db, f'''SELECT "customerKey", SUM("activeAmount") AS amount
        FROM recon.payment_hold {where} GROUP BY "customerKey"''', params)}


def load_aliases(db) -> dict:
    return {r["nameKey"]: r["customerKey"] for r in rows_of(db, 'SELECT "nameKey", "customerKey" FROM recon.alias')}


def save_alias(db, user, key: str, customer_id) -> None:
    db.execute(text('''INSERT INTO recon.alias ("nameKey","customerKey","createdByName","createdAt") VALUES (:k,:c,:n,now())
            ON CONFLICT ("nameKey") DO UPDATE SET "customerKey"=EXCLUDED."customerKey", "createdByName"=EXCLUDED."createdByName", "createdAt"=now()'''),
               {"k": key, "c": str(customer_id), "n": str(user.get("name") or user.get("username") or "")[:120]})


def load_sender_memory(db) -> dict:
    """{"kind:key": [customer ids]} for utrmap.resolve_by_memory."""
    memory: dict = {}
    for r in rows_of(db, 'SELECT kind, key, "customerKey" AS ck FROM recon.sender_memory'):
        memory.setdefault(f"{r['kind']}:{r['key']}", []).append(str(r["ck"]))
    return memory


def save_sender_memory(db, user, keys, customer_id, replace_customer=None) -> int:
    """Remember that these sender keys belong to this customer. ``replace_customer``: the customer they were wrongly pointing at."""
    who = str((user or {}).get("name") or (user or {}).get("username") or "")[:120]
    n = 0
    for kind, key in keys:
        if replace_customer and str(replace_customer) != str(customer_id):
            db.execute(text('DELETE FROM recon.sender_memory WHERE kind=:k AND key=:key AND "customerKey"=:c'),
                       {"k": kind, "key": key, "c": str(replace_customer)})
        db.execute(text('''INSERT INTO recon.sender_memory (kind,key,"customerKey",confirmations,"createdByName","lastAt") VALUES (:k,:key,:c,1,:n,now())
                ON CONFLICT (kind,key,"customerKey") DO UPDATE SET confirmations = recon.sender_memory.confirmations + 1, "lastAt"=now()'''),
                   {"k": kind, "key": key, "c": str(customer_id), "n": who})
        n += 1
    return n


def load_profile(db, customer_id):
    r = rows_of(db, 'SELECT profile, samples, "learnedAt" FROM recon.utr_profile WHERE "customerKey"=:c', {"c": str(customer_id)})
    return r[0] if r else None


def save_profile(db, customer_id, profile: dict, samples: int) -> None:
    import json as _json
    db.execute(text('''INSERT INTO recon.utr_profile ("customerKey",profile,samples,"learnedAt") VALUES (:c, CAST(:p AS jsonb), :n, now())
            ON CONFLICT ("customerKey") DO UPDATE SET profile=EXCLUDED.profile, samples=EXCLUDED.samples, "learnedAt"=now()'''),
               {"c": str(customer_id), "p": _json.dumps(profile), "n": int(samples)})


def log_suggestion(db, receipt_id, suggestion: dict | None, final: dict, outcome: str) -> None:
    import json as _json
    sg = suggestion or {}
    db.execute(text('''INSERT INTO recon.suggestion_log ("receiptId",rule,confidence,scenario,suggested,final,outcome,"createdAt")
            VALUES (:r,:rule,:conf,:sc,CAST(:s AS jsonb),CAST(:f AS jsonb),:o,now())
            ON CONFLICT ("receiptId") DO UPDATE SET rule=EXCLUDED.rule, confidence=EXCLUDED.confidence, scenario=EXCLUDED.scenario,
              suggested=EXCLUDED.suggested, final=EXCLUDED.final, outcome=EXCLUDED.outcome, "createdAt"=now()'''),
               {"r": receipt_id, "rule": sg.get("rule"), "conf": sg.get("confidence"), "sc": sg.get("scenario"),
                "s": _json.dumps(sg.get("picks") or {}), "f": _json.dumps(final), "o": outcome})


def load_payer_kinds(db) -> dict:
    """Remembered kinds: 'c:<cleaned payer name>' or 'p:<narration pattern>' -> kind."""
    return {r["key"]: r["kind"] for r in rows_of(db, "SELECT key, kind FROM recon.payer_kind")}


def save_payer_kind(db, user, key: str, kind: str) -> None:
    db.execute(text('''INSERT INTO recon.payer_kind (key,kind,"createdByName","createdAt") VALUES (:k,:kind,:n,now())
            ON CONFLICT (key) DO UPDATE SET kind=EXCLUDED.kind, "createdByName"=EXCLUDED."createdByName", "createdAt"=now()'''),
               {"k": key, "kind": kind, "n": str(user.get("name") or user.get("username") or "")[:120]})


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


def save_statement_range(db, start: str | None, end: str | None) -> None:
    """The transaction dates chosen at the last statement upload (empty = everything); the Bank Statement opens on them."""
    import json
    db.execute(text('''INSERT INTO recon.setting (key,value,"updatedAt") VALUES (:k,:v,now())
            ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, "updatedAt"=now()'''),
               {"k": STATEMENT_RANGE_KEY, "v": json.dumps({"start": start or None, "end": end or None})})


def load_statement_range(db) -> dict:
    import json
    row = one_of(db, "SELECT value FROM recon.setting WHERE key=:k", {"k": STATEMENT_RANGE_KEY})
    try:
        value = json.loads(row["value"]) if row else {}
    except (ValueError, TypeError):
        value = {}
    return {"start": value.get("start"), "end": value.get("end")}


def remember_own_names(db, names) -> list[str]:
    """Account holder names read from the uploaded statements' headers (the company's own accounts). Kept, so a transfer between
    two of our accounts is recognised even when the two statements are uploaded on different days."""
    import json
    row = one_of(db, "SELECT value FROM recon.setting WHERE key=:k", {"k": OWN_NAMES_KEY})
    try:
        known = set(json.loads(row["value"])) if row else set()
    except (ValueError, TypeError):
        known = set()
    merged = sorted(known | {" ".join(str(n).upper().split()) for n in names if n and len(str(n).strip()) >= 5})
    if set(merged) != known:
        db.execute(text('''INSERT INTO recon.setting (key,value,"updatedAt") VALUES (:k,:v,now())
                ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, "updatedAt"=now()'''), {"k": OWN_NAMES_KEY, "v": json.dumps(merged)})
    return merged
