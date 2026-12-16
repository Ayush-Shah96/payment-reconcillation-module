/* "Review day": the day's updates as a table, and the draft email to the team lead. */
import { buildEml, downloadEml, markedToHtml } from './email';
import { shortName, fmtDate, lineValue, freightFrom } from './util';

export const COLUMNS = [
  { key: 'date', label: 'Date' },
  { key: 'customer', label: 'Customer' },
  { key: 'status', label: 'Status' },
  { key: 'product', label: 'Product' },
  { key: 'qty', label: 'MT', num: true },
  { key: 'rate', label: '₹/kg', num: true },
  { key: 'deliver', label: 'Dispatch' },
  { key: 'freight', label: 'Freight' },
  { key: 'value', label: 'Value (Cr)', num: true },
];

export const DEFAULT_REPORT_TEMPLATE = {
  subject: 'Day report: {name} – {date}',
  body: 'Dear {lead},\n\nPlease find my sales update for {date}.\n\nOffered: {offered}\nSold: {sold}\nTotal quantity sold: {mt} MT\nTotal value: Rs {value} Cr\n\n{table}\n\nRegards,\n{name}',
};

const blank = (v) => v === null || v === undefined || v === '';

/* One row per sold line, then one per customer who was only offered. Sold boxes left empty are marked missing. */
export function reportRows(offers) {
  const ordered = [...offers.filter((o) => o.sold), ...offers.filter((o) => !o.sold)];
  return ordered.flatMap((o) => (o.lines.length ? o.lines : [null]).map((l, i) => {
    const base = {
      id: `${o.id}-${i}`, date: fmtDate(o.entry_date), customer: shortName(o.customer),
      status: l ? 'Sold' : 'Offered', missing: [],
    };
    if (!l) return { ...base, product: '', qty: '', rate: '', deliver: '', freight: '', value: '' };
    const missing = ['product', 'qty', 'rate', 'deliver', 'freight'].filter((k) => blank(l[k]));
    return {
      ...base,
      product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '', deliver: l.deliver || '',
      freight: freightFrom(l.freight),
      value: missing.includes('qty') || missing.includes('rate') ? '' : lineValue(l.qty, l.rate).toFixed(3),
      missing,
    };
  }));
}

export function reportTotals(offers) {
  const sold = offers.filter((o) => o.sold);
  const lines = sold.flatMap((o) => o.lines);
  return {
    offered: offers.length,
    sold: sold.length,
    mt: Number(lines.reduce((s, l) => s + (Number(l.qty) || 0), 0).toFixed(2)),
    value: lines.reduce((s, l) => s + lineValue(l.qty, l.rate), 0).toFixed(3),
  };
}

const cell = (row, key) => (row[key] === '' ? '—' : String(row[key]));

/* Plain text version, for phones and for mail programs that do not show HTML. */
function textTable(rows) {
  if (!rows.length) return 'No offers today.';
  return rows.map((r, i) => {
    const head = `${i + 1}. ${r.date} | ${r.customer} | ${r.status}`;
    if (r.status !== 'Sold') return head;
    return `${head} | ${cell(r, 'product')} | ${cell(r, 'qty')} MT @ Rs ${cell(r, 'rate')}/kg | `
      + `Dispatch: ${cell(r, 'deliver')} | Freight: ${cell(r, 'freight')} | Value: ${cell(r, 'value')} Cr`;
  }).join('\n');
}

function htmlTable(rows) {
  if (!rows.length) return 'No offers today.';
  const td = (content, c, extra = '') => `<td style="border:1px solid #c9ced8;padding:4px 8px;text-align:${c.num ? 'right' : 'left'};${extra}">${content}</td>`;
  const head = COLUMNS.map((c) => td(markedToHtml(c.label), c, 'background:#ecebe7;font-weight:bold;')).join('');
  const body = rows.map((r) => `<tr>${COLUMNS.map((c) => td(markedToHtml(cell(r, c.key)), c)).join('')}</tr>`).join('');
  return `<table style="border-collapse:collapse;font-size:10pt"><tr>${head}</tr>${body}</table>`;
}

/** Fill the template. Returns the subject, the plain text body and the HTML body (with a real table). */
export function buildDayReport({ template, lead, name, offers, todayIso }) {
  const rows = reportRows(offers);
  const map = { ...reportTotals(offers), lead: String(lead || '').trim() || 'Sir/Madam', name, date: fmtDate(todayIso) };
  const fill = (s) => String(s || '').replace(/\{(\w+)\}/g, (m, k) => (k in map ? String(map[k]) : m));
  const parts = String(template.body || '').split('{table}');
  const inner = parts.map((p) => markedToHtml(fill(p))).join(htmlTable(rows));
  return {
    subject: fill(template.subject),
    text: parts.map(fill).join(textTable(rows)),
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
