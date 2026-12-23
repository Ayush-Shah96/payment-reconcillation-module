"""Takes every customer off snooze. Run once from the backend folder (with .venv active):

    python unsnooze_all.py

It changes only the snooze flag and date. Invoices and amounts are not touched.
"""
from sqlalchemy import text

from apps.legacy_api.common import _rows, get_db

session = get_db()
db = next(session)
try:
    names = [r["name"] for r in _rows(db, 'SELECT name FROM public."Customer" WHERE "isSnoozed" ORDER BY name')]
    db.execute(text('UPDATE public."Customer" SET "isSnoozed"=false,"snoozedUntil"=NULL,"updatedAt"=now() WHERE "isSnoozed"'))
    db.commit()
    print(f"Taken off snooze: {len(names)} customer(s)")
    for name in names:
        print("  " + name)
finally:
    session.close()
