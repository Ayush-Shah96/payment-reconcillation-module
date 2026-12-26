'use client';
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/shared/apiFetch';
import { dateLabel, money, responseError } from '@/lib/shared/format';

/* What the outstanding uploads leave for Accounts to decide: holds that may now be released, invoices still open although
   marked paid, and reductions with no money behind them. */
export default function OsCheck() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState('');

  const load = useCallback(async () => {
    try {
      const response = await apiFetch('/api/reconciliation/os-check', { cache: 'no-store' });
      if (!response.ok) throw await responseError(response, 'Could not load the outstanding check');
      setData(await response.json()); setError('');
    } catch (err) { setError(err?.message || 'Could not load the outstanding check'); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function decide(item, action) {
    if (action === 'dismiss' && !window.confirm('Record that these bill reductions were not from any payment (credit note or return)? The money stays on hold.')) return;
    setBusy(item.holdId); setError('');
    try {
      const response = await apiFetch(`/api/reconciliation/os-check/${item.holdId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, amount: item.suggested }) });
      if (!response.ok) throw await responseError(response, 'Could not save');
      await load();
    } catch (err) { setError(err?.message || 'Could not save'); await load(); }
    finally { setBusy(''); }
  }

  const release = data?.release || [], late = data?.notKnockedOff || [], noCredit = data?.noCredit || [];
  const sections = [['release', 'Holds to confirm', release.length], ['late', 'Paid, still in outstanding', late.length], ['noCredit', 'Closed without bank credit', noCredit.length]];
  return <div className="forecast-panel p-3">
    <div className="flex flex-wrap items-center gap-2">
      <strong className="text-[11px]">Outstanding check</strong>
      {sections.map(([key, label, n]) => <button key={key} type="button" aria-expanded={open === key} onClick={() => setOpen(open === key ? '' : key)} disabled={!n}
        className={`rounded-full border px-3 py-1 text-[10px] font-bold disabled:opacity-40 ${open === key ? 'border-[#1b4f99] bg-[#1b4f99] text-white' : n && key !== 'noCredit' ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-slate-200 bg-white text-slate-600'}`}>{label} ({n})</button>)}
      <button type="button" onClick={load} className="forecast-control ml-auto">↻</button>
    </div>
    {error && <div role="alert" className="forecast-inline-error mt-2">{error}</div>}
    {open === 'release' && release.length > 0 && <div className="mt-2 max-h-[40vh] overflow-auto rounded-lg border border-slate-200"><table className="recon-pick-table">
      <thead><tr><th>Customer</th><th>Payment on hold</th><th>Bills that went down in the outstanding</th><th className="text-right">Release</th><th /></tr></thead>
      <tbody>{release.map(item => <tr key={item.holdId}>
        <td className="font-semibold">{item.customerName}</td>
        <td>₹{money(item.held)} · {dateLabel(item.receiptDate)} · {item.bank}<small className="block text-slate-400">{[item.mappedInvoices, item.onAccount && `ON ACC ${item.onAccount}`].filter(Boolean).join(' + ') || 'invoices not chosen'}</small></td>
        <td>{item.reductions.map(x => <div key={`${x.invoiceNumber}-${x.uploadDate}`}>{x.invoiceNumber}: ₹{money(x.amount)} <span className="text-slate-400">({dateLabel(x.uploadDate)})</span></div>)}</td>
        <td className="text-right font-bold">₹{money(item.suggested)}</td>
        <td className="whitespace-nowrap"><button type="button" disabled={busy === item.holdId} onClick={() => decide(item, 'release')} className="rounded-lg bg-[#00072D] px-2.5 py-1 text-[10px] font-bold text-white disabled:opacity-50">Yes, this money paid them</button>
          <button type="button" disabled={busy === item.holdId} onClick={() => decide(item, 'dismiss')} className="ml-2 text-[10px] font-semibold text-[#1b4f99] underline">Credit note / return</button></td>
      </tr>)}</tbody></table></div>}
    {open === 'late' && late.length > 0 && <div className="mt-2 max-h-[40vh] overflow-auto rounded-lg border border-slate-200"><table className="recon-pick-table">
      <thead><tr><th>Customer</th><th>Invoice</th><th className="text-right">Paid amount</th><th className="text-right">Still outstanding</th><th>Paid on</th><th>UTR</th><th>Salesman</th></tr></thead>
      <tbody>{late.map(x => <tr key={`${x.receiptId}-${x.invoiceNumber}`}><td className="font-semibold">{x.customerName}</td><td>{x.invoiceNumber}</td><td className="text-right">₹{money(x.amount)}</td>
        <td className="text-right">₹{money(x.outstanding)}</td><td>{dateLabel(x.markedOn)}</td><td>{x.utr || '—'}</td><td>{x.salesman || '—'}</td></tr>)}</tbody></table></div>}
    {open === 'noCredit' && noCredit.length > 0 && <div className="mt-2 max-h-[40vh] overflow-auto rounded-lg border border-slate-200"><table className="recon-pick-table">
      <thead><tr><th>Customer</th><th>Invoice</th><th className="text-right">Reduced by</th><th>Outstanding file of</th></tr></thead>
      <tbody>{noCredit.map(x => <tr key={`${x.customerName}-${x.invoiceNumber}-${x.uploadDate}`}><td className="font-semibold">{x.customerName}</td><td>{x.invoiceNumber}</td><td className="text-right">₹{money(x.amount)}</td><td>{dateLabel(x.uploadDate)}</td></tr>)}</tbody></table></div>}
  </div>;
}
