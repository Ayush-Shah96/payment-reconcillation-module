"""Bank-statement intake for the Reconcillation tab.

Pure functions (no database, no web framework):

* ``expand_uploads``  - unpack ZIP archives into their statement files;
* ``detect_bank``     - identify YES / Kotak / RBL / ICICI / HSBC from the CONTENTS of a sheet (never the file name);
* ``parse_statement`` - keep the CREDIT rows only and standardise them to bank, date, particulars, UTR, amount;
* ``classify``        - apply the configurable exclusion patterns and the REGULAR / DISCOUNTING payer list.

How each bank marks a credit (from the real statements):

    YES    CSV   headers ``Transaction Date`` + ``Transaction Amount``; the Debit/Credit column holds ``C``
    Kotak  CSV   headers ``Sl. No.`` + ``Dr / Cr``; there are TWO ``Dr / Cr`` columns - the FIRST describes the
                 transaction (``CR``), the second describes the running balance, so only the first is used
    RBL    XLS   header ``Withdrawl Amt`` (sic); a non-empty ``Deposit Amt`` is a credit
    ICICI  XLSX  titled "Detailed Statement"; a non-empty ``Deposit Amt (INR)`` is a credit
    HSBC   XLSX  headers ``Account name`` + ``Credit amount``; a non-empty ``Credit amount`` is a credit
"""
from __future__ import annotations

import re
import zipfile
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from io import BytesIO

BANKS = ("YES", "KOTAK", "RBL", "ICICI", "HSBC")
BANK_LABEL = {"YES": "YES BANK", "KOTAK": "KOTAK", "RBL": "RBL", "ICICI": "ICICI", "HSBC": "HSBC", "OTHER": "OTHER BANK"}

MAX_ARCHIVE_FILES = 200
MAX_ARCHIVE_BYTES = 150 * 1024 * 1024
HEADER_SCAN_ROWS = 60


# ---------------------------------------------------------------------------------------------
# Intake
# ---------------------------------------------------------------------------------------------
def _is_workbook_zip(content: bytes) -> bool:
    """An .xlsx / .xlsm is itself a ZIP container; a statement archive is not."""
    try:
        with zipfile.ZipFile(BytesIO(content)) as archive:
            names = set(archive.namelist())
        return "[Content_Types].xml" in names and "xl/workbook.xml" in names
    except zipfile.BadZipFile:
        return False


def expand_uploads(files: list[tuple[str, bytes]]) -> list[tuple[str, bytes]]:
    """Unpack ZIP archives (one level; a nested archive is unpacked too) into individual files.

    Folder entries, macOS metadata and hidden files are skipped. Guards against oversized archives.
    """
    out: list[tuple[str, bytes]] = []
    budget = [MAX_ARCHIVE_BYTES]

    def add(name: str, content: bytes, depth: int) -> None:
        base = re.split(r"[\\/]", name)[-1]
        if not base or base.startswith(".") or "__MACOSX" in name:
            return
        if zipfile.is_zipfile(BytesIO(content)) and not _is_workbook_zip(content):
            if depth >= 2:
                return
            with zipfile.ZipFile(BytesIO(content)) as archive:
                members = [m for m in archive.infolist() if not m.is_dir()]
                if len(members) > MAX_ARCHIVE_FILES:
                    raise ValueError(f"{base} holds more than {MAX_ARCHIVE_FILES} files")
                for member in members:
                    budget[0] -= member.file_size
                    if budget[0] < 0:
                        raise ValueError("The archive is too large to unpack")
                    add(member.filename, archive.read(member), depth + 1)
            return
        out.append((base, content))

    for name, content in files:
        add(name or "statement", content, 0)
    return out


# ---------------------------------------------------------------------------------------------
# Cell parsing
# ---------------------------------------------------------------------------------------------
def norm(value) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value if value is not None else "").lower())


_DATE_FORMATS = (
    "%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y", "%Y-%m-%d", "%Y/%m/%d",
    "%d/%b/%Y", "%d-%b-%Y", "%d %b %Y", "%d/%B/%Y", "%d-%B-%Y", "%d %B %Y", "%b %d, %Y", "%d %b, %Y",
    "%d/%m/%y", "%d-%m-%y", "%d-%b-%y", "%d/%b/%y", "%d %b %y",
    "%d/%m/%Y %H:%M:%S", "%d-%m-%Y %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%d/%m/%Y %H:%M", "%d-%b-%Y %H:%M:%S",
)


def to_date(value) -> date | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if 20000 < float(value) < 80000:                       # Excel serial date
            return (datetime(1899, 12, 30) + timedelta(days=float(value))).date()
        return None
    text = re.sub(r"\s+", " ", str(value)).strip().rstrip(".")
    if not text:
        return None
    for fmt in _DATE_FORMATS:
        try:
            parsed = datetime.strptime(text, fmt).date()
        except ValueError:
            continue
        if 2000 <= parsed.year <= 2100:
            return parsed
    return None


def to_amount(value) -> Decimal | None:
    """Rupees from a cell: strips commas (also lakh-style 1,23,456.00), the rupee sign and spaces."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float, Decimal)):
        try:
            return Decimal(str(value)).quantize(Decimal("0.01"))
        except InvalidOperation:
            return None
    text = str(value).strip()
    if not text:
        return None
    text = re.sub(r"(?i)\b(?:INR|RS\.?)\b|[₹,\s]", "", text)
    if text.endswith(("CR", "cr", "Cr")):
        text = text[:-2]
    try:
        return Decimal(text).quantize(Decimal("0.01"))
    except InvalidOperation:
        return None


# ---------------------------------------------------------------------------------------------
# Bank detection
# ---------------------------------------------------------------------------------------------
def _norm_row(row) -> list[str]:
    return [norm(c) for c in (row or [])]


def detect_bank(grid: list[list]) -> tuple[str | None, int | None]:
    """Return (bank, header row index) from the sheet's contents; (None, None) when it is no known statement."""
    title_text = " ".join(str(c) for r in grid[:HEADER_SCAN_ROWS] for c in (r or []) if c not in (None, "")).lower()
    for index, row in enumerate(grid[:HEADER_SCAN_ROWS]):
        keys = set(_norm_row(row))
        keys.discard("")
        if not keys:
            continue
        if ({"slno", "srno", "sno"} & keys) and "drcr" in keys:
            return "KOTAK", index
        if "transactiondate" in keys and "transactionamount" in keys:
            return "YES", index
        if "accountname" in keys and "creditamount" in keys:
            return "HSBC", index
        if ("depositamtinr" in keys or ("depositamt" in keys and "detailedstatement" in title_text.replace(" ", ""))) \
                and not ({"withdrawlamt", "withdrawalamt"} & keys):
            return "ICICI", index
        if ({"withdrawlamt", "withdrawalamt"} & keys) and "depositamt" in keys:
            return "RBL", index
    return None, None


# Statements whose headers are not one of the five known layouts (an extra column, another wording) are still read when
# they have a date column plus either a credit/deposit column or an amount column with a Dr/Cr flag. The bank is then
# taken from words in the sheet or file name, otherwise labelled OTHER.
BANK_HINTS = (("YES", ("yes bank", "yesbank", "yesb")), ("KOTAK", ("kotak",)), ("RBL", ("rbl", "ratnakar")),
              ("ICICI", ("icici",)), ("HSBC", ("hsbc",)))
_GENERIC_CREDIT_COLS = ("creditamount", "creditamt", "credit", "credits", "cramount", "deposit", "deposits", "depositamt",
                        "depositamtinr", "depositamount", "depositamountinr", "amountcredited")
_GENERIC_AMOUNT_COLS = ("transactionamount", "amountinr", "amount", "amt", "txnamount", "transactionamt")
_GENERIC_FLAG_COLS = ("drcr", "debitcredit", "creditdebit", "crdr", "transactiontype", "txntype")


def guess_bank(grid: list[list], filename: str = "") -> str:
    text_all = (filename + " " + " ".join(str(c) for r in grid[:HEADER_SCAN_ROWS] for c in (r or []) if c not in (None, ""))).lower()
    for bank, words in BANK_HINTS:
        if any(w in text_all for w in words):
            return bank
    return "OTHER"


def detect_generic(grid: list[list]) -> tuple[int | None, dict | None]:
    """(header row index, {'credit': col} | {'amount': col, 'flag': col}) for an unfamiliar layout."""
    for index, row in enumerate(grid[:HEADER_SCAN_ROWS]):
        keys = _norm_row(row)
        if not any(k for k in keys) or _first_col(keys, _DATE_COLS) is None:
            continue
        credit = _first_col(keys, _GENERIC_CREDIT_COLS)
        if credit is not None:
            return index, {"credit": credit}
        amount, flag = _first_col(keys, _GENERIC_AMOUNT_COLS), _first_col(keys, _GENERIC_FLAG_COLS)
        if amount is not None and flag is not None:
            return index, {"amount": amount, "flag": flag}
    return None, None


# ---------------------------------------------------------------------------------------------
# Parsing: credits only
# ---------------------------------------------------------------------------------------------
_DATE_COLS = ("transactiondate", "txndate", "transdate", "date", "valuedate", "postingdate", "postdate", "transactiondatetime")
_NARRATION_COLS = ("narration", "transactionremarks", "transactiondescription", "transactiondetails", "description",
                   "particulars", "transactionnarrative", "narrative", "remarks", "details", "transactiondetail",
                   "transactionparticulars")
_UTR_COLS = ("utr", "utrno", "utrnumber", "chqrefno", "chequerefno", "chqrefnumber", "refno", "referenceno",
             "referencenumber", "reference", "customerreference", "customerreferencenumber", "bankreference", "chequeno",
             "instrumentno")

# (amount columns, credit rule) per bank. The credit rule decides whether a row is a credit.
_AMOUNT_COLS = {
    "YES": ("transactionamount", "amount"),
    "KOTAK": ("amount", "transactionamount", "creditamount"),
    "RBL": ("depositamt", "depositamount"),
    "ICICI": ("depositamtinr", "depositamt"),
    "HSBC": ("creditamount",),
}
_FLAG_COLS = {"YES": ("debitcredit", "drcr", "creditdebit", "crdr"), "KOTAK": ("drcr",)}


def _first_col(keys: list[str], candidates, *, occurrence: int = 0) -> int | None:
    for cand in candidates:
        hits = [i for i, k in enumerate(keys) if k == cand]
        if len(hits) > occurrence:
            return hits[occurrence]
    return None


def _cell(row, index):
    return row[index] if index is not None and index < len(row) else None


def _clean(text) -> str:
    return re.sub(r"\s+", " ", str(text if text is not None else "")).strip()


_UTR_PATTERNS = (
    re.compile(r"\b([A-Z]{4}[0-9A-Z]\d{10,}|[A-Z]{4}R\d{10,}|[A-Z]{3,5}\d{9,}[A-Z0-9]*)\b"),   # bank-coded UTRs, e.g. YESBN..., HDFCR...
    re.compile(r"\b(\d{12,22})\b"),                                                           # numeric UTR / reference
)


def _usable_reference(value: str) -> str:
    """A reference column is only a UTR when it carries one (HSBC prints NONREF; some sheets print 0 or the cheque number)."""
    v = (value or "").strip()
    if len(v) < 5 or v.upper() in {"NONREF", "NA", "N/A", "NIL", "NULL"} or not re.search(r"[A-Za-z0-9]", v) or set(v) <= {"0"}:
        return ""
    return v


def extract_utr(narration: str) -> str | None:
    """Best-effort UTR from a narration (only used when the statement has no reference column)."""
    text = narration.upper()
    for pattern in _UTR_PATTERNS:
        match = pattern.search(text)
        if match:
            return match.group(1)
    return None


def parse_statement(grid: list[list], filename: str = "") -> dict:
    """Parse one statement sheet. Step 1 of the reconciliation: keep the CREDIT rows only. Returns
    ``{"bank", "credits": [{bank, date, particulars, utr, amount}], "rows", "debits", "skipped", "headerRow", "generic"}``;
    ``bank`` is None when the sheet is not a statement at all."""
    bank, header_index = detect_bank(grid)
    generic = None
    if bank is None:
        header_index, generic = detect_generic(grid)
        if generic is None:
            return {"bank": None, "credits": [], "rows": 0, "debits": 0, "skipped": 0, "headerRow": None, "generic": False}
        bank = guess_bank(grid, filename)
    keys = _norm_row(grid[header_index])
    c_date = _first_col(keys, _DATE_COLS)
    c_narr = _first_col(keys, _NARRATION_COLS)
    c_utr = _first_col(keys, _UTR_COLS)
    if generic is not None:
        c_amount = generic.get("credit", generic.get("amount"))
        c_flag = generic.get("flag")
    else:
        c_amount = _first_col(keys, _AMOUNT_COLS[bank])
        # Kotak: the FIRST "Dr / Cr" describes the transaction; the second describes the balance.
        c_flag = _first_col(keys, _FLAG_COLS[bank], occurrence=0) if bank in _FLAG_COLS else None
        if c_date is None or c_amount is None or (bank in _FLAG_COLS and c_flag is None):
            raise ValueError(f"The {BANK_LABEL[bank]} statement is missing its date, amount or Dr/Cr column")

    credits, total_rows, skipped, debits = [], 0, 0, 0
    for row in grid[header_index + 1:]:
        if not row or all(c in (None, "") for c in row):
            continue
        total_rows += 1
        if c_flag is not None:
            flag = _clean(_cell(row, c_flag)).upper()
            if flag not in {"C", "CR", "CREDIT", "CR."}:
                debits += 1
                continue
        amount = to_amount(_cell(row, c_amount))
        if amount is None or amount <= 0:
            debits += 1                                # blank Deposit / Credit column = a debit row
            continue
        receipt_date = to_date(_cell(row, c_date))
        if receipt_date is None:
            skipped += 1                               # totals, repeated headers, footnotes
            continue
        narration = _clean(_cell(row, c_narr)) if c_narr is not None else ""
        reference = _clean(_cell(row, c_utr)) if c_utr is not None else ""
        if not narration:
            narration = reference
        credits.append({
            "bank": BANK_LABEL[bank], "date": receipt_date, "particulars": narration, "amount": amount,
            "utr": _usable_reference(reference) or extract_utr(narration) or None,
        })
    return {"bank": bank, "credits": credits, "rows": total_rows, "debits": debits, "skipped": skipped,
            "headerRow": header_index + 1, "generic": generic is not None}


# ---------------------------------------------------------------------------------------------
# Exclusions and REGULAR / DISCOUNTING (configurable; nothing is built in)
# ---------------------------------------------------------------------------------------------
def _fold(text) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip().upper()


def _matches(entry: str, haystack: str) -> bool:
    entry = str(entry or "").strip()
    if not entry:
        return False
    if entry.lower().startswith("re:"):
        try:
            return re.search(entry[3:], haystack, re.I) is not None
        except re.error:
            return False
    return _fold(entry) in _fold(haystack)


def clean_rules(raw) -> dict:
    """Normalise the stored rule lists: ``{"exclude": [text, ...], "discountingPayers": [text, ...]}``.
    An entry is matched as text contained in the narration, or as a regular expression when it starts with ``re:``."""
    raw = raw if isinstance(raw, dict) else {}

    def lines(value):
        if isinstance(value, str):
            value = value.splitlines()
        seen, out = set(), []
        for item in value or []:
            text = str(item or "").strip()
            if text and text.lower() not in seen and len(text) <= 200:
                seen.add(text.lower())
                out.append(text)
        return out[:1000]
    return {"exclude": lines(raw.get("exclude")), "discountingPayers": lines(raw.get("discountingPayers"))}


def classify(particulars: str, rules: dict) -> tuple[str | None, str]:
    """(exclusion reason or None, 'REGULAR' | 'DISCOUNTING') for one credit."""
    for entry in rules.get("exclude", []):
        if _matches(entry, particulars):
            return entry, "REGULAR"
    kind = "DISCOUNTING" if any(_matches(p, particulars) for p in rules.get("discountingPayers", [])) else "REGULAR"
    return None, kind


def week_label(day: date) -> str:
    """Monday-Sunday label as in the consolidated file, e.g. '07 TO 13'."""
    monday = day - timedelta(days=day.weekday())
    sunday = monday + timedelta(days=6)
    return f"{monday:%d} TO {sunday:%d}"
