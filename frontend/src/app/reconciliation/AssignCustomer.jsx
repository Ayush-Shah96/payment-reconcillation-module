'use client';
import React, { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/shared/apiFetch';
import { money, responseError } from '@/lib/shared/format';

const KIND_OPTIONS = [['REGULAR', 'Bank transfer'], ['CHEQUE', 'Cheque'], ['ADVANCE', 'Advance'], ['DISCOUNTING', 'Discounting'], ['LC', 'Line of credit / LC'], ['OTHER', 'Other']];

/** Administrator: give a bank credit its customer and say what kind of payment it is. Opens with the closest names. The choices are
 *  remembered for that payer (by name and by narration pattern) so later credits from them are handled the same way. */
export default function AssignCustomer({ row, onClose, onDone, onNotCustomer, onSendBack }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState(null);
  const [suggested, setSuggested] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState(null);
  const [kind, setKind] = useState(row.kind || 'REGULAR');
  useEffect(() => {
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const r = await apiFetch(`/api/reconciliation/customers?receiptId=${encodeURIComponent(row.id)}&search=${encodeURIComponent(q)}`, { cache: 'no-store' });
        if (!r.ok) throw await responseError(r, 'Could not load customers');
        const data = await r.json();
        if (alive) { setList(data.customers || []); setSuggested(!!data.suggested); }
      } catch (e) { if (alive) setErr(e?.message || 'Could not load customers.'); }
    }, q ? 250 : 0);
    return () => { alive = false; clearTimeout(t); };
  }, [q, row.id]);
  async function save() {
    if (pick && pick.id !== row.customerId && row.allocations?.length && !window.confirm('Changing the customer removes the invoices selected for this payment. Continue?')) return;
    setErr(''); setBusy(true);
    const r = await apiFetch(`/api/reconciliation/${row.id}/classify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customerId: pick?.id || '', kind }) });
    if (!r.ok) { setErr((await responseError(r, 'Could not save')).message); setBusy(false); return; }
    const result = await r.json();
    const label = KIND_OPTIONS.find(([k]) => k === kind)?.[1] || kind;
    onDone(`Saved as ${label}${pick ? ` for ${pick.name}` : ''}.${result.alsoApplied ? ` ${result.alsoApplied} more payment(s) from the same payer were mapped too.` : ''}`);
  }
  return <div className="recon-modal-backdrop" onClick={onClose}>
    <div className="recon-modal" role="dialog" aria-modal="true" aria-label="Customer and payment type" onClick={e => e.stopPropagation()}>
      <div className="flex items-start justify-between gap-3"><div><h2 className="recon-modal-title">{row.customerName ? 'Customer and payment type' : 'Map this payment'}</h2><p className="mt-1 text-[10px] text-slate-500">₹{money(row.amount ?? row.collected)} · {row.utr || 'No UTR'} · {row.bank}</p></div><button type="button" onClick={onClose} className="text-xl text-slate-400" aria-label="Close">×</button></div>
      <p className="mt-2 text-[10px] text-slate-500">{row.particulars}</p>
      {!row.customerName && row.companyName && <p className="mt-1 text-[11px] text-slate-700">Payer as the bank wrote it: <strong>{row.companyName}</strong></p>}
      {row.adminNote && <p className="mt-1 rounded-lg bg-amber-50 px-2 py-1 text-[11px] text-amber-800">Sent for review: {row.adminNote}</p>}
      <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search all customers…" className="recon-modal-input" aria-label="Search customer" />
      {suggested && list?.length > 0 && <p className="mt-2 text-[10px] font-semibold text-slate-500">Closest names</p>}
      <div className="mt-2 max-h-[240px] overflow-auto rounded-lg border border-slate-200">
        {list === null ? <div className="p-3 text-[10px] text-slate-400">Loading…</div>
          : list.length === 0 ? <div className="p-3 text-[10px] text-slate-400">{suggested ? 'No close name. Type to search.' : 'No customer found.'}</div>
            : list.map(c => <button key={c.id} type="button" disabled={busy} onClick={() => setPick(c)} className={`block w-full border-b border-slate-100 px-3 py-2 text-left text-[11px] hover:bg-slate-50 ${pick?.id === c.id ? 'bg-blue-50 font-bold text-[#1b4f99]' : ''}`}>{pick?.id === c.id ? '✓ ' : ''}{c.name}</button>)}
      </div>
      <div className="mt-2 text-[10px] text-slate-600">{pick ? <>Customer: <strong>{pick.name}</strong></> : row.customerName ? <>Customer stays <strong>{row.customerName}</strong> (pick another above to change it)</> : 'No customer picked yet (needed for the salesman to receive it)'}</div>
      <div className="mt-3"><div className="text-[10px] font-semibold text-slate-500">What kind of payment is this?{row.kindWhy && !row.paymentKind ? ` (suggested: ${row.kindWhy})` : ''}</div>
        <div className="mt-1 flex flex-wrap gap-1.5">{KIND_OPTIONS.map(([k, label]) => <button key={k} type="button" onClick={() => setKind(k)} aria-pressed={kind === k}
          className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${kind === k ? 'border-[#1b4f99] bg-[#eef3fb] text-[#1b4f99]' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{label}</button>)}</div></div>
      <p className="mt-3 text-[10.5px] text-slate-600">The customer you pick is remembered for later payments from this payer.</p>
      {err && <div role="alert" className="forecast-inline-error mt-2">{err}</div>}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {onNotCustomer && <button type="button" onClick={onNotCustomer} className="mr-auto text-[11px] text-slate-500 underline">Not a customer payment</button>}
        {onSendBack && <button type="button" onClick={onSendBack} className="rounded-lg border border-slate-200 px-3 py-1.5 text-[11px] font-semibold">Send back to salesman</button>}<button type="button" onClick={onClose} className="rounded-lg border border-slate-200 px-3 py-1.5 text-[11px]">Cancel</button>
        <button type="button" disabled={busy} onClick={save} className="rounded-lg bg-[#00072D] px-4 py-1.5 text-[11px] font-bold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button></div>
    </div>
  </div>;
}
