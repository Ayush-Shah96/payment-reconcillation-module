'use client';
import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { dateLabel, inr, money, responseError } from '@/components/reconciliation/format';

const TYPE_LABELS = { PART: 'Part payment', ADVANCE: 'Advance', ON_ACCOUNT: 'On account', FINANCE_DISCOUNT: 'Finance discount' };

/* How this customer pays, the credit balances they hold, and setting a sheet credit against an invoice. */
export default function CustomerPanel({ customerId, invoices, editable, onChanged }) {
  const base = `/api/reconciliation/sales/customers/${customerId}`;
  const [card, setCard] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [finance, setFinance] = useState(false);
  const [form, setForm] = useState({ docNumber: '', invoiceNumber: '', amount: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await apiFetch(`${base}/card`, { cache: 'no-store' });
      if (!response.ok) throw await responseError(response, 'Could not load the customer');
      const data = await response.json();
      setCard(data); setNote(data.note || ''); setFinance(!!data.financeProgramme);
    } catch (err) { setError(err?.message || 'Could not load the customer.'); }
  }, [base]);
  useEffect(() => { load(); }, [load]);

  async function call(path, method, body) {
    setBusy(true); setError('');
    try {
      const response = await apiFetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      if (!response.ok) throw await responseError(response, 'Could not save');
      await load();
      onChanged?.();
      return true;
    } catch (err) { setError(err?.message || 'Could not save.'); return false; }
    finally { setBusy(false); }
  }

  if (!card) return <div className="text-[11px] text-slate-500">{error || 'Loading customer history…'}</div>;
  const credits = card.sheetCredits.filter(c => c.remaining > 0);
  const fact = (label, value) => <div className="rounded-lg border border-slate-200 bg-white px-2 py-1"><div className="text-[9px] uppercase text-slate-400">{label}</div><div className="text-[11px] font-bold">{value}</div></div>;

  return <div className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px]">
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {fact('Open invoices', `${card.openCount} · ${inr(card.openAmount)}`)}
      {fact('Overdue', `${card.overdueCount} · ${inr(card.overdueAmount)}`)}
      {fact('Usual payment', card.avgDaysFromDue == null ? 'Not enough history' : card.avgDaysFromDue > 0 ? `${card.avgDaysFromDue} days after due` : `${-card.avgDaysFromDue} days before due`)}
      {fact('Suggestions accepted', card.suggestions ? `${card.suggestionsAccepted} of ${card.suggestions}` : 'None yet')}
    </div>
    <div className="text-slate-500">TDS used for matching: {card.tdsPercent}%</div>

    {card.onAccount.length > 0 && <div><strong>Advance / on account not yet adjusted</strong>
      {card.onAccount.map(r => <div key={r.receiptId}>{dateLabel(r.date)} · {TYPE_LABELS[r.type]} · {money(r.balance)} of {money(r.amount)}{r.note ? ` · ${r.note}` : ''}</div>)}
      <div className="text-slate-400">To adjust one, open that receipt and select its invoices.</div></div>}

    {credits.length > 0 && <div><strong>Credit balances on the outstanding sheet</strong>
      {credits.map(c => <div key={c.docNumber}>{c.entryType || 'Credit'} {c.docNumber} · {money(c.remaining)}{c.remaining !== c.amount ? ` of ${money(c.amount)}` : ''}</div>)}
      {editable && invoices?.length > 0 && <div className="mt-1 flex flex-wrap items-center gap-1">
        <select aria-label="Credit" value={form.docNumber} onChange={e => setForm(f => ({ ...f, docNumber: e.target.value }))} className="rounded border border-slate-300 px-1 py-0.5">
          <option value="">Credit…</option>{credits.map(c => <option key={c.docNumber} value={c.docNumber}>{c.docNumber}</option>)}</select>
        <select aria-label="Invoice" value={form.invoiceNumber} onChange={e => setForm(f => ({ ...f, invoiceNumber: e.target.value }))} className="rounded border border-slate-300 px-1 py-0.5">
          <option value="">Against invoice…</option>{invoices.map(i => <option key={i.invoiceNumber} value={i.invoiceNumber}>{i.invoiceNumber} · {money(i.outstanding)}</option>)}</select>
        <input aria-label="Amount" type="number" min="0" step="0.01" placeholder="Amount" value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} className="w-28 rounded border border-slate-300 px-1 py-0.5" />
        <button type="button" disabled={busy || !form.docNumber || !form.invoiceNumber || !(Number(form.amount) > 0)} className="forecast-control disabled:opacity-40"
          onClick={async () => { if (await call(`${base}/credits/adjust`, 'POST', { ...form, amount: Number(form.amount) })) setForm({ docNumber: '', invoiceNumber: '', amount: '' }); }}>Adjust credit</button>
      </div>}
    </div>}
    {card.adjustments.length > 0 && <div><strong>Credits adjusted here</strong>
      {card.adjustments.map(a => <div key={a.id}>{a.docNumber} → {a.invoiceNumber} · {money(a.amount)} · {a.by}
        {editable && <button type="button" disabled={busy} className="ml-2 font-semibold text-[#1b4f99]" onClick={() => call(`${base}/credits/${a.id}`, 'DELETE')}>Undo</button>}</div>)}</div>}

    {card.recent.length > 0 && <div><strong>Recent receipts</strong>
      {card.recent.map((r, i) => <div key={i} className="truncate">{dateLabel(r.date)} · {money(r.amount)} · {r.invoices || TYPE_LABELS[r.type] || 'not mapped'}</div>)}</div>}

    {editable && <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2">
      <label className="flex items-center gap-1"><input type="checkbox" checked={finance} onChange={e => setFinance(e.target.checked)} /> Pays through a finance programme (about 2% short)</label>
      <input aria-label="Note about this customer" value={note} onChange={e => setNote(e.target.value)} placeholder="Note about how they pay" className="min-w-[180px] flex-1 rounded border border-slate-300 px-1.5 py-0.5" />
      <button type="button" disabled={busy} className="forecast-control" onClick={() => call(`${base}/profile`, 'POST', { financeProgramme: finance, note })}>Save</button>
    </div>}
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}
  </div>;
}
