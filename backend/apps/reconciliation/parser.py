"""Bank account statement parsing for the Reconcillation tab.

The statement has one row per bank credit. Only the Particulars text carries the
remitter's name, and each bank writes it differently. The rules below are tried in
order; the first that matches gives the company name. Rows that match no rule keep
the full narration so the user can still see and act on them.
"""
from __future__ import annotations

import difflib
import hashlib
import json
import re
from functools import lru_cache
from pathlib import Path
from datetime import date, datetime
from decimal import Decimal

from apps.reconciliation.namematch import loose_key, name_segments, narration_match, pick_one, strip_leading_code, structural_match, clean_sender

CORPORATE_WORDS = {"PRIVATE", "PVT", "LIMITED", "LTD", "LLP", "CO", "COMPANY", "THE"}
# The invoice register contains several real prefixes (e.g. H03380, GB0024,
# GBA020), not only the historical one-letter + five-digit format. Keep the
# token boundary strict while accepting the 1–3 letter / 3–8 digit schemes.
INVOICE_REF = re.compile(r"\b[A-Z]{1,3}\d{3,8}\b", re.I)

# (rule name, compiled pattern, group index). Patterns are matched against the cleaned narration.
NAME_RULES = [
    ("neft_rtgs_cr", re.compile(r"^(?:RTGS|NEFT|IMPS)\s*Cr-[A-Z0-9]+-(.+?)-\s*CHEM\s*NINE?", re.I), 1),
    ("bank_from", re.compile(r"^(?:NEFT|RTGS)\s+FROM\s+(.+?)(?:\s+[A-Z]{4}[A-Z0-9]{6,}|\s+\d{4}/|\s*$)"), 1),
    ("imps_from", re.compile(r"^IMPS\s+\d+\s+FROM\s+(.+?)\s*$"), 1),
    ("imps_slash", re.compile(r"^IMPS/([^/]+)/"), 1),
    ("slash_or_dash_utr", re.compile(r"^(?:RTGS|NEFT|IMPS)[/-][A-Z0-9]+[/-]\s*([^/\-]+?(?:[- ][^/\-]+?)*?)\s*(?:/|-|$)"), 1),
    ("cms", re.compile(r"^CMS/\s*([^/]+?)\s*/"), 1),
    ("cheque", re.compile(r"^(.+?)\s*-\s*CHEQUE$"), 1),
    ("tfr_plus", re.compile(r"^(.+?)\s+TFR\+"), 1),
    ("tr_from", re.compile(r"^TR FROM (.+)$"), 1),
    ("funds_transfer", re.compile(r"^FUNDS TRANSFER FROM (.+)$"), 1),
    ("ift", re.compile(r"^IFT-(.+?)-FCM-"), 1),
    ("ib_tpf", re.compile(r"^IB:TPF\S+\s+\S+/CHEMNIN/(.+)$"), 1),
    ("code_name_chemn", re.compile(r"^[A-Z]+\d{6,}\s+(.+?)\s+CHEMN"), 1),
    ("code_name_end", re.compile(r"^[A-Z]+\d{6,}\s+(.+?)\s+CHE$"), 1),
    ("slash_code_dash", re.compile(r"^/\d+\s+.*?-[A-Z0-9]+\s+(.+?)\s+\d{4}/\d{2}/\d{2}"), 1),
    ("slash_code_name", re.compile(r"^/\d+\s+(.+?)\s+\d{4}/\d{2}/\d{2}"), 1),
    ("trailing_ref", re.compile(r"^(.+?)\s+\d{6,}$"), 1),
    ("plain_name", re.compile(r"^([A-Z][A-Z .&]+[A-Z.])$"), 1),
]


def clean_name(value: str | None) -> str | None:
    if not value:
        return None
    text = re.sub(r"\s+", " ", value).strip(" -/")
    text = re.sub(r"^(?:URGENT|PAYMENT)\b[\s/:-]+", "", text, flags=re.I)     # HSBC: "URGENT/ SANJAY CHEMICALS"
    text = re.sub(r"\s+CHEMNINE(?:\s+LLP)?$", "", text).strip()
    return text or None


def extract_company(particulars: str) -> tuple[str | None, str | None]:
    """Return (company name, rule name). Both None when no rule applies."""
    narration = re.sub(r"\s+", " ", str(particulars or "")).strip()
    for rule, pattern, group in NAME_RULES:
        match = pattern.search(narration)
        if match:
            name = clean_name(match.group(group))
            name = clean_name(clean_sender(name)) if name else name
            if name:
                name = strip_leading_code(name) or name
            if name and re.match(r"(?:CHQ|CHEQUE|CLG|CLEARING|DEP)\b", name, re.I):
                continue                    # "CHQ DEP CLG 008539" is a cheque deposit, not a company name
            if name and re.match(r"(?:GBO\b|FT\s+FROM)", name, re.I):
                continue                    # "GBO FT FROM 8153082508": a transfer code and an account number, not a name
            if name and (re.match(r"CHEM\s?NINE?\b", name, re.I) or re.fullmatch(r"[\d\s./-]+", name)):
                continue                    # our own name, or a bare reference number: not the payer
            if name and len(name) >= 3:
                return name, rule
    return None, None


def name_key(value: str | None) -> str:
    """Compact comparison key: upper case, no spaces or punctuation, corporate suffixes removed."""
    compact = re.sub(r"[^A-Z0-9]+", "", str(value or "").upper())
    changed = True
    while changed and compact:
        changed = False
        for word in ("PRIVATE", "PRIVAT", "PVT", "LIMITED", "LTD", "LLP", "COMPANY", "CO"):
            if compact.endswith(word) and len(compact) > len(word) + 2:
                compact = compact[: -len(word)]
                changed = True
    return compact


def full_name_key(value: str | None) -> str:
    """The whole name, suffix included, so that "SRF LIMITED" can be told apart from a stray "SRF"."""
    compact = re.sub(r"[^A-Z0-9]+", "", str(value or "").upper().replace("&", " AND "))
    return compact.replace("PRIVATE", "PVT").replace("LIMITED", "LTD")


def _short_name_match(name: str | None, customers: list[dict]) -> dict | None:
    """Names whose distinctive part is under 4 characters are too short for the looser rules: the whole name must agree."""
    key = full_name_key(name)
    if len(key) < 5 or len(name_key(name)) >= 4:
        return None
    return pick_one([c for c in customers if full_name_key(c["name"]) == key])


def invoice_refs(particulars: str) -> list[str]:
    return sorted(set(INVOICE_REF.findall(str(particulars or ""))))


def dedupe_key(receipt_date: date, bank: str, particulars: str, amount: Decimal) -> str:
    raw = f"{receipt_date.isoformat()}|{bank}|{particulars}|{amount:.2f}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


def parse_date(value) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        from apps.reconciliation.banks import to_date
        return to_date(value)
    return None


def _unwrap(value) -> str:
    from apps.reconciliation.banks import _clean
    return _clean(value)


def parse_statement_rows(rows: list[list]) -> tuple[list[dict], dict]:
    """Turn statement rows (header first) into receipts. Returns (receipts, report).

    Columns: BANK, Date, Particulars, UTR, AMT (rupees), IN CR, Month, Weekly, TYPE.
    The AMT column is rupees; IN CR is the same amount in crores and is not used.
    """
    header = [str(h or "").strip().upper() for h in (rows[0] if rows else [])]

    def col(name, fallback):
        return header.index(name) if name in header else fallback

    c_bank, c_date, c_part = col("BANK", 0), col("DATE", 1), col("PARTICULARS", 2)
    c_amt, c_type = col("AMT", 4), col("TYPE", 8)
    receipts, report = [], {"totalRows": 0, "parsed": 0, "skippedNoDate": 0, "skippedNoAmount": 0,
                            "namesFound": 0, "namesMissing": 0, "sourceTotal": 0.0}
    seen = set()
    for row in rows[1:]:
        if not row or all(v in (None, "") for v in row):
            continue
        report["totalRows"] += 1
        receipt_date = parse_date(row[c_date] if c_date < len(row) else None)
        if receipt_date is None:
            report["skippedNoDate"] += 1
            continue
        try:
            amount = Decimal(str(row[c_amt])).quantize(Decimal("0.01"))
        except Exception:
            amount = None
        if amount is None or amount <= 0:
            report["skippedNoAmount"] += 1
            continue
        bank = str(row[c_bank] or "").strip().upper()
        particulars = _unwrap(row[c_part])
        company, rule = extract_company(particulars)
        report["sourceTotal"] += float(amount)
        if company:
            report["namesFound"] += 1
        else:
            report["namesMissing"] += 1
        key = dedupe_key(receipt_date, bank, particulars, amount)
        receipts.append({
            "dedupeKey": key,
            "receiptDate": receipt_date,
            "bank": bank,
            "particulars": particulars,
            "amount": amount,
            "companyName": company,
            "nameRule": rule,
            "statementType": str(row[c_type] or "").strip().upper() if c_type < len(row) else None,
            "invoiceRefs": invoice_refs(particulars),
            "duplicateInFile": key in seen,
        })
        seen.add(key)
        report["parsed"] += 1
    report["sourceTotal"] = round(report["sourceTotal"], 2)
    return receipts, report


@lru_cache(maxsize=1)
def company_reference_names() -> tuple[str, ...]:
    """Load the complete company-name reference supplied with Customer Avg Payment Days.

    The workbook has more company spellings than are currently active in the
    Customer table. It is used as an alias/reference list only; a receipt is
    posted only after the result is resolved to one actual Customer.id.
    """
    path = Path(__file__).with_name("company_master_reference.json")
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        names = payload.get("companies", []) if isinstance(payload, dict) else []
        return tuple(dict.fromkeys(
            str(row.get("name", "")).strip()
            for row in names
            if isinstance(row, dict) and str(row.get("name", "")).strip()
        ))
    except (OSError, ValueError, TypeError):
        return ()


@lru_cache(maxsize=20000)
def _match_variants(value: str | None) -> frozenset[str]:
    """Compact variants that account for bank narration abbreviations.

    Bank statements often remove spaces, truncate tokens, and abbreviate
    FERTILIZERS/CHEMICALS to FERT/CHEM. The variants below are comparison-only;
    they never alter the stored/displayed company name.
    """
    raw = str(value or "").upper()
    tokens = re.findall(r"[A-Z0-9]+", raw)
    suffixes = {"PRIVATE", "PVT", "LIMITED", "LTD", "LLP", "COMPANY", "CO"}
    tokens = [t for t in tokens if t not in suffixes and t not in {"AND", "THE"}]
    base = "".join(tokens)
    compact = name_key(value)
    variants = {compact, compact.replace("AND", ""), base}
    aliases = {
        "GUJARAT": "GUJ", "FERTILIZERS": "FERT", "FERTILIZER": "FERT",
        "FERTI": "FERT", "CHEMICALS": "CHEM", "CHEMICAL": "CHEM",
        "INDUSTRIES": "IND", "INDUSTRY": "IND", "INTERNATIONAL": "INTL",
        "PRIVATE": "PVT", "LIMITED": "LTD", "CORPORATION": "CORP",
    }
    short = "".join(aliases.get(token, token) for token in tokens)
    variants.add(short)
    # Also compare only the informative token sequence when a statement inserts
    # a connector like AND in the middle of a collapsed narration.
    return frozenset(v for v in variants if len(v) >= 4)


def _similarity(left: str, right: str, floor: float = 0.0) -> float:
    """Best score over the spelling variants. Scores that cannot reach ``floor`` are not worked out (much faster)."""
    best = 0.0
    for a in _match_variants(left):
        for b in _match_variants(right):
            if a == b:
                return 1.0
            shorter, longer = (a, b) if len(a) <= len(b) else (b, a)
            if len(shorter) >= 10 and shorter in longer:
                score = min(0.99, len(shorter) / len(longer) + 0.12)
            else:
                matcher = difflib.SequenceMatcher(None, a, b)
                if floor and (matcher.real_quick_ratio() < floor or matcher.quick_ratio() < floor):
                    continue
                score = matcher.ratio()
            best = max(best, score)
    return best


def _best_name_match(value: str, candidates: list[str], threshold: float = 0.82) -> tuple[str | None, float]:
    scored = []
    for candidate in candidates:
        score = _similarity(value, candidate, threshold)
        if score >= threshold:
            scored.append((score, candidate))
    if not scored:
        return None, 0.0
    scored.sort(key=lambda item: (-item[0], item[1].casefold()))
    # Collapse alternate workbook spellings that normalize to the same company.
    best_by_key: dict[str, tuple[float, str]] = {}
    for score, candidate in scored:
        key = name_key(candidate)
        if key not in best_by_key or score > best_by_key[key][0]:
            best_by_key[key] = (score, candidate)
    ranked = sorted(best_by_key.values(), key=lambda item: (-item[0], item[1].casefold()))
    best_score, best_name = ranked[0]
    second_score = ranked[1][0] if len(ranked) > 1 else 0.0
    # Do not silently choose between similarly named companies.
    if best_score < 0.92 and best_score - second_score < 0.045:
        return None, best_score
    return best_name, best_score


def match_customer(
    company: str | None,
    customers: list[dict],
    index: dict,
    master_names: tuple[str, ...] | list[str] | None = None,
    aliases: dict | None = None,
    narration: str | None = None,
) -> dict | None:
    """Resolve a bank credit to one actual Customer record.

    Resolution order:
      1. A name an administrator already assigned to a customer (``aliases``: name key -> customer id).
      2. Exact normalized match to the application Customer table.
      3. Same name apart from suffixes / (India) / brackets, a cut-off or an abbreviated name (namematch.py).
      4. For long names, the company master list and a conservative fuzzy match.
      5. A name printed elsewhere in the narration (between the references), when every such hit is the same customer.
      6. For narrations no rule can read, a customer's full name found anywhere in them.

    Ties are left unmatched rather than risking putting money against the wrong
    customer. Returned metadata explains how the name was matched.
    """
    def found(customer, method, score):
        return {**customer, "_matchMethod": method, "_matchScore": score}

    company = clean_sender(company) if company else company
    company = (strip_leading_code(company) or company) if company else company
    key = name_key(company) if company else ""
    sender = loose_key(company) if company else ""
    if aliases and sender in aliases:
        owner = next((c for c in customers if str(c["id"]) == str(aliases[sender])), None)
        if owner:
            return found(owner, "assigned_before", 1.0)
    short = _short_name_match(company, customers)
    if short:
        return found(short, "exact_short_name", 1.0)
    if len(key) >= 4:
        exact = index.get(key)
        if exact:
            hit = pick_one(exact if isinstance(exact, list) else [exact])
            if hit:
                return found(hit, "exact", 1.0)
        else:
            near = structural_match(company, customers)
            if near:
                return found(*near)
            if len(key) >= 10:
                hit = _reference_match(company, customers, index, master_names)
                if hit:
                    return hit
    if narration:
        hit = _segment_match(narration, customers, index, aliases or {})
        if hit:
            return found(hit, "name_in_narration", 0.9)
        # A weak extracted company token (for example only "CHEMICALS") must not
        # prevent checking the full narration for a unique, complete customer name.
        hit = narration_match(narration, customers)
        if hit:
            return found(hit, "full_name_in_narration", 0.88)
    return None


def _segment_match(narration, customers, index, aliases) -> dict | None:
    """Try each name-like stretch of the narration. All stretches that name anyone must name the same customer."""
    hits: dict = {}
    for segment in name_segments(narration):
        owner = aliases.get(loose_key(segment))
        hit = next((c for c in customers if str(c["id"]) == str(owner)), None) if owner else None
        hit = hit or _short_name_match(segment, customers)
        if not hit and len(name_key(segment)) >= 4:
            exact = index.get(name_key(segment))
            hit = pick_one(exact if isinstance(exact, list) else [exact]) if exact else None
            if not hit and not exact:
                near = structural_match(segment, customers)
                hit = near[0] if near else None
        if hit:
            hits[hit["id"]] = hit
    return next(iter(hits.values())) if len(hits) == 1 else None


def _reference_match(company, customers, index, master_names) -> dict | None:
    refs = list(master_names if master_names is not None else company_reference_names())
    matched_reference, reference_score = _best_name_match(company, refs)
    if matched_reference:
        ref_key = name_key(matched_reference)
        by_ref = index.get(ref_key)
        if isinstance(by_ref, list):
            if len(by_ref) == 1:
                return {**by_ref[0], "_matchMethod": "company_master", "_matchScore": reference_score}
        elif by_ref:
            return {**by_ref, "_matchMethod": "company_master", "_matchScore": reference_score}
        customer_name, customer_score = _best_name_match(matched_reference, [c.get("name", "") for c in customers])
        if customer_name:
            customer_matches = [c for c in customers if str(c.get("name", "")) == customer_name]
            if len(customer_matches) == 1:
                return {**customer_matches[0], "_matchMethod": "company_master_alias", "_matchScore": min(reference_score, customer_score)}

    customer_name, score = _best_name_match(company, [c.get("name", "") for c in customers])
    if customer_name:
        customer_matches = [c for c in customers if str(c.get("name", "")) == customer_name]
        if len(customer_matches) == 1:
            return {**customer_matches[0], "_matchMethod": "fuzzy_customer", "_matchScore": score}
    return None
