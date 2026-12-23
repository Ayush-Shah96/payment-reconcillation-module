"""The salesman list of the Customer Master, and the alias rule that keeps the column to exactly this list.

* IN-HOUSE salespeople carry "BULK" in the sales-system label (e.g. "UMANG - BULK"); every other name is a BROKER.
* "Unassigned" means no owner (blank, Market, NONE, or a name that is not on the list).
* ``canonical(text)`` turns any spelling (case, spaces, dots, "Umang", "Umang Shah", "umang - bulk") into the list entry, or None when
  the text is not on the list. Nothing else decides what a master "Salesman" may hold.
"""
from __future__ import annotations

import re

NONE_LABEL = "Unassigned"

# canonical label -> (kind, other spellings people / older files use)
SALESMEN: dict[str, tuple[str, tuple[str, ...]]] = {
    "AMIT-BULK": ("in-house", ("AMIT VORA BULK", "Amit Vora", "Amit", "Amit-Vora")),
    "REENA-BULK": ("in-house", ("REENA DAS-BULK", "Reena Das", "Reena")),
    "UMANG-BULK": ("in-house", ("UMANG - BULK", "Umang Shah", "Umang")),
    "PRACHI-BULK": ("in-house", ("PRACHI M. - BULK", "Prachi Mayekar", "Prachi M", "Prachi")),
    "RAGINI-BULK": ("in-house", ("RAGINI MISHRA-BULK", "Ragini Mishra", "Ragini")),
    "BHAVANA KENNY-BULK": ("in-house", ("Bhavana Kenny", "Bhavana")),
    "KEVAL KAMDAR - BULK": ("in-house", ("Keval Kamdar", "Keval")),
    "AARTI-BULK": ("in-house", ("AARTI KATKE- BULK", "Aarti Katke", "Aarti")),
    "SAMIK-BULK": ("in-house", ("SAMIK -BULK", "Samik Chauhan", "Samik")),
    "HITEN VITHALANI - BULK": ("in-house", ("Hiten Vithalani", "Hiten")),
    "JINESH BHARAT SHAH": ("broker", ("Jinesh Shah", "Jinesh")),
    "ATUL GANDHI": ("broker", ("Atul",)),
    "MIHIR SANGHVI": ("broker", ("Mihir",)),
    "SAYER": ("broker", ()),
    "B.K.M": ("broker", ("BKM", "B K M")),
    "SANJAY BAVISI": ("broker", ("Sanjay",)),
    "DHAVAL VORA": ("broker", ("Dhaval",)),
    "DHIREN THAKKER": ("broker", ("Dhiren",)),
    "SUNIL C. MEHTA": ("broker", ("Sunil Mehta", "Sunil C Mehta", "Sunil")),
    "RASHISH AASHAR": ("broker", ("Rashish",)),
    "BHAVESH SHETH": ("broker", ("Bhavesh Seth", "Bhavesh")),
    "BHARAT H MEHTA": ("broker", ("Bharat Mehta", "Bharat")),
    "DIRECT": ("broker", ()),
    NONE_LABEL: ("none", ("NONE", "N/A", "NA", "Market", "-")),
}
LABELS: list[str] = list(SALESMEN)


def _key(value) -> str:
    return re.sub(r"[^A-Z0-9]+", "", str(value or "").upper())


_ALIAS: dict[str, str] = {}
for _label, (_kind, _others) in SALESMEN.items():
    for _spelling in (_label, *_others):
        _ALIAS[_key(_spelling)] = _label
    if _kind == "in-house":                       # "...-BULK" is optional in what people type
        _ALIAS.setdefault(_key(re.sub(r"\s*-?\s*BULK\s*$", "", _label)), _label)


def canonical(value) -> str | None:
    """The list entry a spelling stands for. Blank -> Unassigned. Text not on the list -> None. 'A / B' -> the first one that is on the list."""
    text_ = str(value or "").strip()
    if not text_:
        return NONE_LABEL
    if _key(text_) in _ALIAS:
        return _ALIAS[_key(text_)]
    for part in re.split(r"\s*(?:/|&|\band\b|;|\+)\s*", text_, flags=re.I):
        if len(part) != len(text_) and _key(part) in _ALIAS and _ALIAS[_key(part)] != NONE_LABEL:
            return _ALIAS[_key(part)]
    return None


def kind(value) -> str:
    """'in-house', 'broker' or 'none' for any spelling (text not on the list counts as none)."""
    return SALESMEN.get(canonical(value) or NONE_LABEL, ("none",))[0]