'use client';
import { useEffect, useState } from 'react';
import { salesApi } from './api';
import { PLACES, shortName } from './util';

export const DEFAULT_TEMPLATE = {
  subject: 'Offer: {product} – Chem Nine',
  body: 'Dear {contact},\n\nGreetings from Chem Nine. We are pleased to offer:\n\nProduct: {product}\nQuantity: {qty} MT\nRate: Rs {rate} per kg\nPayment: {payment}\nDelivery from: {deliver}\nFreight: {freight}\nValidity: {valid}\n{notes}\nPlease confirm at the earliest.\n\n{signature}',
  signature: 'Regards,\n{name}\nSales, Chem Nine\nMobile: (add your number)',
  cc: '',
};

export function Modal({ title, onClose, children, width = 'max-w-xl' }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[#1b2943]/35 p-3 sm:p-8" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`w-full ${width} rounded-[15px] bg-white p-5 shadow-[0_12px_40px_rgba(29,45,76,.18)]`}>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-[17px] font-extrabold tracking-[-.02em] text-[#1b2943]">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="rounded px-2 py-1 text-[#77839a] hover:bg-[#f1f2f5]">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export const inputCls = 'w-full min-h-[36px] rounded-[9px] border border-[#e2e8f0] bg-white px-3 text-[12.5px] text-[#1b2943] outline-none focus:border-[#315bd6]';
export const labelCls = 'mb-3 block text-[10.5px] font-semibold text-[#77839a]';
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
    <Modal title={`Customer details · ${shortName(customer.name)}`} onClose={onClose} width="max-w-2xl">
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
        <li><b>Review day</b>: check today's list and press <b>Confirm and save</b>. Use <b>Send to team lead</b> for a draft email of the day. Any later change needs confirming again.</li>
      </ol>
      <div className="mt-5 flex justify-end gap-2">
        <button className={btnGhost} onClick={onPermanent}>Permanently close</button>
        <button className={btnPrimary} onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}
