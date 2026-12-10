'use client';
import React, { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { money, responseError } from './format';

/** Administrator: give a bank credit a customer. Opens with the closest names; the choice is remembered for that remitter. */
export default function AssignCustomer({ row, onClose, onDone }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState(null);
  const [suggested, setSuggested] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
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
  async function assign(c) {
    if (row.allocations?.length && !window.confirm('Changing the customer removes the invoices selected for this payment. Continue?')) return;
    setErr(''); setBusy(true);
    const r = await apiFetch(`/api/reconciliation/${row.id}/customer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customerId: c.id }) });
    if (!r.ok) { setErr((await responseError(r, 'Could not assign')).message); setBusy(false); return; }
    const result = await r.json();
    onDone(`Sent to ${result.salesman || 'the customer'}'s salesman as ${c.name}.${result.alsoApplied ? ` ${result.alsoApplied} more payment${result.alsoApplied === 1 ? '' : 's'} with the same name moved too.` : ''}`);
  }
  return <div className="recon-modal-backdrop" onClick={onClose}>
    <div className="recon-modal" role="dialog" aria-modal="true" aria-label="Assign customer" onClick={e => e.stopPropagation()}>
      <div className="flex items-start justify-between gap-3"><div><h2 className="recon-modal-title">Assign customer</h2><p className="mt-1 text-[10px] text-slate-500">₹{money(row.amount ?? row.collected)} · {row.utr || 'No UTR'} · {row.bank}</p></div><button type="button" onClick={onClose} className="text-xl text-slate-400" aria-label="Close">×</button></div>
      <p className="mt-2 text-[10px] text-slate-500">{row.particulars}</p>
      <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search all customers…" className="recon-modal-input" aria-label="Search customer" />
      {suggested && list?.length > 0 && <p className="mt-2 text-[10px] font-semibold text-slate-500">Closest names</p>}
      <div className="mt-2 max-h-[240px] overflow-auto rounded-lg border border-slate-200">
        {list === null ? <div className="p-3 text-[10px] text-slate-400">Loading…</div>
          : list.length === 0 ? <div className="p-3 text-[10px] text-slate-400">{suggested ? 'No close name. Type to search.' : 'No customer found.'}</div>
            : list.map(c => <button key={c.id} type="button" disabled={busy} onClick={() => assign(c)} className="block w-full border-b border-slate-100 px-3 py-2 text-left text-[11px] hover:bg-slate-50">{c.name}</button>)}
      </div>
      {err && <div role="alert" className="forecast-inline-error mt-2">{err}</div>}
    </div>
  </div>;
}
