'use client';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { cachedGet, peekLast } from '@/lib/shared/apiFetch';
import { downloadFile, queryString } from '@/lib/shared/downloadFile';
import { exportToExcel } from '@/lib/shared/excel';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/app/shared/ColumnFilters';
import AssignCustomer from './AssignCustomer';
import { dateLabel, inr, money } from '@/lib/shared/format';

const PAGE = 200;
const NO_CREDIT = 'No bank credit yet';
const customerOf = r => r.customerName || (r.companyName ? `Unmatched: ${r.companyName}` : 'Unmatched');
const numbers = r => r.invoices.map(i => i.invoiceNumber).join(' ');
const COLUMNS = [
  { key: 'date', label: 'Date', type: 'date', value: r => r.date },
  { key: 'utr', label: 'UTR', type: 'text', value: r => r.utr || (r.matched ? 'No UTR' : NO_CREDIT), search: r => r.credits.map(c => c.particulars).join(' ') },
  { key: 'customer', label: 'Customer', type: 'text', value: r => r.customerName },
  { key: 'invoice', label: 'Invoice', type: 'text', value: numbers },
  { key: 'due', label: 'Due', type: 'number', value: r => r.due },
  { key: 'collected', label: 'Collected', type: 'number', value: r => r.collected },
  { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
  { key: 'salesman', label: 'Salesman', type: 'text', value: r => r.salesman },
];
const CREDIT_COLUMNS = [
  { key: 'date', label: 'Date', type: 'date', value: r => r.date },
  { key: 'utr', label: 'UTR', type: 'text', value: r => r.utr, search: r => r.particulars },
  { key: 'customer', label: 'Customer', type: 'text', value: customerOf, search: r => r.particulars },
  { key: 'invoice', label: 'Invoice', type: 'text', value: numbers },
  { key: 'due', label: 'Due', type: 'number', value: r => r.customerOutstanding },
  { key: 'amount', label: 'Credited', type: 'number', value: r => r.amount },
  { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
  { key: 'salesman', label: 'Salesman', type: 'text', value: r => r.salesman },
];

function InvoicesPopup({ row, onClose }) {
  useEffect(() => {
    const esc = event => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  const waiting = row.amount != null;                 // a bank credit that is not matched to a collected invoice
  return <div className="recon-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="recon-modal recon-invoice-modal" role="dialog" aria-modal="true" aria-label="Invoices">
      <div className="flex items-start justify-between gap-3">
        <div><h2 className="recon-modal-title">Invoices</h2>
          <p className="mt-1 text-[11px] text-slate-600"><strong>{row.customerName}</strong> · {waiting ? `credit ₹${money(row.amount)}` : `collected ₹${money(row.collected)}`} · {dateLabel(row.date)}</p></div>
        <button type="button" onClick={onClose} aria-label="Close" className="px-2 text-lg leading-none text-slate-500">×</button>
      </div>
      <div className="mt-3 max-h-[46vh] overflow-auto rounded-lg border border-slate-200">
        <table className="recon-pick-table">
          <thead><tr><th>Invoice</th><th>Due date</th><th className="text-right">Due</th><th className="text-right">{waiting ? 'Amount' : 'Collected'}</th><th>{waiting ? 'From' : 'Matched by'}</th></tr></thead>
          <tbody>{row.invoices.map((item, i) => <tr key={`${item.invoiceNumber}-${i}`}>
            <td className="font-semibold">{item.invoiceNumber}</td><td>{dateLabel(item.dueDate)}</td><td className="text-right">{item.due == null ? '—' : money(item.due)}</td>
            <td className="text-right font-semibold">{money(item.amount)}</td>
            <td>{waiting ? (item.source === 'SALES' ? 'Selected by Sales' : `Suggested · ${item.basis}`) : `${item.source === 'MANUAL' ? 'Entered in Payments · ' : ''}${item.basis || '—'}`}</td></tr>)}</tbody>
        </table>
      </div>
      {!waiting && row.credits.length > 0 && <div className="mt-3 text-[10px] text-slate-600"><strong>Bank credit{row.credits.length === 1 ? '' : 's'}</strong>
        {row.credits.map((c, i) => <p key={i} className="mt-1">{dateLabel(c.date)} · {c.bank} · ₹{money(c.amount)} · {c.utr || 'No UTR'}<span className="block text-slate-400">{c.particulars}</span></p>)}</div>}
      {waiting && row.invoices.some(i => i.source === 'SUGGESTED') && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[10px] text-amber-800">Suggestion only — nothing is saved. Sales confirms the invoices in Payments → Invoices.</p>}
    </div>
  </div>;
}

function InvoiceButton({ row, onOpen }) {
  if (!row.invoices.length) return <span className="text-slate-400">—</span>;
  return <button type="button" onClick={() => onOpen(row)} className="recon-invoice-select is-mapped">{row.invoices.length === 1 ? row.invoices[0].invoiceNumber : `${row.invoices.length} invoices`}<span className="ml-2 font-bold text-[#1b4f99]">View</span></button>;
}

/** Collected: invoices the outstanding uploads show as paid or reduced, kept from go-live, each with its bank credit.
 *  Used by Reconciliation (accounts) and by Payments, where a salesman receives only his own rows. */
export default function CollectedView({ endpoint = '/api/reconciliation/collections', accounts = false, isAdmin = false }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [viewing, setViewing] = useState(null);
  const [assigning, setAssigning] = useState(null);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async (force = false) => {
    setError('');
    const last = force === true ? null : peekLast(endpoint);
    if (last) { setData(last); setLoading(false); } else setLoading(true);          // last answer at once, refreshed quietly
    try { const fresh = await cachedGet(endpoint, { force: force === true }); if (fresh !== last) setData(fresh); }
    catch (err) { setError(err?.message || 'Could not load collections.'); }
    finally { setLoading(false); }
  }, [endpoint]);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => data?.rows || [], [data]);
  const creditRows = useMemo(() => data?.credits || [], [data]);
  const table = useColumnTable(rows, COLUMNS);
  const credits = useColumnTable(creditRows, CREDIT_COLUMNS);
  const visible = table.rows;
  useEffect(() => { setLimit(PAGE); }, [table.filters, table.sort]);
  const sum = (list, key) => list.reduce((s, r) => s + Number(r[key]), 0);
  const matched = visible.filter(r => r.matched);
  const unmatched = visible.filter(r => !r.matched);
  const held = data?.heldBack || { count: 0, amount: 0 };

  function exportRows() {
    exportToExcel(visible.map(r => ({ 'Date': r.date, 'UTR': r.utr || '', 'Customer': r.customerName, 'Invoice': r.invoices.map(i => i.invoiceNumber).join(', '),
      'Due Date': r.dueDate || '', 'Due': r.due, 'Collected': r.collected, 'Bank': r.bank || '', 'Salesman': r.salesman || '', 'Matched By': r.invoices[0]?.basis || '' })),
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
      <button type="button" onClick={() => load(true)} disabled={loading} className="forecast-control">↻ Refresh</button>
      <button type="button" onClick={exportRows} disabled={!visible.length} className="forecast-control">⬇ Excel</button>
      {accounts && isAdmin && <button type="button" onClick={consolidated} disabled={exporting} title="Uses the period set on the Date column" className="forecast-control font-bold">{exporting ? 'Preparing…' : '⬇ Consolidated Excel'}</button>}
    </div></div>
    {notice && <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-[10px] font-semibold text-blue-800">✓ {notice}</div>}
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}

    <div className="recon-kpi-grid kpi-scroll-row">
      {[['Collected', sum(visible, 'collected'), `${visible.length} row${visible.length === 1 ? '' : 's'}`, '#416b9f'],
        ['With bank credit', sum(matched, 'collected'), `${matched.length} row${matched.length === 1 ? '' : 's'}`, '#203b68'],
        [NO_CREDIT, sum(unmatched, 'collected'), `${unmatched.length} row${unmatched.length === 1 ? '' : 's'}`, '#8493a8'],
        ['Held back, not counted', held.amount, `${held.count} invoice${held.count === 1 ? '' : 's'}`, '#b56b65']].map(([label, amount, sub, color]) =>
        <div className="recon-kpi" key={label} style={{ borderTop: `3px solid ${color}` }}><div className="recon-kpi-label">{label}</div><div className="recon-kpi-value">{inr(amount)}</div>
          <div className="mt-1 text-[9px] text-slate-400">{sub}</div></div>)}
    </div>
    <div className="recon-table-toolbar">
      <div className="recon-table-caption"><strong>Collected</strong><span>{data?.since ? `From ${dateLabel(data.since)} · an invoice missing from, or lower in, the next outstanding upload is collected` : 'Starts with the next outstanding upload'}</span></div>
      <ActiveFilters table={table} />
    </div>

    {loading && !data ? <div className="forecast-panel"><div className="forecast-empty">Loading collections…</div></div>
      : !rows.length ? <div className="forecast-panel"><div className="forecast-empty">Nothing collected yet. It appears after the next outstanding upload.</div></div>
        : <div className="recon-table-wrap recon-table-wrap-dashboard"><table className="recon-table recon-utr-table">
          <thead><tr>{COLUMNS.map(c => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr></thead>
          <tbody>{visible.slice(0, limit).map(r => <tr key={r.key} className="recon-table-receipt">
            <td className="recon-table-date whitespace-nowrap">{dateLabel(r.date)}</td>
            <td className="recon-utr-cell">{r.matched ? <><strong>{r.utr || 'No UTR'}</strong><small className="recon-utr-narration" title={r.credits[0]?.particulars}>{r.credits[0]?.particulars}</small></>
              : <span className="text-slate-400">{NO_CREDIT}</span>}</td>
            <td><strong>{r.customerName}</strong></td>
            <td><InvoiceButton row={r} onOpen={setViewing} /></td>
            <td className="whitespace-nowrap text-right">₹{money(r.due)}<small className="block text-slate-400">{r.dueDate ? `due ${dateLabel(r.dueDate)}` : ''}</small></td>
            <td className="whitespace-nowrap text-right font-semibold">₹{money(r.collected)}</td>
            <td className="whitespace-nowrap">{r.bank || '—'}</td>
            <td>{r.salesman || '—'}</td>
          </tr>)}
          {!visible.length && <tr><td colSpan={COLUMNS.length} className="text-center text-slate-400">Nothing matches the column filters.</td></tr>}</tbody>
        </table></div>}
    {visible.length > limit && <button type="button" onClick={() => setLimit(n => n + PAGE)} className="forecast-control self-center font-bold">Show more ({visible.length - limit} remaining)</button>}

    {creditRows.length > 0 && <>
      <div className="recon-table-toolbar mt-3">
        <div className="recon-table-caption"><strong>Bank credits not matched to a collected invoice</strong><span>{credits.rows.length} credit{credits.rows.length === 1 ? '' : 's'} · {inr(sum(credits.rows, 'amount'))}</span></div>
        <ActiveFilters table={credits} />
      </div>
      <div className="recon-table-wrap" style={{ maxHeight: 420 }}><table className="recon-table recon-utr-table">
        <thead><tr>{CREDIT_COLUMNS.map(c => <ColumnHeader key={c.key} table={credits} column={c.key} />)}</tr></thead>
        <tbody>{credits.rows.slice(0, 500).map(r => <tr key={r.id} className="recon-table-receipt">
          <td className="recon-table-date whitespace-nowrap">{dateLabel(r.date)}</td>
          <td className="recon-utr-cell">{r.utr ? <strong title={r.particulars}>{r.utr}</strong> : <span className="text-slate-400">No UTR</span>}<small className="recon-utr-narration" title={r.particulars}>{r.particulars}</small></td>
          <td>{r.customerName ? <strong>{r.customerName}</strong> : <div className="flex flex-col items-start gap-1"><span className="recon-company-match is-unmatched">{customerOf(r)}</span>
            {accounts && isAdmin && r.status !== 'APPROVED' && <button type="button" onClick={() => setAssigning(r)} className="text-[10px] font-bold text-[#1b4f99] underline">Assign customer</button>}</div>}
            {r.type === 'DISCOUNTING' && <span className="recon-tag">DISCOUNTING</span>}</td>
          <td><InvoiceButton row={r} onOpen={setViewing} />{r.invoices[0]?.source === 'SUGGESTED' && <small className="block text-amber-700">Suggested · {r.invoices[0].basis}</small>}</td>
          <td className="whitespace-nowrap text-right">{r.customerOutstanding != null ? <>₹{money(r.customerOutstanding)}<small className="block text-slate-400">all open invoices</small></> : '—'}</td>
          <td className="whitespace-nowrap text-right font-semibold">₹{money(r.amount)}</td>
          <td className="whitespace-nowrap">{r.bank}</td>
          <td>{r.salesman || '—'}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
    {viewing && <InvoicesPopup row={viewing} onClose={() => setViewing(null)} />}
    {assigning && <AssignCustomer row={assigning} onClose={() => setAssigning(null)} onDone={message => { setAssigning(null); setNotice(message); load(true); }} />}
  </>;
}
