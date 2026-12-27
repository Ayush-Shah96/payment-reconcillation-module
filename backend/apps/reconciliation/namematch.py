"""Customer-name matching for names as banks print them: cut off, abbreviated, with or without "(India)" / "M/S" (pure functions).

Used by parser.match_customer. Each step returns a customer only when exactly one customer fits; a tie is left unmatched so that
money is never put against a guessed customer.
"""
from __future__ import annotations

import difflib
import re
from functools import lru_cache

_DROP = {"PRIVATE", "PRIVAT", "PRIVA", "PRIV", "PVT", "LIMITED", "LIMITE", "LIMIT", "LTD", "LLP", "COMPANY", "CO", "THE", "AND", "INDIA", "I"}
PREFIX_MIN = 8             # characters a cut-off name needs before it identifies anyone
SINGLE_WORD_MIN = 10       # one word alone ("MEGHMANI") is often a group name shared by several companies


@lru_cache(maxsize=20000)
def tokens(value: str) -> tuple[str, ...]:
    """Informative words of a name: no corporate suffixes, no bracketed unit / place, no leading M/S."""
    text = str(value or "").upper()
    text = re.sub(r"^\s*(M\s*/\s*S|MS\.|MESSRS)\.?\s+", "", text)
    text = re.sub(r"\([^)]*\)?", " ", text)
    return tuple(t for t in re.findall(r"[A-Z0-9]+", text) if t not in _DROP)


def loose_key(value: str) -> str:
    return "".join(tokens(value))


# A bank reference and slashes glued in front of the sender's name: "RATNR52026122100874160///////////// SARASWATI CHEMICAL".
_GLUED_REF = re.compile(r"^(?:[\s/|:.-]*\b(?=[A-Z0-9]*\d{6})[A-Z0-9]{8,}\b)+[\s/|:.-]+", re.I)


def clean_sender(name: str) -> str:
    text = str(name or "").strip()
    return _GLUED_REF.sub("", text).strip(" /|-") or text


# The ways banks and the customer list write one and the same trade word.
_SAME_WORD = {"CHEM": "CHEMICAL", "CHEMI": "CHEMICAL", "CHEMICALS": "CHEMICAL", "CHEMS": "CHEMICAL",
              "FERT": "FERTILIZER", "FERTS": "FERTILIZER", "FERTILIZERS": "FERTILIZER", "FERTILISER": "FERTILIZER", "FERTILISERS": "FERTILIZER",
              "CORP": "CORPORATION", "CORPN": "CORPORATION", "CORPO": "CORPORATION", "CORPORATIO": "CORPORATION", "CORPORATI": "CORPORATION",
              "ENTERPRISES": "ENTERPRISE", "ENTP": "ENTERPRISE", "INDS": "INDUSTRY", "INDUSTRIES": "INDUSTRY",
              "AGENCIES": "AGENCY", "SOLVENTS": "SOLVENT", "INTERMEDIATES": "INTERMEDIATE", "ORGANICS": "ORGANIC",
              "TRADERS": "TRADER", "PHARMACEUTICALS": "PHARMACEUTICAL", "PRODUCTS": "PRODUCT", "POLYMERS": "POLYMER",
              "COLOURS": "COLOUR", "COLORS": "COLOUR", "COLOR": "COLOUR", "PAINTS": "PAINT"}


def spelled(value: str) -> tuple[str, ...]:
    """The words of a name with the usual trade-word spellings made equal (CHEMI. = CHEMICALS)."""
    return tuple(_SAME_WORD.get(t, t) for t in tokens(value))


def pick_one(found: list[dict]) -> dict | None:
    """The only candidate; among records that carry the very same name, the only one that has open invoices."""
    if len(found) == 1:
        return found[0]
    if found and len({loose_key(c["name"]) for c in found}) == 1:
        with_open = [c for c in found if c.get("_open")]
        if len(with_open) == 1:
            return with_open[0]
        # The same record entered twice, letter for letter, with nothing open on either: it is an advance from that customer.
        if not with_open and len({" ".join(str(c["name"]).upper().split()) for c in found}) == 1:
            return min(found, key=lambda c: str(c["id"]))
    return None


def _abbreviates(short: tuple[str, ...], full: tuple[str, ...]) -> bool:
    """Every word of the bank's name starts the word in the same position: GUJ NARMADA FERT -> Gujarat Narmada Fertilizers."""
    if not 2 <= len(short) <= len(full) or sum(map(len, short)) < PREFIX_MIN:
        return False
    return all(f == s or (len(s) >= 3 and f.startswith(s)) for s, f in zip(short, full))


def structural_match(company: str, customers: list[dict]) -> tuple[dict, str, float] | None:
    key, words = loose_key(company), tokens(company)
    if len(key) < 4:
        return None
    keyed = [(loose_key(c["name"]), c) for c in customers]

    same = [c for k, c in keyed if k == key]
    if same:
        hit = pick_one(same)
        return (hit, "same_name", 0.99) if hit else None

    if len(key) >= (SINGLE_WORD_MIN if len(words) < 2 else PREFIX_MIN):
        cut = [c for k, c in keyed if k.startswith(key)]                 # the bank cut the name off
        if cut:
            hit = pick_one(cut)
            return (hit, "cut_off_name", 0.95) if hit else None

    mine = spelled(company)
    respelt = [c for _k, c in keyed if spelled(c["name"]) == mine]       # CHEMI. & SOLVENTS = Chemicals Solvent
    if not respelt and len(mine) >= 2 and len("".join(mine)) >= SINGLE_WORD_MIN:
        respelt = [c for _k, c in keyed if spelled(c["name"])[:len(mine)] == mine]      # and the bank cut it off
    if respelt:
        hit = pick_one(respelt)
        return (hit, "same_words", 0.94) if hit else None

    short = [c for _k, c in keyed if _abbreviates(words, tokens(c["name"]))]
    if short:
        hit = pick_one(short)
        return (hit, "abbreviated_name", 0.93) if hit else None

    # Name followed by a reference number or a few stray letters. Real words after it ("... BANGLADESH") mean another company.
    extra = [(k, c) for k, c in keyed if len(k) >= SINGLE_WORD_MIN and key.startswith(k) and (len(key) - len(k) <= 3 or key[len(k):].isdigit())]
    if extra:
        longest = max(len(k) for k, _c in extra)
        hit = pick_one([c for k, c in extra if len(k) == longest])
        if hit:
            return hit, "name_with_extra_text", 0.92
    return None


# A remitter's own code printed in front of the name ("CCMS95-R SOLVO CHEM"): letters and digits together, joined by a hyphen or slash.
_LEADING_CODE = re.compile(r"^(?:(?=\S*\d)(?=\S*[A-Z])[A-Z0-9]+[-/][A-Z0-9]+\s+)+", re.I)
# Pieces of a narration that are not part of anybody's name: references, bank codes, dates, times, account numbers.
_NOT_NAME = re.compile(r"\b(?=[A-Z0-9]*\d)[A-Z0-9]{6,}(?:-[A-Z])?\b|\b\d{4}[/-]\d{2}[/-]\d{2}\b|\b\d{2}[/-]\d{2}[/-]\d{2,4}\b|\b\d{5,}\b", re.I)
_NOISE = re.compile(r"^(?:NEFT|RTGS|IMPS|UPI|CMS|IFT|TFR|TRF|CR|DR|FROM|TO|BY|FUNDS?|TRANSFER|NONREF|CHEQUE|CHQ|CLG|INB|IB)\b[\s:.-]*", re.I)


def strip_leading_code(name: str) -> str:
    return _LEADING_CODE.sub("", str(name or "")).strip()


def name_segments(narration: str) -> list[str]:
    """The stretches of a narration that could be the sender's name, with our own company's name left out."""
    out = []
    text = _NOT_NAME.sub("|", str(narration or "").upper())
    for part in re.split(r"\||/|\+|\s-\s|-(?=\s*\|)|(?<=\|)\s*-|(?<=[A-Z)])-(?=[A-Z])", text):
        part = part.strip(" -/.:")
        while _NOISE.match(part):
            part = _NOISE.sub("", part, count=1).strip(" -/.:")
        part = strip_leading_code(part)
        if len(part) >= 4 and "CHEMNINE" not in part.replace(" ", "") and re.search(r"[A-Z]{3}", part) and part not in out:
            out.append(part)
    return out


def narration_match(narration: str, customers: list[dict]) -> dict | None:
    """For narrations no rule can read: a customer whose whole (long enough) name appears inside the text."""
    words = tokens(narration)
    text = "".join(words)
    starts, at = set(), 0
    for word in words:
        starts.add(at)
        at += len(word)
    ends = starts | {len(text)}

    def whole_words(k):
        """The name starts where a word starts and ends where one ends: never a piece cut out of the middle of a word."""
        pos = text.find(k)
        while pos >= 0:
            if pos in starts and pos + len(k) in ends:
                return True
            pos = text.find(k, pos + 1)
        return False
    found = [(k, c) for k, c in ((loose_key(c["name"]), c) for c in customers) if len(k) >= SINGLE_WORD_MIN and whole_words(k)]
    if not found:
        return None
    longest, _ = max(found, key=lambda item: len(item[0]))
    if any(k not in longest for k, _c in found):          # two different customers named in one line
        return None
    return pick_one([c for k, c in found if k == longest])


# ---------------------------------------------------------------------------------------------
# Checks applied to every automatic match: a name that only PARTLY agrees is another business
# ---------------------------------------------------------------------------------------------
# "CHQ DEP <place> 27-DEC-26 NARIMAN POINT " printed before a cheque depositor's name.
_BRANCH_PREFIX = re.compile(r"^\s*CHQ DEP \S+ \d\d-[A-Z]{3}-\d\d (?:NARIMAN POINT|BHOSARI|PIMPRI CHINCHWAD|FORT) ")
# Words that may stand beside a company's name in a narration without making it a different company.
_BESIDE = {"PAYMENT", "PAY", "PAID", "INV", "INVOICE", "INVOICES", "BILL", "BILLS", "AGAINST", "FOR", "TOWARDS", "ADVANCE", "ADV",
           "REF", "NEFT", "RTGS", "IMPS", "UPI", "URGENT", "BANK", "ACCOUNT", "ATTN", "KIND", "UNIT", "DIV", "DIVISION", "PLANT",
           "BRANCH", "FROM", "TRANSFER", "FUNDS", "CHQ", "CHEQUE", "CLG", "INST", "DEP", "DEPOSIT", "HDFC", "ICICI", "AXIS", "HSBC",
           "KOTAK", "YES", "RBL", "SBI", "CITI", "FCM", "CMS", "IFT", "TFR", "INB", "NET", "MMT", "INF", "INFT", "UTR", "TXN"}


def _position(part: tuple[str, ...], whole: tuple[str, ...]) -> int:
    return next((i for i in range(len(whole) - len(part) + 1) if whole[i:i + len(part)] == part), -1) if part else -1


def _suffix_piece(word: str) -> bool:
    """A cut or mistyped "Limited" / "Private": LIMI, LIMTED, PRIVTE, PVTLTD."""
    return word == "PVTLTD" or any(full.startswith(word) or (word[0] == full[0] and difflib.SequenceMatcher(None, word, full).ratio() >= 0.8)
                                   for full in ("LIMITED", "PRIVATE"))


def has_extra_words(sender: str, name: str) -> bool:
    """The customer's name stands inside the sender's name with other real words around it: "NEW SAI ENTERPRISE" is not
    "SAI ENTERPRISE", nor is "ASIAN PAINTS INTERNATIONAL" the same as "ASIAN PAINTS"."""
    theirs, ours = spelled(sender), spelled(name)
    at = _position(ours, theirs)
    if at < 0:
        return False
    extra = theirs[:at] + theirs[at + len(ours):]
    return any(w.isalpha() and len(w) >= 3 and w not in _BESIDE and not _suffix_piece(w) for w in extra)


def one_word_differs(sender: str, name: str) -> bool:
    """Same number of words, and one differs by changed letters, not by being cut off: NITRATE is not NITRITE."""
    a, b = spelled(sender), spelled(name)
    if len(a) != len(b) or len(a) < 2:
        return False
    different = [(x, y) for x, y in zip(a, b) if x != y]
    return len(different) == 1 and len(different[0][0]) == len(different[0][1]) >= 5


def fits_several(sender: str, customers: list[dict]) -> bool:
    """A shortened name that could be either of two different customers ("SHREE GANESH"), and is neither's full name."""
    words, mine = tokens(sender), spelled(sender)
    key = "".join(mine)
    if len(key) < 4 or any(spelled(c["name"]) == mine for c in customers):
        return False
    fits = {loose_key(c["name"]) for c in customers
            if _position(mine, spelled(c["name"])) == 0 or _abbreviates(words, tokens(c["name"]))
            or (len(key) >= PREFIX_MIN and "".join(spelled(c["name"])).startswith(key))}
    return len(fits) > 1


def names_several(particulars: str, customers: list[dict]) -> bool:
    """The narration prints the full names of two different customers: it cannot say which one paid."""
    keys = {loose_key(c["name"]) for c in customers}
    return len({k for k in map(loose_key, name_segments(particulars)) if len(k) >= PREFIX_MIN and k in keys}) > 1


def safe_match(company: str | None, particulars: str, name: str, customers: list[dict]) -> bool:
    """False when the automatically matched customer ``name`` is only a partial or doubtful reading of this credit."""
    if names_several(particulars, customers):
        return False
    if company:
        sender = strip_leading_code(clean_sender(company)) or company
        return not (has_extra_words(sender, name) or one_word_differs(sender, name) or fits_several(sender, customers))
    text = _BRANCH_PREFIX.sub("", str(particulars or "").upper())
    holding = [s for s in name_segments(text) if _position(spelled(name), spelled(s)) >= 0]
    return not holding or any(not has_extra_words(s, name) for s in holding)
