'use client';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

export function inr(value) {
  const n = Number(value || 0), abs = Math.abs(n);
  if (abs >= 10000000) return `₹${(n / 10000000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr`;
  if (abs >= 100000) return `₹${(n / 100000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} L`;
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}
export function money(value) {
  return Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function dateLabel(value) {
  if (!value) return '—';
  const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
export async function responseError(response, fallback) {
  const payload = await response.json().catch(() => ({}));
  return new Error(payload.detail || payload.message || `${fallback} (${response.status})`);
}

/* ------------------------------------------------------------------------------------------------------------------
   INVOICES dropdown: the customer's open invoices. The salesman ticks the invoices this credit pays, sets the amounts, saves.
------------------------------------------------------------------------------------------------------------------ */
export default function InvoiceDropdown({ row, saving, onSave }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState({});
  const [matchingMethod, setMatchingMethod] = useState(row.matchingMethod || 'MANUAL');
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const button = useRef(null);
  const panel = useRef(null);
  const editable = row.canEdit;
  const invoices = row.invoices || [];
  const mapped = row.allocations || [];
  const discountRate = Number(row.discountRate || 0);
  const settlementLimit = discountRate > 0 && discountRate < 100
    ? Number(row.amount || 0) / ((1 - discountRate / 100) * (1 - 0.001 / 1.18))
    : Number(row.amount || 0);

  function openPanel() {
    setPicked(Object.fromEntries(invoices.filter(i => i.mappedAmount).map(i => [i.invoiceNumber, String(i.mappedAmount)])));
    setMatchingMethod(row.matchingMethod || 'MANUAL');
    setOpen(true);
  }
  function chooseMethod(method) {
    setMatchingMethod(method);
    if (method === 'MANUAL') return;
    const limit = Math.max(0, Math.round(settlementLimit * 100));
    const ordered = [...invoices].filter(i => Number(i.outstanding) > 0)
      .sort((a, b) => String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31')));
    const next = {};
    if (method === 'FIFO') {
      let remaining = limit;
      for (const invoice of ordered) {
        if (remaining <= 0) break;
        const cents = Math.min(remaining, Math.round(Number(invoice.outstanding) * 100));
        if (cents > 0) { next[invoice.invoiceNumber] = (cents / 100).toFixed(2); remaining -= cents; }
      }
    } else {
      // Best case: choose the combination of whole open invoices whose total is closest
      // to the receipt without exceeding it (e.g. 12 + 18 from 12, 18 and 11 for a 30 receipt).
      let sums = new Map([[0, []]]);
      for (let idx = 0; idx < ordered.length; idx++) {
        const cents = Math.round(Number(ordered[idx].outstanding) * 100);
        if (!cents || cents > limit) continue;
        const additions = [];
        for (const [sum, indexes] of sums) {
          const total = sum + cents;
          if (total <= limit && !sums.has(total)) additions.push([total, [...indexes, idx]]);
        }
        for (const entry of additions) sums.set(...entry);
        if (sums.size > 100000) break;
      }
      const best = Array.from(sums.keys()).reduce((max, value) => value > max ? value : max, 0);
      if (best > 0) {
        for (const idx of sums.get(best) || []) next[ordered[idx].invoiceNumber] = Number(ordered[idx].outstanding).toFixed(2);
      } else if (ordered.length && limit > 0) {
        const first = ordered[0];
        next[first.invoiceNumber] = (Math.min(limit, Math.round(Number(first.outstanding) * 100)) / 100).toFixed(2);
      }
    }
    setPicked(next);
  }
  // Fixed positioning keeps the panel from being clipped by the scrolling table.
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const rect = button.current.getBoundingClientRect();
    const width = Math.min(520, window.innerWidth - 24);
    const height = panel.current?.offsetHeight || 320;
    const below = rect.bottom + 6 + height <= window.innerHeight;
    setPos({ left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)), top: below ? rect.bottom + 6 : Math.max(12, rect.top - height - 6), width });
  }, [open, picked]);
  useEffect(() => {
    if (!open) return undefined;
    const close = event => { if (!panel.current?.contains(event.target) && !button.current?.contains(event.target)) setOpen(false); };
    const esc = event => { if (event.key === 'Escape') setOpen(false); };
    const scroll = event => { if (!panel.current?.contains(event.target)) setOpen(false); };
    const resize = () => setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', resize);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); window.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', resize); };
  }, [open]);

  const total = Object.values(picked).reduce((sum, v) => sum + (Number(v) || 0), 0);
  const left = settlementLimit - total;
  function toggle(invoice) {
    setPicked(current => {
      const next = { ...current };
      if (invoice.invoiceNumber in next) { delete next[invoice.invoiceNumber]; return next; }
      const remaining = settlementLimit - Object.values(next).reduce((sum, v) => sum + (Number(v) || 0), 0);
      next[invoice.invoiceNumber] = String(Math.max(0, Math.min(Number(invoice.outstanding), Math.round(remaining * 100) / 100)));
      return next;
    });
  }
  const items = Object.entries(picked).map(([invoiceNumber, amount]) => ({ invoiceNumber, amount: Number(amount) })).filter(i => i.amount > 0);
  const tooMuch = left < -0.005 || invoices.some(i => i.invoiceNumber in picked && Number(picked[i.invoiceNumber]) > Number(i.outstanding) + 0.005);

  if (!row.customerId) return <span className="text-slate-400">Match customer first</span>;
  if (!invoices.length) return <span className="text-slate-400">No open invoice</span>;
  const label = mapped.length
    ? <span className="flex flex-col items-start leading-tight">{mapped.slice(0, 2).map(a => <strong key={a.invoiceNumber}>{a.invoiceNumber} <span className="font-normal text-slate-500">· {inr(a.amount)}</span></strong>)}{mapped.length > 2 && <span className="text-slate-500">+{mapped.length - 2} more</span>}</span>
    : <span className="text-slate-600">{row.suggestedInvoice ? <>Select · <span className="text-slate-400">suggested {row.suggestedInvoice.invoiceNumber}</span></> : 'Select invoices'}</span>;
  return <>
    <button ref={button} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => (open ? setOpen(false) : openPanel())}
      className={`recon-invoice-select ${mapped.length ? 'is-mapped' : ''}`}>{label}<span aria-hidden="true" className="ml-2 text-[9px] text-slate-400">▾</span></button>
    {open && <div ref={panel} role="dialog" aria-label={`Invoices for ${row.customerName}`} className="recon-invoice-panel" style={{ top: pos.top, left: pos.left, width: pos.width }}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-600">
        <span><strong>{row.customerName}</strong> · bank {inr(row.amount)}{discountRate > 0 ? ` · ${discountRate}% discount · invoice settlement up to ${inr(settlementLimit)}` : ''}</span>
        <span className={tooMuch ? 'font-bold text-red-600' : 'font-semibold'}>Mapped {inr(total)} · Left {inr(left)}</span>
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 p-2">
        <label className="text-[10px] font-semibold text-slate-600" htmlFor={`matching-${row.id}`}>Matching method</label>
        <select id={`matching-${row.id}`} value={matchingMethod} disabled={!editable || saving} onChange={e => chooseMethod(e.target.value)} className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold">
          <option value="BEST">Best Case Matching</option><option value="FIFO">FIFO · oldest invoice first</option><option value="MANUAL">Manual</option>
        </select>
        <span className="text-[9px] text-slate-500">You can change the selected invoices and amounts before saving.</span>
      </div>
      <div className="max-h-[240px] overflow-auto">
        <table className="w-full text-[10px]">
          <thead className="sticky top-0 bg-white"><tr className="text-left text-slate-500"><th className="w-7" /><th>Invoice</th><th>Due</th><th className="text-right">Outstanding</th><th className="pl-2">Hint</th><th className="text-right">Amount</th></tr></thead>
          <tbody>{invoices.map(invoice => {
            const on = invoice.invoiceNumber in picked;
            return <tr key={invoice.invoiceNumber} className="border-t border-slate-100">
              <td><input type="checkbox" aria-label={`Map invoice ${invoice.invoiceNumber}`} checked={on} disabled={!editable || saving} onChange={() => toggle(invoice)} /></td>
              <td className="font-semibold">{invoice.invoiceNumber}</td><td>{dateLabel(invoice.dueDate)}</td><td className="text-right">{money(invoice.outstanding)}</td>
              <td className="pl-2 text-slate-400">{invoice.hint || ''}</td>
              <td className="text-right">{on ? <input type="number" min="0" step="0.01" aria-label={`Amount for ${invoice.invoiceNumber}`} value={picked[invoice.invoiceNumber]} disabled={!editable || saving}
                onChange={event => setPicked(current => ({ ...current, [invoice.invoiceNumber]: event.target.value }))} className="w-24 rounded border border-slate-300 px-1 py-0.5 text-right" /> : '—'}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" disabled={!editable || saving || tooMuch} onClick={async () => { if (await onSave(items, false, matchingMethod)) setOpen(false); }} className="rounded-lg border border-[#1b4f99] px-3 py-1.5 text-[10px] font-bold text-[#1b4f99] disabled:opacity-40">{saving ? 'Saving…' : 'Save'}</button>
        <button type="button" disabled={!editable || saving || tooMuch || !items.length} onClick={async () => { if (await onSave(items, true, matchingMethod)) setOpen(false); }} className="rounded-lg bg-[#00072D] px-3 py-1.5 text-[10px] font-bold text-white disabled:opacity-40">Save &amp; mark paid</button>
        <button type="button" onClick={() => setOpen(false)} className="ml-auto text-[10px] font-semibold text-slate-500">Close</button>
        {row.mappedBy && <span className="w-full text-[10px] text-slate-500">Mapped by {row.mappedBy}</span>}
        {!editable && <span className="w-full text-[10px] text-slate-500">Only the salesman maps invoices; accounts reviews them.</span>}
      </div>
    </div>}
  </>;
}

