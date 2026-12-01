// Shared confirmation for "Mark Paid" actions, so a stray click can't close an
// invoice's balance by accident. Returns true only if the user confirms.
export function confirmMarkPaid(target) {
    const what = target.count && target.count > 1
        ? `${target.count} selected invoices`
        : `invoice ${target.invoiceNumber ?? ''}`.trim();
    return window.confirm(`Mark ${what} as PAID?\n\n` +
        `The outstanding balance will be closed. If the next master data upload still shows an outstanding amount, the invoice will return to pending.`);
}
