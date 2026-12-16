'use client';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, cachedGet } from '@/lib/apiFetch';
import { downloadFile, queryString } from '@/lib/downloadFile';
import { exportToExcel } from '@/lib/excel';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/components/table/ColumnFilters';
import { dateLabel, inr, money, responseError } from './format';

const PAGE = 200;
const SOURCE = { BANK: 'Bank statement', MANUAL: 'Recorded' };
const COLUMNS = [
  { key: 'date', label: 'Date', type: 'date', value: r => r.date },
  { key: 'txn', label: 'Transaction ID', type: 'text', value: r => r.transactionId, search: r => `${r.utr || ''} ${r.narration}` },
  { key: 'customer', label: 'Customer', type: 'text', value: r => r.customerName },
  { key: 'invoice', label: 'Invoice', type: 'text', value: r => r.invoiceText },
  { key: 'amount', label: 'Amount', type: 'number', value: r => r.amount },
  { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
  { key: 'source', label: 'Source', type: 'text', value: r => SOURCE[r.source], search: r => `${r.mode || ''} ${r.note}` },
  { key: 'salesman', label: 'Salesman', type: 'text', value: r => r.salesman },
  { key: 'by', label: 'Updated by', type: 'text', value: r => r.by },
];

const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

function RecordPayment({ customers, modes, onClose, onSaved }) {
  const [form, setForm] = useState({ customer: '', date: today(), amount: '', transactionId: '', bank: '', mode: modes[0] || '', invoiceNumbers: '', note: '' });
  const [error, setError] = useState('');
  const [duplicate, setDuplicate] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = key => event => { setForm(f => ({ ...f, [key]: event.target.value })); setDuplicate(false); };
  const customer = useMemo(() => {
    const typed = form.customer.trim().toLowerCase();
    return customers.find(c => c.name.trim().toLowerCase() === typed);
  }, [customers, form.customer]);
  async function save(event) {
    event.preventDefault(); setError('');
    if (!customer) { setError('Choose a customer from the list.'); return; }
    setBusy(true);
    try {
      const response = await apiFetch('/api/reconciliation/received', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, customerId: customer.id, confirmDuplicate: duplicate }) });
      if (!response.ok) {
        if (response.status === 409) setDuplicate(true);
        throw await responseError(response, 'Could not record the payment');
      }
      onSaved(`Payment of ${money(String(form.amount).replace(/,/g, ''))} from ${customer.name} recorded.`);
    } catch (err) { setError(err?.message || 'Could not record the payment.'); }
    finally { setBusy(false); }
  }
  const field = (key, label, extra = {}) => <label className="block"><span className="recon-modal-label">{label}</span>
    <input className="recon-modal-input" value={form[key]} onChange={set(key)} {...extra} /></label>;
  return <div className="recon-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <form className="recon-modal max-h-[92vh] overflow-auto" role="dialog" aria-modal="true" aria-label="Record payment" onSubmit={save}>
      <h2 className="recon-modal-title">Record payment received</h2>
      <p className="mt-1 text-[11px] text-slate-500">Adds the money to Collected. It does not change any invoice&apos;s outstanding.</p>
      {field('customer', 'Customer', { list: 'received-customers', required: true, autoFocus: true, placeholder: 'Type to search' })}
      <datalist id="received-customers">{customers.map(c => <option key={c.id} value={c.name} />)}</datalist>
      <div className="grid grid-cols-2 gap-3">
        {field('amount', 'Amount', { required: true, inputMode: 'decimal' })}
        {field('date', 'Received on', { type: 'date', required: true, max: today() })}
        {field('transactionId', 'Transaction ID')}
        {field('bank', 'Bank')}
      </div>
      <label className="block"><span className="recon-modal-label">Mode</span>
        <select className="recon-modal-input" value={form.mode} onChange={set('mode')}>{modes.map(m => <option key={m}>{m}</option>)}</select></label>
      {field('invoiceNumbers', 'Invoice numbers (optional)', { placeholder: 'Comma separated' })}
      {field('note', 'Note (optional)')}
      {error && <div role="alert" className="forecast-inline-error mt-3">{error}</div>}
      <div className="recon-modal-actions">
        <button type="button" className="forecast-control" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" disabled={busy} className="rounded-lg bg-[#00072D] px-4 py-2 text-[11px] font-bold text-white disabled:opacity-50">
          {busy ? 'Saving…' : duplicate ? 'Record anyway' : 'Record payment'}</button>
      </div>
    </form>
  </div>;
}

/** Reconciliation > Collected: money received, from bank credits Accounts marked updated and payments recorded by hand. */
export default function ReceivedView({ isAdmin = false }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [recording, setRecording] = useState(false);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async (force = false) => {
    setLoading(true); setError('');
    try { setData(await cachedGet('/api/reconciliation/received', { force: force === true })); }
    catch (err) { setError(err?.message || 'Could not load collections.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => data?.rows || [], [data]);
  const table = useColumnTable(rows, COLUMNS);
  const visible = table.rows;
  useEffect(() => { setLimit(PAGE); }, [table.filters, table.sort]);
  const sum = list => list.reduce((n, r) => n + Number(r.amount), 0);
  const bank = visible.filter(r => r.source === 'BANK'), manual = visible.filter(r => r.source === 'MANUAL');

  async function remove(row) {
    if (!window.confirm(`Delete the recorded payment of ${money(row.amount)} from ${row.customerName}?`)) return;
    setError(''); setNotice('');
    try {
      const response = await apiFetch(`/api/reconciliation/received/${row.id}`, { method: 'DELETE' });
      if (!response.ok) throw await responseError(response, 'Could not delete');
      setNotice('Recorded payment deleted.'); await load(true);
    } catch (err) { setError(err?.message || 'Could not delete.'); }
  }
  function exportRows() {
    exportToExcel(visible.map(r => ({ 'Date': r.date, 'Transaction ID': r.transactionId, 'Customer': r.customerName, 'Invoice': r.invoiceText,
      'Amount': r.amount, 'Bank': r.bank || '', 'Source': SOURCE[r.source], 'Mode': r.mode || '', 'Salesman': r.salesman || '', 'Updated By': r.by || '', 'Note': r.note })),
      'Collected', 'Collected');
  }
  async function consolidated() {
    setExporting(true); setError('');
    const dates = table.filters.date || {};          // the same period as the Date column
    try { await downloadFile(`/api/reconciliation/consolidated${queryString({ start: dates.from, end: dates.to })}`, 'Consolidated_Statements.xlsx'); }
    catch (err) { setError(err?.message || 'Could not download the Excel.'); }
    finally { setExporting(false); }
  }

  return <>
    <div className="recon-head"><div className="forecast-action-row">
      <button type="button" onClick={() => setRecording(true)} disabled={!data} className="forecast-control font-bold">+ Record payment</button>
      <button type="button" onClick={() => load(true)} disabled={loading} className="forecast-control">↻ Refresh</button>
      <button type="button" onClick={exportRows} disabled={!visible.length} className="forecast-control">⬇ Excel</button>
      {isAdmin && <button type="button" onClick={consolidated} disabled={exporting} title="Uses the period set on the Date column" className="forecast-control">{exporting ? 'Preparing…' : '⬇ Consolidated Excel'}</button>}
    </div></div>
    {notice && <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-[10px] font-semibold text-blue-800">✓ {notice}</div>}
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}

    <div className="recon-kpi-grid kpi-scroll-row">
      {[['Total received', sum(visible), visible.length, '#2f7d5b'], ['From bank statements', sum(bank), bank.length, '#203b68'], ['Recorded here', sum(manual), manual.length, '#416b9f']]
        .map(([label, amount, count, color]) => <div className="recon-kpi" key={label} style={{ borderTop: `3px solid ${color}` }}>
          <div className="recon-kpi-label">{label}</div><div className="recon-kpi-value">{inr(amount)}</div>
          <div className="mt-1 text-[9px] text-slate-400">{count} payment{count === 1 ? '' : 's'}</div></div>)}
    </div>
    <div className="recon-table-toolbar">
      <div className="recon-table-caption"><strong>Collected</strong><span>Money received from customers: payments marked updated in Approved Invoices, and payments recorded here</span></div>
      <ActiveFilters table={table} />
    </div>

    {loading && !data ? <div className="forecast-panel"><div className="forecast-empty">Loading collections…</div></div>
      : !rows.length ? <div className="forecast-panel"><div className="forecast-empty">Nothing collected yet. Mark approved invoices as updated, or record a payment.</div></div>
        : <div className="recon-table-wrap recon-table-wrap-dashboard"><table className="recon-table recon-utr-table">
          <thead><tr>{COLUMNS.map(c => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr></thead>
          <tbody>{visible.slice(0, limit).map(r => <tr key={r.id} className="recon-table-receipt">
            <td className="recon-table-date whitespace-nowrap">{dateLabel(r.date)}</td>
            <td className="recon-utr-cell"><strong title={r.narration || undefined}>{r.transactionId || '—'}</strong></td>
            <td><strong>{r.customerName}</strong></td>
            <td title={r.invoices.map(i => `${i.invoiceNumber}: ${money(i.amount)}`).join('\n') || undefined}>{r.invoiceText || '—'}</td>
            <td className="whitespace-nowrap text-right font-semibold text-green-700">{money(r.amount)}</td>
            <td className="whitespace-nowrap">{r.bank || '—'}</td>
            <td>{SOURCE[r.source]}{(r.mode || r.note) && <small className="block text-slate-400">{[r.mode, r.note].filter(Boolean).join(' · ')}</small>}</td>
            <td>{r.salesman || '—'}</td>
            <td>{r.by || '—'}{r.source === 'MANUAL' && <button type="button" onClick={() => remove(r)} className="block text-[10px] font-semibold text-red-700 underline">Delete</button>}</td>
          </tr>)}
          {!visible.length && <tr><td colSpan={COLUMNS.length} className="text-center text-slate-400">Nothing matches the column filters.</td></tr>}</tbody>
        </table></div>}
    {visible.length > limit && <button type="button" onClick={() => setLimit(n => n + PAGE)} className="forecast-control self-center font-bold">Show more ({visible.length - limit} remaining)</button>}
    {data?.hiddenManual > 0 && <div className="recon-page-note">{data.hiddenManual} recorded payment{data.hiddenManual === 1 ? ' is' : 's are'} not listed again because the same Transaction ID and amount came in on a bank statement.</div>}
    {recording && <RecordPayment customers={data.customers} modes={data.modes} onClose={() => setRecording(false)}
      onSaved={message => { setRecording(false); setNotice(message); load(true); }} />}
  </>;
}
