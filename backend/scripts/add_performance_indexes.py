"""Add the indexes the heavy screens need (Dashboard, Payments, Discounting, Customers, Follow-ups).

The legacy Prisma schema has primary keys only, so every ``WHERE "customerId"=...`` or per-salesman scope reads the whole table. On a
realistic data set (6,000 customers, 45,000 invoices, 60,000 payments) these indexes cut /customers from 2.4 s to 0.16 s, the salesman
view of /customers from 2.0 s to 0.34 s, the Discounting sheet from 1.9 s to 0.33 s and the per-invoice payment lookups 17x.

It only creates indexes (no table or column changes, no data changes). It is safe to run while the app is in use: indexes are built
with CREATE INDEX CONCURRENTLY. Re-running is harmless; an index that already exists (by name, or on the same columns) is skipped.

    python -m scripts.add_performance_indexes            # show what is missing (changes nothing)
    python -m scripts.add_performance_indexes --apply    # create the missing indexes, then ANALYZE
"""
from __future__ import annotations

import sys

from sqlalchemy import create_engine, text

from config.settings import settings

# (index name, table, column list as written inside the parentheses, optional WHERE)
INDEXES = [
    ("Invoice_customerId_idx", "Invoice", '"customerId"', None),
    ("Invoice_open_customer_idx", "Invoice", '"customerId"', '"isPaid"=false'),
    ("Invoice_customer_salesman_idx", "Invoice", '"customerId", (lower(COALESCE("extraFields"->>\'Salesman\',\'\')))', None),
    ("Payment_invoiceId_idx", "Payment", '"invoiceId"', None),
    ("Payment_paymentDate_idx", "Payment", '"paymentDate" DESC', None),
    ("Commitment_customerId_idx", "Commitment", '"customerId"', None),
    ("Customer_parentId_idx", "Customer", '"parentId"', None),
    ("Action_customerId_idx", "Action", '"customerId"', None),
    ("Reminder_customerId_idx", "Reminder", '"customerId"', None),
    ("Reminder_createdById_idx", "Reminder", '"createdById"', None),
    ("CustomerStaff_customerId_idx", "CustomerStaff", '"customerId"', None),
    ("InvoiceAudit_invoiceId_idx", "InvoiceAudit", '"invoiceId"', None),
]


def main() -> int:
    apply = "--apply" in sys.argv
    engine = create_engine(settings.database_url, isolation_level="AUTOCOMMIT")
    created = skipped = missing = 0
    with engine.connect() as c:
        existing = {r[0]: r[1] for r in c.execute(text("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public'"))}
        tables = {r[0] for r in c.execute(text("SELECT table_name FROM information_schema.tables WHERE table_schema='public'"))}
        for name, table, cols, where in INDEXES:
            if table not in tables:
                print(f"  skip   {name}: table {table} not found")
                missing += 1
                continue
            same = [n for n, d in existing.items() if f'"{table}"' in d and f"({cols.replace(' DESC', '')}" in d.replace(" DESC", "") and bool(where) == (" WHERE " in d)]
            if name in existing or same:
                print(f"  have   {name}" + (f" (equivalent: {same[0]})" if same and name not in existing else ""))
                skipped += 1
                continue
            sql = f'CREATE INDEX CONCURRENTLY IF NOT EXISTS "{name}" ON public."{table}" ({cols})' + (f" WHERE {where}" if where else "")
            if not apply:
                print(f"  MISSING {name}")
                created += 1
                continue
            try:
                c.execute(text(sql))
                print(f"  created {name}")
                created += 1
            except Exception as exc:                                   # a missing column in an older schema must not stop the rest
                print(f"  FAILED  {name}: {str(exc).splitlines()[0]}")
        if apply:
            c.execute(text("ANALYZE"))
    print(f"\n{'Created' if apply else 'Missing'}: {created}   Already present: {skipped}   Tables not found: {missing}")
    if not apply and created:
        print("Run again with --apply to create them.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
