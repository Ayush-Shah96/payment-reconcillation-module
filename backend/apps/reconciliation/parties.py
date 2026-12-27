"""Who sent a bank credit, when it is not an ordinary customer name.

Three kinds of credit are not sales collections: money moved from the company's own account, loan draw-downs, and money
the promoters put in. They are marked excluded with a reason (never deleted; "Include" brings one back). Finance programme
credits ARE collections, but carry a programme code in place of the customer's name.

The lists live in recon.setting (key "parties") so the business can change them without a code change.
"""
from __future__ import annotations

import difflib
import json
import re
from functools import lru_cache

from sqlalchemy import text

from apps.reconciliation.store import ALLOCATION, RECEIPT, one_of, rows_of

KEY = "parties"
DEFAULTS = {
    "ownNames": ["CHEMNINE LLP"],
    "promoters": ["Shaurya", "Aashil", "Apurva"],
    # code: words printed in the narration. assign=True maps the credit to the customer; False only suggests the name.
    "programmes": [
        {"code": "11505200", "customer": "KANSAI NEROLAC PAINTS LIMITED", "assign": True},
        {"code": "11505122", "customer": "KANSAI NEROLAC PAINTS LIMITED", "assign": True},
        {"code": "JPMORGAN CHASE", "customer": "GRASIM INDUSTRIES LTD.", "assign": True},
        {"code": "VALS IND CORP", "customer": "VALSPAR (I) COATINGS CORPN.P.L", "assign": True},
        {"code": "HSBC GTRF", "customer": "BALAJI FORMALIN PRIVATE LIMITED", "assign": True},
        {"code": "0958BDO", "customer": "INDIA GLYCOLS LIMITED", "assign": True},
        {"code": "DEUTSCHE BANK", "customer": "HENKEL ADHESIVES TECHNOLOGIES INDIA P.L.", "assign": True},
    ],
}

LOAN = re.compile(r"DRAW\s*DOWN|DEMNDLOAN|\bLOAN\s*DISB|DISBURSEMENT\s+CRED", re.I)
# A transfer of ours that the other bank sent back is money returning, not a customer paying.
RETURNED = re.compile(r"\b(?:NEFT|RTGS|IMPS)[\s/:-]*(?:RETURN(?:ED)?|RTN|REVERSAL|REV)\b|^(?:RETURN|REVERSAL|REV)[\s/:-]+(?:OF\s+)?(?:NEFT|RTGS|IMPS)\b", re.I)
RETURNED_REASON = "Returned / reversed transfer - not a customer payment"
OWN_PREFIX = "Internal transfer - sent from our own account"
LOAN_REASON = "Loan disbursement - not a customer payment"
PROMOTER_PREFIX = "Promoter investment"

_LEGAL = {"LLP", "PVT", "PRIVATE", "LTD", "LIMITED"}


@lru_cache(maxsize=32)
def _own_pattern(names: tuple[str, ...]) -> re.Pattern:
    """Matches our own names however a bank prints them: spaces added or dropped, the last letter or suffix cut off."""
    options = []
    for name in names:
        letters = "".join(w for w in re.findall(r"[A-Z0-9]+", name.upper()) if w not in _LEGAL)
        if len(letters) >= 5:
            options.append(r"\s?".join(letters[:-1]) + r"(?:\s?" + letters[-1] + ")?")
    if not options:
        return re.compile(r"(?!)")
    return re.compile("(?:" + "|".join(options) + r")(?:\s*(?:LIMITED|PRIVATE|LTD|PVT|LL?P?)\b)?")
# Words banks print around a name; none of them identifies a sender.
_BANK_WORDS = {"RTGS", "NEFT", "IMPS", "CMS", "IFT", "IFTCHEM", "FCM", "COMCHEM", "URGENT", "FUNDS", "TRANSFER", "FROM",
               "SELF", "SWEEP", "BANK", "TRF", "TFR", "ACH", "INB", "NET", "PAYMENT", "API", "BKM", "OTHER", "YESCHEM",
               "HSBC", "ICIC", "ICICI", "KKBK", "YESB", "RATN", "HDFC", "SBIN", "UTIB", "CITI", "CHAS", "COLABA"}


def clean_parties(value) -> dict:
    value = value if isinstance(value, dict) else {}

    def words(key):
        items = value.get(key)
        if not isinstance(items, list):
            return list(DEFAULTS[key])
        return [" ".join(str(x).split())[:100] for x in items if str(x).strip()][:50]

    programmes = value.get("programmes")
    if not isinstance(programmes, list):
        programmes = DEFAULTS["programmes"]
    programmes = [{"code": str(p.get("code")).strip()[:60], "customer": str(p.get("customer")).strip()[:200], "assign": bool(p.get("assign"))}
                  for p in programmes if isinstance(p, dict) and str(p.get("code") or "").strip() and str(p.get("customer") or "").strip()]
    return {"ownNames": words("ownNames"), "promoters": words("promoters"), "programmes": programmes}


def load_parties(db) -> dict:
    row = one_of(db, "SELECT value FROM recon.setting WHERE key=:k", {"k": KEY})
    try:
        value = json.loads(row["value"]) if row else None
    except (ValueError, TypeError):
        value = None
    return clean_parties(value)


def save_parties(db, value) -> dict:
    cleaned = clean_parties(value)
    db.execute(text('''INSERT INTO recon.setting (key,value,"updatedAt") VALUES (:k,:v,now())
            ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, "updatedAt"=now()'''), {"k": KEY, "v": json.dumps(cleaned)})
    return cleaned


def sent_by_us(particulars: str, own_names=None) -> bool:
    """True only when the narration names our own company and nobody else. A customer's credit also names us (as the
    receiver), so naming us is not enough: no other name may be left once ours, references and bank words are removed."""
    upper = str(particulars or "").upper()
    if upper.startswith("CMS/"):        # a cash-management collection into our account names only us; the payer is someone else
        return False
    own = _own_pattern(tuple(sorted({str(n) for n in (own_names or DEFAULTS["ownNames"])})))
    if not own.search(upper):
        return False
    rest = own.sub(" ", upper)
    for token in re.findall(r"[A-Z0-9]+", rest):
        if len(token) >= 4 and token.isalpha() and token not in _BANK_WORDS:
            return False
    return True


def promoter_in(particulars: str, promoters: list[str], own_names=None) -> str | None:
    """The promoter who sent this credit: a part of the narration that is a person's name containing a promoter's name."""
    wanted = [set(re.findall(r"[A-Z]+", p.upper())) for p in promoters if p.strip()]
    filler = {"SHAH", "MR", "MRS", "MS", "SHRI", "HUF", "KUMAR", "BHAI"} | {w for s in wanted for w in s}
    upper = str(particulars or "").upper()
    for part in re.split(r"[-/|]+", upper):
        words = re.findall(r"[A-Z]+", part)
        long_words = {w for w in words if len(w) > 1}
        if long_words and long_words <= filler and any(s <= long_words for s in wanted):
            return " ".join(words)
    # Narrations whose parts are not separated by dashes ("RTGS Cr KKBK0000958 AASHIL SHAH CHEMNINE LLP KKBKR2202..."): once our
    # own name, references and bank words are taken out, nothing but a promoter's name may be left.
    own = _own_pattern(tuple(sorted({str(n) for n in (own_names or DEFAULTS["ownNames"])})))
    if own.search(upper):
        left = [t for t in re.findall(r"[A-Z0-9]+", own.sub(" ", upper)) if len(t) >= 4 and t.isalpha() and t not in _BANK_WORDS]
        if left and set(left) <= filler:
            for s in wanted:
                if s <= set(left):
                    return " ".join(left)
    return None


def not_a_collection(particulars: str, parties: dict) -> str | None:
    """The reason a credit is not a sales collection, or None."""
    if LOAN.search(str(particulars or "")):
        return LOAN_REASON
    if RETURNED.search(str(particulars or "")):
        return RETURNED_REASON
    who = promoter_in(particulars, parties["promoters"], parties["ownNames"])
    if who:
        return f"{PROMOTER_PREFIX} - {who}"
    if sent_by_us(particulars, parties["ownNames"]):
        return OWN_PREFIX
    return None


def programme_of(particulars: str, parties: dict) -> dict | None:
    upper = " ".join(str(particulars or "").upper().split())
    return next((p for p in parties["programmes"] if p["code"].upper() in upper), None)


# ---------------------------------------------------------------------------------------------
# A second pass over the customer list, for names the bank squashed together, cut short or printed after a branch name
# ---------------------------------------------------------------------------------------------
_NOISE = {"PVT", "PRIVATE", "LTD", "LIMITED", "LIMITE", "LIMIT", "LIMI", "LIM", "LI", "LLP", "THE", "CO", "COMPANY", "AND", "INDIA",
          "I", "P", "PRIVA", "PRIV", "URGENT"}


def _words(name: str) -> list[str]:
    return re.findall(r"[A-Z0-9]+", str(name or "").upper().replace("&", " AND "))


def _key(words: list[str]) -> str:
    return "".join(w for w in words if w not in _NOISE)


_BRANCH = re.compile(r"^\s*CHQ DEP \S+ \d\d-[A-Z]{3}-\d\d (?:NARIMAN POINT|BHOSARI|PIMPRI CHINCHWAD|FORT) ")


def _candidates_in(particulars: str, company: str | None) -> list[tuple[str, bool]]:
    """Pieces of the narration that could be the sender's name, as ``(piece, whole)``. ``whole`` is False for a piece made
    by dropping leading words, which is only trusted when it matches a customer's full name."""
    pieces = [(company, True)] if company else []
    upper = str(particulars or "").upper()
    cheque = _BRANCH.match(upper)
    if cheque:
        pieces.append((upper[cheque.end():], True))
    for part in re.split(r"[-/|]+", upper):
        part = _own_pattern(tuple(DEFAULTS["ownNames"])).sub(" ", part)
        words = [w for w in _words(part) if not any(ch.isdigit() for ch in w) and w not in _BANK_WORDS and w not in {"CHQ", "DEP", "CR", "DEPOSIT"}]
        pieces += [(" ".join(words[i:]), i == 0) for i in range(min(len(words), 6))]
    seen: dict[str, bool] = {}
    for piece, whole in pieces:
        if piece and len(_key(_words(piece))) >= 6:
            seen[piece] = seen.get(piece, False) or whole
    return list(seen.items())


def _one_account(owners: list[dict]) -> dict | None:
    """Of several customer accounts with one name, the one holding nearly all open invoices; else None (a person decides)."""
    if len(owners) == 1:
        return owners[0]
    total = sum(c.get("_count", 0) for c in owners)
    top = max(owners, key=lambda c: c.get("_count", 0))
    if total and top.get("_count", 0) >= 0.9 * total:
        return top
    keys = sorted((_key(_words(c["name"])), c["id"]) for c in owners)
    base = keys[0][0]
    if len(base) >= 12 and all(k.startswith(base) for k, _i in keys):          # "X LTD" and "X LTD (UNIT 2)": the plain one
        plain = [c for c in owners if _key(_words(c["name"])) == base]
        return plain[0] if len(plain) == 1 else None
    return None


def initials(name: str) -> str:
    """The leading single letters of a name: "B S INNOVATIVE" -> "BS"."""
    letters = []
    for word in _words(name):
        if len(word) != 1:
            break
        letters.append(word)
    return "".join(letters)


def match_by_list(particulars: str, company: str | None, customers: list[dict]) -> tuple[dict | None, list[str]]:
    """(customer, []) when exactly one customer fits; otherwise (None, names worth showing to the person)."""
    table = [(c, _words(c["name"]), _key(_words(c["name"]))) for c in customers]
    table = [t for t in table if len(t[2]) >= 4]
    possible: list[str] = []
    for piece, whole in _candidates_in(particulars, company):
        words = _words(piece)
        key = _key(words)
        squashed = "".join(words)
        hits = [c for c, _w, k in table if k == key]
        if not hits and whole and len(key) >= 8 and (len(words) >= 2 or len(squashed) >= 10):
            hits = [c for c, w, k in table if (
                (len(k) >= 10 and squashed.startswith(k) and (len(k) >= 14 or re.fullmatch(r"(INDIA)?(PRIVATE|PVT)?(L[A-Z]{0,6})?.{0,3}", squashed[len(k):])))
                or (len(squashed) >= 8 and "".join(w).startswith(squashed))
                or (len(k) >= 8 and sum(1 for x in w if x not in _NOISE) >= 2 and words[:len([x for x in w if x not in _NOISE])] == [x for x in w if x not in _NOISE])
                or (len(k) >= 8 and words[:2] == w[:2] and len(w) >= 2 and w[1] in ("LIMITED", "LTD") and w[0] == words[0]))]
        if not hits and len(key) >= 12:
            near = difflib.get_close_matches(key, list({k for _c, _w, k in table}), n=2, cutoff=0.92)
            if len(near) == 1 and near[0][:5] == key[:5]:
                hits = [c for c, _w, k in table if k == near[0]]
        if hits:
            owner = _one_account(hits)
            if owner:
                return owner, []
            possible += [c["name"] for c in hits]
        elif len(key) >= 6:
            possible += [c["name"] for c, w, k in table if k.startswith(key) or (w and w[0] == key)][:6]
    return None, list(dict.fromkeys(possible))[:6]


def sweep(db) -> dict:
    """Apply the rules above to credits already imported. Only untouched ones: pending, unmapped, never decided by hand.
    Also brings back credits the old same-amount check excluded although somebody else sent them."""
    parties = load_parties(db)
    done = {"excluded": 0, "restored": 0}
    rows = rows_of(db, f'''SELECT r.id, r.particulars FROM {RECEIPT} r WHERE r.excluded=false AND r.overridden=false AND r.status='PENDING'
            AND r."allocatedInvoiceId" IS NULL AND COALESCE(r."salespersonStatus",'PENDING') <> 'ACCEPTED'
            AND NOT EXISTS (SELECT 1 FROM {ALLOCATION} a WHERE a."receiptId"=r.id)''')
    updates = [{"id": r["id"], "reason": reason} for r in rows if (reason := not_a_collection(r["particulars"], parties))]
    if updates:
        db.execute(text(f'UPDATE {RECEIPT} SET excluded=true, "excludeReason"=:reason WHERE id=:id'), updates)
        done["excluded"] = len(updates)
    back = [{"id": r["id"]} for r in rows_of(db, f'''SELECT id, particulars FROM {RECEIPT} WHERE excluded=true AND overridden=false
            AND status='PENDING' AND ("excludeReason" LIKE 'Internal transfer - same amount%' OR "excludeReason" = :own)''', {"own": OWN_PREFIX})
            if not sent_by_us(r["particulars"], parties["ownNames"])]
    # A shared reference alone is not a transfer: the money that left the other account must be the same amount.
    back += [{"id": r["id"]} for r in rows_of(db, f'''SELECT r.id FROM {RECEIPT} r WHERE r.excluded=true AND r.overridden=false AND r.status='PENDING'
            AND r."excludeReason" LIKE 'Internal transfer - UTR %also debited%'
            AND EXISTS (SELECT 1 FROM recon.statement_line d WHERE d.direction='DR' AND upper(d.utr)=upper(r.utr))
            AND NOT EXISTS (SELECT 1 FROM recon.statement_line d WHERE d.direction='DR' AND upper(d.utr)=upper(r.utr) AND d.withdrawal=r.amount)''')]
    if back:
        db.execute(text(f'UPDATE {RECEIPT} SET excluded=false, "excludeReason"=NULL WHERE id=:id'), back)
        done["restored"] = len(back)
    return done
