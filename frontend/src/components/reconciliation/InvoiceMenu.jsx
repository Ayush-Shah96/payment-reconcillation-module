'use client';
import React, { useEffect, useRef, useState } from 'react';
import { METHOD_LABELS, inr, methodText } from './format';

/** The Invoices cell of the Payments table: a dropdown with the three ways of choosing invoices. */
export default function InvoiceMenu({ row, onPick, onView }) {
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
  return <div className="flex flex-col items-start gap-0.5">
    <button ref={button} type="button" aria-haspopup="menu" aria-expanded={!!pos} onClick={toggle} className={`recon-invoice-select ${mapped.length ? 'is-mapped' : ''}`}>
      {summary || 'Select invoices'}<span aria-hidden="true" className="ml-2 text-[9px] text-slate-400">▾</span></button>
    {mapped.length > 0 && <small className="text-slate-400">{methodText(row)}</small>}
    {pos && <div ref={menu} role="menu" className="recon-invoice-panel recon-method-menu" style={pos}>
      {Object.entries(METHOD_LABELS).map(([key, label]) => <button key={key} type="button" role="menuitem" onClick={() => { setPos(null); onPick(key); }}>{label}</button>)}
    </div>}
  </div>;
}
