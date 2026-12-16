/* Offer formats: a format (built-in or admin-edited) is filled here, like the Dashboard EmailModal fills its templates.
   {{TOKENS}} are replaced; {{EACH_ITEM}}...{{/EACH_ITEM}} repeats for every product; {{OFFER_TABLE}} becomes a table
   (only formats that have a table use it); [b] [u] [red] [hl] style the text. Typed values are wrapped in marks so the
   preview can highlight them; the downloaded email is clean, as the team's own emails are. */
import { validityText } from './util';

export const OPEN = '\u0001';
export const CLOSE = '\u0002';
const mark = (v) => `${OPEN}${v}${CLOSE}`;

export const plain = (s) => String(s)
  .replace(/\|\^(.*)\|/g, '$1')
  .replace(/[\u0001\u0002]/g, '')
  .replace(/\[ph\]([\s\S]*?)\[\/ph\]/g, '[$1]')
  .replace(/\[\/?(?:b|u|red|hl)\]/g, '');

/* The red [bracket] placeholders. Other square brackets in a format are ordinary text. */
export const PLACEHOLDERS = ['product', 'qty', 'rate', 'payment terms', 'location from', 'location to', 'location', 'tanker size',
  'rate + freight', 'freight', 'delivery', 'place', 'validity', 'contact', 'PRODUCT', 'PLACE'];
export const PLACEHOLDER_SOURCE = `\\[(?:${PLACEHOLDERS.map((p) => p.replace(/[+]/g, '\\+')).join('|')})\\]`;

export const TOKEN_HELP = [
  ['{{CUSTOMER_NAME}}', 'Customer name'], ['{{CUSTOMER_CODE}}', 'First word, capitals (for subjects)'],
  ['{{SALUTATION}}', 'Contact name, or "Team <customer>"'], ['{{CONTACT}}', 'Contact name, or "Sir"'],
  ['{{PRODUCTS}}', 'Product names'], ['{{PRODUCTS_UPPER}}', 'Product names in capitals'],
  ['{{LOCATION_FROM}}', 'Dispatch / delivered from'], ['{{LOCATION_TO}}', 'Delivered to'],
  ['{{LOCATION_FROM_UPPER}}', 'From, capitals'], ['{{LOCATION_TO_UPPER}}', 'To, capitals'], ['{{LOCATIONS}}', 'Locations typed in the table rows'],
  ['{{PAYMENT_TERMS}}', 'Payment terms'], ['{{DELIVERY}}', 'Delivery'], ['{{VALIDITY}}', 'Offer validity'],
  ['{{OFFER_TABLE}}', 'A table (columns chosen below)'], ['{{NOTES}}', 'Extra note typed by the salesperson'],
  ['{{EACH_ITEM}}', 'Start of a block repeated per product'], ['{{/EACH_ITEM}}', 'End of that block'],
  ['{{ITEM}}', 'Product (with its note)'], ['{{ITEM_RATE}}', 'Rate'], ['{{ITEM_QTY}}', 'Quantity'], ['{{ITEM_QTY_FULL}}', 'Quantity / To be discussed / As per mutual understanding'],
  ['{{ITEM_QTY_TBD}}', 'Quantity - To be discussed'], ['{{ITEM_FROM}}', 'Product’s port / dispatch point'], ['{{ITEM_NOTE}}', 'Note on the product'],
  ['{{INPUT:Label=default}}', 'A box for the salesperson'],
  ['{{REASON}}', 'Withdrawal reason'], ['{{OFFERED_AT}}', 'When the offer was sent'],
  ['{{SALESPERSON}}', 'Salesperson name'], ['{{DATE}}', 'Today'], ['{{SIGNATURE}}', 'Signature'],
  ['[b]..[/b]', 'Bold'], ['[u]..[/u]', 'Underline'], ['[red]..[/red]', 'Red'], ['[hl]..[/hl]', 'Yellow highlight'],
];

const up = (s) => String(s || '').toUpperCase();
const title = (s) => String(s || '').toLowerCase().replace(/(^|\s)\S/g, (m) => m.toUpperCase());
const first = (name) => String(name || '').split(/[\s(,.-]+/)[0] || name;
const uniq = (a) => [...new Set(a.filter(Boolean).map((x) => String(x).trim()).filter(Boolean))];
const num = (v) => (String(v ?? '').trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/* Boxes a format asks the salesperson for: {{INPUT:Label=default}} */
export function inputFields(format) {
  const src = `${format?.subject || ''}\n${format?.body || ''}\n${format?.caption || ''}`;
  const out = [];
  const re = /\{\{INPUT:([^}=]+?)(?:=([^}]*))?\}\}/g;
  let m;
  while ((m = re.exec(src))) if (!out.some((o) => o.label === m[1].trim())) out.push({ label: m[1].trim(), def: m[2] || '' });
  return out;
}

export function validityPhrase(validity, todayIso) {
  if (!validity) return '[validity]';
  if (validity.mode === 'time') return validityText(validity, todayIso);
  const h = Number(validity.hours);
  if (!(h > 0)) return '[validity]';
  const dur = h < 1 ? `${Math.round(h * 60)} minutes` : `${h} hour${h === 1 ? '' : 's'}`;
  return `for ${dur} from the time of sending of this offer`;
}

function cellFor(col, row, c) {
  const { form, format, vPhrase, payText } = c;
  const typed = (v, blank) => (v ? mark(v) : blank);
  const fromOf = row.from || form.deliver;
  switch (col) {
    case 'item': return typed(row.product, '[product]');
    case 'qty': return row.qty ? mark(`${row.qty} MT`) : 'To be discussed';
    case 'rate': return typed(row.rate, '[rate]');
    case 'loc_from': case 'loc_ex': return typed(fromOf, '[location from]');
    case 'loc_to': return typed(form.deliverTo, '[location to]');
    case 'delivery': return typed(form.delivery, c.deliveryDefault || '[delivery]');
    case 'payment': return payText ? mark(payText) : '[payment terms]';
    case 'validity': return mark(vPhrase);
    case 'tanker': return typed(row.tanker, '[tanker size]');
    case 'qty_req': return row.qty ? mark(`${row.qty} MT`) : 'To Be Discussed - As per mutual Understanding';
    case 'location': return typed(row.location, '[location]');
    case 'basic_ltr': return row.rate ? mark(`Rs. ${row.rate}/-`) : '[rate]';
    case 'freight_ltr': return row.freight ? mark(`Rs. ${row.freight}/-`) : '[freight]';
    case 'delivered_ltr': {
      const a = num(row.rate); const b = num(row.freight);
      if (a === null || b === null) return '[rate + freight]';
      const where = row.city || row.location;
      return mark(`Rs. ${(a + b).toFixed(2)}/- Delivered${where ? ` to ${where}` : ''}${fromOf ? ` from ${fromOf}` : ''}`);
    }
    default: return '';
  }
}

/* Pipe table: caption lines are |^text|, then the header, a rule and the rows. Columns are padded so plain text lines up. */
export function pipeTable(headers, rows, captionLines = []) {
  const w = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => plain(r[i]).length)));
  const line = (cells) => `| ${cells.map((x, i) => x + ' '.repeat(Math.max(0, w[i] - plain(x).length))).join(' | ')} |`;
  return [...captionLines.map((l) => `|^${l}|`), line(headers), `|${w.map((n) => '-'.repeat(n + 2)).join('|')}|`, ...rows.map(line)].join('\n');
}

export function renderFormat(format, c) { // eslint-disable-line no-param-reassign
  const { customer, items, form, user, signature, offeredAt, columns } = c;
  const list = items.length ? items : [{ product: '', qty: '', rate: '' }];
  const vPhrase = validityPhrase(c.validity, c.todayIso);
  c = { ...c, payText: c.payText || format.payment || '' };
  const ctx = { ...c, format, vPhrase };
  const extra = form.extra || {};
  const names = uniq(list.map((i) => i.product));
  const froms = uniq([...list.map((i) => i.from), form.deliver]);
  const locs = uniq(list.map((i) => i.location));
  const loc = (v, blank) => (v ? mark(v) : blank);
  const contact = form.contact && form.contact !== 'Sir/Madam' ? form.contact : '';

  const global = {
    CUSTOMER_NAME: customer.name,
    CUSTOMER_CODE: up(first(customer.name)),
    CONTACT: contact || 'Sir',
    SALUTATION: contact || `Team ${title(first(customer.name))}`,
    PRODUCTS: names.length ? names.map(mark).join(', ') : '[product]',
    PRODUCTS_UPPER: names.length ? up(names.join(' / ')) : '[PRODUCT]',
    LOCATION_FROM: froms.length ? froms.map(mark).join(' / ') : '[location from]',
    LOCATION_TO: loc(form.deliverTo, '[location to]'),
    LOCATION_FROM_UPPER: froms.length ? up(froms.join(' / ')) : '[PLACE]',
    LOCATION_TO_UPPER: form.deliverTo ? up(form.deliverTo) : '[PLACE]',
    LOCATIONS: locs.length ? locs.map(mark).join(', ') : '[location]',
    PAYMENT_TERMS: c.payText ? mark(c.payText) : '[payment terms]',
    VALIDITY: mark(vPhrase),
    NOTES: form.notes ? `\n${form.notes}\n` : '',
    REASON: form.reason ? `\nReason: ${form.reason}\n` : '',
    OFFERED_AT: offeredAt || 'earlier today',
    SALESPERSON: user.name,
    DATE: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
    SIGNATURE: signature,
  };
  const simple = (s, map) => String(s || '').replace(/\{\{\s*([A-Z_]+)\s*\}\}/g, (m, k) => (k in map ? map[k] : m));
  const inputs = (s) => String(s || '').replace(/\{\{INPUT:([^}=]+?)(?:=([^}]*))?\}\}/g, (m, label, def) => {
    const v = extra[label.trim()] !== undefined && extra[label.trim()] !== '' ? extra[label.trim()] : (def || '');
    return v ? mark(v) : `[ph]${label.trim()}[/ph]`;
  });

  global.DELIVERY = form.delivery ? mark(form.delivery) : simple(format.delivery, global) || '[delivery]';
  ctx.deliveryDefault = simple(format.delivery, global);

  const headers = (format.columns || []).map((k) => columns?.[k] || k);
  const captionLines = String(format.caption || '').split('\n').filter(Boolean).map((l) => simple(inputs(l), global));
  global.OFFER_TABLE = (format.columns || []).length
    ? pipeTable(headers, list.map((r) => format.columns.map((k) => cellFor(k, r, ctx))), captionLines)
    : '';

  const each = (s) => String(s || '').replace(/\{\{EACH_ITEM\}\}([\s\S]*?)\{\{\/EACH_ITEM\}\}/g, (m, block) => list.map((r) => {
    const q = r.qty ? mark(`${r.qty} MT`) : '';
    const row = {
      ITEM: (r.product ? mark(r.product) : '[product]') + (r.note ? ` - ${mark(r.note)}` : ''),
      ITEM_NOTE: r.note ? mark(r.note) : '',
      ITEM_RATE: r.rate ? mark(r.rate) : '[rate]',
      ITEM_QTY: q || 'To be discussed',
      ITEM_QTY_FULL: q ? `${q} / To be discussed / As Per Mutual understanding` : 'To be discussed / As Per Mutual understanding',
      ITEM_QTY_TBD: q ? `${q} - To be discussed` : 'To be discussed',
      ITEM_FROM: (r.from || form.deliver) ? mark(r.from || form.deliver) : '[location from]',
    };
    return simple(block, { ...global, ...row });
  }).join(''));

  const fill = (s) => simple(inputs(each(s)), global).replace(/\n{3,}/g, '\n\n');
  return { subject: plain(fill(format.subject)).replace(/\n+/g, ' '), subjectMarked: fill(format.subject), body: fill(format.body) };
}

export function blankFields(markedText) {
  const found = [];
  const add = (n) => { if (!found.includes(n)) found.push(n); };
  let m;
  const re = new RegExp(PLACEHOLDER_SOURCE, 'g');
  while ((m = re.exec(markedText))) add(m[0].slice(1, -1).toLowerCase());
  const ph = /\[ph\]([\s\S]*?)\[\/ph\]/g;
  while ((m = ph.exec(markedText))) add(m[1].toLowerCase());
  return found;
}

/* Marked text -> blocks: ordinary text and pipe tables. */
export function splitBlocks(marked) {
  const lines = String(marked).split('\n');
  const isTable = (l) => /^\|.*\|$/.test(l.trim());
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    if (isTable(lines[i])) {
      const t = [];
      while (i < lines.length && isTable(lines[i])) { t.push(lines[i].trim()); i += 1; }
      const cells = (l) => l.slice(1, -1).split('|').map((x) => x.trim());
      const captions = t.filter((l) => l.startsWith('|^')).map((l) => l.slice(2, -1).trim());
      const rows = t.filter((l) => !l.startsWith('|^') && !/^\|[-|\s]+\|$/.test(l)).map(cells);
      blocks.push({ table: { captions, head: rows[0], rows: rows.slice(1) } });
    } else {
      const text = [];
      while (i < lines.length && !isTable(lines[i])) { text.push(lines[i]); i += 1; }
      blocks.push({ text: text.join('\n') });
    }
  }
  return blocks;
}

/* ---- HTML for the preview (highlight = true) and for the downloaded email (clean) ---- */
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const TAGS = { b: ['<b>', '</b>'], u: ['<u>', '</u>'], red: ['<span style="color:#c00000">', '</span>'], hl: ['<span style="background:#ffff00">', '</span>'] };
const RED = 'color:#c0392b;font-weight:600';

export function richHtml(marked, highlight = false) {
  let h = escapeHtml(marked);
  h = h.replace(/\[ph\]([\s\S]*?)\[\/ph\]/g, (m, x) => `<span style="${RED}">[${x}]</span>`);
  h = h.replace(/\[(\/?)(b|u|red|hl)\]/g, (m, close, t) => TAGS[t][close ? 1 : 0]);
  h = h.replace(new RegExp(PLACEHOLDER_SOURCE, 'g'), (m) => `<span style="${RED}">${m}</span>`);
  h = highlight
    ? h.replace(/\u0001/g, '<b style="color:#1b3c8c"><i>').replace(/\u0002/g, '</i></b>')
    : h.replace(/[\u0001\u0002]/g, '');
  return h;
}

export function markedToHtml(marked, highlight = false) {
  const cell = 'border:1px solid #000;padding:4px 8px;vertical-align:middle;text-align:center';
  return splitBlocks(marked).map((b) => {
    if (!b.table) return richHtml(b.text, highlight).replace(/\n/g, '<br>');
    const t = b.table;
    const cap = t.captions.length ? `<tr><td colspan="${t.head.length}" style="${cell};text-align:left;font-weight:bold">${t.captions.map((x) => richHtml(x, highlight)).join('<br>')}</td></tr>` : '';
    const head = t.head.map((h) => `<td style="${cell};text-align:left;font-weight:bold">${richHtml(h, highlight)}</td>`).join('');
    const rows = t.rows.map((r) => `<tr>${r.map((c) => `<td style="${cell}">${richHtml(c, highlight)}</td>`).join('')}</tr>`).join('');
    return `<table style="border-collapse:collapse;border:1px solid #000;font-family:Calibri,Arial,sans-serif;font-size:11pt;margin:8px 0">${cap}<tr>${head}</tr>${rows}</table>`;
  }).join('').replace(/<br>(<table)/g, '$1').replace(/(<\/table>)<br>/g, '$1');
}
