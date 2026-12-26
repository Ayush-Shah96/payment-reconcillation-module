'use client';
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/shared/apiFetch';
import { Modal, btnGhost } from '@/app/offers/Dialogs';
import { dateLabel, money, responseError } from '@/lib/shared/format';

/* Money that is in the bank but not yet knocked off. Check here before asking a customer for payment. */
export default function DoNotChase({ onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [find, setFind] = useState('');
  const [releasing, setReleasing] = useState(null);      // hold id being released by an administrator
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    try {
      const response = await apiFetch('/api/reconciliation/sales/do-not-chase', { cache: 'no-store' });
      if (!response.ok) throw await responseError(response, 'Could not load the list');
      setData(await response.json());
    } catch (err) { setError(err?.message || 'Could not load the list'); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function release(holdId) {
    setError('');
    try {
      const response = await apiFetch(`/api/reconciliation/holds/${holdId}/release`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) });
      if (!response.ok) throw await responseError(response, 'Could not release the hold');
      setReleasing(null); setReason(''); await load();
    } catch (err) { setError(err?.message || 'Could not release the hold'); }
  }

  const rows = (data?.rows || []).filter(r => !find || r.customerName?.toLowerCase().includes(find.trim().toLowerCase()));
  return <Modal title="Paid, do not chase" onClose={onClose} width="max-w-5xl">
    <p className="mb-2 text-xs text-[#77839a]">Ask only for the “still to ask” amount. Automatic reminder mails do not read this list, so check it before they go out.</p>
    <input value={find} onChange={e => setFind(e.target.value)} placeholder="Find customer…" aria-label="Find customer" className="recon-modal-input mb-2" />
    {error && <p role="alert" className="forecast-inline-error">{error}</p>}
    {!data && !error && <p className="py-6 text-center text-sm text-[#77839a]">Loading…</p>}
    {data && !rows.length && <p className="py-6 text-center text-sm text-[#77839a]">No money is waiting to be knocked off.</p>}
    {rows.length > 0 && <div className="max-h-[60vh] overflow-auto rounded-lg border border-slate-200">
      <table className="recon-pick-table">
        <thead><tr><th>Customer</th><th>Salesman</th><th className="text-right">Outstanding</th><th className="text-right">Already paid</th><th className="text-right">Still to ask</th><th>Payments waiting</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.customerId}>
          <td className="font-semibold">{r.customerName}</td><td>{r.salesman || '—'}</td>
          <td className="text-right">₹{money(r.outstanding)}</td><td className="text-right font-semibold text-emerald-700">₹{money(r.held)}</td><td className="text-right font-bold">₹{money(r.chaseable)}</td>
          <td>{r.receipts.map(x => <div key={x.holdId} className="mb-1">
            ₹{money(x.held)} · {dateLabel(x.date)} · {x.bank} · {[x.invoices, x.onAccount && `ON ACC ${x.onAccount}`].filter(Boolean).join(' + ') || 'invoices not chosen'}
            {data.canRelease && (releasing === x.holdId
              ? <span className="mt-1 flex gap-1"><input value={reason} onChange={e => setReason(e.target.value)} placeholder="Reason" aria-label="Reason for release" className="rounded border border-slate-300 px-1.5 py-0.5" />
                <button type="button" className={btnGhost} disabled={reason.trim().length < 5} onClick={() => release(x.holdId)}>Release</button>
                <button type="button" className={btnGhost} onClick={() => setReleasing(null)}>Cancel</button></span>
              : <button type="button" onClick={() => { setReleasing(x.holdId); setReason(''); }} className="ml-2 text-[10px] font-semibold text-[#1b4f99] underline">Release</button>)}
          </div>)}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </Modal>;
}
