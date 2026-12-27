"""Which COMPANY of the customer master sent a credit, and which of its records to use (pure functions, no database).

The customer master often holds one company several times ("PRASOL CHEMICALS LIMITED" and "PRASOL CHEMICALS PVT.LTD", or one
record per unit: "BERGER PAINTS INDIA LIMITED -GOA"). Names are therefore compared as companies first, and the record is chosen
second. A name that fits two different companies is left unmapped: money is never put against a guessed customer.
"""
from __future__ import annotations

import difflib
import re
from functools import lru_cache

# Legal endings, and the pieces banks leave of them when they cut a name ("PRIVATE LIMITE", "L IMITED").
_TAIL = {"PVT", "PRIVATE", "LTD", "LIMITED", "LLP", "CO", "COMPANY", "COMP", "COMPAN", "P", "L", "LI", "LIM", "LIMI", "LIMIT", "LIMITE",
         "IMITED", "PV", "PRI", "PRIV", "PRIVA", "PRIVAT", "PVTLTD", "PVTG", "INDIA", "I", "AND", "THE"}
_GLUED_TAIL = re.compile(r"(?:PRIVATELIMITED|PRIVATELIMITE|PVTLIMITED|PVTLTD|PLTD|LIMITED|LIMITE|PRIVATE|LTD|LLP)$")
_SAME = {"CHEM": "CHEMICAL", "CHEMI": "CHEMICAL", "CHEMS": "CHEMICAL", "FERT": "FERTILIZER", "FERTILISER": "FERTILIZER", "CORPN": "CORPORATION",
         "CORP": "CORPORATION", "IND": "INDUSTRY", "INDS": "INDUSTRY", "INDUS": "INDUSTRY", "INDUSTRIE": "INDUSTRY", "LABORATORIE": "LABORATORY",
         "LAB": "LABORATORY", "LABS": "LABORATORY", "PHARMA": "PHARMA", "INTERMEDIATE": "INTERMEDIATE", "ENTP": "ENTERPRISE", "COLOR": "COLOUR"}
_LEGAL_WORDS = {"LTD", "LIMITED", "LLP"}          # after one of these the bank may append a branch or division name
_CITIES = {"MUMBAI", "VAPI", "PUNE", "DELHI", "AHMEDABAD", "SURAT", "ANKLESHWAR", "HYDERABAD", "CHENNAI", "THANE", "TARAPUR"}
_BRANCH = re.compile(r"^\s*CHQ DEP \S+ \d\d-[A-Z]{3}-\d\d (?:NARIMAN POINT|BHOSARI|PIMPRI CHINCHWAD|FORT) ")
_UNIT = re.compile(r"\([^)]*\)|(?:\s-|(?<=LTD)-|(?<=LTD\.)-|(?<=LIMITED)-)\s*[A-Z0-9 .&]+$")


def _tokens(value: str) -> list[str]:
    text = str(value or "").upper()
    text = re.sub(r"^\s*(?:M\s*/\s*S|M\s?S(?=\s)|MS\.|MESSRS)\.?\s+", "", text)
    return re.findall(r"[A-Z0-9]+", text.replace("&", " AND "))


def _word(token: str) -> str:
    token = _SAME.get(token, token)
    if len(token) > 4 and token.endswith("S") and not token.endswith("SS"):
        token = token[:-1]                              # POLYMERS / POLYMER, INDUSTRIES -> INDUSTRIE
        token = _SAME.get(token, token)
    return token


def _core(tokens: list[str]) -> list[str]:
    words = list(tokens)
    while len(words) > 1 and words[-1] in _TAIL:
        words.pop()
    return [w for w in words if w != "AND"]


@lru_cache(maxsize=30000)
def keys(name: str) -> frozenset:
    """The comparison keys of one name: its words without legal endings, as written and with trade words made alike."""
    words = _core(_tokens(_UNIT.sub(" ", str(name or "").upper())))
    out = {"".join(words), "".join(_word(w) for w in words)}
    for key in list(out):                               # a name printed without spaces: PRASOLCHEMICALSLIMITED
        shorter = _GLUED_TAIL.sub("", key)
        if len(shorter) >= 5:
            out.add(shorter)
    return frozenset(k for k in out if len(k) >= 3)


@lru_cache(maxsize=30000)
def _full(name: str) -> tuple[str, ...]:
    """The whole name squashed (endings included), with and without "AND": what a cut-off bank name is the start of."""
    words = _tokens(_UNIT.sub(" ", str(name or "").upper()))
    return tuple({"".join(words), "".join(w for w in words if w != "AND")})


def has_unit(name: str) -> bool:
    return bool(_UNIT.search(str(name or "").upper().replace("(I)", " ").replace("(INDIA)", " ")))


def _groups(records: list[dict]) -> list[list[dict]]:
    """Records of the same company together (they share a comparison key)."""
    groups: list[tuple[set, list]] = []
    for record in records:
        mine = set(keys(record["name"]))
        joined = [g for g in groups if g[0] & mine]
        members = [record]
        for g in joined:
            mine |= g[0]
            members += g[1]
            groups.remove(g)
        groups.append((mine, members))
    return [g[1] for g in groups]


def find(sender: str | None, particulars: str, customers: list[dict]) -> tuple[list[dict], str]:
    """(records of the one company the sender is, how), ([], "ambiguous") when it fits several, or ([], "") when none."""
    upper = " ".join(str(particulars or "").upper().split())
    cheque = _BRANCH.match(upper)
    name = upper[cheque.end():] if cheque else str(sender or "")
    tokens = _tokens(name)
    if not tokens or len("".join(tokens)) < 4:
        return [], ""
    mine = keys(name)

    def answer(found, how):
        groups = _groups(found)
        if len(groups) != 1:
            return [], "ambiguous"
        # every record of that company, also those spelled in a way only another member matched
        every = set().union(*(keys(c["name"]) for c in groups[0]))
        return [c for c in customers if keys(c["name"]) & every], how

    same = [c for c in customers if keys(c["name"]) & mine]
    if same:
        return answer(same, "same company name")

    # The bank cut the name off ("CLEAN SCIENCE AND TECHNOL").
    cut = [k for k in _full(name) if len(k) >= 12 or (len(tokens) > 1 and len(k) >= 10)]
    if cut:
        found = [c for c in customers if any(f.startswith(k) for f in _full(c["name"]) for k in cut)
                 or any(len(a) >= 12 and b.startswith(a) for a in mine for b in keys(c["name"]))]
        if found:
            return answer(found, "name cut off by the bank")

    # The bank added a branch or division after the full name ("THERMAX LTD-CHEMICAL DIVI").
    for at in range(len(tokens) - 1, 0, -1):
        head, rest = tokens[:at], tokens[at:]
        if head[-1] in _LEGAL_WORDS or (head[-1] == "CORPORATION" and set(rest) <= _CITIES):
            found = [c for c in customers if keys(c["name"]) & keys(" ".join(head))]
            if found:
                return answer(found, "name followed by a branch or division")

    # A cheque deposit slip is typed by hand at the bank, so allow a small spelling mistake there.
    if cheque:
        scored = []
        for c in customers:
            score = max((difflib.SequenceMatcher(None, a, b).ratio() for a in mine for b in keys(c["name"]) if a[:4] == b[:4]), default=0)
            if score >= 0.86:
                scored.append((score, c))
        if scored:
            best = max(s for s, _c in scored)
            return answer([c for s, c in scored if s >= best - 0.05], "cheque slip spelling")
    return [], ""


def choose(records: list[dict], remembered=()) -> dict | None:
    """One record of a company: what was confirmed before, the only one with open invoices, the plain (no unit) one,
    then the fully spelled one. Several units and nothing to tell them apart: none."""
    if not records:
        return None
    known = [c for c in records if str(c["id"]) in remembered]
    if len(known) == 1:
        return known[0]
    if len(records) == 1:
        return records[0]
    open_ones = [c for c in records if c.get("_count", 0) > 0]
    if len(open_ones) == 1:
        return open_ones[0]
    pool = open_ones or records
    plain = [c for c in pool if not has_unit(c["name"])] or [c for c in records if not has_unit(c["name"])]
    if not plain:
        return None
    # Most open invoices; between equals the fully spelled record ("PVT LTD" rather than "P.L."), which is the one the books use.
    return sorted(plain, key=lambda c: (-c.get("_count", 0), -len(re.sub(r"[^A-Za-z0-9]", "", c["name"])),
                                        " ".join(c["name"].upper().split()), str(c["id"])))[0]


def first_word_agrees(sender: str, name: str) -> bool:
    """A look-alike match must at least start alike: UMEDICA LABORATORIES is not IPCA LABORATORIES."""
    a, b = _tokens(sender), _tokens(name)
    if not a or not b:
        return True
    x, y = a[0], b[0]
    if x.startswith(y) or y.startswith(x) or difflib.SequenceMatcher(None, x, y).ratio() >= 0.8:
        return True
    joined_a, joined_b = "".join(a), "".join(b)
    if len(a) == 1 and len(x) > 12:                 # the whole name printed as one word, with "GUJARAT" cut to "GUJ"
        return x[:3] == y[:3]
    return joined_a[:5] == joined_b[:5]
