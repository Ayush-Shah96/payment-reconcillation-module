/* "Review day": the day's updates as a table, and the draft email to the team lead. */
import { buildEml, downloadEml, markedToHtml } from './email';
import { withoutSignoff } from './offerFormats';
import { shortName, fmtDate, lineValue, freightFrom, offeredItems } from './util';

export const COLUMNS = [
  { key: 'date', label: 'Date' },
  { key: 'customer', label: 'Customer' },
  { key: 'status', label: 'Status' },
  { key: 'product', label: 'Product' },
  { key: 'qty', label: 'MT', num: true },
  { key: 'rate', label: '₹/kg', num: true },
  { key: 'freight', label: 'Freight', num: true },
  { key: 'total', label: 'Total Price (₹/kg)', num: true },
  { key: 'deliver', label: 'Dispatch' },
  { key: 'value', label: 'Value (Cr)', num: true },
];

export const DEFAULT_REPORT_TEMPLATE = {
  subject: 'Day report: {name} – {date}',
  body: 'Dear {lead},\n\nPlease find my sales update for {date}.\n\nOffered: {offered}\nSold: {sold}\nTotal quantity sold: {mt} MT\nTotal value: Rs {value} Cr\n\n{table}\n\n{offers}',
};

const blank = (v) => v === null || v === undefined || v === '';

/** Base freight in ₹/kg when it is a number ("E" = ex, counts as 0). */
export const freightNum = (f) => { const n = Number(String(f ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };
/** Total price value of a sold line in ₹ crore: (₹/kg + base freight) x quantity. */
export const lineTotal = (qty, rate, freight) => lineValue(qty, (Number(rate) || 0) + freightNum(freight));

/* One row per sold line, then one per chemical that was offered and not sold. Sold boxes left empty are marked missing. */
export function reportRows(offers) {
  const base = (o, key, status) => ({
    id: `${o.id}-${key}`, date: fmtDate(o.entry_date), customer: shortName(o.customer),
    offerId: o.id, customerId: o.customer_id, status, missing: [],
  });
  const filled = (l) => ({
    product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '', deliver: l.deliver || l.from || '',
    freight: l.freight ?? '', freightShown: freightFrom(l.freight),
    total: blank(l.rate) ? '' : String(Number(((Number(l.rate) || 0) + freightNum(l.freight)).toFixed(2))),
  });
  const sold = offers.flatMap((o) => (o.lines || []).map((l, i) => {
    const missing = ['product', 'qty', 'rate'].filter((k) => blank(l[k]));
    return {
      ...base(o, `s${i}`, 'Sold'), ...filled(l), lineIndex: i, missing,
      value: missing.includes('qty') || missing.includes('rate') ? '' : lineTotal(l.qty, l.rate, l.freight).toFixed(3),
    };
  }));
  const offered = offers.flatMap((o) => {
    const open = offeredItems(o).map((x, itemIndex) => ({ x, itemIndex })).filter(({ x }) => !x.sold);
    if (!open.length) return o.sold ? [] : [{ ...base(o, 'o', 'Offered'), product: '', qty: '', rate: '', deliver: '', freight: '', total: '', value: '' }];
    return open.map(({ x, itemIndex }) => ({ ...base(o, `o${itemIndex}`, 'Offered'), ...filled(x), itemIndex, value: blank(x.qty) || blank(x.rate) ? '' : lineTotal(x.qty, x.rate, x.freight).toFixed(3) }));
  });
  return [...sold, ...offered];
}

/* Each chemical offered to a customer counts as one offer. */
export function reportTotals(offers) {
  const lines = offers.filter((o) => o.sold).flatMap((o) => o.lines);
  return {
    offered: offers.reduce((t, o) => t + (o.offer_count || 1), 0),
    sold: offers.reduce((t, o) => t + (o.sold_count || 0), 0),
    mt: Number(lines.reduce((s, l) => s + (Number(l.qty) || 0), 0).toFixed(2)),
    value: lines.reduce((s, l) => s + lineTotal(l.qty, l.rate, l.freight), 0).toFixed(3),
  };
}

const cell = (row, key) => (row[key] === '' ? '—' : String(row[key]));
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* Chemicals offered today and not (yet) bought, one row each: their own section, below the sales. */
export function offersSentRows(offers) {
  return offers.flatMap((o) => {
    const row = { customer: shortName(o.customer), format: o.quote?.deal_type || '' };
    const open = offeredItems(o).filter((i) => !i.sold);
    if (!open.length) return o.sold ? [] : [{ ...row, products: '' }];
    return open.map((i) => ({ ...row, products: [i.product, i.qty && `${i.qty} MT`, i.rate && `Rs ${i.rate}/kg`].filter(Boolean).join(' ') }));
  });
}

/* Plain text version, for phones and for mail programs that do not show HTML. */
function textTable(rows) {
  if (!rows.length) return 'No sales today.';
  return rows.map((r, i) => {
    const head = `${i + 1}. ${r.date} | ${r.customer} | ${r.status}`;
    if (r.status !== 'Sold') return head;
    return `${head} | ${cell(r, 'product')} | ${cell(r, 'qty')} MT @ Rs ${cell(r, 'rate')}/kg | `
      + `Freight: ${r.freightShown || '—'} | Total Rs ${cell(r, 'total')}/kg | Dispatch: ${cell(r, 'deliver')} | Value: ${cell(r, 'value')} Cr`;
  }).join('\n');
}

function htmlTable(rows) {
  if (!rows.length) return 'No sales today.';
  const td = (content, c, extra = '') => `<td style="border:1px solid #c9ced8;padding:4px 8px;text-align:${c.num ? 'right' : 'left'};${extra}">${content}</td>`;
  const head = COLUMNS.map((c) => td(markedToHtml(c.label), c, 'background:#ecebe7;font-weight:bold;')).join('');
  const body = rows.map((r) => `<tr>${COLUMNS.map((c) => td(markedToHtml(c.key === 'freight' && r.freightShown ? r.freightShown : cell(r, c.key)), c)).join('')}</tr>`).join('');
  return `<table style="border-collapse:collapse;font-size:10pt"><tr>${head}</tr>${body}</table>`;
}

function offersText(list) {
  if (!list.length) return '';
  return `Offers sent, not sold yet (${list.length}):\n${list.map((r, i) => `${i + 1}. ${r.customer}${r.products ? ` – ${r.products}` : ''}`).join('\n')}`;
}

function offersHtml(list) {
  if (!list.length) return '';
  const td = 'border:1px solid #c9ced8;padding:4px 8px;text-align:left;';
  const head = ['#', 'Customer', 'Offer'].map((h) => `<td style="${td}background:#ecebe7;font-weight:bold;">${h}</td>`).join('');
  const body = list.map((r, i) => `<tr><td style="${td}">${i + 1}</td><td style="${td}">${esc(r.customer)}</td><td style="${td}">${esc(r.products) || '—'}</td></tr>`).join('');
  return `<p style="margin:14px 0 4px"><b>Offers sent, not sold yet (${list.length})</b></p><table style="border-collapse:collapse;font-size:10pt"><tr>${head}</tr>${body}</table>`;
}

/** Fill the template. The sales table holds sold lines only; the offers sent go in their own section
 *  below it ({offers}, added right after the table when an older saved template does not have it). */
export function buildDayReport({ template, lead, name, offers, todayIso }) {
  const rows = reportRows(offers).filter((r) => r.status === 'Sold');
  const sent = offersSentRows(offers);
  const map = { ...reportTotals(offers), lead: String(lead || '').trim() || 'Sir/Madam', name, date: fmtDate(todayIso) };
  const fill = (s) => String(s || '').replace(/\{(\w+)\}/g, (m, k) => (k in map ? String(map[k]) : m));
  let body = withoutSignoff(template.body);
  if (!body.includes('{offers}')) body = body.includes('{table}') ? body.replace('{table}', '{table}\n\n{offers}') : `${body}\n\n{offers}`;
  const split = (b) => b.split(/(\{table\}|\{offers\})/);
  const pieces = split(body);
  const inner = pieces.map((p) => (p === '{table}' ? htmlTable(rows) : p === '{offers}' ? offersHtml(sent) : markedToHtml(fill(p)))).join('');
  const text = pieces.map((p) => (p === '{table}' ? textTable(rows) : p === '{offers}' ? offersText(sent) : fill(p))).join('').replace(/\n{3,}/g, '\n\n');
  return {
    subject: fill(template.subject),
    text,
    html: `<html><body style="font-family:Calibri,Arial,sans-serif;font-size:11pt">${inner}</body></html>`,
  };
}

export function downloadDayDraft({ to, cc, report, name, todayIso }) {
  const safe = `${name} - ${todayIso}`.replace(/[\\/:*?"<>|]/g, '');
  downloadEml(`Day report - ${safe}.eml`, buildEml({ to, cc, subject: report.subject, text: report.text, html: report.html }));
}

/* The team lead's address and the person's own wording are remembered on this device, per user. */
const storeKey = (uid) => `c9-sales-report-${uid}`;
const DEFAULTS = { to: '', cc: '', lead: '', ...DEFAULT_REPORT_TEMPLATE };

export function loadReportSettings(uid) {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(storeKey(uid))) }; } catch { return { ...DEFAULTS }; }
}

export function saveReportSettings(uid, settings) {
  try { localStorage.setItem(storeKey(uid), JSON.stringify(settings)); } catch { /* private mode */ }
}
