"""Rebuild past Due / Forecast / Collected from Invoice + Payment + Snapshot history (run once).

  python scripts/backfill_forecast_history.py            # dry run (rolls back, prints summary)
  python scripts/backfill_forecast_history.py --commit   # save
Uses DATABASE_URL from the environment / .env like the backend.
"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from infrastructure.database.session import SessionLocal
from apps.analytics.history_backfill import backfill_history

with SessionLocal() as db:
    result = backfill_history(db)
    print(result)
    if "--commit" in sys.argv:
        db.commit(); print("COMMITTED")
    else:
        db.rollback(); print("DRY RUN - nothing saved. Re-run with --commit to save.")
