"""Customer-name matching for names as banks print them: cut off, abbreviated, with or without "(India)" / "M/S" (pure functions).

Used by parser.match_customer. Each step returns a customer only when exactly one customer fits; a tie is left unmatched so that
money is never put against a guessed customer.
"""
from __future__ import annotations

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


def pick_one(found: list[dict]) -> dict | None:
    """The only candidate; among records that carry the very same name, the only one that has open invoices."""
    if len(found) == 1:
        return found[0]
    if found and len({loose_key(c["name"]) for c in found}) == 1:
        with_open = [c for c in found if c.get("_open")]
        if len(with_open) == 1:
            return with_open[0]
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
    text = "".join(tokens(narration))
    found = [(k, c) for k, c in ((loose_key(c["name"]), c) for c in customers) if len(k) >= SINGLE_WORD_MIN and k in text]
    if not found:
        return None
    longest, _ = max(found, key=lambda item: len(item[0]))
    if any(k not in longest for k, _c in found):          # two different customers named in one line
        return None
    return pick_one([c for k, c in found if k == longest])
