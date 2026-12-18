"""Offer email formats for the Offers screen.

Like the Dashboard reminder templates, the built-in wording lives in the frontend
(frontend/src/components/sales/defaultFormats.js). The database keeps only what an admin changed
or added: an edited built-in, a hidden built-in, or a new format. This module validates those rows.
"""

COLUMNS = {
    "item": "Item", "qty": "Quantity", "rate": "Rate (Rs/Kg)", "loc_from": "Location From", "loc_to": "Location To",
    "loc_ex": "Ex Location", "delivery": "Delivery", "payment": "Payment Terms", "validity": "Validity",
    "tanker": "Tanker size", "qty_req": "Qty requirement", "location": "Location", "basic_ltr": "Basic rate per ltr",
    "freight_ltr": "Freight per ltr", "delivered_ltr": "Delivered Price/lit.",
}
BUILTIN_KEYS = ("bt", "delivered", "exworks", "cipla", "direct", "withdraw")
EDITABLE = ("name", "kind", "hint", "subject", "body", "columns", "delivery", "payment", "caption")


def clean(body):
    """Validate an admin's format and return the fields to store."""
    out = {k: body.get(k) for k in EDITABLE}
    name = str(out.get("name") or "").strip()
    if not name:
        raise ValueError("Give the format a name.")
    if out.get("kind") not in ("offer", "withdraw"):
        out["kind"] = "offer"
    cols = out.get("columns") or []
    if not isinstance(cols, list) or any(c not in COLUMNS for c in cols):
        raise ValueError("Unknown table column.")
    body_text = str(out.get("body") or "")
    if not body_text.strip():
        raise ValueError("The email body cannot be empty.")
    out.update(name=name[:60], hint=str(out.get("hint") or "")[:200], subject=str(out.get("subject") or "")[:300],
               body=body_text, columns=cols, delivery=str(out.get("delivery") or "")[:300],
               payment=str(out.get("payment") or "")[:300], caption=str(out.get("caption") or "")[:600])
    return out
