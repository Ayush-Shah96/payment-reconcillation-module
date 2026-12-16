'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { METHOD_LABELS, dateLabel, money, responseError } from '@/components/reconciliation/format';

const paise = value => Math.round((Number(value) || 0) * 100);
const asPicks = list => Object.fromEntries((list || []).filter(i => i.amount != null).map(i => [i.invoiceNumber, String(i.amount)]));
async function getJson(path) {
  const response = await apiFetch(path, { cache: 'no-store' });
  if (!response.ok) throw await responseError(response, 'Could not load invoices');
  return response.json();
}

/** Invoice-only UTR mapping. Voucher/email composition is intentionally deferred until the inbox is fully mapped. */
export default function VoucherModal({ row, method: initialMethod, onClose, onSave }) {
  const editable = !!row.canEdit;
  const [method, setMethod] = useState(initialMethod || 'MANUAL');
  const [invoices, setInvoices] = useState(null);
  const [picked, setPicked] = useState(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [suggesting, setSuggesting] = useState(false);

  useEffect(() => {
    const esc = event => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);

  useEffect(() => {
    let alive = true;
    getJson(`/api/reconciliation/sales/receipts/${row.id}/proposal?method=MANUAL`)
      .then(result => {
        if (!alive) return;
        setInvoices(result.invoices || []);
        setPicked(asPicks(result.invoices));
      })
      .catch(err => { if (alive) setError(err?.message || 'Could not load the customer invoices.'); });
    return () => { alive = false; };
  }, [row.id]);

  const picks = picked || {};
  const totalPaise = Object.values(picks).reduce((sum, value) => sum + paise(value), 0);
  const total = totalPaise / 100;
  const left = (paise(row.amount) - totalPaise) / 100;
  const over = (invoices || []).find(invoice => invoice.invoiceNumber in picks && paise(picks[invoice.invoiceNumber]) > paise(invoice.outstanding));
  const invalid = Object.keys(picks).find(number => !(Number(picks[number]) > 0));
  const problem = left < 0 ? `Mapped amount is ₹${money(-left)} more than this UTR.`
    : over ? `${over.invoiceNumber} has only ₹${money(over.outstanding)} outstanding.`
      : invalid ? `Enter a valid amount for ${invalid}.` : '';
  const shown = useMemo(() => (invoices || []).filter(invoice => !filter || invoice.invoiceNumber.toLowerCase().includes(filter.trim().toLowerCase())), [invoices, filter]);

  async function applySuggestion() {
    if (method === 'MANUAL') return;
    setSuggesting(true); setError(''); setStatus('');
    try {
      const result = await getJson(`/api/reconciliation/sales/receipts/${row.id}/proposal?method=${method}`);
      setInvoices(result.invoices || []);
      setPicked(asPicks(result.invoices));
      if (Object.keys(asPicks(result.invoices)).length) setStatus(`${method === 'BEST' ? 'Best Case' : 'FIFO'} suggestion loaded. Review it and save when correct.`);
      else setStatus(method === 'BEST' ? 'No unique, evidence-backed match was found. Select the invoice(s) manually.' : 'No open invoices are available for this receipt.');
    } catch (err) { setError(err?.message || 'Could not suggest invoices.'); }
    finally { setSuggesting(false); }
  }

  function choose(next) {
    setMethod(next); setStatus(''); setError('');
    // Changing tabs alone never applies a proposal. This keeps the invoice list unselected on open.
  }

  function toggle(invoice) {
    setStatus('');
    setPicked(current => {
      const next = { ...(current || {}) };
      if (invoice.invoiceNumber in next) { delete next[invoice.invoiceNumber]; return next; }
      const remaining = paise(row.amount) - Object.values(next).reduce((sum, value) => sum + paise(value), 0);
      next[invoice.invoiceNumber] = String(Math.max(0, Math.min(paise(invoice.outstanding), remaining)) / 100);
      return next;
    });
  }

  async function save() {
    setSaving(true); setError(''); setStatus('');
    const items = Object.entries(picks).map(([invoiceNumber, amount]) => ({ invoiceNumber, amount: Number(amount) }));
    try {
      await onSave(items, method, false);
      setStatus(items.length ? 'Invoice mapping saved. The Accounts email is enabled after all eligible UTRs are mapped.' : 'Invoice mapping cleared.');
    } catch (err) { setError(err?.message || 'Could not save invoice mapping.'); }
    finally { setSaving(false); }
  }

  const dark = 'rounded-lg bg-[#1b4f99] px-4 py-2 text-[11px] font-bold text-white disabled:opacity-40';
  return <div className="recon-modal-backdrop">
    <div className="recon-voucher-modal recon-invoice-only-modal" role="dialog" aria-modal="true" aria-label="Map UTR to customer invoices">
      <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-3">
        <div>
          <h2 className="recon-modal-title">{row.customerName || 'Customer invoices'}</h2>
          <p className="mt-0.5 text-[11px] text-slate-600">₹{money(row.amount)} · UTR: {row.utr || 'Not available'} · {row.bank || 'Bank'} · {dateLabel(row.receiptDate)}</p>
          <p className="mt-1 text-[10px] text-slate-500">Choose the invoice(s) paid by this bank credit. Saving here records the mapping only; it does not mark the receipt Paid.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="px-2 text-xl leading-none text-slate-500">×</button>
      </header>
      <section className="recon-voucher-pane" aria-label="Customer open invoices">
        {editable ? <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex gap-1" role="tablist" aria-label="Invoice matching method">
              {Object.entries(METHOD_LABELS).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={method === key}
                disabled={saving || suggesting} onClick={() => choose(key)}
                className={`rounded-full border px-3 py-1.5 text-[11px] font-semibold ${method === key ? 'border-[#1b4f99] bg-[#1b4f99] text-white' : 'border-slate-300 bg-white text-slate-600'}`}>{label}</button>)}
            </div>
            {method !== 'MANUAL' && <button type="button" disabled={suggesting || saving || !invoices?.length} onClick={applySuggestion} className="forecast-control font-bold disabled:opacity-40">
              {suggesting ? 'Checking…' : `Suggest ${method === 'BEST' ? 'Best Case' : 'FIFO'} invoices`}
            </button>}
          </div>
          <p className="text-[10px] text-slate-500">{method === 'BEST'
            ? 'Best Case suggests only explicit invoice references or a unique amount / invoice-run match. Ambiguous matches stay unselected.'
            : method === 'FIFO' ? 'FIFO suggests oldest-due invoices first. Review the suggested amounts before saving.'
              : 'Manual mapping: tick only the invoices this UTR pays and enter the amounts.'}</p>
          {invoices === null && !error && <div className="forecast-empty">Loading customer invoices…</div>}
          {invoices?.length === 0 && <div className="forecast-empty">This customer has no open invoices.</div>}
          {invoices?.length > 8 && <input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Find invoice number…" aria-label="Find invoice" className="recon-modal-input" />}
          {invoices?.length > 0 && <div className="recon-voucher-scroll rounded-lg border border-slate-200">
            <table className="recon-pick-table">
              <thead><tr><th className="w-8" /><th>Invoice</th><th>Invoice date</th><th>Due date</th><th className="text-right">Outstanding</th><th className="text-right">UTR allocation</th></tr></thead>
              <tbody>{shown.map(invoice => {
                const on = invoice.invoiceNumber in picks;
                return <tr key={invoice.invoiceNumber} className={on ? 'is-picked' : ''}>
                  <td><input type="checkbox" aria-label={`Select invoice ${invoice.invoiceNumber}`} checked={on} disabled={saving} onChange={() => toggle(invoice)} /></td>
                  <td className="font-semibold">{invoice.invoiceNumber}</td>
                  <td>{dateLabel(invoice.invoiceDate)}</td><td>{dateLabel(invoice.dueDate)}</td>
                  <td className="text-right">₹{money(invoice.outstanding)}</td>
                  <td className="text-right">{on ? <input type="number" min="0" step="0.01" aria-label={`Amount for ${invoice.invoiceNumber}`} value={picks[invoice.invoiceNumber]} disabled={saving}
                    onChange={event => { setStatus(''); setPicked(current => ({ ...current, [invoice.invoiceNumber]: event.target.value })); }} className="w-32 rounded border border-slate-300 px-1.5 py-0.5 text-right" /> : '—'}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>}
          <div className="flex flex-wrap justify-between gap-2 text-[11px]" aria-live="polite">
            <span>{Object.keys(picks).length} invoice(s) selected · ₹{money(total)}</span>
            <span className={left < 0 ? 'font-bold text-red-600' : 'font-semibold'}>{left < 0 ? 'Over by' : 'Unallocated UTR amount'} ₹{money(Math.abs(left))}</span>
          </div>
          {problem && <div role="alert" className="forecast-inline-error">{problem}</div>}
          {status && <div role="status" className="text-[10px] font-semibold text-blue-700">{status}</div>}
          {error && <div role="alert" className="forecast-inline-error">{error}</div>}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
            <p className="max-w-xl text-[10px] text-slate-500">Once all eligible UTRs have been mapped, the consolidated voucher email to Accounts becomes available in the Payments inbox.</p>
            <div className="flex gap-2">
              <button type="button" onClick={onClose} className="forecast-control">Close</button>
              <button type="button" disabled={invoices === null || saving || suggesting || !!problem} onClick={save} className={dark}>{saving ? 'Saving…' : 'Save invoice mapping'}</button>
            </div>
          </div>
        </> : <>
          <p className="text-[10px] text-slate-500">Saved invoice mapping. This receipt is locked.</p>
          <div className="recon-voucher-scroll rounded-lg border border-slate-200"><table className="recon-pick-table">
            <thead><tr><th>Invoice</th><th className="text-right">Mapped amount</th></tr></thead>
            <tbody>{(row.allocations || []).map(allocation => <tr key={allocation.invoiceNumber}><td className="font-semibold">{allocation.invoiceNumber}</td><td className="text-right">₹{money(allocation.amount)}</td></tr>)}</tbody>
          </table></div>
          <div className="flex justify-end"><button type="button" onClick={onClose} className="forecast-control">Close</button></div>
        </>}
      </section>
    </div>
  </div>;
}
