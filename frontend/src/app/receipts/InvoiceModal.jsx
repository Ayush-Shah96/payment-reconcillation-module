'use client';
import React, { useEffect } from 'react';
import { dateLabel, methodText, money } from '@/lib/shared/format';

function Shell({ row, title, subtitle, onClose, children }) {
  useEffect(() => {
    const esc = event => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  return <div className="recon-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="recon-modal recon-invoice-modal" role="dialog" aria-modal="true" aria-label={title}>
      <div className="flex items-start justify-between gap-3">
        <div><h2 className="recon-modal-title">{title}</h2>
          <p className="mt-1 text-[11px] text-slate-600"><strong>{row.customerName}</strong> · ₹{money(row.amount)} · {row.utr || 'No UTR'} · {row.bank} · {dateLabel(row.receiptDate)}</p>
          {subtitle && <p className="mt-1 text-[10px] text-slate-500">{subtitle}</p>}</div>
        <button type="button" onClick={onClose} aria-label="Close" className="px-2 text-lg leading-none text-slate-500">×</button>
      </div>
      {children}
    </div>
  </div>;
}

/** Read-only: the invoices Sales selected for one receipt (accounts, and anyone who cannot edit it). */
export function SelectedInvoicesModal({ row, onClose }) {
  const details = new Map((row.invoices || []).map(i => [i.invoiceNumber, i]));
  const total = (row.allocations || []).reduce((sum, a) => sum + Number(a.amount), 0);
  const left = Number(row.amount) - total;
  const marked = row.salespersonStatus === 'ACCEPTED';
  return <Shell row={row} title="Invoices selected by Sales" onClose={onClose}
    subtitle={[row.mappedBy && `Selected by ${row.mappedBy}`, methodText(row), marked ? 'Marked paid' : 'Not yet marked paid'].filter(Boolean).join(' · ')}>
    <div className="mt-3 max-h-[52vh] overflow-auto rounded-lg border border-slate-200">
      <table className="recon-pick-table">
        <thead><tr><th>Invoice</th><th>Invoice date</th><th>Due date</th><th className="text-right">Invoice amount</th><th className="text-right">OS amount</th><th className="text-right">Paid by this receipt</th><th>Note</th></tr></thead>
        <tbody>{(row.allocations || []).map(a => <tr key={a.invoiceNumber}>
          <td className="font-semibold">{a.invoiceNumber}</td><td>{dateLabel(details.get(a.invoiceNumber)?.invoiceDate)}</td><td>{dateLabel(details.get(a.invoiceNumber)?.dueDate)}</td>
          <td className="text-right">{details.get(a.invoiceNumber)?.invoiceAmount ? money(details.get(a.invoiceNumber).invoiceAmount) : '—'}</td>
          <td className="text-right">{details.has(a.invoiceNumber) ? money(details.get(a.invoiceNumber).outstanding) : '—'}</td>
          <td className="text-right font-semibold">{money(a.amount)}</td><td>{a.note || '—'}</td></tr>)}</tbody>
        <tfoot><tr><td colSpan="5">{row.allocations?.length || 0} invoice{row.allocations?.length === 1 ? '' : 's'}</td><td className="text-right">{money(total)}</td><td /></tr></tfoot>
      </table>
    </div>
    {left > 0.005 && <p className="mt-2 text-[10px] font-semibold text-amber-700">₹{money(left)} of this receipt is {row.onAccount ? `ON ACC ${row.onAccount}${row.onAccountNote ? ` · ${row.onAccountNote}` : ''}` : 'not set against any invoice'}.</p>}
  </Shell>;
}
