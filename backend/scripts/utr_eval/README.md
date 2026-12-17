# UTR -> customer -> invoice: evaluation against the accounts team's own books

These scripts replay real data to measure the mapping rules in `apps/reconciliation/utrmap.py`.
Nothing here writes to a database. Run from a folder that holds the inputs:

    stmts/        the five bank statement files (as uploaded in Master data -> Bank statements)
    led_YES.xlsx, led_KOTAK.xlsx, led_RBL.xlsx, led_ICICI.xlsx, led_HSBC.xlsx   Tally "Bank Book" exports (saved as .xlsx)
    os/           daily "Invoice Wise Outstanding" files (saved as .xlsx)
    voucher_sheet.xlsx   the voucher sheet (optional)

Order:

    python ledger.py     # bank books -> ledger.json  (one row per receipt line: bank, voucher no, party, bills, amount)
    python osp.py        # outstanding files -> os.pkl (every invoice and on-account receipt, per day)
    python stm.py        # bank statements -> credits.json
    python truth.py      # links each credit to its ledger posting (bank + amount +/-1 rupee + date +/-4 days) -> truth.json
    python evalcust.py   # customer identification: current name matcher vs name matcher + remembered senders
    python evalinv.py    # invoice selection: old best case vs utrmap, by rule and confidence
    python vouch.py voucher_sheet.xlsx   # voucher sheet -> vouchers.json, checks the 0.1% TDS formula

The data is split by date (learning before 30 Nov, testing from 30 Nov). See UTR_INVOICE_MAPPING_DESIGN.md for the results.
