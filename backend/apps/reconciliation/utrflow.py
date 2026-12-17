"""UTR -> customer -> invoice, the database side: everything that feeds utrmap (pure rules) and learns from what people confirm.

* ``customer_profile``  a customer's habits (TDS, flat or yearly discount) learned from invoices accounts already collected,
                        refreshed at most once a day and kept in recon.utr_profile.
* ``auto_choice``       the invoices one credit most likely pays: utrmap first (HIGH / MEDIUM are pre-filled, LOW is not), the older
                        Best Case / FIFO choice when the engine is not sure. Nothing is written.
* ``learn_from_save``   what a saved mapping teaches: the sender -> customer link, and whether the suggestion was accepted.
* ``learn_all``         one pass over everything already confirmed (run once after the upgrade, safe to run again).
* ``accuracy``          how often the engine's suggestion was saved as it was, per confidence.
"""
from __future__ import annotations

import datetime as dt
import logging

from apps.reconciliation import matching, utrmap
from apps.reconciliation.store import (load_profile, save_profile, save_sender_memory, log_suggestion, rows_of, num)

_log = logging.getLogger(__name__)
PROFILE_MAX_AGE = dt.timedelta(hours=24)
CONFIDENCE_ORDER = ("HIGH", "MEDIUM", "LOW", "NONE")


def _history(db, customer_id) -> list[dict]:
    """One row per invoice accounts collected from this customer: what was due, what came in, the bill, the due date and the day."""
    return [{"pending": num(r["pending"]), "paid": num(r["paid"]), "bill": num(r["bill"]) or None, "due": r["due"], "date": r["day"]}
            for r in rows_of(db, '''SELECT c."dueAmount" AS pending, c."collectedAmount" AS paid, i."invoiceAmount" AS bill, c."dueDate" AS due, c."collectedOn" AS day
                    FROM recon.collected c LEFT JOIN public."Invoice" i ON i.id = c."invoiceId"
                    WHERE c."customerId" = :c AND c."dueAmount" IS NOT NULL AND c."collectedAmount" IS NOT NULL''', {"c": str(customer_id)})]


def refresh_profile(db, customer_id) -> dict:
    history = _history(db, customer_id)
    profile = utrmap.learn_profile(history)
    save_profile(db, customer_id, profile, len(history))
    return profile


def customer_profile(db, customer_id, force: bool = False) -> dict:
    """The customer's learned habits; a missing or day-old profile is learned again. Any failure answers {} (rules without learning)."""
    try:
        row = load_profile(db, customer_id)
        fresh = row and row.get("learnedAt") and (dt.datetime.now() - row["learnedAt"]) < PROFILE_MAX_AGE
        if row and fresh and not force:
            return dict(row["profile"] or {})
        profile = refresh_profile(db, customer_id)
        db.commit()                        # only this upsert is pending; readers of the proposal must not roll it back
        return profile
    except Exception:
        _log.exception("Could not learn the profile of customer %s", customer_id)
        try:
            db.rollback()
        except Exception:
            pass
        return {}


def suggest(invoices, amount, refs=(), profile=None, pay_date=None, cheque=False) -> dict:
    """utrmap.suggest_allocation with the picks fitted to the money that actually came in (see utrmap.fit_to_amount)."""
    sug = utrmap.suggest_allocation(invoices, amount, refs=refs, profile=profile, pay_date=pay_date, cheque=cheque)
    if sug.get("picks"):
        sug = {**sug, "picks": utrmap.fit_to_amount(sug["picks"], amount)}
    return sug


def suggestion_summary(sug: dict) -> dict:
    return {"rule": sug.get("rule") or "", "confidence": sug.get("confidence") or "NONE", "scenario": sug.get("scenario"),
            "note": sug.get("note") or "", "alternatives": sug.get("alternatives") or []}


def auto_choice(invoices: list[dict], amount, refs=(), cheque: bool = False, profile: dict | None = None, pay_date=None) -> dict:
    """Same shape as matching.auto_choose, plus ``utr`` (rule, confidence, note, alternatives) and ``engine`` ('utr' or 'legacy').

    HIGH and MEDIUM suggestions are used as the pre-filled selection. A LOW or empty suggestion is never pre-filled by the engine; then
    the earlier Best Case / FIFO choice stands (and the screen still gets the engine's reason and the other ways the amount can be made)."""
    legacy = matching.auto_choose(invoices, amount, refs=refs, cheque=cheque)
    try:
        sug = suggest(invoices, amount, refs=refs, profile=profile, pay_date=pay_date, cheque=cheque)
    except Exception:
        _log.exception("UTR suggestion failed; the earlier choice is used")
        return {**legacy, "engine": "legacy", "utr": suggestion_summary({"confidence": "NONE"})}
    summary = suggestion_summary(sug)
    if sug["picks"] and sug["confidence"] in ("HIGH", "MEDIUM"):
        picks = {k: round(v, 2) for k, v in sug["picks"].items()}
        mark = "High" if sug["confidence"] == "HIGH" else "Medium: check it"
        basis = f"{sug['rule']} ({mark})" + (f". {sug['note']}" if sug.get("note") else "")
        return {"method": "BEST", "picks": picks, "basis": basis, "decided": True, "engine": "utr",
                "best": {"invoices": matching.settled_count(invoices, picks), "selected": len(picks)}, "fifo": legacy["fifo"], "utr": summary}
    out = {**legacy, "engine": "legacy", "utr": summary}
    if sug.get("rule") and out["basis"]:
        out["basis"] = f"{out['basis']} Engine: {sug['rule']} (Low)."
    return out


def sender_keys_of(row: dict) -> list[tuple[str, str]]:
    return utrmap.sender_keys(row.get("particulars"), row.get("company") or row.get("companyName"), row.get("bank"))


def learn_sender(db, user, row: dict, customer_id, replace_customer=None) -> int:
    """Remember the sender of this credit as belonging to this customer (a person confirmed it)."""
    keys = sender_keys_of(row)
    if not (keys and customer_id):
        return 0
    try:
        with db.begin_nested():                 # a failed memory write must not abort the caller's transaction
            return save_sender_memory(db, user, keys, customer_id, replace_customer)
    except Exception:
        _log.exception("Could not remember the sender")
        return 0


def learn_from_save(db, user, row: dict, invoices: list[dict], saved: list[dict], profile: dict | None, pay_date, cheque: bool) -> str | None:
    """A salesman saved invoices for a credit: confirm the sender -> customer link, and compare with what the engine suggested.

    Returns the outcome (ACCEPTED, CHANGED, CLEARED) or None when there was nothing to record. Never raises into the save."""
    try:
        if not saved:
            return None
        final = {a["invoiceNumber"]: round(float(a["amount"]), 2) for a in saved}
        learn_sender(db, user, row, row["ck"])
        refs = [x for x in (row.get("refs") or "").split(",") if x]
        sug = suggest(invoices, num(row["amount"]), refs=refs, profile=profile, pay_date=pay_date, cheque=cheque)
        same = {k.upper(): round(v, 2) for k, v in (sug["picks"] or {}).items()} == {k.upper(): v for k, v in final.items()}
        outcome = "ACCEPTED" if sug["picks"] and same else "CHANGED"
        with db.begin_nested():
            log_suggestion(db, row["id"], sug, final, outcome)
        return outcome
    except Exception:
        _log.exception("Could not record what a saved mapping teaches")
        return None


def learn_all(db, user) -> dict:
    """Backfill the memory from everything people already confirmed, and learn every customer's profile again.

    Confirmed = the receipt's invoices were saved by a salesman, accepted, or updated by accounts; or an administrator assigned the
    customer (the old name aliases). Customers named for a key twice (a shared account) are simply left undecided at use."""
    keys = 0
    receipts = rows_of(db, '''SELECT r.id, r.particulars, r."companyName" AS company, r.bank, r."customerKey" AS ck FROM recon.receipt r
            WHERE r."customerKey" IS NOT NULL AND r.excluded = false AND r."customerKey" <> ''
              AND (r.status = 'APPROVED' OR r."salespersonStatus" = 'ACCEPTED' OR EXISTS (SELECT 1 FROM recon.allocation a WHERE a."receiptId" = r.id))''')
    for r in receipts:
        keys += learn_sender(db, user, r, r["ck"])
    aliases = 0
    for a in rows_of(db, 'SELECT "nameKey" AS k, "customerKey" AS ck FROM recon.alias'):
        aliases += save_sender_memory(db, user, [("name", a["k"])], a["ck"])
    profiles = 0
    for c in rows_of(db, 'SELECT DISTINCT "customerId" AS c FROM recon.collected WHERE "customerId" IS NOT NULL'):
        if refresh_profile(db, c["c"]).get("tds") is not None:
            profiles += 1
    return {"receipts": len(receipts), "senderKeys": keys, "aliases": aliases, "profiles": profiles}


def accuracy(db) -> dict:
    """The engine's record: for each confidence, how many suggestions were saved exactly as suggested."""
    rows = rows_of(db, '''SELECT COALESCE(confidence, 'NONE') AS confidence, outcome, count(*) AS n FROM recon.suggestion_log GROUP BY 1, 2''')
    out = {c: {"accepted": 0, "changed": 0} for c in CONFIDENCE_ORDER}
    for r in rows:
        bucket = out.setdefault(r["confidence"], {"accepted": 0, "changed": 0})
        bucket["accepted" if r["outcome"] == "ACCEPTED" else "changed"] += int(r["n"])
    for v in out.values():
        total = v["accepted"] + v["changed"]
        v["total"], v["rate"] = total, round(100 * v["accepted"] / total, 1) if total else None
    return out
