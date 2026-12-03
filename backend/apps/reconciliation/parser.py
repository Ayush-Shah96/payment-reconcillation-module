"""Bank account statement parsing for the Reconcillation tab.

The statement has one row per bank credit. Only the Particulars text carries the
remitter's name, and each bank writes it differently. The rules below are tried in
order; the first that matches gives the company name. Rows that match no rule keep
the full narration so the user can still see and act on them.
"""
from __future__ import annotations

import difflib
import hashlib
import re
from datetime import date, datetime
from decimal import Decimal

CORPORATE_WORDS = {"PRIVATE", "PVT", "LIMITED", "LTD", "LLP", "CO", "COMPANY", "THE"}
INVOICE_REF = re.compile(r"\b[A-Z]\d{5}\b")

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
    text = re.sub(r"\s+CHEMNINE(?:\s+LLP)?$", "", text).strip()
    return text or None


def extract_company(particulars: str) -> tuple[str | None, str | None]:
    """Return (company name, rule name). Both None when no rule applies."""
    narration = re.sub(r"\s+", " ", str(particulars or "")).strip()
    for rule, pattern, group in NAME_RULES:
        match = pattern.search(narration)
        if match:
            name = clean_name(match.group(group))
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
        for fmt in ("%d/%m/%Y", "%d-%m-%Y", "%Y-%m-%d", "%d.%m.%Y"):
            try:
                return datetime.strptime(value.strip(), fmt).date()
            except ValueError:
                continue
    return None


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
        particulars = re.sub(r"\s+", " ", str(row[c_part] or "")).strip()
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


def match_customer(company: str | None, customers: list[dict], index: dict) -> dict | None:
    """Match a parsed company name to a Customer record.

    customers: [{"id", "name", "key"}]. index: prebuilt lookup from name_key to customer.
    Exact normalised match first, then a close fuzzy match among customers that share a word.
    """
    if not company:
        return None
    key = name_key(company)
    if len(key) < 4:
        return None
    if key in index:
        return index[key]
    best, best_score = None, 0.0
    for candidate in customers:
        ckey = candidate["_key"]
        if len(ckey) < 4:
            continue
        # Banks truncate long names, so a prefix match of a long key is accepted too.
        shorter, longer = sorted((key, ckey), key=len)
        if len(shorter) >= 10 and longer.startswith(shorter):
            score = 1.0
        else:
            if shorter[:4] != longer[:4]:
                continue
            score = difflib.SequenceMatcher(None, key, ckey).ratio()
        if score > best_score:
            best, best_score = candidate, score
    return best if best_score >= 0.85 else None
