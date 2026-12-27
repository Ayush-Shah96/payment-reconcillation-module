"""Cheques that bounced: the statement shows the credit and later a debit taking the money back.

A credit is taken out (excluded, with the reason; "Include" brings it back) only when the return debit prints the same cheque
number or reference, in the same bank, for the same amount, and exactly one credit fits. Any other return debit is only
reported, for a person to check: money is never removed on a guess.
"""
from __future__ import annotations

import re
from datetime import timedelta

from sqlalchemy import text

from apps.reconciliation.store import CHEQUE, RECEIPT, rows_of

PREFIX = "Cheque returned"
RETURN_DEBIT = re.compile(r"\b(?:CHQ|CHEQUE|CLG|INST(?:RUMENT)?)\b.*\b(?:RET|RTN|RETD|RETURN(?:ED)?|BOUNCE[D]?|DISHONOU?R(?:ED)?|REJECT(?:ED)?)\b"
                          r"|\b(?:RET|RTN|RETURN(?:ED)?|BOUNCE[D]?|DISHONOU?R(?:ED)?)\b.*\b(?:CHQ|CHEQUE|CLG)\b|\b(?:I/?W|O/?W)\s*(?:RET|RTN)\b", re.I)
# Bank charges for a return are not the money going back.
CHARGES = re.compile(r"\bCHG|CHARGE|\bFEE\b|\bGST\b", re.I)


def numbers_in(value: str) -> set[str]:
    """Cheque numbers and references printed in a text, without leading zeros."""
    return {n.lstrip("0") for n in re.findall(r"(?<!\d)\d{6,}(?!\d)", value or "") if n.lstrip("0")}


def apply_returns(db) -> dict:
    """Returns {"excluded": [...], "check": [...]} for the return debits held in the statement lines."""
    out = {"excluded": [], "check": []}
    debits = [d for d in rows_of(db, """SELECT bank, "lineDate" AS d, particulars, utr, withdrawal AS amount
            FROM recon.statement_line WHERE direction='DR' AND withdrawal > 0 ORDER BY "lineDate" """)
              if RETURN_DEBIT.search(d["particulars"] or "") and not CHARGES.search(d["particulars"] or "")]
    used: set = set()
    for d in debits:
        credits = rows_of(db, f"""SELECT r.id, r.particulars, r.utr, r."bankRef" AS ref, r."receiptDate" AS d, r.excluded, r.overridden,
                r."excludeReason" AS reason, r."customerName" AS customer,
                (SELECT string_agg(q."chequeNo", ' ') FROM {CHEQUE} q WHERE q."receiptId"=r.id) AS cheques
            FROM {RECEIPT} r WHERE r.bank=:bank AND r.amount=:amt AND r."receiptDate" BETWEEN :lo AND :hi""",
                          {"bank": d["bank"], "amt": d["amount"], "lo": d["d"] - timedelta(days=15), "hi": d["d"]})
        wanted = numbers_in(f'{d["utr"] or ""} | {d["particulars"]}')
        hits = [r for r in credits if r["id"] not in used
                and wanted & numbers_in(f'{r["utr"] or ""} | {r["particulars"]} | {r["ref"] or ""} | {r["cheques"] or ""}')]
        line = {"bank": d["bank"], "date": d["d"].isoformat(), "amount": float(d["amount"]), "particulars": d["particulars"]}
        if len(hits) == 1:
            hit = hits[0]
            used.add(hit["id"])
            if hit["overridden"] or (hit["excluded"] and not str(hit["reason"] or "").startswith("Internal transfer")):
                continue                        # already dealt with, or a person decided to keep it
            db.execute(text(f'UPDATE {RECEIPT} SET excluded=true, "excludeReason"=:why WHERE id=:id'),
                       {"why": f'{PREFIX} on {d["d"]:%d-%m-%Y} (debit in the statement)', "id": hit["id"]})
            out["excluded"].append({**line, "customer": hit["customer"] or "Unmapped"})
        elif any(not r["excluded"] for r in credits):
            out["check"].append(line)
    return out
