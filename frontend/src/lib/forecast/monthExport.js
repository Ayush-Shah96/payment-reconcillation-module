import * as XLSX from 'xlsx';
import { buildSheet } from '@/lib/shared/excel';

const num = (v) => (v === null || v === undefined ? '' : Number(v));

function sheet(book, name, headers, rows, widths) {
  const ws = buildSheet(headers, rows, widths);
  if (rows.length) ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: headers.length - 1 } }) };
  XLSX.utils.book_append_sheet(book, ws, name);
}

/** One workbook for the month: the daily totals, then the invoices behind Due, Forecast and Collected, then the bank statements. */
export function writeMonthWorkbook(data, sourceLabel) {
  const book = XLSX.utils.book_new();
  const total = (key) => data.days.reduce((n, d) => n + (d[key] || 0), 0);
  sheet(book, 'Summary', ['Date', 'Due amount', 'Forecast amount', 'Collected amount'], [
    ...data.days.map((d) => [d.date, num(d.due), num(d.forecast), num(d.collected)]),
    ['Total', total('due'), total('forecast'), total('collected')],
  ], [14, 18, 18, 18]);
  // The total row stays out of the filter, so sorting never moves it.
  book.Sheets.Summary['!autofilter'] = { ref: `A1:D${data.days.length + 1}` };

  for (const [name, lines, dateTitle] of [['Due', data.due, 'Due on'], ['Forecast', data.forecast, 'Forecast for']]) {
    sheet(book, name, [dateTitle, 'Customer', 'Invoice No', 'Due date', 'Delay (days)', 'Expected date', 'Amount'],
      lines.map((l) => [l.date, l.customerName, l.invoiceNumber || '', l.dueDate || '', num(l.delayDays), l.predictedDate || '', num(l.outstanding)]),
      [14, 38, 18, 14, 12, 14, 16]);
  }
  sheet(book, 'Collected', ['Collected on', 'Customer', 'Invoice No', 'Due date', 'Expected date', 'Collected amount', 'UTR / Cheque No', 'Bank', 'Narration'],
    data.collected.map((l) => [l.date, l.customerName, l.invoiceNumber || '', l.dueDate || '', l.predictedDate || '', num(l.outstanding), l.reference || '', l.bank || '', l.narration || '']),
    [14, 38, 22, 14, 14, 18, 26, 12, 60]);
  if (data.statements) {
    sheet(book, 'Bank Statements', ['Date', 'Bank', 'Txn ID', 'Particulars', 'UTR', 'Withdrawal amount', 'Deposit amount', 'Balance'],
      data.statements.map((l) => [l.date, l.bank, l.txnId || '', l.particulars, l.utr || '', num(l.withdrawal), num(l.deposit), num(l.balance)]),
      [14, 12, 16, 70, 24, 18, 18, 18]);
  }
  XLSX.writeFile(book, `Forecast_${data.month}_${sourceLabel}.xlsx`);
}
