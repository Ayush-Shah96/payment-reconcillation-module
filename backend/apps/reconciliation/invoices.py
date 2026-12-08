"""The accounts team's own outstanding-invoice list for the Reconcillation tab (pure parsing, no database).

Reads the outstanding report accounts keeps (customer, invoice number, amount, outstanding, due date, salesman).
The list is stored in the module's own table ``recon.invoice``; nothing is read from the Collections invoices.
"""
from __future__ import annotations

from datetime import date

from apps.reconciliation.banks import norm, to_amount, to_date
from apps.reconciliation.parser import name_key

HEADER_SCAN_ROWS = 30
COLUMNS = {
    "customer": ("customername", "customer", "partyname", "nameoftheparty", "party", "name", "accountname"),
    "invoice": ("invoiceno", "invoicenumber", "invoice", "documentnumber", "docno", "invno", "billno", "billnumber", "number"),
    "amount": ("invoiceamount", "documentamount", "docamount", "invoiceamt", "billamount", "amount", "total"),
    "outstanding": ("outstandingamount", "outstanding", "pendingamount", "pendingamt", "pendingonaccount", "balance", "osamt",
                    "balanceamount", "osamount"),
    "invoiceDate": ("invoicedate", "documentdate", "docdate", "billdate", "date"),
    "dueDate": ("duedate", "paymentduedate"),
    "salesman": ("salesman", "salesmanname", "salesrep", "srep1name", "salesperson", "salespersonname"),
}


def _first(keys: list[str], aliases) -> int | None:
    for alias in aliases:
        if alias in keys:
            return keys.index(alias)
    return None


def parse_invoices(grid: list[list]) -> dict:
    """Return ``{"invoices": [...], "skipped": n, "columns": {...}}``; raises ValueError when no table is found."""
    header_index, keys = None, []
    for index, row in enumerate(grid[:HEADER_SCAN_ROWS]):
        candidate = [norm(c) for c in (row or [])]
        if _first(candidate, COLUMNS["customer"]) is not None and _first(candidate, COLUMNS["invoice"]) is not None:
            header_index, keys = index, candidate
            break
    if header_index is None:
        raise ValueError("No table with a customer column and an invoice number column was found.")
    col = {name: _first(keys, aliases) for name, aliases in COLUMNS.items()}
    # Outstanding reports often carry two "Amount" columns: the document amount, then the pending balance.
    amount_cols = [i for i, k in enumerate(keys) if k == "amount"]
    if col["outstanding"] is None and len(amount_cols) >= 2:
        col["amount"], col["outstanding"] = amount_cols[0], amount_cols[1]
    elif col["outstanding"] is None:
        col["outstanding"] = col["amount"]
    if col["outstanding"] is None:
        raise ValueError("No amount or outstanding column was found.")

    def cell(row, name):
        i = col.get(name)
        return row[i] if i is not None and i < len(row) else None

    invoices: dict[tuple[str, str], dict] = {}
    skipped = 0
    for row in grid[header_index + 1:]:
        if not row or all(c in (None, "") for c in row):
            continue
        customer = " ".join(str(cell(row, "customer") or "").split())
        number = " ".join(str(cell(row, "invoice") or "").split())
        if not customer or not number or customer.lower().startswith(("total", "grand total", "sub total")):
            skipped += 1
            continue
        outstanding = to_amount(cell(row, "outstanding"))
        amount = to_amount(cell(row, "amount")) if col["amount"] is not None else None
        if outstanding is None:
            skipped += 1
            continue
        amount = amount if amount is not None and amount > 0 else max(outstanding, 0)
        key = name_key(customer)
        if len(key) < 3:
            skipped += 1
            continue
        invoices[(key, number.upper())] = {
            "customerKey": key, "customerName": customer, "invoiceNumber": number,
            "invoiceDate": to_date(cell(row, "invoiceDate")), "dueDate": to_date(cell(row, "dueDate")),
            "invoiceAmount": amount, "outstanding": max(outstanding, 0),
            "salesman": " ".join(str(cell(row, "salesman") or "").split()) or None,
        }
    if not invoices:
        raise ValueError("The file has no invoice rows.")
    return {"invoices": list(invoices.values()), "skipped": skipped,
            "columns": {name: (str(grid[header_index][i]) if i is not None else None) for name, i in col.items()}}
