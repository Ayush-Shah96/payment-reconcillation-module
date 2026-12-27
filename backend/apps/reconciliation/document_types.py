"""Classification helpers for Tally Outstanding documents.

Only INV documents are customer sales invoices that Sales may allocate receipts against.
BRE/JOV/CCN/CDN and other non-INV rows remain available for accounting history but are
not invoice candidates and must not create inferred invoice collections.
"""
from __future__ import annotations


def invoice_document_type_sql(alias: str = "i") -> str:
    """SQL predicate: true for INV and legacy rows without a captured document type."""
    return (
        f"COALESCE(NULLIF(upper(btrim({alias}.\"extraFields\"->>'Document Type')), ''), "
        f"NULLIF(upper(btrim({alias}.\"extraFields\"->>'Doc. Type')), ''), "
        f"NULLIF(upper(btrim({alias}.\"extraFields\"->>'Type')), ''), 'INV') = 'INV'"
    )


def normalize_document_type(value) -> str:
    return str(value or "INV").strip().upper() or "INV"
