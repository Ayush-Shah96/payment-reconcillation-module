// Excel export / import for the Discounting tab (Sheet 8).
// xlsx-js-style is a drop-in SheetJS build that can also write cell styles.
import * as XLSX from 'xlsx-js-style';

const INDIAN_AMOUNT = '[>=10000000]##\\,##\\,##\\,##0;[>=100000]##\\,##\\,##0;##,##0';
const SIGNED_AMOUNT = '#,##0;-#,##0';
const DATE_FORMAT = 'dd/mm/yyyy';

const BORDER = { style: 'thin', color: { rgb: 'C9D1E0' } };
const BOX = { top: BORDER, bottom: BORDER, left: BORDER, right: BORDER };
const HEAD = { font: { bold: true, sz: 10, color: { rgb: '1A2B4B' } }, fill: { fgColor: { rgb: 'D9E2F3' } }, alignment: { horizontal: 'center', vertical: 'center', wrapText: true }, border: BOX };
const TOTAL = { font: { bold: true, sz: 11 }, fill: { fgColor: { rgb: 'D9E2F3' } }, border: BOX };

function serial(iso) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return null;
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
}
function shortDate(iso) {
  const [y, m, d] = String(iso || '').slice(0, 10).split('-');
  return y ? `${d}/${m}/${y}` : '';
}
const text = (v, s = {}) => ({ v: v ?? '', t: 's', s: { border: BOX, ...s } });
const num = (v, z, s = {}) => (v === null || v === undefined || !Number.isFinite(Number(v))
  ? { v: '', t: 's', s: { border: BOX, ...s } }
  : { v: Number(v), t: 'n', z, s: { border: BOX, alignment: { horizontal: 'right' }, ...s } });
const money = (v, signed = false) => num(v, signed ? SIGNED_AMOUNT : INDIAN_AMOUNT, signed && Number(v) < 0 ? { font: { color: { rgb: 'B3261E' } } } : {});
const dateCell = (iso, s = {}) => (iso ? { v: serial(iso), t: 'n', z: DATE_FORMAT, s: { border: BOX, alignment: { horizontal: 'center' }, ...s } } : text('', s));

function sheetFromRows(rows, widths) {
  const ws = {};
  let maxC = 0;
  rows.forEach((row, r) => row.forEach((cell, c) => {
    if (cell === null || cell === undefined) return;
    ws[XLSX.utils.encode_cell({ r, c })] = cell;
    maxC = Math.max(maxC, c);
  }));
  ws['!ref'] = XLSX.utils.encode_range({ r: 0, c: 0 }, { r: Math.max(rows.length - 1, 0), c: maxC });
  ws['!cols'] = widths.map(wch => ({ wch }));
  return ws;
}

/** Builds the workbook: "Sheet 8" (customer summary, same columns as the workbook) and "Bills" (one line per costed bill). */
export function buildSheet8Workbook({ rows, settings, asOn, profitFilter, groupFilter, note }) {
  const sum = key => rows.reduce((total, row) => total + Number(row[key] || 0), 0);
  const groupLabel = { all: 'all early days', under30: 'under 30 days', '31-60': '31-60 days', over60: 'over 60 days' }[groupFilter] || groupFilter;
  const filterText = note || `Bills: ticked only · ${groupLabel} · ${profitFilter === 'yes' ? `only bills with profit on OD of at least ${Number(settings.profitThreshold).toLocaleString('en-IN')}` : 'all profit levels'}`;

  const summary = [
    [text('CHEM9', { font: { bold: true, sz: 14 }, border: undefined }), text('BILL DISCOUNTING SUMMARY AS ON', { font: { bold: true, sz: 11 }, border: undefined }), null,
      dateCell(asOn, { font: { bold: true, sz: 11 }, fill: { fgColor: { rgb: 'BDD7EE' } } }),
      text(`LOAN RATE- ${Number(settings.loanRate).toFixed(2)}%`, { font: { bold: true }, border: undefined }),
      text(`Profit Abv Rs. ${Number(settings.profitThreshold).toLocaleString('en-IN')}`, { font: { bold: true, italic: true }, border: undefined }),
      text(`ROI- ${Number(settings.roiRate)}%`, { font: { bold: true }, border: undefined })],
    [text(filterText, { font: { italic: true, color: { rgb: '59657A' } }, border: undefined })],
    ['CUSTOMER', 'RATE OF DISC', 'AMT', 'DELAY DAYS', 'AVG. EARLY DAYS', 'OD COST', 'DISC COST', 'PROFIT ON OD', 'INV BENEFIT', 'PROFIT ON INVT', 'Pay out date', 'Effective rate of int'].map(label => text(label, HEAD)),
  ];
  for (const row of rows) {
    summary.push([
      text(row.customerName, { font: { bold: true } }),
      num(row.rate === null || row.rate === undefined ? null : row.rate / 100, '0.00%', { fill: { fgColor: { rgb: 'FFFF00' } }, font: { bold: true } }),
      money(row.amount), num(row.delayDays, '0'), num(row.avgEarlyDays, '0.0'),
      money(row.odCost), money(row.discCost), money(row.profitOd, true), money(row.invBenefit), money(row.profitInv, true),
      dateCell(row.payoutDate), num(row.effectiveRate, '0.00%'),
    ]);
  }
  const total = cell => ({ ...cell, s: { ...cell.s, ...TOTAL, font: { ...TOTAL.font, color: cell.s?.font?.color } } });
  summary.push([text('Grand Total'), text(''), money(sum('amount')), text(''), text(''),
    money(sum('odCost')), money(sum('discCost')), money(sum('profitOd'), true), money(sum('invBenefit')), money(sum('profitInv'), true),
    text(''), text('')].map(total));

  const bills = [['CUSTOMER', 'INV NO', 'ERP DUE DATE', 'DUE DATE USED', 'PAY OUT DATE', 'EARLY DAYS', 'DELAY DAYS', 'EXPECTED PAYMENT', 'RATE OF DISC', 'AMT', 'DISC COST', 'OD COST', 'INV BENEFIT', 'PROFIT ON OD', 'PROFIT ON INVT', 'EFFECTIVE RATE', 'DAYS GROUP', 'WORTH IT']
    .map(label => text(label, HEAD))];
  for (const row of rows) {
    for (const bill of row.bills.filter(b => b.counted)) {
      bills.push([
        text(row.customerName), text(bill.invoiceNumber || ''), dateCell(bill.erpDueDate),
        dateCell(bill.dueDate, bill.dueDateSource === 'custom' ? { fill: { fgColor: { rgb: 'FFF2CC' } } } : {}), dateCell(bill.payoutDate || row.payoutDate),
        num(bill.earlyDays, '0'), num(row.delayDays, '0'), dateCell(bill.payDate), num(row.rate === null || row.rate === undefined ? null : row.rate / 100, '0.00%'),
        money(bill.amount), money(bill.discCost), money(bill.odCost), money(bill.invBenefit), money(bill.profitOd, true), money(bill.profitInv, true),
        num(bill.effectiveRate, '0.00%'), text(bill.daysGroup), text(bill.worthIt ? 'YES' : 'NO', { alignment: { horizontal: 'center' } }),
      ]);
    }
  }

  const wb = XLSX.utils.book_new();
  const ws1 = sheetFromRows(summary, [44, 12, 16, 11, 14, 14, 14, 15, 14, 15, 14, 16]);
  ws1['!rows'] = [{ hpt: 22 }, { hpt: 16 }, { hpt: 30 }];
  ws1['!freeze'] = { xSplit: 1, ySplit: 3 };
  ws1['!views'] = [{ state: 'frozen', xSplit: 1, ySplit: 3 }];
  const ws2 = sheetFromRows(bills, [40, 14, 13, 13, 13, 11, 11, 14, 11, 15, 14, 14, 14, 14, 14, 12, 14, 9]);
  ws2['!views'] = [{ state: 'frozen', xSplit: 2, ySplit: 1 }];
  ws2['!autofilter'] = { ref: ws2['!ref'] };
  XLSX.utils.book_append_sheet(wb, ws1, 'Sheet 8');
  XLSX.utils.book_append_sheet(wb, ws2, 'Bills');
  return wb;
}

export function exportSheet8(data) {
  const wb = buildSheet8Workbook(data);
  XLSX.writeFile(wb, `Bill discounting summary ${data.asOn}.xlsx`);
}

// ------------------------------------------------------------------------------------------------
// Import: reads the day's list of bills (the workbook's "eligible" sheet, a C2FO export, an LC register ...)
// ------------------------------------------------------------------------------------------------
const norm = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const HEADERS = {
  invoice: ['invoiceid', 'invno', 'invoiceno', 'invoicenumber', 'invoice', 'voucherid'],
  amount: ['invamt', 'amt', 'amount', 'invoiceamount'],
  due: ['duedateasperbroker', 'brokerduedate', 'originalduedate', 'duedt', 'duedate'],
  customer: ['customer', 'customername', 'companyname', 'buyer', 'party'],
  rate: ['rateofdisc', 'discountrate', 'rate'],
  delay: ['delaydays', 'delay'],
  early: ['earlydays'],
  invBenefit: ['investmentbenefit', 'invbenefit'],
  // C2FO: early_payment_sent (the day the buyer sent money). LC register: NEGO`N (negotiation/bank payout date per bill).
  discDate: ['earlypaymentsent', 'negon', 'negn', 'negotiationdate', 'negotiation'],  // C2FO: early_payment_sent; LC register: NEGO`N column
  daysEarly: ['dayspaidearly'],
};

function toIsoDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && value > 20000 && value < 80000) {
    return new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86400000).toISOString().slice(0, 10);
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  }
  const s = String(value).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}
function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value === null || value === undefined || value === '') return null;
  const n = Number(String(value).replace(/[,₹\s%]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Returns { rows: [{customer, invoiceNumber, amount, dueDate, rate, delayDays}], sheetName }. */
export function parseDiscountList(arrayBuffer, { roiRate = 7 } = {}) {
  const wb = XLSX.read(arrayBuffer, { type: 'array', cellDates: false });
  const candidates = [];
  for (const name of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null });
    for (let r = 0; r < Math.min(grid.length, 30); r += 1) {
      const keys = (grid[r] || []).map(norm);
      const find = list => keys.findIndex(k => list.includes(k));
      const hasInvoice = HEADERS.invoice.some(h => keys.includes(h));
      if (hasInvoice && find(HEADERS.amount) >= 0) { candidates.push({ name, grid, headerRow: r, keys }); break; }
    }
  }
  if (!candidates.length) throw new Error('No table with an invoice number column and an amount column was found in this file.');
  const chosen = candidates.find(c => /eligible/i.test(c.name)) || candidates[0];
  const { grid, headerRow, keys } = chosen;
  // What kind of list is this? C2FO export (has the day the early payment was sent), LC register (has an LC number), or any other bill list.
  const kind = keys.includes('earlypaymentsent') ? 'C2FO' : keys.includes('lcno') ? 'LC' : 'OTHER';
  const first = list => { for (const h of list) { const i = keys.indexOf(h); if (i >= 0) return i; } return -1; };
  const col = { discDate: first(HEADERS.discDate), daysEarly: first(HEADERS.daysEarly), amount: first(HEADERS.amount), due: first(HEADERS.due), customer: first(HEADERS.customer), rate: first(HEADERS.rate), delay: first(HEADERS.delay), early: first(HEADERS.early), invBenefit: first(HEADERS.invBenefit) };
  // C2FO has both invoice_id (buyer prefix|...|OUR invoice no.) and voucher_id (the buyer's own document no.): our number is the
  // last '|' part of invoice_id, and the voucher is ignored so it can never match another bill.
  const invoiceCols = HEADERS.invoice.map(h => keys.indexOf(h)).filter(i => i >= 0 && !(keys[i] === 'voucherid' && keys.includes('invoiceid')));
  const ourNumber = text => { const parts = String(text ?? '').split('|').map(x => x.trim()).filter(Boolean); return parts.length >= 3 ? parts[parts.length - 1] : parts.join('|'); };

  const rows = [];
  for (let r = headerRow + 1; r < grid.length; r += 1) {
    const line = grid[r] || [];
    const numbers = [...new Set(invoiceCols.map(i => ourNumber(line[i])).filter(Boolean))];
    const amount = col.amount >= 0 ? toNumber(line[col.amount]) : null;
    if (!numbers.length || amount === null || amount <= 0) continue;          // blank / template lines
    let rate = col.rate >= 0 ? toNumber(line[col.rate]) : null;
    if (rate !== null && rate > 0 && rate <= 1) rate = Math.round(rate * 1000000) / 10000;   // 0.091 -> 9.1
    // The workbook costs some customers from other dates (e.g. LC bills from 17 Nov and 29 Sep). Recover them
    // from the file's own figures: discount date = due date - early days; benefit-from = payment date - the
    // days implied by its INV benefit.
    const dueIso = col.due >= 0 ? toIsoDate(line[col.due]) : null;
    const earlyDays = col.early >= 0 ? toNumber(line[col.early]) : null;
    const delayRaw = col.delay >= 0 ? toNumber(line[col.delay]) : null;
    const invBenefit = col.invBenefit >= 0 ? toNumber(line[col.invBenefit]) : null;
    const shift = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
    let discDate = null; let benefitFrom = null;
    if (dueIso && earlyDays !== null && Number.isInteger(earlyDays)) discDate = shift(dueIso, -earlyDays);
    const fileDiscDate = col.discDate >= 0 ? toIsoDate(line[col.discDate]) : null;       // C2FO early_payment_sent / LC negotiation date
    if (fileDiscDate) discDate = fileDiscDate;
    else if (!discDate && dueIso && col.daysEarly >= 0 && Number.isInteger(toNumber(line[col.daysEarly]))) discDate = shift(dueIso, -toNumber(line[col.daysEarly]));
    if (dueIso && invBenefit !== null && invBenefit > 0) {
      const days = Math.round((invBenefit * 365) / (amount * (roiRate / 100)));
      if (days > 0 && Math.abs((amount * (roiRate / 100) * days) / 365 - invBenefit) <= Math.max(2, invBenefit * 0.002)) {
        benefitFrom = shift(dueIso, (delayRaw || 0) - days);
      }
    }
    rows.push({
      kind, discDate, benefitFrom,
      customer: col.customer >= 0 ? String(line[col.customer] ?? '').trim() || null : null,
      invoiceNumber: numbers.join('|'),
      amount,
      dueDate: col.due >= 0 ? toIsoDate(line[col.due]) : null,
      rate: rate && rate > 0 ? rate : null,
      delayDays: col.delay >= 0 ? toNumber(line[col.delay]) : null,
    });
  }
  return { rows, sheetName: chosen.name, kind };
}
