'use client';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { cachedGet } from '@/lib/apiFetch';
import { downloadFile, queryString } from '@/lib/downloadFile';
import { exportToExcel } from '@/lib/excel';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/components/table/ColumnFilters';
import AssignCustomer from './AssignCustomer';
import { dateLabel, inr, money } from './format';

const PAGE = 200;
const LINKS = { SALES: 'Selected by Sales', UPLOAD: 'Outstanding upload', SUGGESTED: 'Suggested', NONE: 'No invoice' };
const linkOf = row => (!row.customerId ? 'Customer needed' : LINKS[row.link || 'NONE']);
const sourceText = item => (item.source === 'SALES' ? 'Selected by Sales' : item.source === 'SUGGESTED' ? `Suggested · ${item.basis}`
  : `Outstanding upload${item.on ? ` · ${dateLabel(item.on)}` : ''}`);
const COLUMNS = [
  { key: 'date', label: 'Date', type: 'date', value: r => r.date },
  { key: 'utr', label: 'UTR', type: 'text', value: r => r.utr, search: r => r.particulars },
  { key: 'customer', label: 'Customer', type: 'text', value: r => r.customerName || (r.companyName ? `Unmatched: ${r.companyName}` : 'Unmatched'), search: r => r.particulars },
  // The values offered are where the invoice came from; "contains" also finds an invoice number.
  { key: 'invoice', label: 'Invoice', type: 'text', value: linkOf, search: r => r.invoices.map(i => i.invoiceNumber).join(' ') },
  { key: 'due', label: 'Due', type: 'number', value: r => r.due ?? r.customerOutstanding },
  { key: 'collected', label: 'Collected', type: 'number', value: r => r.collected },
  { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
  { key: 'salesman', label: 'Salesman', type: 'text', value: r => r.salesman },
];
const UPLOAD_COLUMNS = [
  { key: 'date', label: 'Date', type: 'date', value: r => r.date },
  { key: 'customer', label: 'Customer', type: 'text', value: r => r.customerName },
  { key: 'invoice', label: 'Invoice', type: 'text', value: r => r.invoiceNumber },
  { key: 'dueDate', label: 'Due date', type: 'date', value: r => r.dueDate },
  { key: 'amount', label: 'Collected', type: 'number', value: r => r.amount },
  { key: 'salesman', label: 'Salesman', type: 'text', value: r => r.salesman },
];

function InvoicesPopup({ row, onClose }) {
  useEffect(() => {
    const esc = event => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  return <div className="recon-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="recon-modal recon-invoice-modal" role="dialog" aria-modal="true" aria-label="Invoices">
      <div className="flex items-start justify-between gap-3">
        <div><h2 className="recon-modal-title">Invoices</h2>
          <p className="mt-1 text-[11px] text-slate-600"><strong>{row.customerName}</strong> · ₹{money(row.collected)} · {row.utr || 'No UTR'} · {row.bank} · {dateLabel(row.date)}</p></div>
        <button type="button" onClick={onClose} aria-label="Close" className="px-2 text-lg leading-none text-slate-500">×</button>
      </div>
      <div className="mt-3 max-h-[52vh] overflow-auto rounded-lg border border-slate-200">
        <table className="recon-pick-table">
          <thead><tr><th>Invoice</th><th>Due date</th><th className="text-right">Due</th><th className="text-right">Collected</th><th>From</th></tr></thead>
          <tbody>{row.invoices.map((item, i) => <tr key={`${item.invoiceNumber}-${i}`}>
            <td className="font-semibold">{item.invoiceNumber}</td><td>{dateLabel(item.dueDate)}</td><td className="text-right">{item.due == null ? '—' : money(item.due)}</td>
            <td className="text-right font-semibold">{money(item.amount)}</td><td>{sourceText(item)}</td></tr>)}</tbody>
        </table>
      </div>
      {row.link === 'SUGGESTED' && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[10px] text-amber-800">Suggestion only — nothing is saved. These are open invoices of this customer that fit the amount. Sales confirms the invoices in Payments → Invoices.</p>}
      {row.invoices.some(i => i.source === 'UPLOAD') && <p className="mt-2 text-[10px] text-slate-500">“Outstanding upload” invoices were not selected by anyone: an upload showed them reduced or cleared around the date of this credit.</p>}
    </div>
  </div>;
}

/** Reconciliation > Inferred Payments: every amount customers credited, with the invoices behind it. */
export default function CustomerCollections({ isAdmin }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [viewing, setViewing] = useState(null);
  const [assigning, setAssigning] = useState(null);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async (force = false) => {
    setLoading(true); setError('');
    try { setData(await cachedGet('/api/reconciliation/collections', { force: force === true })); }
    catch (err) { setError(err?.message || 'Could not load customer payments.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => data?.rows || [], [data]);
  const uploadRows = useMemo(() => data?.uploadOnly || [], [data]);
  const table = useColumnTable(rows, COLUMNS);
  const uploads = useColumnTable(uploadRows, UPLOAD_COLUMNS);
  const visible = table.rows;
  useEffect(() => { setLimit(PAGE); }, [table.filters, table.sort]);
  const kpi = test => { const list = visible.filter(test); return [list.reduce((s, r) => s + Number(r.collected), 0), list.length]; };

  function exportRows() {
    exportToExcel(visible.map(r => ({ 'Date': r.date, 'UTR': r.utr || '', 'Customer': r.customerName || r.companyName || '', 'Invoice': r.invoices.map(i => i.invoiceNumber).join(', '),
      'Invoice From': linkOf(r), 'Due Date': r.dueDate || '', 'Due': r.due ?? '', 'Collected': r.collected, 'Bank': r.bank, 'Salesman': r.salesman || '', 'Narration': r.particulars })),
      'Customer_Payments', 'Customer Payments');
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
      {isAdmin && <button type="button" onClick={consolidated} disabled={exporting} title="Uses the period set on the Date column" className="forecast-control font-bold">{exporting ? 'Preparing…' : '⬇ Consolidated Excel'}</button>}
    </div></div>
    {notice && <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-[10px] font-semibold text-blue-800">✓ {notice}</div>}
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}

    <div className="recon-kpi-grid recon-kpi-grid-5 kpi-scroll-row">
      {[['Collected', kpi(() => true), '#416b9f'], ['Confirmed invoices', kpi(r => r.link === 'SALES' || r.link === 'UPLOAD'), '#203b68'],
        ['Suggested invoices', kpi(r => r.link === 'SUGGESTED'), '#b98a2e'], ['No invoice', kpi(r => r.customerId && r.link === 'NONE'), '#8493a8'],
        ['Customer needed', kpi(r => !r.customerId), '#b56b65']].map(([label, [amount, n], color]) =>
        <div className="recon-kpi" key={label} style={{ borderTop: `3px solid ${color}` }}><div className="recon-kpi-label">{label}</div><div className="recon-kpi-value">{inr(amount)}</div>
          <div className="mt-1 text-[9px] text-slate-400">{n} credit{n === 1 ? '' : 's'}</div></div>)}
    </div>
    <div className="recon-table-toolbar">
      <div className="recon-table-caption"><strong>Amounts credited by customers</strong><span>{visible.length} row{visible.length === 1 ? '' : 's'} · “Suggested” invoices fit the amount but nobody has confirmed them</span></div>
      <ActiveFilters table={table} />
    </div>

    {loading && !data ? <div className="forecast-panel"><div className="forecast-empty">Loading customer payments…</div></div>
      : !rows.length ? <div className="forecast-panel"><div className="forecast-empty">No customer credits yet.</div></div>
        : <div className="recon-table-wrap recon-table-wrap-dashboard"><table className="recon-table recon-utr-table">
          <thead><tr>{COLUMNS.map(c => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr></thead>
          <tbody>{visible.slice(0, limit).map(r => <tr key={r.id} className="recon-table-receipt">
            <td className="recon-table-date whitespace-nowrap">{dateLabel(r.date)}</td>
            <td className="recon-utr-cell">{r.utr ? <strong title={r.particulars}>{r.utr}</strong> : <span className="text-slate-400" title={r.particulars}>No UTR</span>}<small className="recon-utr-narration" title={r.particulars}>{r.particulars}</small></td>
            <td>{r.customerName ? <strong>{r.customerName}</strong> : <div className="flex flex-col items-start gap-1"><span className="recon-company-match is-unmatched">{r.companyName ? `Unmatched: ${r.companyName}` : 'Unmatched'}</span>
              {isAdmin && r.status !== 'APPROVED' && <button type="button" onClick={() => setAssigning(r)} className="text-[10px] font-bold text-[#1b4f99] underline">Assign customer</button>}</div>}
              {r.type === 'DISCOUNTING' && <span className="recon-tag">DISCOUNTING</span>}</td>
            <td>{r.invoices.length ? <><button type="button" onClick={() => setViewing(r)} className="recon-invoice-select is-mapped">{r.invoices.length === 1 ? r.invoices[0].invoiceNumber : `${r.invoices.length} invoices`}<span className="ml-2 font-bold text-[#1b4f99]">View</span></button>
              {r.link === 'SUGGESTED' && <small className="block text-amber-700">Suggested · {r.invoices[0].basis}</small>}</>
              : <span className="text-slate-400">{r.customerId ? 'No open invoice' : '—'}</span>}</td>
            <td className="whitespace-nowrap text-right">{r.due != null ? <>₹{money(r.due)}<small className="block text-slate-400">{r.dueDate ? `due ${dateLabel(r.dueDate)}` : ''}</small></>
              : r.customerOutstanding != null ? <span className="text-slate-500">₹{money(r.customerOutstanding)}<small className="block text-slate-400">all open invoices</small></span> : '—'}</td>
            <td className="whitespace-nowrap text-right font-semibold">₹{money(r.collected)}</td>
            <td className="whitespace-nowrap">{r.bank}</td>
            <td>{r.salesman || '—'}</td>
          </tr>)}
          {!visible.length && <tr><td colSpan={COLUMNS.length} className="text-center text-slate-400">Nothing matches the column filters.</td></tr>}</tbody>
        </table></div>}
    {visible.length > limit && <button type="button" onClick={() => setLimit(n => n + PAGE)} className="forecast-control self-center font-bold">Show more ({visible.length - limit} remaining)</button>}

    {uploadRows.length > 0 && <>
      <div className="recon-table-toolbar mt-3">
        <div className="recon-table-caption"><strong>Reduced in the outstanding upload, with no bank credit</strong><span>{uploads.rows.length} row{uploads.rows.length === 1 ? '' : 's'}</span></div>
        <ActiveFilters table={uploads} />
      </div>
      <div className="recon-table-wrap" style={{ maxHeight: 360 }}><table className="recon-table">
        <thead><tr>{UPLOAD_COLUMNS.map(c => <ColumnHeader key={c.key} table={uploads} column={c.key} />)}</tr></thead>
        <tbody>{uploads.rows.slice(0, 500).map((r, i) => <tr key={`${r.invoiceNumber}-${r.date}-${i}`} className="recon-table-receipt"><td className="whitespace-nowrap">{dateLabel(r.date)}</td><td><strong>{r.customerName}</strong></td><td className="font-semibold">{r.invoiceNumber}</td>
          <td className="whitespace-nowrap">{dateLabel(r.dueDate)}</td><td className="whitespace-nowrap text-right font-semibold">₹{money(r.amount)}</td><td>{r.salesman || '—'}</td></tr>)}</tbody>
      </table></div>
    </>}
    {viewing && <InvoicesPopup row={viewing} onClose={() => setViewing(null)} />}
    {assigning && <AssignCustomer row={assigning} onClose={() => setAssigning(null)} onDone={message => { setAssigning(null); setNotice(message); load(true); }} />}
  </>;
}
