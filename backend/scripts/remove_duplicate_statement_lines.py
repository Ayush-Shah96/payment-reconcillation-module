"""Remove statement DEBIT lines that were stored twice because the bank re-worded the narration between two statements.

Run from the backend folder. Without --apply it only lists what it would remove.
    python scripts/remove_duplicate_statement_lines.py
    python scripts/remove_duplicate_statement_lines.py --apply
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from sqlalchemy import text  # noqa: E402

from infrastructure.database.session import SessionLocal  # noqa: E402

# Same bank, date, amount and running balance, from a LATER upload than the first copy. Credits are never touched here.
FIND = '''SELECT id, bank, "lineDate", withdrawal, balance, particulars FROM (
    SELECT *, FIRST_VALUE("importBatch") OVER w AS first_batch FROM recon.statement_line
    WHERE direction='DR' AND balance IS NOT NULL
    WINDOW w AS (PARTITION BY bank, "lineDate", withdrawal, balance ORDER BY seq)) x
    WHERE "importBatch" <> first_batch ORDER BY "lineDate", bank, seq'''

with SessionLocal() as db:
    rows = db.execute(text(FIND)).mappings().all()
    for r in rows:
        print(r["lineDate"], r["bank"], r["withdrawal"], "balance", r["balance"], r["particulars"][:70])
    print(f"{len(rows)} duplicate debit line(s).")
    if "--apply" in sys.argv and rows:
        db.execute(text("DELETE FROM recon.statement_line WHERE id = ANY(:ids)"), {"ids": [r["id"] for r in rows]})
        db.commit()
        print("Removed.")
    elif rows:
        print("Nothing changed. Run again with --apply to remove them.")
