/* The receipt voucher mailed to a customer: HTML (mail body), plain text (mail apps that cannot take HTML) and the .eml draft. */
import { dateLabel, money } from '@/components/reconciliation/format';

const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const upTo99 = n => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);

function whole(n) {
  const parts = [];
  const crore = Math.floor(n / 10000000);
  if (crore) parts.push(`${whole(crore)} Crore`);
  const lakh = Math.floor((n % 10000000) / 100000);
  if (lakh) parts.push(`${upTo99(lakh)} Lakh`);
  const thousand = Math.floor((n % 100000) / 1000);
  if (thousand) parts.push(`${upTo99(thousand)} Thousand`);
  const hundred = Math.floor((n % 1000) / 100);
  if (hundred) parts.push(`${ONES[hundred]} Hundred`);
  if (n % 100) parts.push(upTo99(n % 100));
  return parts.join(' ');
}
export function amountInWords(value) {
  const paise = Math.round(Number(value || 0) * 100);
  const rupees = Math.floor(paise / 100), rest = paise % 100;
  return `Rupees ${whole(rupees) || 'Zero'}${rest ? ` and ${upTo99(rest)} Paise` : ''} Only`;
}

const totalOf = lines => lines.reduce((sum, l) => sum + Math.round(Number(l.amount) * 100), 0) / 100;

export function voucherHtml(v, lines, { company, preparedBy, message }) {
  const total = totalOf(lines), advance = Math.round((v.amount - total) * 100) / 100;
  const cell = (text, right, extra = '') => `<td style="border:1px solid #c9ced8;padding:6px 8px;font-size:12px;text-align:${right ? 'right' : 'left'};${extra}">${text}</td>`;
  const head = (text, right) => `<th style="border:1px solid #c9ced8;padding:6px 8px;font-size:11px;background:#eef2f8;color:#1b2a47;text-align:${right ? 'right' : 'left'}">${text}</th>`;
  const info = (label, value) => `<tr><td style="padding:2px 10px 2px 0;font-size:12px;color:#5a6478;white-space:nowrap;vertical-align:top">${label}</td><td style="padding:2px 0;font-size:12px;color:#111827"><strong>${value}</strong></td></tr>`;
  return `${message ? `<p style="font-family:Arial,sans-serif;font-size:13px;white-space:pre-line">${esc(message)}</p>` : ''}
<div style="font-family:Arial,sans-serif;border:2px solid #1b2a47;max-width:680px;background:#ffffff;color:#111827">
<div style="background:#1b2a47;color:#ffffff;padding:12px 16px;text-align:center"><div style="font-size:16px;font-weight:700">${esc(company || 'Receipt')}</div><div style="font-size:12px;letter-spacing:3px;margin-top:2px">RECEIPT VOUCHER</div></div>
<div style="padding:12px 16px">
<table style="border-collapse:collapse;width:100%"><tr><td style="vertical-align:top"><table style="border-collapse:collapse">${info('Voucher No.', esc(v.voucherNo))}${info('Date', esc(dateLabel(v.receiptDate)))}</table></td>
<td style="vertical-align:top;text-align:right;font-size:20px;font-weight:700;white-space:nowrap">₹${money(v.amount)}</td></tr></table>
<table style="border-collapse:collapse;margin-top:8px">${info('Received from', esc(v.customerName))}${info('Amount in words', esc(amountInWords(v.amount)))}${info('Mode', esc(`Bank transfer to ${v.bank || '—'}`))}${info('UTR / Reference', esc(v.utr || '—'))}</table>
<table style="border-collapse:collapse;width:100%;margin-top:12px"><thead><tr>${head('Invoice No.')}${head('Invoice date')}${head('Due date')}${head('Invoice amount', true)}${head('Adjusted now', true)}${head('Balance', true)}</tr></thead><tbody>
${lines.map(l => `<tr>${cell(esc(l.invoiceNumber))}${cell(l.invoiceDate ? dateLabel(l.invoiceDate) : '—')}${cell(l.dueDate ? dateLabel(l.dueDate) : '—')}${cell(money(l.invoiceAmount), true)}${cell(money(l.amount), true, 'font-weight:700')}${cell(money(l.balance), true)}</tr>`).join('')}
<tr>${`<td colspan="4" style="border:1px solid #c9ced8;padding:6px 8px;font-size:12px;font-weight:700">Total adjusted against invoices</td>`}${cell(money(total), true, 'font-weight:700')}${cell('', true)}</tr>
${advance > 0.005 ? `<tr><td colspan="4" style="border:1px solid #c9ced8;padding:6px 8px;font-size:12px">Not yet adjusted (kept on account)</td>${cell(money(advance), true)}${cell('', true)}</tr>` : ''}
</tbody></table>
<table style="width:100%;margin-top:28px;font-size:11px;color:#5a6478"><tr><td>Prepared by: ${esc(preparedBy || v.salesman || '—')}</td><td style="text-align:right">For ${esc(company || '')}</td></tr></table>
</div></div>`;
}

export function voucherText(v, lines, { company, preparedBy, message }) {
  const total = totalOf(lines), advance = Math.round((v.amount - total) * 100) / 100;
  return [message, '', `RECEIPT VOUCHER ${v.voucherNo}${company ? ` - ${company}` : ''}`, `Date: ${dateLabel(v.receiptDate)}`, `Received from: ${v.customerName}`,
    `Amount: Rs. ${money(v.amount)} (${amountInWords(v.amount)})`, `Bank: ${v.bank || '-'}   UTR: ${v.utr || '-'}`, '', 'Adjusted against:',
    ...lines.map(l => `- ${l.invoiceNumber}${l.dueDate ? ` (due ${dateLabel(l.dueDate)})` : ''}: Rs. ${money(l.amount)}, balance Rs. ${money(l.balance)}`),
    `Total adjusted: Rs. ${money(total)}`, ...(advance > 0.005 ? [`Not yet adjusted: Rs. ${money(advance)}`] : []), '', `Prepared by: ${preparedBy || v.salesman || '-'}`]
    .filter((line, i) => line !== undefined && !(i === 0 && !line)).join('\n');
}

const base64 = text => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const wrapped = text => base64(text).match(/.{1,76}/g).join('\r\n');
const header = text => (/^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${base64(text)}?=`);

export function emlDraft({ from, to, cc, subject, html, text }) {
  const boundary = `----=_Voucher_${Date.now()}`;
  return ['X-Unsent: 1', from ? `From: ${from}` : null, `To: ${to}`, cc ? `CC: ${cc}` : null, `Subject: ${header(subject)}`, 'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrapped(text), '',
    `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    wrapped(`<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body style="padding:16px">${html}</body></html>`), '', `--${boundary}--`]
    .filter(line => line !== null).join('\r\n');
}
