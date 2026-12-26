'use client';
import SubTabs from '@/app/shared/SubTabs';
import { useTabAccess, NO_VIEW } from '@/lib/shared/useTabAccess';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import BankStatementTable from './BankStatementTable';
import CollectedView from './CollectedView';
import DayAnalysis from './DayAnalysis';
import OsCheck from './OsCheck';
import AutoMore from '@/app/shared/AutoMore';
import { dateLabel, inr, money, responseError } from '@/lib/shared/format';
import { useSession } from 'next-auth/react';
import { apiFetch, cachedGet, peekLast } from '@/lib/shared/apiFetch';
import { useEffectiveSession } from '@/lib/shared/effective-session';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/app/shared/ColumnFilters';
import { exportToExcel } from '@/lib/shared/excel';
import { downloadVoucherSheet } from '@/lib/receipts/voucherSheet';


/* ------------------------------------------------------------------------------------------------------------------
   APPROVED INVOICES (accounts): invoice-wise list of what salesmen marked paid, to update in the outstanding.
------------------------------------------------------------------------------------------------------------------ */
const APPROVED_COLUMNS = [
  { key: 'date', label: 'Date', type: 'date', value: r => r.receiptDate, search: r => r.bank },
  { key: 'customer', label: 'Company', type: 'text', value: r => r.customer || 'Unknown customer', search: r => `${r.utr || ''} ${r.narration || ''}` },
  { key: 'salesman', label: 'Salesman', type: 'text', value: r => r.salesman },
  { key: 'approved', label: 'Approved on', type: 'date', value: r => r.approvedAt?.slice(0, 10) },
  { key: 'amount', label: 'Amount', type: 'number', value: r => r.receiptAmount },
  { key: 'invoice', label: 'Knocked off against', type: 'text', value: r => r.items.map(i => i.invoiceNumber) },
  { key: 'note', label: 'Note from Sales', type: 'text', value: r => r.note },
];
// Accounts enters one voucher per payment, so the invoice lines are gathered under their payment.
function byPayment(lines) {
  const out = new Map();
  lines.forEach(line => {
    const p = out.get(line.receiptId) || { ...line, id: line.receiptId, salesman: line.approvedBy || line.salesman, items: [], paid: 0, notes: [] };
    p.items.push(line); p.paid += Number(line.paidAmount); if (line.note) p.notes.push(line.note);
    out.set(line.receiptId, p);
  });
  return [...out.values()].map(p => ({ ...p, note: [...new Set(p.notes)].join(' · ') }));
}
const approvedBtn = 'whitespace-nowrap rounded-lg px-3 py-1.5 text-[12px] font-medium disabled:opacity-40';
const againstLabel = items => {
  const bills = items.filter(i => !i.onAccount), acc = items.find(i => i.onAccount);
  return [bills.length === 1 ? bills[0].invoiceNumber : bills.length ? `${bills.length} invoices` : '', acc?.invoiceNumber].filter(Boolean).join(' + ');
};
const APPROVED_PAGE = 50;

// The salesman's tick is final: Accounts only reads and downloads here.
function ApprovedInvoicesTab() {
  const [data, setData] = useState({ rows: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState({});
  const [open, setOpen] = useState({});
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(APPROVED_PAGE);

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

  const all = useMemo(() => byPayment(data.rows || []), [data]);
  const table = useColumnTable(all, APPROVED_COLUMNS);
  const needle = query.trim().toLowerCase();
  const rows = table.rows.filter(r => !needle || [r.customer, r.utr, r.narration, r.salesman, r.bank, String(r.receiptAmount), r.note, ...r.items.map(i => i.invoiceNumber)].some(v => String(v || '').toLowerCase().includes(needle)));
  useEffect(() => { setPicked({}); setLimit(APPROVED_PAGE); }, [table.filters, needle]);      // never download a row that a filter has since hidden
  const ids = Object.keys(picked).filter(k => picked[k]);
  const chosen = ids.length ? rows.filter(r => picked[r.id]) : rows;
  const allOn = rows.length > 0 && rows.every(r => picked[r.id]);
  async function voucherExcel() {
    setBusy(true); setError('');
    try { await downloadVoucherSheet(chosen.map(r => r.receiptId)); }
    catch (err) { setError(err?.message || 'Could not download the Excel file.'); }
    finally { setBusy(false); }
  }
  function exportRows() {
    exportToExcel(chosen.flatMap(p => p.items).map(r => ({ 'Customer': r.customer, 'Invoice No': r.invoiceNumber, 'Invoice Date': r.invoiceDate || '', 'Due Date': r.dueDate || '', 'Invoice Amount': r.invoiceAmount, 'Knocked Off': r.paidAmount,
      'Note from Sales': r.note || '', 'UTR': r.utr || '', 'Bank': r.bank, 'Receipt Date': r.receiptDate, 'Salesman': r.approvedBy || r.salesman, 'Approved On': r.approvedAt ? r.approvedAt.slice(0, 10) : '' })), 'Approved_Invoices', 'Approved Invoices');
  }

  return <>
    <div className="dash-toolbar">
      <button type="button" onClick={voucherExcel} disabled={busy || !chosen.length} className={`${approvedBtn} border border-emerald-600 bg-white text-emerald-700`}>⬇ Voucher Excel ({chosen.length})</button>
      <button type="button" onClick={exportRows} disabled={!chosen.length} className={`${approvedBtn} border border-[#c5c2ae] bg-white text-gray-700`}>⬇ Invoice list</button>
      <button type="button" onClick={() => load(true)} disabled={loading} className={`${approvedBtn} border border-[#c5c2ae] bg-white text-gray-700`}>↻ Refresh</button>
      <div className="ml-auto flex items-center gap-2"><span className="whitespace-nowrap text-[12px] tabular-nums text-gray-400">{rows.length} payments · {inr(rows.reduce((n, r) => n + r.paid, 0))}</span>
        <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search company, UTR, invoice…" aria-label="Search approved payments" className="dash-search" /></div>
    </div>
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}
    <OsCheck />
    <ActiveFilters table={table} />
    {loading && !all.length ? <div className="forecast-panel"><div className="forecast-empty">Loading approved invoices…</div></div>
      : !all.length ? <div className="forecast-panel"><div className="forecast-empty">Nothing yet. A payment appears here once the salesman ticks it.</div></div>
        : <div className="dash-wrap">
          <table className="dash-table">
            <thead><tr><th className="w-10"><input type="checkbox" aria-label="Select all" checked={allOn} onChange={() => setPicked(allOn ? {} : Object.fromEntries(rows.map(r => [r.id, true])))}/></th>
              {APPROVED_COLUMNS.map(c => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr></thead>
            <tbody>{rows.slice(0, limit).map(r => { const expanded = !!open[r.id]; const toggle = () => setOpen(o => ({ ...o, [r.id]: !o[r.id] }));
              return <React.Fragment key={r.id}>
              <tr className={`dash-row cursor-pointer ${expanded ? 'is-open' : ''}`} onClick={e => { if (!e.target.closest('input,button')) toggle(); }}>
                <td><input type="checkbox" aria-label={`Select ${r.customer}`} checked={!!picked[r.id]} onChange={() => setPicked(p => ({ ...p, [r.id]: !p[r.id] }))}/></td>
                <td className="whitespace-nowrap leading-tight"><strong className="block">{dateLabel(r.receiptDate)}</strong><small className="text-[10px] text-slate-400">{r.bank}</small></td>
                <td className="leading-tight"><strong className="block text-gray-900">{r.customer || 'Unknown customer'}</strong><small className="text-[10px] text-slate-400" title={r.narration}>{r.utr || 'No UTR'}</small></td>
                <td className="text-[12px]">{r.salesman || '—'}</td>
                <td className="whitespace-nowrap text-[12px]">{dateLabel(r.approvedAt)}</td>
                <td className="whitespace-nowrap text-right font-semibold tabular-nums">₹{money(r.receiptAmount)}</td>
                <td><button type="button" aria-expanded={expanded} onClick={toggle} className="whitespace-nowrap text-left text-[12px] font-semibold text-[#1b4f99]">{expanded ? '▾' : '▸'} {againstLabel(r.items)}</button></td>
                <td className="text-[12px] text-amber-800">{r.note || <span className="text-slate-300">—</span>}</td>
              </tr>
              {expanded && <tr className="dash-detail"><td colSpan={8}>
                <div className="ml-7">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-500">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.07em]">{againstLabel(r.items)}</span>
                    <span>Knocked off: <strong className="text-gray-800">₹{money(r.paid)}</strong>{r.receiptAmount - r.paid > 0.005 && <> · Not against a bill: <strong className="text-amber-700">₹{money(r.receiptAmount - r.paid)}</strong></>}</span>
                  </div>
                  <div className="dash-sub"><table>
                    <thead><tr><th>Invoice #</th><th>Invoice date</th><th>Due date</th><th className="num">Invoice amt</th><th className="num">Knocked off</th><th>Note</th></tr></thead>
                    <tbody>{r.items.map(i => <tr key={i.id}><td className="font-mono text-[11.5px] font-medium text-[#1b4f99]">{i.invoiceNumber}</td><td>{dateLabel(i.invoiceDate)}</td><td>{dateLabel(i.dueDate)}</td>
                      <td className="num">{i.invoiceAmount != null ? `₹${money(i.invoiceAmount)}` : '—'}</td><td className="num font-semibold">₹{money(i.paidAmount)}</td><td>{i.note || '—'}</td></tr>)}</tbody>
                  </table></div>
                </div>
              </td></tr>}
            </React.Fragment>; })}
            {!rows.length && <tr><td colSpan={8} className="text-center text-slate-400">Nothing matches the filters or search.</td></tr>}</tbody>
          </table>
          <AutoMore when={rows.length > limit} onMore={() => setLimit(n => n + APPROVED_PAGE)} />
        </div>}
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
    <SubTabs label="Reconciliation view" tabs={tabs} active={tab} onChange={setTab} className="-mx-2 -mt-2.5 md:-mx-5 md:-mt-[15px]" />
    <div role="tabpanel" aria-labelledby={`tab-${tab}`} className="flex flex-col gap-[11px]">
      {tab === 'analysis' ? <DayAnalysis /> : tab === 'statement' ? <BankStatementTable /> : tab === 'approved' ? <ApprovedInvoicesTab /> : <CollectedView accounts isAdmin={isAdmin} />}
    </div>
  </div>;
}
