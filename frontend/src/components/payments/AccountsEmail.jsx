'use client';
import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { Modal, inputCls, labelCls, btnPrimary, btnGhost } from '@/components/sales/Dialogs';
import { copyRich } from '@/components/sales/email';
import { responseError, inr } from '@/components/reconciliation/format';
import { voucherHtml, voucherText, emlDraft } from './voucher';

const TO_KEY = 'collections.accountsEmailTo', CC_KEY = 'collections.accountsEmailCc';
const remembered = key => { try { return window.localStorage.getItem(key) || ''; } catch { return ''; } };
const remember = (key, value) => { try { window.localStorage.setItem(key, value); } catch { /* convenience only */ } };

/* The email to Accounts: every payment whose invoices are saved, with its customer and the invoices knocked off.
   Same window as the offer and dashboard mails: preview, Copy email, Download .eml (and Send when the server can send mail). */
export default function AccountsEmail({ rows, me, onDone, onClose, onNotice }) {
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

  const mail = useMemo(() => {
    if (!vouchers) return null;
    const meta = { company: 'CHEMNINE LLP', preparedBy: me?.name || me?.username || 'Sales', message: '' };
    const total = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
    const customers = [...new Set(vouchers.map(v => v.customerName).filter(Boolean))];
    const grouped = vouchers.reduce((acc, voucher) => { const key = voucher.customerName || 'Unassigned customer'; (acc[key] ||= []).push(voucher); return acc; }, {});
    const intro = `${vouchers.length} receipt${vouchers.length === 1 ? '' : 's'} for ${customers.length} customer${customers.length === 1 ? '' : 's'}, total ₹${inr(total)}. Receipts are grouped by customer below; each receipt retains its own invoice allocations.`;
    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const html = `<h2 style="margin:0 0 6px">Payment Settlement Advice</h2><p style="margin:0 0 14px">${esc(intro)}</p>${Object.entries(grouped).map(([customer, items]) => `<h3 style="margin:18px 0 8px">${esc(customer)}</h3>${items.map(v => voucherHtml(v, v.lines || [], meta)).join('<hr style="margin:16px 0;border:0;border-top:1px solid #ccc">')}`).join('<hr style="margin:22px 0;border:0;border-top:2px solid #999">')}`;
    const text = `${intro}\n\n${Object.entries(grouped).map(([customer, items]) => `${customer}\n${items.map(v => voucherText(v, v.lines || [], meta)).join('\n\n----------------------------------------\n\n')}`).join('\n\n========================================\n\n')}`;
    const subject = `Payment Settlement Advice - ${vouchers.length} receipts - ${customers.length} customers`;
    const warnings = vouchers.flatMap(v => v.possiblePaymentWarnings || []);
    return { html, text, subject, customers: customers.length, warnings };
  }, [vouchers, rows, me]);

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
  function download() {
    if (mail?.warnings?.length && !warningAck) { setError('Review and acknowledge the possible-payment warning before preparing this email.'); return; }
    keep();
    const eml = emlDraft({ to: to.trim(), cc: cc.trim(), subject: mail.subject, html: mail.html, text: mail.text });
    const href = URL.createObjectURL(new Blob([eml], { type: 'message/rfc822' }));
    const a = Object.assign(document.createElement('a'), { href, download: 'Receipt_Vouchers.eml' });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(href), 1000);
    onNotice(`One email draft with ${vouchers.length} voucher${vouchers.length === 1 ? '' : 's'} was downloaded.`);
    onDone();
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
        <p className="mt-3 text-xs text-[#77839a]">{rows.length} payment{rows.length === 1 ? '' : 's'}, {mail.customers} customer{mail.customers === 1 ? '' : 's'}. Copy email or Download .eml marks them as emailed, so the next email carries only new ones.</p>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button className={btnGhost} onClick={onClose}>Close</button>
          <button className={btnGhost} onClick={() => copyMail('subject')}>{copied === 'subject' ? 'Copied ✓' : 'Copy subject'}</button>
          <button className={btnGhost} disabled={!!mail.warnings?.length && !warningAck} onClick={() => copyMail('body')}>{copied === 'body' ? 'Copied ✓' : copied === 'failed' ? 'Copy blocked' : 'Copy email'}</button>
          <button className={btnGhost} disabled={busy || !to.trim() || (!!mail.warnings?.length && !warningAck)} onClick={sendNow}>{busy ? 'Sending…' : 'Send'}</button>
          <button className={btnPrimary} disabled={!to.trim() || (!!mail.warnings?.length && !warningAck)} onClick={download}>Download .eml</button>
        </div>
      </>}
    </Modal>
  );
}
