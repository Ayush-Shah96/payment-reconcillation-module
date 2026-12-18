#!/usr/bin/env python3
"""Empty the Payments / Reconciliation data to start fresh. PREVIEW by default (row counts only); --apply does it.

    python scripts/reset_payments_reconciliation.py                 # preview
    python scripts/reset_payments_reconciliation.py --apply         # asks you to type RESET

Always emptied (the uploaded data and what was worked out from it):
  recon.receipt          bank credits (Payments > Bank receipts)
  recon.statement_line   every bank statement line (Reconciliation > Bank Statement)
  recon.allocation       credit -> invoice allocations
  recon.collected        collected entries
  recon.cheque           cheques
  recon.ledger_entry     uploaded ledger lines
  recon.suggestion_log   match suggestions log
  recon.audit            reconciliation audit trail

Kept unless you ask (what the team taught the system and the settings):
  --learning   also empties recon.alias, recon.sender_memory, recon.utr_profile, recon.payer_kind
  --settings   also empties recon.setting (exclusion rules, own-account names, last statement dates)
  --payments   also deletes public."Payment" (payments recorded against invoices) and public."PaymentReceipt".
               Invoices stay, but their paid / outstanding figures will change. Use only if you really want that.

Customers, invoices, users, Offers and every other table are never touched. Take a backup first:
  pg_dump -U <db_user> -h 127.0.0.1 -d collection -F c -f collection_backup.dump
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import create_engine, text  # noqa: E402

from config.settings import settings  # noqa: E402

CORE = ["recon.receipt", "recon.statement_line", "recon.allocation", "recon.collected", "recon.cheque",
        "recon.ledger_entry", "recon.suggestion_log", "recon.audit"]
LEARNING = ["recon.alias", "recon.sender_memory", "recon.utr_profile", "recon.payer_kind"]
SETTINGS = ["recon.setting"]
PAYMENTS = ['public."Payment"', 'public."PaymentReceipt"']


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--dsn")
    ap.add_argument("--learning", action="store_true")
    ap.add_argument("--settings", action="store_true")
    ap.add_argument("--payments", action="store_true")
    ap.add_argument("--yes", action="store_true", help="do not ask for the RESET confirmation")
    args = ap.parse_args()

    engine = create_engine(args.dsn or settings.database_url, pool_pre_ping=True)
    wanted = CORE + (LEARNING if args.learning else []) + (SETTINGS if args.settings else []) + (PAYMENTS if args.payments else [])
    with engine.begin() as db:
        present = [t for t in wanted if db.execute(text("SELECT to_regclass(:t)"), {"t": t}).scalar()]
        print(f"{'APPLYING' if args.apply else 'PREVIEW (nothing is changed; add --apply)'}\n")
        total = 0
        for t in wanted:
            if t not in present:
                print(f"  {t:<28} not in this database, skipped")
                continue
            n = db.execute(text(f"SELECT count(*) FROM {t}")).scalar()
            total += n
            print(f"  {t:<28} {n:>10} rows")
        print(f"\n  {'total':<28} {total:>10} rows")
        if not args.apply:
            print("\nNothing was changed.")
            return
        if not args.yes:
            if input("\nThis cannot be undone (restore from your backup only). Type RESET to continue: ").strip() != "RESET":
                print("Cancelled. Nothing was changed.")
                return
        recon = [t for t in present if t.startswith("recon.")]
        if recon:
            db.execute(text(f"TRUNCATE TABLE {', '.join(recon)} RESTART IDENTITY"))
        for t in present:
            if t.startswith("public."):
                db.execute(text(f"DELETE FROM {t}"))
        print("\nDone. Reconciliation / Payments data is empty. Upload the bank statements again.")


if __name__ == "__main__":
    main()
