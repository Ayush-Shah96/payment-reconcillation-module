/* Offer formats: a format (built-in or admin-edited) is filled here, like the Dashboard EmailModal fills its templates.
   {{TOKENS}} are replaced; {{EACH_ITEM}}...{{/EACH_ITEM}} repeats for every product; {{OFFER_TABLE}} becomes a table
   (only formats that have a table use it); [b] [u] [red] [hl] style the text. Typed values are wrapped in marks so the
   preview can highlight them; the downloaded email is clean, as the team's own emails are. */
import { validityText, densityFor } from './util';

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
  'rate + freight', 'freight', 'delivery', 'place', 'validity', 'contact', 'density', 'PRODUCT', 'PLACE'];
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
  ['{{ITEM_QTY_TBD}}', 'Quantity typed, else To be discussed'], ['{{ITEM_FREIGHT}}', 'Freight (Rs/Kg), the transport charge'], ['{{ITEM_FROM}}', 'Product’s port / dispatch point'], ['{{ITEM_DELIVERY}}', 'Product’s delivery (own text, else the format default)'],
  ['{{SPECIFIC_GRAVITY}}', 'Density of the products (kg per litre)'], ['{{ANY_QTY}}', 'Has a value when any product has a quantity (use with IF)'], ['{{MULTI}}', 'Has a value when there is more than one product (use with IF, for the lines between products)'], ['{{ITEM_NOTE}}', 'Note on the product'],
  ['{{INPUT:Label=default}}', 'A box for the salesperson'],
  ['{{REASON}}', 'Withdrawal reason'], ['{{OFFERED_AT}}', 'When the offer was sent'],
  ['{{SALESPERSON}}', 'Salesperson name'], ['{{DATE}}', 'Today'],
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

/* ---- Only what the salesperson gave goes into the email ----
   {{IF:A,!B}}..{{/IF}} keeps the part only when A has a value and B has none.
   A line holding an optional token (location, payment terms, delivery, quantity, a box ...) with no value is dropped,
   unless the same line carries something required (product, rate, validity), then only the empty token vanishes. */
export const OPTIONAL_TOKENS = new Set(['LOCATION_FROM', 'LOCATION_TO', 'LOCATION_FROM_UPPER', 'LOCATION_TO_UPPER', 'LOCATIONS', 'PAYMENT_TERMS', 'DELIVERY',
  'ITEM_NOTE', 'ITEM_QTY', 'ITEM_QTY_FULL', 'ITEM_QTY_TBD', 'ITEM_FROM', 'ITEM_DELIVERY', 'ITEM_FREIGHT', 'SPECIFIC_GRAVITY']);
const REQUIRED_RE = /\{\{\s*(?:ITEM|ITEM_RATE|PRODUCTS|PRODUCTS_UPPER|CUSTOMER_NAME|CUSTOMER_CODE|SALUTATION|CONTACT|VALIDITY|OFFERED_AT|OFFER_TABLE)\s*\}\}/;
export const isBlank = (v) => v === undefined || v === null || String(v).replace(/[\u0001\u0002\s]/g, '') === '';

export function applyIf(s, map, inputVal = () => '') {
  return String(s || '').replace(/\{\{IF:([^}]+)\}\}([\s\S]*?)\{\{\/IF\}\}/g, (m, cond, inner) => (cond.split(',').every((raw) => {
    let c = raw.trim();
    const neg = c.startsWith('!');
    if (neg) c = c.slice(1);
    const has = !isBlank(c.startsWith('INPUT:') ? inputVal(c.slice(6)) : map[c]);
    return neg ? !has : has;
  }) ? inner : ''));
}

export function dropBlankLines(s, map, inputVal = () => '') {
  return String(s || '').split('\n').filter((line) => {
    const toks = [...line.matchAll(/\{\{\s*([A-Z_]+)\s*\}\}/g)].map((m) => m[1]).filter((k) => OPTIONAL_TOKENS.has(k));
    const boxes = [...line.matchAll(/\{\{INPUT:([^}=]+?)(?:=([^}]*))?\}\}/g)];
    const blank = toks.some((k) => isBlank(map[k])) || boxes.some((m) => isBlank(inputVal(m[1].trim(), m[2])));
    return !blank || REQUIRED_RE.test(line);
  }).join('\n');
}

const tidy = (s) => String(s || '').replace(/\(\s*\)/g, '').replace(/[ \t]+([,.;])/g, '$1').replace(/Ex-\s*(?=[,.\n]|$)/g, '');
const OPTIONAL_COLUMNS = new Set(['loc_from', 'loc_ex', 'loc_to', 'location', 'tanker', 'freight_ltr', 'delivered_ltr', 'delivery', 'payment']);

const densityOf = (row) => (num(row.density) !== null && Number(row.density) > 0 ? Number(row.density) : densityFor(row.product));

function cellFor(col, row, c) {
  const { form, format, vPhrase, payText } = c;
  const typed = (v, blank) => (v ? mark(v) : blank);
  const fromOf = row.from || form.deliver;
  switch (col) {
    case 'item': return typed(row.product, '[product]');
    case 'qty': return row.qty ? mark(`${row.qty} MT`) : 'To be discussed';
    case 'rate': return typed(row.rate, '[rate]');
    case 'loc_from': case 'loc_ex': return typed(fromOf, '');
    case 'loc_to': return typed(form.deliverTo, '');
    case 'delivery': return typed(form.delivery, c.deliveryDefault || '');
    case 'payment': return payText ? mark(payText) : '';
    case 'validity': return mark(vPhrase);
    case 'tanker': return typed(row.tanker, '');
    case 'qty_req': return row.qty ? mark(`${row.qty} MT`) : 'To Be Discussed - As per mutual Understanding';
    case 'location': return typed(row.location, '');
    // Rates and freight are typed per KG; the table shows them per LITRE (x density).
    case 'basic_ltr': {
      const d = densityOf(row);
      if (!row.rate) return '[rate]';
      return d === null ? '[density]' : mark(`Rs. ${(Math.round((Number(row.rate) * d + Number.EPSILON) * 100) / 100).toFixed(2)}/-`);
    }
    case 'freight_ltr': {
      const d = densityOf(row);
      if (!row.freight) return '';
      return d === null ? '[density]' : mark(`Rs. ${(Math.round((Number(row.freight) * d + Number.EPSILON) * 100) / 100).toFixed(2)}/-`);
    }
    case 'delivered_ltr': {
      const d = densityOf(row);
      const a = num(row.rate); const b = num(row.freight);
      if (a === null || b === null) return '';
      if (d === null) return '[density]';
      const where = row.city || row.location;
      const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;   // add the two printed figures so the table always adds up
      return mark(`Rs. ${(r2(a * d) + r2(b * d)).toFixed(2)}/- Delivered${where ? ` to ${where}` : ''}${fromOf ? ` from ${fromOf}` : ''}`);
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

/* The BT order always has a Freight line, also in a copy of the format an administrator saved before freight existed. */
export function withFreightLine(format) {
  const body = String(format?.body || '');
  if (format?.key !== 'bt' || body.includes('{{ITEM_FREIGHT}}')) return format;
  return { ...format, body: body.replace(/^.*\{\{ITEM_RATE\}\}.*$/m, (line) => `${line}\nFreight : @Rs.{{ITEM_FREIGHT}}/Kg`) };
}

/* A copy of Delivered saved by an administrator may still hide the Quantity line when no quantity is typed. */
export function withQuantityLine(format) {
  const body = String(format?.body || '');
  return { ...format, body: body.replace(/\{\{IF:ITEM_QTY\}\}(Quantity\s*:\s*\{\{ITEM_QTY_TBD\}\}\n?)\{\{\/IF\}\}/g, '$1') };
}

/* The BT order can name where the material is delivered to, also in a copy saved by an administrator. The line is left out
   when nothing is typed. */
export function withDeliveredTo(format) {
  const body = String(format?.body || '');
  if (format?.key !== 'bt' || /\{\{LOCATION_TO(_UPPER)?\}\}/.test(body)) return format;
  const line = 'Delivered to : {{LOCATION_TO}}';
  for (const re of [/^.*\{\{DELIVERY\}\}.*$/m, /^.*\{\{PAYMENT_TERMS\}\}.*$/m]) {
    if (re.test(body)) return { ...format, body: body.replace(re, (m) => (re.source.includes('DELIVERY') ? `${m}\n${line}` : `${line}\n${m}`)) };
  }
  return { ...format, body: `${body}\n${line}` };
}

/* Outlook adds each person's signature, so an offer never carries its own sign-off: the signature token and a closing
   "Regards" block (also one saved inside an edited format) are removed. */
export function withoutSignoff(text) {
  return String(text || '')
    .replace(/\{\{SIGNATURE\}\}|\{signature\}/g, '')
    .replace(/\n[ \t]*(?:\[\/?(?:b|u|red|hl)\])*(?:(?:warm|best|kind)\s+regards|thanks\s*(?:&|and)\s*regards|regards)\s*(?:\[\/?(?:b|u|red|hl)\])*[,.!]?[ \t]*(?=\n|$)[\s\S]*$/i, '')
    .replace(/\s+$/, '');
}

export function renderFormat(saved, c) { // eslint-disable-line no-param-reassign
  const format = withDeliveredTo(withQuantityLine(withFreightLine(saved)));
  const { customer, items, form, user, offeredAt, columns } = c;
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
    LOCATION_FROM: froms.length ? froms.map(mark).join(' / ') : '',
    LOCATION_TO: loc(form.deliverTo, ''),
    ANY_QTY: list.some((i) => i.qty) ? '1' : '',
    MULTI: list.length > 1 ? '1' : '',                      // more than one product: the format draws lines between them
    SPECIFIC_GRAVITY: (() => {
      const per = uniq(list.map((i) => i.product)).map((n) => [n, densityOf(list.find((i) => i.product === n))]).filter(([, d]) => d !== null);
      if (!per.length) return '';
      return per.every(([, d]) => d === per[0][1]) ? mark(per[0][1]) : per.map(([n, d]) => `${n} ${mark(d)}`).join(' / ');
    })(),
    LOCATION_FROM_UPPER: froms.length ? up(froms.join(' / ')) : '',
    LOCATION_TO_UPPER: form.deliverTo ? up(form.deliverTo) : '',
    LOCATIONS: locs.length ? locs.map(mark).join(', ') : '',
    PAYMENT_TERMS: c.payText ? mark(c.payText) : '',
    VALIDITY: mark(vPhrase),
    NOTES: form.notes ? `\n${form.notes}\n` : '',
    REASON: form.reason ? `\nReason: ${form.reason}\n` : '',
    OFFERED_AT: offeredAt || 'earlier today',
    SALESPERSON: user.name,
    DATE: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
    SIGNATURE: '',
  };
  const simple = (s, map) => String(s || '').replace(/\{\{\s*([A-Z_]+)\s*\}\}/g, (m, k) => (k in map ? map[k] : m));
  const inVal = (label, def) => (extra[label] !== undefined && extra[label] !== '' ? extra[label] : (def || ''));
  const inputs = (s) => String(s || '').replace(/\{\{INPUT:([^}=]+?)(?:=([^}]*))?\}\}/g, (m, label, def) => {
    const v = inVal(label.trim(), def);
    return v ? mark(v) : '';
  });
  const tpl = (s, map) => simple(applyIf(s, map, inVal), map);

  ctx.deliveryDefault = tidy(tpl(format.delivery, global)).trim();
  global.DELIVERY = form.delivery ? mark(form.delivery) : ctx.deliveryDefault;

  const headers = (format.columns || []).map((k) => columns?.[k] || k);
  const captionLines = dropBlankLines(applyIf(String(format.caption || ''), global, inVal), global, inVal).split('\n').filter(Boolean)
    .map((l) => tidy(simple(inputs(l), global))).filter((l) => l.trim());
  // Columns nobody filled in (location, tanker size, freight ...) are left out of the table.
  const grid = list.map((r) => (format.columns || []).map((k) => cellFor(k, r, ctx)));
  const keep = (format.columns || []).map((k, i) => !(OPTIONAL_COLUMNS.has(k) && grid.every((row) => isBlank(row[i]))));
  global.OFFER_TABLE = (format.columns || []).length
    ? pipeTable(headers.filter((_, i) => keep[i]), grid.map((row) => row.filter((_, i) => keep[i])), captionLines)
    : '';

  const each = (s) => String(s || '').replace(/\{\{EACH_ITEM\}\}([\s\S]*?)\{\{\/EACH_ITEM\}\}/g, (m, block) => list.map((r) => {
    const q = r.qty ? mark(`${r.qty} MT`) : '';
    const row = {
      ITEM: (r.product ? mark(r.product) : '[product]') + (r.note ? ` - ${mark(r.note)}` : ''),
      ITEM_NOTE: r.note ? mark(r.note) : '',
      ITEM_RATE: r.rate ? mark(r.rate) : '[rate]',
      ITEM_FREIGHT: String(r.freight || '').trim() ? mark(String(r.freight).trim()) : '',     // no freight typed: no line
      ITEM_QTY: q,
      ITEM_QTY_FULL: q ? `${q} / To be discussed / As Per Mutual understanding` : '',
      ITEM_QTY_TBD: q || 'To be discussed',
      ITEM_FROM: (r.from || form.deliver) ? mark(r.from || form.deliver) : '',
      ITEM_DELIVERY: (() => {
        if (r.delivery) return mark(r.delivery);
        if (form.delivery) return mark(form.delivery);
        const f = r.from || form.deliver;                    // the format's default delivery text, with THIS product's dispatch point
        return tidy(tpl(format.delivery, { ...global, LOCATION_FROM: f ? mark(f) : '', LOCATION_FROM_UPPER: f ? up(f) : '' })).trim();
      })(),
    };
    const map = { ...global, ...row };
    return simple(dropBlankLines(applyIf(block, map, inVal), map, inVal), map);
  }).join(''));

  const fill = (s, subject = false) => {
    let t = applyIf(each(s), global, inVal);
    if (!subject) t = dropBlankLines(t, global, inVal);
    return tidy(simple(inputs(t), global)).replace(/\n{3,}/g, '\n\n');
  };
  const subjectMarked = fill(format.subject, true);
  return { subject: plain(subjectMarked).replace(/\n+/g, ' ').replace(/\s{2,}/g, ' ').trim(), subjectMarked, body: fill(withoutSignoff(format.body)) };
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
