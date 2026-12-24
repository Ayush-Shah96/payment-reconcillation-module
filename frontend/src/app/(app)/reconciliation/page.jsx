'use client';
import { useTabAccess, NO_VIEW } from '@/lib/useTabAccess';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import BankStatementTable from '@/components/payments/BankStatementTable';
import CollectedView from '@/components/reconciliation/CollectedView';
import DayAnalysis from '@/components/reconciliation/DayAnalysis';
import { dateLabel, inr, money, responseError } from '@/components/reconciliation/format';
import { useSession } from 'next-auth/react';
import { apiFetch, cachedGet, peekLast } from '@/lib/apiFetch';
import { useEffectiveSession } from '@/lib/effective-session';
import { ActiveFilters, ColumnHeader, filterRows, useColumnTable } from '@/components/table/ColumnFilters';
import { exportToExcel } from '@/lib/excel';


/* ------------------------------------------------------------------------------------------------------------------
   APPROVED INVOICES (accounts): invoice-wise list of what salesmen marked paid, to update in the outstanding.
------------------------------------------------------------------------------------------------------------------ */
const APPROVED_COLUMNS = [
  { key: 'customer', label: 'Customer', type: 'text', value: r => r.customer || 'Unknown customer' },
  { key: 'invoice', label: 'Invoice', type: 'text', value: r => r.invoiceNumber },
  { key: 'due', label: 'Due', type: 'date', value: r => r.dueDate },
  { key: 'invoiceAmount', label: 'Invoice amount', type: 'number', value: r => r.invoiceAmount },
  { key: 'paid', label: 'Marked paid', type: 'number', value: r => r.paidAmount },
  { key: 'utr', label: 'UTR', type: 'text', value: r => r.utr, search: r => r.narration },
  { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
  { key: 'receiptDate', label: 'Receipt date', type: 'date', value: r => r.receiptDate },
  { key: 'salesman', label: 'Salesman', type: 'text', value: r => r.approvedBy || r.salesman },
  { key: 'approvedAt', label: 'Approved on', type: 'date', value: r => r.approvedAt },
  { key: 'voucher', label: 'Ledger voucher', type: 'text', value: r => r.voucher },
  { key: 'status', label: 'Status', type: 'text', value: r => (r.updated ? 'Updated' : r.ledgerState === 'CHECK' ? 'Check ledger' : 'To update') },
];

function ApprovedInvoicesTab() {
  const [data, setData] = useState({ rows: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [picked, setPicked] = useState({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (force = false) => {
    setError('');
    const url = '/api/reconciliation/approved-invoices?status=all';
    const last = force === true ? null : peekLast(url);
    if (last) { setData(last); setLoading(false); } else setLoading(true);          // last answer at once, refreshed quietly
    try { const fresh = await cachedGet(url, { force: force === true }); if (fresh !== last) { setData(fresh); setPicked({}); } }
    catch (err) { setError(err?.message || 'Could not load approved invoices.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const all = useMemo(() => data.rows || [], [data]);
  const table = useColumnTable(all, APPROVED_COLUMNS, { filters: { status: { picked: ['To update', 'Check ledger'] } } });
  const rows = table.rows;
  useEffect(() => { setPicked({}); }, [table.filters]);          // never mark a row that a filter has since hidden
  const total = list => list.reduce((n, r) => n + Number(r.paidAmount), 0);
  const anyStatus = filterRows(all, APPROVED_COLUMNS, table.filters, 'status');
  const waiting = anyStatus.filter(r => !r.updated), done = anyStatus.filter(r => r.updated);
  const selectable = rows.filter(r => !r.updated);
  const ids = Object.keys(picked).filter(k => picked[k]);
  const allOn = selectable.length > 0 && selectable.every(r => picked[r.receiptId]);
  async function markUpdated(receiptIds) {
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await apiFetch('/api/reconciliation/approved-invoices/mark-updated', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ receiptIds }) });
      if (!response.ok) throw await responseError(response, 'Could not save');
      const result = await response.json();
      setNotice(`${result.updated} payment${result.updated === 1 ? '' : 's'} marked as updated in the outstanding.${result.skipped?.length ? ` ${result.skipped.length} skipped.` : ''}`);
      await load(true);
    } catch (err) { setError(err?.message || 'Could not save.'); }
    finally { setBusy(false); }
  }
  async function sendBack(row) {
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await apiFetch(`/api/reconciliation/${row.receiptId}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'reset' }) });
      if (!response.ok) throw await responseError(response, 'Could not send back');
      setNotice(`Sent back to ${row.salesman || 'the salesman'} to check again.`); await load(true);
    } catch (err) { setError(err?.message || 'Could not send back.'); }
    finally { setBusy(false); }
  }
  function exportRows() {
    exportToExcel(rows.map(r => ({ 'Customer': r.customer, 'Invoice No': r.invoiceNumber, 'Due Date': r.dueDate || '', 'Invoice Amount': r.invoiceAmount, 'Marked Paid': r.paidAmount,
      'UTR': r.utr || '', 'Bank': r.bank, 'Receipt Date': r.receiptDate, 'Salesman': r.approvedBy || r.salesman, 'Approved On': r.approvedAt ? r.approvedAt.slice(0, 10) : '',
      'Ledger Voucher': r.voucher || '', 'Status': r.updated ? 'Updated in outstanding' : r.ledgerState === 'CHECK' ? 'Check ledger' : 'To update' })), 'Approved_Invoices', 'Approved Invoices');
  }

  return <>
    <div className="recon-head"><div className="forecast-action-row">
      <button type="button" onClick={() => load(true)} className="forecast-control" disabled={loading}>↻ Refresh</button>
      <button type="button" onClick={exportRows} className="forecast-control" disabled={!rows.length}>⬇ Excel</button>
    </div></div>
    {notice && <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-[10px] font-semibold text-blue-800">✓ {notice}</div>}
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}

    <div className="recon-kpi-grid kpi-scroll-row">
      {[['To update', inr(total(waiting)), `${waiting.length} invoice${waiting.length === 1 ? '' : 's'}`, '#203b68'], ['Already updated', inr(total(done)), `${done.length} invoice${done.length === 1 ? '' : 's'}`, '#2f7d5b'],
        ['Shown', inr(total(rows)), `${rows.length} invoices · ${new Set(rows.map(r => r.customer)).size} customers`, '#416b9f']].map(([label, value, note, color]) =>
        <div className="recon-kpi" key={label} style={{ borderTop: `3px solid ${color}` }}><div className="recon-kpi-label">{label}</div><div className="recon-kpi-value">{value}</div><div className="mt-1 text-[9px] text-slate-400">{note}</div></div>)}
    </div>
    <div className="recon-table-toolbar">
      <div className="recon-table-caption"><strong>Invoices marked paid by salesmen</strong><span>{rows.length} invoice{rows.length === 1 ? '' : 's'} · update them in the outstanding, then mark them updated</span></div>
      <div className="flex flex-wrap items-center gap-2">
        <ActiveFilters table={table} />
        {ids.length > 0 && <button type="button" disabled={busy} onClick={() => markUpdated(ids)} className="rounded-lg bg-[#00072D] px-3 py-2 text-[10px] font-bold text-white disabled:opacity-50">Mark {ids.length} selected as updated</button>}
      </div>
    </div>
    {loading && !all.length ? <div className="forecast-panel"><div className="forecast-empty">Loading approved invoices…</div></div>
      : !all.length ? <div className="forecast-panel"><div className="forecast-empty">Nothing waiting. Invoices appear here once a salesman marks a payment as paid.</div></div>
        : <div className="recon-table-wrap recon-table-wrap-dashboard">
          <table className="recon-table recon-utr-table">
            <thead><tr><th className="w-8"><input type="checkbox" aria-label="Select all" checked={allOn} onChange={() => setPicked(allOn ? {} : Object.fromEntries(selectable.map(r => [r.receiptId, true])))}/></th>
              {APPROVED_COLUMNS.map(c => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr></thead>
            <tbody>{rows.map(r => <tr key={r.id} className="recon-table-receipt">
              <td>{!r.updated && <input type="checkbox" aria-label={`Select ${r.invoiceNumber}`} checked={!!picked[r.receiptId]} onChange={() => setPicked(p => ({ ...p, [r.receiptId]: !p[r.receiptId] }))}/>}</td>
              <td><strong>{r.customer || 'Unknown customer'}</strong></td>
              <td className="font-semibold">{r.invoiceNumber}</td>
              <td className="whitespace-nowrap">{dateLabel(r.dueDate)}</td>
              <td className="whitespace-nowrap text-right">{r.invoiceAmount != null ? `₹${money(r.invoiceAmount)}` : '—'}</td>
              <td className="whitespace-nowrap text-right font-semibold">₹{money(r.paidAmount)}{r.receiptAmount - r.paidAmount > 0.005 && <small className="block font-normal text-slate-400">of ₹{money(r.receiptAmount)} received</small>}</td>
              <td className="recon-utr-cell">{r.utr ? <strong title={r.narration}>{r.utr}</strong> : <span className="text-slate-400" title={r.narration}>No UTR</span>}</td>
              <td className="whitespace-nowrap">{r.bank}</td>
              <td className="whitespace-nowrap">{dateLabel(r.receiptDate)}</td>
              <td><strong>{r.approvedBy || r.salesman || '—'}</strong></td>
              <td className="whitespace-nowrap">{dateLabel(r.approvedAt)}</td>
              <td className="whitespace-nowrap">{r.voucher || <span className="text-slate-300">—</span>}</td>
              <td>{r.ledgerState === 'CHECK' && !r.updated && <small className="mb-1 block max-w-[220px] whitespace-normal font-semibold text-amber-700" title={r.ledgerNote}>Ledger differs: {r.ledgerNote}</small>}{r.updated ? <><span className="recon-status approved">Updated</span>{r.updatedBy && <small className="block text-slate-400">by {r.updatedBy}</small>}</>
                : <div className="flex flex-col items-start gap-1"><button type="button" disabled={busy} onClick={() => markUpdated([r.receiptId])} className="rounded-lg bg-[#00072D] px-2.5 py-1 text-[10px] font-bold text-white disabled:opacity-50">Mark updated</button>
                  <button type="button" disabled={busy} onClick={() => sendBack(r)} className="text-[10px] font-semibold text-[#1b4f99] underline">Send back</button></div>}</td>
            </tr>)}
            {!rows.length && <tr><td colSpan={APPROVED_COLUMNS.length + 1} className="text-center text-slate-400">Nothing matches the column filters.</td></tr>}</tbody>
          </table>
        </div>}
    <div className="recon-page-note">Each row is one invoice a salesman confirmed as paid, with the bank UTR it was paid by. Update it in your outstanding, then mark it updated; set the Status column filter to see the ones already updated. If something looks wrong, send it back and the salesman checks it again. Marking updated here does not change the Collections system's invoices.</div>
  </>;
}

/* ------------------------------------------------------------------------------------------------------------------ */
const TABS = [['analysis', 'Daily Analysis'], ['statement', 'Bank Statement'], ['approved', 'Approved Invoices'], ['collected', 'Collected']];
const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'SUPERADMIN'];

export default function ReconciliationPage() {
  const { data: session } = useSession();
  const { effectiveUser, isImpersonating } = useEffectiveSession();
  const role = String((isImpersonating ? effectiveUser?.role : session?.user?.role) || '').toUpperCase();
  const isAdmin = ADMIN_ROLES.includes(role);
  const [picked, setTab] = useState('analysis');
  const { ready, allowed } = useTabAccess();
  // Daily Analysis is for administrators; everyone else opens on the Bank Statement.
  const tabs = TABS.filter(([key]) => (key !== 'analysis' || isAdmin) && allowed(`reconciliation.${key}`));
  const tab = tabs.some(([key]) => key === picked) ? picked : tabs[0]?.[0];

  // Reconciliation is the accounts team's page. Salesmen work their receipts in Payments (the server refuses them these lists too).
  if (role === 'SALESMAN') return <div className="recon-workspace recon-dashboard-workspace"><div className="forecast-panel"><div className="forecast-empty">
    Reconciliation is for the Accounts team. Your customer payments are under <a href="/payments" className="font-bold text-[#1b4f99] underline">Payments</a>.</div></div></div>;
  if (!ready) return <div className="enterprise-state">Loading…</div>;
  if (!tab) return <div className="enterprise-state">{NO_VIEW}</div>;
  return <div className="recon-workspace recon-dashboard-workspace">
    <div className="recon-view-tabs" role="tablist" aria-label="Reconciliation view">
      {tabs.map(([key, label]) => <button key={key} type="button" role="tab" id={`tab-${key}`} aria-selected={tab === key} className={tab === key ? 'is-active' : ''} onClick={() => setTab(key)}>{label}</button>)}
    </div>
    <div role="tabpanel" aria-labelledby={`tab-${tab}`} className="flex flex-col gap-[11px]">
      {tab === 'analysis' ? <DayAnalysis /> : tab === 'statement' ? <BankStatementTable /> : tab === 'approved' ? <ApprovedInvoicesTab /> : <CollectedView accounts isAdmin={isAdmin} />}
    </div>
  </div>;
}
