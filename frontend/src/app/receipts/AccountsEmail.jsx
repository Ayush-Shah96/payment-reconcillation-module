'use client';
import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/shared/apiFetch';
import { Modal, inputCls, labelCls, btnPrimary, btnGhost } from '@/app/offers/Dialogs';
import { copyRich } from '@/lib/offers/email';
import { responseError, inr } from '@/lib/shared/format';
import { voucherHtml, voucherText, emlDraft } from '@/lib/receipts/voucher';
import { downloadVoucherSheet, fetchVoucherSheet, XLSX_TYPE } from '@/lib/receipts/voucherSheet';

const TO_KEY = 'collections.accountsEmailTo', CC_KEY = 'collections.accountsEmailCc';
const remembered = key => { try { return window.localStorage.getItem(key) || ''; } catch { return ''; } };
const remember = (key, value) => { try { window.localStorage.setItem(key, value); } catch { /* convenience only */ } };

/* The email to Accounts: every payment the salesman marked paid, with its invoices or ON ACC and his notes.
   It opens in the mail app chosen under Settings (as the dashboard mails do): an Outlook .eml draft with the Excel attached,
   Outlook on the web, Gmail, or an HTML file. Copy and server Send work as before. */
const WEB_CLIENTS = { outlook_web: 'Outlook Web', outlook_pwa: 'Outlook', gmail_web: 'Gmail' };
const MAX_LINK = 7000;                       // longer compose links are cut off by browsers and mail sites
export default function AccountsEmail({ rows, openCount = 0, me, onDone, onClose, onNotice }) {
  const [client, setClient] = useState('outlook');
  const [vouchers, setVouchers] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');
  const [warningAck, setWarningAck] = useState(false);
  const [to, setTo] = useState(() => remembered(TO_KEY));
  const [cc, setCc] = useState(() => remembered(CC_KEY));

  useEffect(() => {
    let live = true;
    Promise.all(rows.map(async r => {
      const response = await apiFetch(`/api/reconciliation/sales/receipts/${r.id}/voucher`, { cache: 'no-store' });
      if (!response.ok) throw await responseError(response, `Could not load the voucher for ${r.customerName || r.id}`);
      return response.json();
    })).then(v => { if (live) setVouchers(v); }).catch(e => { if (live) setError(e?.message || 'Could not prepare the email.'); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let live = true;
    apiFetch('/api/settings', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null))
      .then(s => { if (live && s?.email_draft_client) setClient(s.email_draft_client); }).catch(() => { /* Outlook draft is the default */ });
    return () => { live = false; };
  }, []);

  const mail = useMemo(() => {
    if (!vouchers) return null;
    const total = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
    const customers = [...new Set(vouchers.map(v => v.customerName).filter(Boolean))];
    const intro = `${vouchers.length} receipt${vouchers.length === 1 ? '' : 's'} for ${customers.length} customer${customers.length === 1 ? '' : 's'}, total ${inr(total)}.`;
    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const html = `<p style="margin:0 0 14px;font-family:Calibri,Arial,sans-serif;font-size:14px">${esc(intro)}</p>${vouchers.map(voucherHtml).join('')}`;
    const text = `${intro}\n\n${vouchers.map(voucherText).join('\n\n')}`;
    const subject = `Payment Settlement Advice - ${vouchers.length} receipts - ${customers.length} customers`;
    const warnings = vouchers.flatMap(v => v.possiblePaymentWarnings || []);
    return { html, text, subject, customers: customers.length, warnings };
  }, [vouchers, rows]);

  const keep = () => { remember(TO_KEY, to.trim()); remember(CC_KEY, cc.trim()); };
  const flash = what => { setCopied(what); setTimeout(() => setCopied(''), 2000); };

  async function copyMail(what) {
    if (what !== 'subject' && mail?.warnings?.length && !warningAck) { setError('Review and acknowledge the possible-payment warning before preparing this email.'); return; }
    const ok = what === 'subject'
      ? await copyRich({ html: mail.subject.replace(/&/g, '&amp;').replace(/</g, '&lt;'), text: mail.subject })
      : await copyRich({ html: mail.html, text: mail.text });
    flash(ok ? what : 'failed');
    if (ok && what !== 'subject') { keep(); onDone(); }          // copying the mail counts as sent: these payments leave the next email
  }
  const save = (content, type, name) => {
    const href = URL.createObjectURL(new Blob([content], { type }));
    const a = Object.assign(document.createElement('a'), { href, download: name });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(href), 1000);
  };
  async function download() {
    if (mail?.warnings?.length && !warningAck) { setError('Review and acknowledge the possible-payment warning before preparing this email.'); return; }
    keep(); setError('');
    const count = `${vouchers.length} voucher${vouchers.length === 1 ? '' : 's'}`;
    if (WEB_CLIENTS[client]) {
      // Opened at once, while the click still allows a new window. A mail too long for a link is put on the clipboard instead.
      const link = body => (client === 'gmail_web'
        ? `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to.trim())}&cc=${encodeURIComponent(cc.trim())}&su=${encodeURIComponent(mail.subject)}&body=${encodeURIComponent(body)}`
        : `https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(to.trim())}&cc=${encodeURIComponent(cc.trim())}&subject=${encodeURIComponent(mail.subject)}&body=${encodeURIComponent(body)}`);
      let url = link(mail.text);
      if (url.length > MAX_LINK) {
        const copying = copyRich({ html: mail.html, text: mail.text });
        url = link('The voucher details are copied. Press Ctrl+V here to paste them.');
        window.open(url, '_blank', 'noopener,noreferrer');
        if (!(await copying)) { setError('The mail is too long for a link and copying was blocked. Use Copy email.'); return; }
      } else window.open(url, '_blank', 'noopener,noreferrer');
      onNotice(`${WEB_CLIENTS[client]} opened with ${count}. Attach the Excel file if Accounts needs it.`);
    } else if (client === 'outlook') {
      setBusy(true);
      try {
        const sheet = await fetchVoucherSheet(rows.map(r => r.id));
        const eml = emlDraft({ to: to.trim(), cc: cc.trim(), subject: mail.subject, html: mail.html, text: mail.text,
          attachments: [{ name: sheet.name, type: XLSX_TYPE, base64: sheet.base64 }] });
        save(eml, 'message/rfc822', 'Receipt_Vouchers.eml');
      } catch (e) { setError(e?.message || 'Could not prepare the draft.'); return; }
      finally { setBusy(false); }
      onNotice(`Email draft with ${count} and the Excel file downloaded. Open it in Outlook and press Send.`);
    } else {
      save(`<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>${mail.html}</body></html>`, 'text/html', 'Receipt_Vouchers.html');
      onNotice(`${count} downloaded as a web page.`);
    }
    onDone();
  }
  async function excelOnly() {
    setError('');
    try { await downloadVoucherSheet(rows.map(r => r.id)); }
    catch (e) { setError(e?.message || 'Could not download the Excel file.'); }
  }
  async function sendNow() {
    if (mail?.warnings?.length && !warningAck) { setError('Review and acknowledge the possible-payment warning before sending this email.'); return; }
    setBusy(true); setError(''); keep();
    try {
      const response = await apiFetch('/api/email', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: to.trim(), cc: cc.trim() || undefined, subject: mail.subject, text: mail.text, html: mail.html, automationType: 'EMAIL_SENT' }) });
      if (!response.ok) throw await responseError(response, 'Could not send the email');
      const result = await response.json();
      if (result.provider === 'smtp') { onNotice(`${vouchers.length} receipt voucher${vouchers.length === 1 ? '' : 's'} emailed to Accounts.`); onDone(); }
      else { setError('This server cannot send mail. Use Download .eml or Copy email.'); }
    } catch (e) { setError(e?.message || 'Could not send the email.'); }
    finally { setBusy(false); }
  }

  return (
    <Modal title="Email Accounts" onClose={onClose} width="max-w-6xl">
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
        <label className={labelCls}>To (Accounts email)<input className={inputCls} type="email" value={to} onChange={e => setTo(e.target.value)} placeholder="accounts@company.com" /></label>
        <label className={labelCls}>CC (optional)<input className={inputCls} value={cc} onChange={e => setCc(e.target.value)} /></label>
      </div>
      {openCount > 0 && <p className="mb-2 rounded-[9px] border border-amber-300 bg-amber-50 p-2 text-sm text-amber-950">{openCount} payment{openCount === 1 ? ' is' : 's are'} not yet marked and {openCount === 1 ? 'is' : 'are'} not in this email.</p>}
      {error && <p role="alert" className="mb-2 rounded-[9px] bg-[#fdf1f1] p-2 text-sm text-[#a23f3f]">{error}</p>}
      {!mail && !error && <p className="py-8 text-center text-sm text-[#77839a]">Preparing {rows.length} voucher{rows.length === 1 ? '' : 's'}…</p>}
      {mail && <>
        <div className="mb-2 text-sm"><span className="inline-block w-16 text-[#77839a]">Subject</span> <b>{mail.subject}</b></div>
        {mail.warnings?.length > 0 && <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <strong>Possible payment warning — review before emailing Accounts</strong>
          <ul className="mt-1 list-disc pl-5">{mail.warnings.map((w, i) => <li key={`${w.receiptId}-${i}`}>{w.message}: {w.bank || 'Bank'} · {w.date} · {w.utr || 'No UTR'} · ₹{inr(w.amount)}</li>)}</ul>
          <label className="mt-2 flex items-center gap-2"><input type="checkbox" checked={warningAck} onChange={e => setWarningAck(e.target.checked)} /> I checked these possible unmatched credits and want to continue.</label>
        </div>}
        {/* built from escaped values only (voucherHtml) */}
        <div aria-label="Email preview" className="max-h-[48vh] overflow-auto rounded-[10px] border border-[#e4e9f1] bg-[#f8f9fb] p-4 text-sm leading-6" dangerouslySetInnerHTML={{ __html: mail.html }} />
        <p className="mt-3 text-xs text-[#77839a]">{rows.length} payment{rows.length === 1 ? '' : 's'}, {mail.customers} customer{mail.customers === 1 ? '' : 's'}. Copying, opening or downloading the mail marks them as emailed, so the next email carries only new ones.</p>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button className={btnGhost} onClick={onClose}>Close</button>
          <button className={btnGhost} onClick={() => copyMail('subject')}>{copied === 'subject' ? 'Copied ✓' : 'Copy subject'}</button>
          <button className={btnGhost} disabled={!!mail.warnings?.length && !warningAck} onClick={() => copyMail('body')}>{copied === 'body' ? 'Copied ✓' : copied === 'failed' ? 'Copy blocked' : 'Copy email'}</button>
          <button className={btnGhost} disabled={busy || !to.trim() || (!!mail.warnings?.length && !warningAck)} onClick={sendNow}>{busy ? 'Sending…' : 'Send'}</button>
          <button className={btnGhost} onClick={excelOnly}>Download Excel</button>
          <button className={btnPrimary} disabled={busy || !to.trim() || (!!mail.warnings?.length && !warningAck)} onClick={download}>{WEB_CLIENTS[client] ? `Open in ${WEB_CLIENTS[client]}` : client === 'outlook' ? 'Download draft (.eml)' : 'Download .html'}</button>
        </div>
      </>}
    </Modal>
  );
}
