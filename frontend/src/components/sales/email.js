/* Offer email: fills the salesperson's template, marks every typed value (shown bold italic),
   and produces the Outlook draft (.eml) or the phone links. Mirrors the C9 offer rules. */
import { validityText, freightFrom, payFrom, lineValue } from './util';
import { renderFormat, blankFields as fmtBlanks, markedToHtml, plain as fmtPlain } from './offerFormats';
export { markedToHtml };

export const OPEN = '\u0001';
export const CLOSE = '\u0002';
const mark = (v) => `${OPEN}${v}${CLOSE}`;
export const plain = fmtPlain;

const PLACEHOLDER = /\[(qty|rate|product|payment|freight|place|validity)\]/g;

/** Build the email for one customer from the form values. Returns subject, plain text, and a marked body. */
export function buildEmail({ tpl, customer, form, user, validity, todayIso, products }) {
  const codeToName = (v) => {
    const hit = (products || []).find((p) => p.code && p.code.toUpperCase() === String(v).toUpperCase());
    return hit ? hit.name : String(v || '').trim();
  };
  const items = (form.items || [])
    .map((i) => ({ ...i, product: codeToName(i.product), qty: String(i.qty || '').trim(), rate: String(i.rate || '').trim() }))
    .filter((i) => i.product || i.qty || i.rate || i.tanker || i.location || i.from);
  const list = items.length ? items : [{ product: '', qty: '', rate: '' }];
  const many = list.length > 1;
  const one = list[0];
  const val = (v) => (v ? mark(v) : '');

  const productsList = list
    .map((x, i) => `${i + 1}. ${val(x.product) || '[product]'} · ${x.qty ? mark(`${x.qty} MT`) : '[qty]'} · ${x.rate ? mark(`Rs ${x.rate} per kg`) : '[rate]'}`)
    .join('\n');
  const freight = freightFrom(form.freight);
  const payment = payFrom(form.pay);
  const v = validityText(validity, todayIso);
  const signature = (customer.signature || tpl.signature || '').replace(/\{name\}/g, user.name);

  const map = {
    customer: customer.name,
    contact: form.contact || 'Sir/Madam',
    product: many ? list.map((x) => x.product).join(', ') : val(one.product) || '[product]',
    qty: one.qty ? mark(one.qty) : '[qty]',
    rate: one.rate ? mark(one.rate) : '[rate]',
    payment: payment ? mark(payment) : '[payment]',
    freight: freight ? mark(freight) : '[freight]',
    products: productsList || '[product]',
    deliver: form.deliver ? mark(form.deliver) : '[place]',
    valid: mark(v),
    notes: form.notes ? `\n${form.notes}\n` : '',
    name: user.name,
    date: new Date(`${todayIso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
    signature,
  };
  // The signature is filled in already; keep its text as is.
  const fill = (str) => {
    let s = String(str || '').replace(/Valid till:\s*\{valid\}/g, 'Validity: {valid}');
    if (many && /\{(product|qty|rate)\}/.test(s) && !/\{products\}/.test(s)) {
      // Several products: the product, quantity and rate lines become one numbered list.
      let done = false;
      s = s.split('\n')
        .map((ln) => {
          if (!/\{(product|qty|rate)\}/.test(ln)) return ln;
          if (done) return null;
          done = true;
          return `Products:\n${productsList}`;
        })
        .filter((ln) => ln !== null)
        .join('\n');
    }
    return s.replace(/\{(\w+)\}/g, (m, k) => (k in map ? map[k] : m)).replace(/\n{3,}/g, '\n\n');
  };
  let subjectMarked = fill(tpl.subject);
  let bodyMarked = fill(tpl.body);
  if (form.format) {
    const out = renderFormat(form.format, {
      customer, items: list.filter((x) => x.product || x.qty || x.rate || x.tanker || x.location || x.from), form, user, columns: form.columns,
      validity, todayIso, payText: payment || form.format.payment || '', signature, offeredAt: form.offeredAt,
    });
    subjectMarked = out.subjectMarked;
    bodyMarked = out.body;
  }
  return {
    subject: plain(subjectMarked),
    subjectMarked,
    text: plain(bodyMarked),
    marked: bodyMarked,
    blanks: form.format ? fmtBlanks(`${subjectMarked}\n${bodyMarked}`) : blankFields(bodyMarked),
    valid: v,
    validityPassed: false,
    total: list.reduce((sum, x) => sum + lineValue(x.qty, x.rate), 0),
  };
}

export function blankFields(markedText) {
  const found = [];
  const labels = { qty: 'quantity', rate: 'price', place: 'dispatch from', payment: 'payment terms', freight: 'freight', validity: 'validity', product: 'product' };
  let m;
  const re = new RegExp(PLACEHOLDER.source, 'g');
  while ((m = re.exec(markedText))) {
    const name = labels[m[1]] || m[1];
    if (!found.includes(name)) found.push(name);
  }
  return found;
}

/* ---- MIME for the Outlook draft (the HTML comes from offerFormats.markedToHtml) ---- */

function b64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/.{1,76}/g, '$&\r\n');
}

function encodedHeader(s) {
  return `=?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(s)))}?=`;
}

/** An .eml file that opens in Outlook as a new message (X-Unsent) with To, CC, subject and both body parts. */
export function buildEml({ to, cc, subject, text, marked, html: htmlIn }) {
  const boundary = `c9_${Math.random().toString(36).slice(2)}`;
  const headers = [
    'MIME-Version: 1.0',
    `Subject: ${encodedHeader(subject)}`,
    `To: ${to}`,
    cc ? `Cc: ${cc}` : null,
    'X-Unsent: 1',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ].filter(Boolean).join('\r\n');
  const html = htmlIn || `<html><body style="font-family:Calibri,Arial,sans-serif;font-size:11pt">${markedToHtml(marked)}</body></html>`;
  return [
    headers, '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '',
    b64(text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '',
    b64(html),
    `--${boundary}--`, '',
  ].join('\r\n');
}

export function downloadEml(filename, content) {
  const blob = new Blob([content], { type: 'message/rfc822' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Copies the email body with its formatting (bold, tables, colours) so it pastes into Outlook as it looks here; plain text where rich copy is not allowed. */
export async function copyRich({ html, text }) {
  const doc = `<html><body style="font-family:Calibri,Arial,sans-serif;font-size:11pt">${html}</body></html>`;
  try {
    if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([doc], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      })]);
      return true;
    }
  } catch { /* fall back to plain text */ }
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

/* ---- phone links (plain text; phones do not carry bold through these links) ---- */
export function phoneLinks({ to, cc, subject, text }) {
  const q = (s) => encodeURIComponent(s);
  const outlook = `ms-outlook://compose?to=${q(to)}&cc=${q(cc)}&subject=${q(subject)}&body=${q(text)}`;
  const mailto = `mailto:${to}?cc=${q(cc)}&subject=${q(subject)}&body=${q(text)}`;
  return { outlook, mailto, android: /Android/i.test(navigator.userAgent) };
}

export function wholeEmailText({ to, cc, subject, text }) {
  return `To: ${to}\nCC: ${cc}\nSubject: ${subject}\n\n${text}`;
}
