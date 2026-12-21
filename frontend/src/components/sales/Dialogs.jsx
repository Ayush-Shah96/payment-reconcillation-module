'use client';
import { useEffect, useRef, useState } from 'react';
import { salesApi } from './api';
import { apiFetch } from '@/lib/apiFetch';
import { emlDraft } from '@/components/payments/voucher';
import { PLACES, shortName, lineValue } from './util';

export const DEFAULT_TEMPLATE = {
  subject: 'Offer: {product} – Chem Nine',
  body: 'Dear {contact},\n\nGreetings from Chem Nine. We are pleased to offer:\n\nProduct: {product}\nQuantity: {qty} MT\nRate: Rs {rate} per kg\nPayment: {payment}\nDelivery from: {deliver}\nFreight: {freight}\nValidity: {valid}\n{notes}\nPlease confirm at the earliest.\n\n{signature}',
  signature: 'Regards,\n{name}\nSales, Chem Nine\nMobile: (add your number)',
  cc: '',
};

/* Popups are larger than before: each requested width steps up one size. */
const BIGGER = { 'max-w-lg': 'max-w-4xl', 'max-w-xl': 'max-w-4xl', 'max-w-2xl': 'max-w-5xl', 'max-w-3xl': 'max-w-6xl', 'max-w-4xl': 'max-w-7xl', 'max-w-5xl': 'max-w-7xl' };

export function Modal({ title, onClose, children, width = 'max-w-xl', full = false, onKeyDown }) {
  width = BIGGER[width] || width;
  const dialogRef = useRef(null);
  useEffect(() => {
    const root = dialogRef.current;
    if (!root) return undefined;
    const firstInput = root.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled])');
    const focusable = root.querySelector('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
    (firstInput || focusable || root).focus();
    return undefined;
  }, []);
  const handleDialogKeyDown = (e) => {
    if (!e.defaultPrevented && e.key === 'Tab') {
      const root = dialogRef.current;
      const items = [...(root?.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]') || [])].filter((el) => el.tabIndex >= 0 && el.getAttribute('aria-hidden') !== 'true' && el.offsetParent !== null);
      if (items.length) {
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (document.activeElement === last || !root.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
      }
    }
    onKeyDown?.(e);
  };
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  if (full) {
    // Fills the whole content area; the left sidebar (--sidebar-width) stays visible and usable.
    return (
      <div className="fixed inset-y-0 right-0 left-0 z-30 overflow-y-auto bg-white lg:left-[var(--sidebar-width,0px)]">
        <div ref={dialogRef} role="dialog" aria-label={title} tabIndex={-1} onKeyDown={handleDialogKeyDown} className="min-h-full p-4 sm:p-6">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="text-[17px] font-extrabold tracking-[-.02em] text-[#1b2943]">{title}</h2>
            <button onClick={onClose} aria-label="Close" className="rounded px-2 py-1 text-lg text-[#77839a] hover:bg-[#f1f2f5]">×</button>
          </div>
          {children}
        </div>
      </div>
    );
  }
  return (
    <div className="fixed inset-0 z-50 flex justify-center overflow-y-auto bg-[#1b2943]/35 p-3 sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onKeyDown={handleDialogKeyDown} className={`my-auto w-full ${width} rounded-[15px] bg-white p-5 shadow-[0_12px_40px_rgba(29,45,76,.18)]`}>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-[17px] font-extrabold tracking-[-.02em] text-[#1b2943]">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="rounded px-2 py-1 text-[#77839a] hover:bg-[#f1f2f5]">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export const inputCls = 'w-full min-h-[34px] rounded-md border border-[#c5c2ae] bg-[#f4f3ef] px-3 py-1.5 text-[12.5px] text-[#1b2943] outline-none focus:border-[#1b4f99] focus:bg-white focus:ring-2 focus:ring-blue-100';
export const labelCls = 'mb-2.5 block text-[10px] font-semibold uppercase tracking-wide text-gray-400 [&>input]:mt-1 [&>select]:mt-1 [&>textarea]:mt-1';
export const btnPrimary = 'inline-flex min-h-[36px] items-center justify-center gap-2 rounded-[9px] bg-[#315bd6] px-4 text-[11.5px] font-semibold text-white shadow-[0_4px_10px_rgba(49,91,214,.16)] hover:bg-[#2448b6] disabled:cursor-not-allowed disabled:opacity-50';
export const btnGhost = 'inline-flex min-h-[36px] items-center justify-center gap-2 rounded-[9px] border border-[#e2e8f0] bg-white px-3.5 text-[11.5px] font-semibold text-[#4c5a71] hover:bg-[#f8f9fb] disabled:opacity-50';

export function TemplateDialog({ template, onSaved, onClose, onError }) {
  const [t, setT] = useState({ ...template });
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await salesApi('/template', { method: 'PUT', body: t }); onSaved(t); } catch (e) { onError(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal title="My offer template" onClose={onClose} width="max-w-2xl">
      <p className="mb-3 text-sm text-[#77839a]">These words are filled in for you: <b>{'{customer} {contact} {product} {qty} {rate} {payment} {deliver} {freight} {valid} {notes} {name} {date} {signature}'}</b></p>
      <label className={labelCls}>Email subject<input className={inputCls} value={t.subject} onChange={(e) => setT({ ...t, subject: e.target.value })} /></label>
      <label className={labelCls}>Always CC (your team, comma separated)<input className={inputCls} value={t.cc} onChange={(e) => setT({ ...t, cc: e.target.value })} /></label>
      <label className={labelCls}>Message<textarea rows={9} className={inputCls} value={t.body} onChange={(e) => setT({ ...t, body: e.target.value })} /></label>
      <label className={labelCls}>Signature<textarea rows={4} className={inputCls} value={t.signature} onChange={(e) => setT({ ...t, signature: e.target.value })} /></label>
      <div className="flex flex-wrap justify-end gap-2">
        <button className={btnGhost} onClick={() => setT({ ...DEFAULT_TEMPLATE })}>Reset to default</button>
        <button className={btnGhost} onClick={onClose}>Close</button>
        <button className={btnPrimary} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save template'}</button>
      </div>
    </Modal>
  );
}

export function DetailsDialog({ customer, onSaved, onClose, onError }) {
  const [d, setD] = useState({
    to: customer.email_to || '', cc: customer.email_cc || '', contact: customer.contact_name || 'Sir/Madam',
    pay: customer.payment_terms || '', deliver: customer.deliver_from || '', signature: customer.signature || '',
  });
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await salesApi(`/customers/${customer.id}/details`, { method: 'PATCH', body: d }); onSaved(); } catch (e) { onError(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal title={`Customer Details · ${shortName(customer.name)}`} onClose={onClose} width="max-w-2xl">
      <p className="mb-3 text-sm text-[#77839a]">Saved once, used in offers, emails and sold offers. Separate several emails with commas.</p>
      <label className={labelCls}>To (emails)<input className={inputCls} value={d.to} onChange={(e) => setD({ ...d, to: e.target.value })} /></label>
      <label className={labelCls}>CC (emails)<input className={inputCls} value={d.cc} onChange={(e) => setD({ ...d, cc: e.target.value })} /></label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className={labelCls}>Dear (contact)<input className={inputCls} value={d.contact} onChange={(e) => setD({ ...d, contact: e.target.value })} /></label>
        <label className={labelCls}>Payment (A · L · days)<input className={inputCls} value={d.pay} onChange={(e) => setD({ ...d, pay: e.target.value })} /></label>
        <label className={labelCls}>Deliver from
          <input className={inputCls} list="sales-places" value={d.deliver} onChange={(e) => setD({ ...d, deliver: e.target.value })} />
          <datalist id="sales-places">{PLACES.map((p) => <option key={p} value={p} />)}</datalist>
        </label>
      </div>
      <label className={labelCls}>Signature for this customer (empty = your normal one)<textarea rows={4} className={inputCls} value={d.signature} onChange={(e) => setD({ ...d, signature: e.target.value })} /></label>
      <div className="flex justify-end gap-2">
        <button className={btnGhost} onClick={onClose}>Close</button>
        <button className={btnPrimary} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save to customer'}</button>
      </div>
    </Modal>
  );
}

export function InstructionsDialog({ onClose, onPermanent }) {
  return (
    <Modal title="How to use the Sales Tab" onClose={onClose}>
      <ol className="list-decimal space-y-2 pl-5 text-sm text-[#34445c]">
        <li><b>Offered</b>: tick every customer you offered to today. Overdue rows turn red until you do.</li>
        <li><b>Sold</b>: tick it for a sale, then enter product, quantity (MT), rate (₹/kg), dispatch point, payment and freight. Blank boxes are allowed; the review flags them.</li>
        <li><b>✉ Email offer</b>: fill the offer, check the email, then download the draft (computer) or open it in Outlook (phone). This also ticks Offered.</li>
        <li><b>Save and review the day</b>: check today's list, then press <b>Confirm and save</b>. Any later change needs confirming again.</li>
      </ol>
      <div className="mt-5 flex justify-end gap-2">
        <button className={btnGhost} onClick={onPermanent}>Permanently close</button>
        <button className={btnPrimary} onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}

export function ReviewDialog({ offers, onConfirmed, onClose, onError }) {
  const sold = offers.filter((o) => o.sold);
  const offeredOnly = offers.filter((o) => !o.sold);
  const [busy, setBusy] = useState(false);
  const [teamLeadEmail, setTeamLeadEmail] = useState('');
  const blanks = sold.flatMap((o) => o.lines.map((l, i) => ({ who: shortName(o.customer), i, missing: ['product', 'qty', 'rate', 'deliver', 'pay', 'freight'].filter((k) => l[k] === null || l[k] === '' || l[k] === undefined) }))).filter((x) => x.missing.length);
  const totalValue = sold.reduce((s, o) => s + o.value_crore, 0);
  async function confirm(sendToLead = false) {
    if (sendToLead && !teamLeadEmail.trim()) { onError('Enter the team lead email address first.'); return; }
    setBusy(true);
    try {
      await salesApi('/day/confirm', { method: 'POST' });
      if (sendToLead) {
        const report = sold.map((o, i) => `${i + 1}. ${o.customer}\n${o.lines.map(l => `  ${l.product} | ${l.qty} MT | ₹${l.rate}/kg | Dispatch: ${l.deliver} | Freight: ${l.freight || '—'} | Payment: ${l.pay || '—'} | Value: ${lineValue(l.qty, l.rate).toFixed(3)} Cr`).join('\n')}`).join('\n\n');
        const body = `Dear Team Lead,\n\nI have reviewed and confirmed today's sales entries.\n\nDate: ${new Date().toLocaleDateString('en-IN')}\nSold customers: ${sold.length}\nTotal value: ${totalValue.toFixed(2)} Cr\n\n${report}\n\nRegards`;
        const subject = `Sales day review - ${new Date().toLocaleDateString('en-IN')}`;
        const html = `<h2>${subject}</h2><p>Dear Team Lead,</p><p>Date: ${new Date().toLocaleDateString('en-IN')} · Sold customers: ${sold.length} · Total value: ${totalValue.toFixed(2)} Cr</p>${sold.map(o => `<h3>${String(o.customer).replace(/[&<>]/g, '')}</h3><table border="1" cellpadding="6" cellspacing="0"><tr><th>Product</th><th>MT</th><th>Rate/kg</th><th>Dispatch</th><th>Freight</th><th>Payment</th><th>Value Cr</th></tr>${o.lines.map(l => `<tr><td>${String(l.product || '').replace(/[&<>]/g, '')}</td><td>${l.qty ?? ''}</td><td>${l.rate ?? ''}</td><td>${String(l.deliver || '').replace(/[&<>]/g, '')}</td><td>${String(l.freight || '').replace(/[&<>]/g, '')}</td><td>${String(l.pay || '').replace(/[&<>]/g, '')}</td><td>${lineValue(l.qty, l.rate).toFixed(3)}</td></tr>`).join('')}</table>`).join('<hr/>')}`;
        const response = await apiFetch('/api/email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to: teamLeadEmail.trim(), subject, text: body, html, automationType: 'EMAIL_SENT' }) });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.detail || 'Could not prepare the team lead email.');
        if (result.provider !== 'smtp') {
          const eml = emlDraft({ to: teamLeadEmail.trim(), subject, html, text: body });
          const href = URL.createObjectURL(new Blob([eml], { type: 'message/rfc822' }));
          const a = Object.assign(document.createElement('a'), { href, download: 'Sales_Day_Review.eml' });
          document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(href);
        }
      }
      onConfirmed();
    } catch (e) { onError(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal title="Review the Day" onClose={onClose} width="max-w-4xl">
      <p className="mb-3 text-sm text-[#4c5a71]">
        <b>{offers.length}</b> offered today, <b>{sold.length}</b> sold, value <b>{totalValue.toFixed(2)} Cr</b>.
      </p>
      {blanks.length > 0 && (
        <p role="alert" className="mb-3 rounded-[9px] bg-[#fff8ea] p-3 text-sm text-[#8a5a10]">
          Blank boxes on {blanks.length} sold line{blanks.length === 1 ? '' : 's'}: {blanks.slice(0, 6).map((b) => `${b.who} (${b.missing.join(', ')})`).join('; ')}{blanks.length > 6 ? '…' : ''}
        </p>
      )}
      <div className="max-h-[55vh] overflow-auto rounded-[10px] border border-[#e4e9f1]">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] text-[#77839a]">
            <tr><th className="px-3 py-2 !text-left">Date</th><th className="px-3 py-2 !text-left">Customer</th><th className="px-3 py-2 !text-left">Status</th><th className="px-3 py-2 !text-left">Product</th><th className="px-3 py-2 text-right">MT</th><th className="px-3 py-2 text-right">₹/kg</th><th className="px-3 py-2 !text-left">Dispatch</th><th className="px-3 py-2 !text-left">Freight</th><th className="px-3 py-2 !text-left">Payment</th><th className="px-3 py-2 !text-left">Notes</th><th className="px-3 py-2 text-right">Value</th></tr>
          </thead>
          <tbody className="divide-y divide-[#f0f2f6]">
            {[...sold, ...offeredOnly].map((o) => (
              o.lines.length ? o.lines.map((l, i) => (
                <tr key={`${o.id}-${i}`}>
                  {i === 0 && <><td rowSpan={o.lines.length} className="px-3 py-2 whitespace-nowrap">{new Date().toLocaleDateString('en-IN')}</td><td rowSpan={o.lines.length} className="px-3 py-2">{shortName(o.customer)}</td><td rowSpan={o.lines.length} className="px-3 py-2 text-[#1f8a5b]">Sold</td></>}
                  <td className="px-3 py-2">{l.product || <span className="text-[#c0392b]">blank</span>}</td>
                  <td className="px-3 py-2 text-right">{l.qty ?? <span className="text-[#c0392b]">blank</span>}</td>
                  <td className="px-3 py-2 text-right">{l.rate ?? <span className="text-[#c0392b]">blank</span>}</td>
                  <td className="px-3 py-2">{l.deliver || <span className="text-[#c0392b]">blank</span>}</td>
                  <td className="px-3 py-2">{l.freight || <span className="text-[#c0392b]">blank</span>}</td>
                  <td className="px-3 py-2">{l.pay || <span className="text-[#c0392b]">blank</span>}</td>
                  <td className="px-3 py-2">{l.notes || '—'}</td>
                  <td className="px-3 py-2 text-right">{lineValue(l.qty, l.rate).toFixed(3)}</td>
                </tr>
              )) : (
                <tr key={o.id}><td className="px-3 py-2">{new Date().toLocaleDateString('en-IN')}</td><td className="px-3 py-2">{shortName(o.customer)}</td><td className="px-3 py-2 text-[#77839a]">Offered</td><td colSpan={8} /></tr>
              )
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto_auto] sm:items-end">
        <label className={labelCls}>Team lead email<input className={inputCls} type="email" value={teamLeadEmail} onChange={e => setTeamLeadEmail(e.target.value)} placeholder="teamlead@company.com" /></label>
        <button className={btnGhost} onClick={onClose}>Back to my list</button>
        <div className="flex flex-wrap gap-2">
          <button className={btnGhost} disabled={busy || offers.length === 0} onClick={() => confirm(false)}>{busy ? 'Saving…' : 'Save review'}</button>
          <button className={btnPrimary} disabled={busy || !sold.length} onClick={() => confirm(true)}>{busy ? 'Saving…' : 'Confirm & send to team lead'}</button>
        </div>
      </div>
    </Modal>
  );
}

