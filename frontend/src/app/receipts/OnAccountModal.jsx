'use client';
import React, { useState } from 'react';
import { apiFetch } from '@/lib/shared/apiFetch';
import { dateLabel, money, responseError } from '@/lib/shared/format';

/** Mark a payment (or what is left of it) ON ACC. Open to the salesman, accounts and administrators. */
export default function OnAccountModal({ row, onClose, onDone }) {
  const [branch, setBranch] = useState(row.onAccount || '');
  const [note, setNote] = useState(row.onAccountNote || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const mapped = (row.allocations || []).reduce((s, a) => s + Number(a.amount), 0);
  const balance = Number(row.amount) - mapped;

  async function save() {
    setBusy(true); setError('');
    try {
      const response = await apiFetch(`/api/reconciliation/${row.id}/on-account`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ onAccount: branch, note: note.trim() }) });
      if (!response.ok) throw await responseError(response, 'Could not mark ON ACC.');
      onDone(`Marked ON ACC ${branch} for ${row.customerName}.`);
    } catch (err) { setError(err?.message || 'Could not mark ON ACC.'); setBusy(false); }
  }

  return <div className="recon-modal-backdrop" onClick={onClose}>
    <div className="w-[min(440px,94vw)] rounded-2xl bg-white p-5 shadow-2xl" role="dialog" aria-modal="true" aria-label="Mark ON ACC" onClick={e => e.stopPropagation()}>
      <h2 className="text-[15px] font-extrabold text-slate-900">{row.customerName}</h2>
      <p className="text-[11px] text-slate-500">{row.utr ? `UTR ${row.utr}` : 'No UTR'} · {row.bank} · {dateLabel(row.receiptDate)}</p>
      <div className="mt-3 rounded-xl bg-slate-50 px-3 py-2">
        <div className="text-[10px] font-semibold uppercase text-slate-400">Goes ON ACC</div>
        <div className="text-[18px] font-extrabold text-emerald-700">₹{money(balance)}</div>
        {mapped > 0 && <div className="text-[11px] text-slate-500">₹{money(mapped)} stays against the saved invoices.</div>}
      </div>
      <div className="mt-3 flex gap-2" role="group" aria-label="ON ACC branch">
        {['GUJ', 'MUM', 'MAH'].map(label => <button key={label} type="button" aria-pressed={branch === label} onClick={() => setBranch(label)}
          className={`flex-1 rounded-lg border px-2 py-2 text-[12px] font-bold ${branch === label ? 'border-[#1b4f99] bg-[#1b4f99] text-white' : 'border-slate-200 text-slate-600'}`}>ON ACC {label}</button>)}
      </div>
      <input type="text" maxLength={300} value={note} onChange={e => setNote(e.target.value)} placeholder="Note for Accounts (optional)" aria-label="Note for Accounts" className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2 text-[12px]" />
      {error && <div role="alert" className="forecast-inline-error mt-2">{error}</div>}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2 text-[12px] font-bold">Cancel</button>
        <button type="button" disabled={!branch || busy} onClick={save} className="rounded-lg bg-[#1b4f99] px-4 py-2 text-[12px] font-bold text-white disabled:opacity-40">{busy ? 'Saving…' : 'Mark ON ACC'}</button>
      </div>
    </div>
  </div>;
}
