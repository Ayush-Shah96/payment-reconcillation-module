// Client-side Excel export utility using SheetJS xlsx for styled output
import * as XLSX from 'xlsx';
const HDR_STYLE = {
    font: { bold: true, sz: 10, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: '18181B' } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: { bottom: { style: 'thin', color: { rgb: 'CCCCCC' } } },
};
const ALT_ROW = { fill: { fgColor: { rgb: 'F4F3EF' } } };
const CURRENCY_FMT = '#,##0';
const NUM_FMT = '#,##0';
const DATE_FMT = 'DD-MMM-YYYY';
function cell(v, s, t) {
    const type = t || (typeof v === 'number' ? 'n' : v instanceof Date ? 'd' : 's');
    return { v: v ?? '', t: type, s: s || {} };
}
function hdrCell(v) { return cell(v, HDR_STYLE, 's'); }
function numCell(v, fmt = NUM_FMT, row) {
    return cell(v || 0, { ...(row && row % 2 === 0 ? ALT_ROW : {}), numFmt: fmt, alignment: { horizontal: 'right' } }, 'n');
}
function txtCell(v, row) {
    return cell(String(v ?? ''), row && row % 2 === 0 ? ALT_ROW : {}, 's');
}
function dateCell(v, row) {
    if (!v)
        return txtCell('—', row);
    const d = v instanceof Date ? v : new Date(String(v));
    if (Number.isNaN(d.getTime()))
        return txtCell('—', row);
    const s = { ...(row && row % 2 === 0 ? ALT_ROW : {}), numFmt: DATE_FMT, alignment: { horizontal: 'center' } };
    return cell(d, s, 'd');
}
function setColWidths(ws, widths) {
    ws['!cols'] = widths.map((w) => ({ wch: w }));
}
function applyRowHeight(ws, rows, height) {
    if (!ws['!rows'])
        ws['!rows'] = [];
    rows.forEach((r) => { ws['!rows'][r] = { hpt: height }; });
}
function freezeHeader(ws) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;
    ws['!freeze'] = { xSplit: 0, ySplit: 1, topLeftCell: 'A2', activePane: 'bottomLeft' };
}
/**
 * Build a styled worksheet from AOA (array of arrays).
 * First row = headers, rest = data rows.
 */
export function buildSheet(headers, rows, colWidths) {
    const aoa = [
        headers.map(hdrCell),
        ...rows.map((r, ri) => r.map((v, ci) => {
            const hdr = headers[ci]?.toLowerCase() || '';
            if (v instanceof Date)
                return dateCell(v, ri + 1);
            if (typeof v === 'number') {
                const isCurrency = /amount|outstanding|overdue|paid|total|balance/i.test(hdr);
                return numCell(v, isCurrency ? CURRENCY_FMT : NUM_FMT, ri + 1);
            }
            if (v && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v))
                return dateCell(new Date(v), ri + 1);
            return txtCell(v, ri + 1);
        })),
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    setColWidths(ws, colWidths);
    applyRowHeight(ws, [0], 20);
    freezeHeader(ws);
    return ws;
}
/**
 * Generic simple export — drop-in replacement for old exportToExcel.
 * Accepts rows as Record<string, unknown>[].
 */
export function exportToExcel(rows, filename, sheetName = 'Sheet1') {
    if (!rows.length)
        return;
    const headers = Object.keys(rows[0]);
    const dataRows = rows.map((r) => headers.map((h) => {
        const v = r[h];
        if (v instanceof Date)
            return v;
        if (typeof v === 'number')
            return v;
        if (v === null || v === undefined || v === '')
            return '';
        return String(v);
    }));
    const colWidths = headers.map((h) => {
        const maxVal = Math.max(h.length, ...dataRows.map((r) => String(r[headers.indexOf(h)] ?? '').length));
        return Math.min(40, Math.max(10, maxVal + 2));
    });
    const ws = buildSheet(headers, dataRows, colWidths);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
    XLSX.writeFile(wb, `${filename}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}
/** Customer-level summary export — multi-sheet */
export function exportCustomerReport(title, customers, invoices, filename) {
    const wb = XLSX.utils.book_new();
    // ── Customer Summary sheet ──
    const custHdrs = ['Customer', 'Email', 'Phone', 'Invoices', 'Total Outstanding', 'Total Overdue', 'Oldest Days O/D', 'Pay Pattern', 'Commitment Status'];
    const custRows = customers.map((c) => {
        const pendingCm = c.commitments?.find((cm) => cm.status === 'PENDING' || cm.status === 'PARTIAL');
        const ppStr = c.payPattern == null ? 'N/A' : c.payPattern > 0 ? `+${c.payPattern}d avg` : `${c.payPattern}d avg`;
        return [c.name, c.email1 || '', c.phone || '', c.invoiceCount, c.totalOutstanding, c.totalOverdue, c.maxDaysOverdue, ppStr, pendingCm ? `${pendingCm.amount}` : ''];
    });
    XLSX.utils.book_append_sheet(wb, buildSheet(custHdrs, custRows, [28, 22, 14, 8, 16, 16, 12, 12, 16]), 'Customer Summary');
    // ── Invoice Detail sheet ──
    const invHdrs = ['Customer', 'Invoice No.', 'Invoice Date', 'Due Date', 'Invoice Amt', 'Outstanding', 'Days O/D', 'Status'];
    const invRows = invoices.map((i) => {
        const status = i.daysOverdue >= 90 ? 'Critical 90+' : i.daysOverdue >= 60 ? '61–90d Overdue' : i.daysOverdue >= 30 ? '31–60d Overdue' : i.daysOverdue >= 0 ? `${i.daysOverdue}d Overdue` : 'Not Due';
        return [i.customerName, i.invoiceNumber, i.invoiceDate ? new Date(i.invoiceDate) : null, i.dueDate ? new Date(i.dueDate) : null, i.invoiceAmount, i.outstandingAmount, i.daysOverdue >= 0 ? i.daysOverdue : 0, status];
    });
    XLSX.utils.book_append_sheet(wb, buildSheet(invHdrs, invRows, [28, 16, 12, 12, 14, 14, 10, 14]), 'Invoice Detail');
    // ── Overdue Only sheet ──
    const overdueInvs = invoices.filter((i) => i.daysOverdue >= 0);
    if (overdueInvs.length) {
        const odRows = overdueInvs.map((i) => [i.customerName, i.invoiceNumber, i.invoiceDate ? new Date(i.invoiceDate) : null, i.dueDate ? new Date(i.dueDate) : null, i.invoiceAmount, i.outstandingAmount, i.daysOverdue]);
        XLSX.utils.book_append_sheet(wb, buildSheet(['Customer', 'Invoice No.', 'Invoice Date', 'Due Date', 'Invoice Amt', 'Outstanding', 'Days O/D'], odRows, [28, 16, 12, 12, 14, 14, 10]), 'Overdue Only');
    }
    XLSX.writeFile(wb, `${filename}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}
/** Watchlist report — overdue + upcoming due */
export function exportWatchlistReport(overdueCustomers, overdueInvoices, upcomingInvoices, windowDays) {
    const wb = XLSX.utils.book_new();
    const invHdrs = ['Customer', 'Invoice No.', 'Invoice Date', 'Due Date', 'Invoice Amt', 'Outstanding', 'Days O/D'];
    const toRows = (invs) => invs.map((i) => [i.customerName, i.invoiceNumber, i.invoiceDate ? new Date(i.invoiceDate) : null, i.dueDate ? new Date(i.dueDate) : null, i.invoiceAmount, i.outstandingAmount, Math.abs(i.daysOverdue)]);
    XLSX.utils.book_append_sheet(wb, buildSheet(invHdrs, toRows(overdueInvoices), [28, 16, 12, 12, 14, 14, 10]), 'Overdue Invoices');
    XLSX.utils.book_append_sheet(wb, buildSheet(invHdrs, toRows(upcomingInvoices), [28, 16, 12, 12, 14, 14, 10]), `Due ≤${windowDays}d`);
    const custHdrs = ['Customer', 'Invoices', 'Total Outstanding', 'Total Overdue', 'Oldest Days O/D', 'Pay Pattern'];
    const custRows = overdueCustomers.map((c) => {
        const pp = c.payPattern == null ? 'N/A' : c.payPattern > 0 ? `+${c.payPattern}d avg` : `${c.payPattern}d avg`;
        return [c.name, c.invoiceCount, c.totalOutstanding, c.totalOverdue, c.maxDaysOverdue, pp];
    });
    XLSX.utils.book_append_sheet(wb, buildSheet(custHdrs, custRows, [28, 8, 16, 16, 12, 12]), 'Customer Summary');
    XLSX.writeFile(wb, `collections-watchlist_${new Date().toISOString().slice(0, 10)}.xlsx`);
}
