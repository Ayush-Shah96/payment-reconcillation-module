"""What KIND of payment a bank credit is (pure functions, no database).

The same customer can pay by bank transfer, by cheque, in advance, through a discounting / finance programme, or against a line of
credit, and the bank narration never looks the same twice. So the kind is decided in this order:

1. what an administrator set on that credit (stored on the receipt);
2. what an administrator set earlier for the same payer: remembered under the payer's cleaned NAME and under the narration's
   PATTERN (the narration with dates, numbers and bank filler removed), so a new reference number does not break the memory;
3. a suggestion from the narration and the invoices (shown to the administrator, never saved by itself).
"""
import re

KINDS = {
    "REGULAR": "Bank transfer",
    "CHEQUE": "Cheque",
    "ADVANCE": "Advance",
    "DISCOUNTING": "Discounting",
    "LC": "Line of credit / LC",
    "OTHER": "Other",
}
# Kinds that are not a payment of open invoices: nothing is proposed for them automatically.
NO_AUTO_ALLOCATION = ("ADVANCE", "LC", "OTHER")

_FILLER = {"NEFT", "RTGS", "IMPS", "UPI", "CR", "DR", "TRF", "TRANSFER", "PAYMENT", "PAYMT", "PMT", "BY", "FROM", "TO", "FOR", "THE", "OF",
           "REF", "REFNO", "UTR", "TXN", "INB", "MOB", "MB", "BANK", "A", "C", "AC", "ACCT", "NO", "IN", "ON", "AND", "PVT", "LTD", "LIMITED",
           "PRIVATE", "INV", "INVOICE", "BILL", "CHQ", "CHEQUE", "CLG", "CLEARING", "DEP", "DEPOSIT", "CREDIT"}
_ADVANCE = re.compile(r"\bADV(?:ANCE)?\b|\bADVANCE\s+PAY", re.I)
_LC = re.compile(r"\bL\s*/?\s*C\b|LETTER\s+OF\s+CREDIT|LINE\s+OF\s+CREDIT|\bLOC\b|\bBG\b|BANK\s+GUARANTEE", re.I)
_CHEQUE = re.compile(r"\bCHQ\b|CHEQUE|\bCLG\b|CLEARING", re.I)


def pattern_key(particulars: str | None) -> str:
    """The narration without dates, numbers, reference codes and bank filler: its first informative words.

    '/NEFT/AXISP00123456/ABC PHARMA PVT LTD/INV 4455' and '/NEFT/AXISP99887766/ABC PHARMA PVT LTD/INV 9921' give the same key.
    Returns '' when too little is left to identify a payer (so nothing is remembered from it)."""
    tokens = re.findall(r"[A-Z0-9]+", str(particulars or "").upper())
    words = [w for w in tokens if len(w) > 1 and not re.search(r"\d", w) and w not in _FILLER]      # a token with a digit is a reference
    key = " ".join(words[:5])
    return key if len(key) >= 6 else ""


def suggest_kind(particulars: str | None, receipt_type: str | None = None, cheque_no: str | None = None,
                 matched: bool = False, has_open_invoices: bool = True) -> tuple[str, str]:
    """(kind, why) for a credit nobody has classified. Only a suggestion."""
    text = str(particulars or "")
    if str(receipt_type or "").upper() == "DISCOUNTING":
        return "DISCOUNTING", "Payer is on the discounting list"
    if cheque_no or _CHEQUE.search(text):
        return "CHEQUE", "Cheque deposit"
    if _ADVANCE.search(text):
        return "ADVANCE", "Narration says advance"
    if _LC.search(text):
        return "LC", "Narration mentions LC / line of credit"
    if matched and not has_open_invoices:
        return "ADVANCE", "Customer has no open invoice"
    return "REGULAR", ""


def learned_kind(learned: dict, company_key: str | None, particulars: str | None) -> str | None:
    """The kind remembered for this payer: by name first, then by narration pattern."""
    if company_key and learned.get("c:" + company_key):
        return learned["c:" + company_key]
    pk = pattern_key(particulars)
    return learned.get("p:" + pk) if pk else None


def clean_kind(value) -> str | None:
    kind = str(value or "").strip().upper()
    return kind if kind in KINDS else None
