/* The voucher mail: HTML (mail body), plain text (mail apps that cannot take HTML) and the .eml draft. */
import { money } from '@/lib/shared/format';

/* The voucher as the accounts team's Excel sheet draws it: the same rows and columns, built by the server (voucher.block). */
const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const whole = value => (value == null ? '' : Math.round(Number(value)).toLocaleString('en-IN'));
const exact = value => (value == null ? '' : money(value));

function rowsOf(block) {
  return block.lines.map(line => {
    const figure = line.onAccount ? exact : whole;
    const cells = { 'CD NO': block.code ?? '', 'PARTY NAME': block.party, 'BILL NO': line.billNo, 'BILL DATE': line.billDate || '',
      'BILL AMT': figure(line.billAmt), '01 % TDS ON AMOUNT': whole(line.taxable), 'TDS DEDUCTED': whole(line.tds), 'RTGS RECD AMT': figure(line.received), NOTE: line.note || '' };
    return block.columns.map(name => cells[name]);
  });
}

export function voucherHtml(v) {
  const block = v.block;
  const style = 'border:1px solid #000;padding:3px 8px;font-family:Calibri,Arial,sans-serif;font-size:13px;text-align:center;white-space:nowrap';
  const td = (text, bold) => `<td style="${style}${bold ? ';font-weight:700' : ''}">${esc(text)}</td>`;
  const tr = (cells, bold) => `<tr>${cells.map(c => td(c, bold)).join('')}</tr>`;
  const received = block.columns.indexOf('RTGS RECD AMT');
  const total = block.lines.length > 1
    ? `<tr>${block.columns.slice(0, received + 1).map((_, i) => (i === received ? td(whole(block.total)) : i === received - 1 ? td('TOTAL', true) : '<td></td>')).join('')}</tr>` : '';
  return `<table style="border-collapse:collapse;margin:0 0 18px;color:#000;background:#fff">
${tr(block.head, true)}${tr(block.columns, true)}${rowsOf(block).map(cells => tr(cells)).join('')}${total}</table>`;
}

export function voucherText(v) {
  const block = v.block;
  return [block.head.join(' | '), block.columns.join(' | '), ...rowsOf(block).map(cells => cells.join(' | ')),
    ...(block.lines.length > 1 ? [`TOTAL | ${whole(block.total)}`] : [])].join('\n');
}

const base64 = text => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const wrapped = text => base64(text).match(/.{1,76}/g).join('\r\n');
const header = text => (/^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${base64(text)}?=`);

export function emlDraft({ from, to, cc, subject, html, text, attachments = [] }) {
  const boundary = `----=_Voucher_${Date.now()}`, outer = `${boundary}_mixed`;
  const bodyParts = [`--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrapped(text), '',
    `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    wrapped(`<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body style="padding:16px">${html}</body></html>`), '', `--${boundary}--`];
  const alternative = `Content-Type: multipart/alternative; boundary="${boundary}"`;
  const head = ['X-Unsent: 1', from ? `From: ${from}` : null, `To: ${to}`, cc ? `CC: ${cc}` : null, `Subject: ${header(subject)}`, 'MIME-Version: 1.0'];
  // Attachments are {name, type, base64}.
  const parts = attachments.length
    ? [`Content-Type: multipart/mixed; boundary="${outer}"`, '', `--${outer}`, alternative, '', ...bodyParts,
      ...attachments.flatMap(a => [`--${outer}`, `Content-Type: ${a.type}; name="${a.name}"`, `Content-Disposition: attachment; filename="${a.name}"`,
        'Content-Transfer-Encoding: base64', '', a.base64.match(/.{1,76}/g).join('\r\n')]), `--${outer}--`]
    : [alternative, '', ...bodyParts];
  return [...head, ...parts].filter(line => line !== null).join('\r\n');
}
