'use client';
import React, { useEffect, useRef, useState } from 'react';
import { METHOD_LABELS, inr, methodText } from './format';

/** The Invoices cell of the Payments table: a dropdown with the three ways of choosing invoices. */
export default function InvoiceMenu({ row, auto, onPick, onView }) {
  const [pos, setPos] = useState(null);
  const button = useRef(null);
  const menu = useRef(null);
  useEffect(() => {
    if (!pos) return undefined;
    menu.current?.querySelector('button')?.focus({ preventScroll: true });
    const close = event => { if (!menu.current?.contains(event.target) && !button.current?.contains(event.target)) setPos(null); };
    const esc = event => { if (event.key === 'Escape') { setPos(null); button.current?.focus(); } };
    const away = () => setPos(null);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); window.removeEventListener('scroll', away, true); window.removeEventListener('resize', away); };
  }, [pos]);

  const mapped = row.allocations || [];
  if (String(row.kind || row.paymentKind || '').toUpperCase() === 'DISCOUNTING') return <span className="text-[10px] font-semibold text-purple-700">Admin-managed discount voucher · sales allocation disabled</span>;
  const summary = mapped.length ? `${mapped.length === 1 ? mapped[0].invoiceNumber : `${mapped.length} invoices`} · ${inr(mapped.reduce((s, a) => s + Number(a.amount), 0))}` : '';

  if (!row.customerId) return <span className="text-slate-400">Match customer first</span>;
  if (!row.canEdit) return mapped.length
    ? <button type="button" onClick={onView} className="recon-invoice-select is-mapped">{summary}<span className="ml-2 font-bold text-[#1b4f99]">View</span></button>
    : <span className="text-slate-400">None selected</span>;
  if (!row.hasInvoices) return <span className="text-slate-400">No open invoice</span>;

  function toggle() {
    if (pos) return setPos(null);
    const rect = button.current.getBoundingClientRect();
    const below = rect.bottom + 150 <= window.innerHeight;
    setPos({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 228)), ...(below ? { top: rect.bottom + 4 } : { bottom: window.innerHeight - rect.top + 4 }) });
  }
  // Saved invoices show their method; otherwise the automatic choice (Best Case or FIFO, or Manual when neither settles an invoice) is highlighted.
  const choice = !mapped.length && auto && !auto.failed ? auto : null;
  const selected = row.matchMethod ? String(row.matchMethod).toUpperCase() : choice ? choice.method : (!mapped.length && auto && auto.failed) ? 'MANUAL' : '';
  return <div className="flex min-w-[250px] flex-col items-start gap-1">
    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5" role="tablist" aria-label={`Invoice matching for ${row.customerName}`}>
      {Object.entries(METHOD_LABELS).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={selected === key} onClick={() => onPick(key)}
        className={`whitespace-nowrap rounded-md px-2 py-1 text-[9px] font-bold transition ${selected === key ? 'bg-[#1b4f99] text-white shadow-sm' : 'text-slate-600 hover:bg-white'}`}>{label}</button>)}
    </div>
    {mapped.length > 0 && <small className="text-slate-500">Saved: {summary} · {methodText(row)}</small>}
    {!mapped.length && choice && choice.decided && <small className="text-emerald-700">Suggested: {choice.count === 1 ? choice.invoices[0].invoiceNumber : `${choice.count} invoices`} · {inr(choice.total)} · open to review and save</small>}
    {!mapped.length && choice && !choice.decided && <small className="text-amber-700">No Best Case or FIFO pick settles an invoice. Choose by hand.</small>}
    {!mapped.length && !choice && !(auto && auto.failed) && row.status === 'PENDING' && !['ACCEPTED', 'REJECTED'].includes(row.salespersonStatus) && <small className="text-slate-400">Choosing the best way…</small>}
  </div>;
}
