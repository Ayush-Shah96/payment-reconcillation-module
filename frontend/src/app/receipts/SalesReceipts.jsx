'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/shared/apiFetch';
import OnAccountModal from './OnAccountModal';
import { SelectedInvoicesModal } from './InvoiceModal';
import AssignCustomer from '@/app/reconciliation/AssignCustomer';
import VoucherModal from './VoucherModal';
import AccountsEmail from './AccountsEmail';
import DoNotChase from './DoNotChase';
import AutoMore from '@/app/shared/AutoMore';
import { downloadVoucherSheet } from '@/lib/receipts/voucherSheet';
import { useSession } from 'next-auth/react';
import { useEffectiveSession } from '@/lib/shared/effective-session';
import { dateLabel, inr, money, responseError, formatRoleAmount } from '@/lib/shared/format';
import { ActiveFilters, ColumnHeader, filterRows, useColumnTable } from '@/app/shared/ColumnFilters';

/* Payments > Invoices (and the salesman's payment inbox): one row per bank credit of the salesman's customers.
   He picks the invoices it pays (Best Case / FIFO / Manual), then marks it Paid or Not paid.
   Paid receipts move on to the accounts team (Reconciliation -> Approved Invoices). */
const PAGE_SIZE = 100;
const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'SUPERADMIN'];
const SENT_KEY = 'collections.accountsEmailSent';
// Loaded the way the dashboard is: a small first page so the table can be used at once, the rest fetched in the background.
const FIRST_PAGE = 50, NEXT_PAGE = 400, CACHE_MS = 30 * 60 * 1000, AUTO_BATCH = 25;
let receiptsCache = null;                         // { tag, at, day } - painted at once on the next visit, then refreshed quietly
const tokenTag = () => { try { return (window.localStorage.getItem('collections_access_token') || '').slice(-16); } catch { return ''; } };
const pause = () => new Promise(resolve => setTimeout(resolve, 0));
const mappable = row => row.customerId && row.canEdit && row.hasInvoices && row.kindSource !== 'no_invoice' && String(row.kind || '').toUpperCase() !== 'DISCOUNTING' && !(row.allocations || []).length && !row.onAccount && row.status === 'PENDING' && !['ACCEPTED', 'REJECTED'].includes(row.salespersonStatus);

// Receipts already emailed to Accounts are remembered in this browser so that the next email carries only the new ones.
// A receipt that was changed and approved again has a new approval time, so it goes out again.
const sentKey = row => `${row.id}@${row.salespersonAt || ''}`;
const hasChoice = row => !!((row.allocations || []).length || row.onAccount);
function readSent() { try { return new Set(JSON.parse(window.localStorage.getItem(SENT_KEY) || '[]')); } catch { return new Set(); } }
function writeSent(ids) { try { window.localStorage.setItem(SENT_KEY, JSON.stringify([...ids].slice(-3000))); } catch { /* remembering is a convenience only */ } }

function stage(row) {
  if (row.status === 'APPROVED' || row.salespersonStatus === 'ACCEPTED') return { key: 'PAID', label: 'Paid' };
  if (row.salespersonStatus === 'REJECTED') return { key: 'NOTPAID', label: 'With admin' };
  if (hasChoice(row)) return { key: 'READY', label: 'Ready for ✓' };        // invoices or ON ACC saved, waiting for the tick
  return { key: 'REVIEW', label: 'To review' };
}
const KIND_LABEL = { REGULAR: 'Bank transfer', CHEQUE: 'Cheque', ADVANCE: 'Advance', DISCOUNTING: 'Discounting', LC: 'LC', OTHER: 'Other' };
const KIND_CLS = { REGULAR: 'bg-slate-100 text-slate-600', CHEQUE: 'bg-amber-50 text-amber-700', ADVANCE: 'bg-emerald-50 text-emerald-700', DISCOUNTING: 'bg-purple-50 text-purple-700', LC: 'bg-sky-50 text-sky-700', OTHER: 'bg-rose-50 text-rose-700' };
const kindLabel = r => r.isCheque && r.kind !== 'CHEQUE'
  ? `${KIND_LABEL[r.kind] || 'Bank transfer'} / Cheque`
  : (KIND_LABEL[r.kind] || 'Bank transfer');
const shortDate = iso => (iso ? new Date(`${String(iso).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : '—');
const btn = 'whitespace-nowrap rounded-lg px-3 py-1.5 text-[11px] font-bold disabled:opacity-40';
const BTN_PLAIN = `${btn} border border-slate-200 bg-white text-slate-700 hover:bg-slate-50`;
const icon = 'inline-flex h-7 w-7 items-center justify-center rounded-md border text-[14px] font-bold leading-none disabled:cursor-not-allowed disabled:opacity-30';
const METHODS = [['BEST', 'Best Case'], ['FIFO', 'FIFO'], ['MANUAL', 'Manual']];
const COLUMNS = [
  { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
  { key: 'date', label: 'Date', type: 'date', value: r => r.receiptDate },
  { key: 'customer', label: 'Company', type: 'text', modes: [
    { key: 'company', label: 'Company', value: r => r.customerName || 'Unmapped', search: r => r.companyName },
    { key: 'utr', label: 'UTR', value: r => r.utr || r.bankReference || (r.chequeNo ? `Cheque ${r.chequeNo}` : 'No reference'), search: r => `${r.bankReference || ''} ${r.chequeNo || ''} ${r.particulars || ''}` },
  ] },
  { key: 'kind', label: 'Type', type: 'text', value: kindLabel },
  { key: 'salesman', label: 'Salesman', type: 'text', value: r => r.salesman },
  { key: 'amount', label: 'Amount', type: 'number', value: r => r.amount },
  { key: 'invoices', label: 'Invoices', type: 'text', value: r => (r.allocations?.length ? 'Selected' : r.customerId ? 'Not selected' : 'Customer needed'),
    search: r => (r.allocations || []).map(a => a.invoiceNumber).join(' ') },
  { key: 'approvedBy', label: 'Approved by', type: 'text', value: r => (r.salespersonStatus === 'ACCEPTED' ? r.salespersonBy || r.salesman : '') },
  { key: 'status', label: 'Status / Action', type: 'text', value: r => stage(r).label },
];

export default function SalesReceipts() {
  const { data: session } = useSession();
  const { effectiveUser, isImpersonating } = useEffectiveSession();
  const me = (isImpersonating ? effectiveUser : session?.user) || {};
  const isAdmin = ADMIN_ROLES.includes(String(me.role || '').toUpperCase());
  const [assigning, setAssigning] = useState(null);
  const [day, setDay] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [picker, setPicker] = useState(null);       // { row, method }
  const [viewing, setViewing] = useState(null);
  const [sentIds, setSentIds] = useState(() => readSent());
  const [includeSent, setIncludeSent] = useState(false);

  const seq = useRef(0);
  const [more, setMore] = useState(null);                 // { loaded, total } while the rest of the receipts are still coming in
  const [auto, setAuto] = useState({});                   // receipt id -> automatic Best Case / FIFO / Manual choice
  const asked = useRef(new Set());
  const running = useRef(false);
  const [autoTick, setAutoTick] = useState(0);

  const load = useCallback(async (force = false) => {
    const mine = ++seq.current;
    const stale = () => mine !== seq.current;
    setError('');
    const tag = tokenTag();
    const cached = receiptsCache && receiptsCache.tag === tag && Date.now() - receiptsCache.at < CACHE_MS ? receiptsCache.day : null;
    let shown = cached;
    if (cached) { setDay(day => (force === true && day ? day : cached)); setLoading(false); } else setLoading(true);
    if (force === true) { asked.current = new Set(); setAuto({}); }
    try {
      // The first page is small and fast; the later ones continue from where the rows already loaded end (offset).
      const firstResponse = await apiFetch(`/api/reconciliation/sales/receipts?pageSize=${FIRST_PAGE}${force === true ? '&refresh=true' : ''}`, { cache: 'no-store' });
      if (!firstResponse.ok) throw await responseError(firstResponse, 'Could not load your receipts.');
      const first = await firstResponse.json();
      if (stale()) return;
      const total = Number(first.totalRows ?? first.rows?.length ?? 0);
      let rows = first.rows || [];
      if (!shown || force === true) { setDay({ ...first, rows }); shown = first; }
      setLoading(false);
      setMore(rows.length < total ? { loaded: rows.length, total } : null);
      while (rows.length < total) {
        await pause();
        const response = await apiFetch(`/api/reconciliation/sales/receipts?pageSize=${NEXT_PAGE}&offset=${rows.length}`, { cache: 'no-store' });
        if (!response.ok) throw await responseError(response, 'Could not load the rest of your receipts.');
        const next = await response.json();
        if (stale()) return;
        const seen = new Set(rows.map(r => r.id));
        const fresh = (next.rows || []).filter(r => !seen.has(r.id));
        if (!fresh.length) break;
        rows = rows.concat(fresh);
        setDay(day => ({ ...(day || first), rows }));
        setMore(rows.length < total ? { loaded: rows.length, total } : null);
      }
      if (stale()) return;
      const full = { ...first, rows };
      receiptsCache = { tag, at: Date.now(), day: full };
      setDay(full); setMore(null);
    } catch (err) {
      if (stale()) return;
      setMore(null);
      setError(err?.message || 'Could not load your receipts.');      // whatever was already on screen stays
    } finally { if (!stale()) setLoading(false); }
  }, []);
  useEffect(() => { load(); return () => { seq.current += 1; }; }, [load]);

  async function send(path, body) {
    const response = await apiFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw await responseError(response, 'Could not save');
  }
  async function mark(row, action, note) {
    setBusy(row.id); setError(''); setNotice('');
    try {
      await send(`/api/reconciliation/${row.id}/salesperson`, { action, note });
      setNotice(action === 'accept' ? 'Marked paid. It is now in Collected.' : action === 'reject' ? 'Sent to the administrator for review.' : 'Sent back to the salesman.');
      await load(true);
    } catch (err) { setError(err?.message || 'Could not save.'); }
    finally { setBusy(''); }
  }
  // Errors are shown inside the popup, which stays open so that nothing the salesman ticked is lost.
  async function saveInvoices(row, items, method, markPaid, extra = {}) {
    setNotice('');
    await send(`/api/reconciliation/${row.id}/allocations`, { allocations: items, method, ...extra });
    const chosen = items.length || extra.onAccount;
    try {
      if (markPaid && chosen) await send(`/api/reconciliation/${row.id}/salesperson`, { action: 'accept' });
      setNotice(markPaid && chosen ? 'Marked paid. It is now in Collected.' : chosen ? 'Saved. The row is highlighted in blue. Click ✓ to move it to Collected.' : 'Selection cleared.');
    } finally { await load(true); }
  }

  // One click: the automatic choice is saved as it stands and the payment is marked paid.
  async function acceptSuggestion(row) {
    if (row.checkCustomer) return;
    const choice = auto[row.id];
    if (!choice || !choice.decided || choice.oneClick === false || !choice.invoices?.length) return;
    // Money left over needs an ON ACC decision, which only the salesman can take.
    if (Number(row.amount) - Number(choice.total) > 1) { setPicker({ row, method: 'AUTO' }); return; }
    setBusy(row.id); setError(''); setNotice('');
    try { await saveInvoices(row, choice.invoices, choice.method, true); }
    catch (err) { setError(err?.message || 'Could not save.'); }
    finally { setBusy(''); }
  }

  async function notCustomer(row) {
    setError(''); setNotice('');
    try {
      await send(`/api/reconciliation/${row.id}/exclusion`, { excluded: true, reason: 'Not a customer payment (marked by administrator)' });
      setNotice('Removed from customer receipts. It stays listed under Master Data → Excluded credits.'); await load(true);
    } catch (err) { setError(err?.message || 'Could not exclude this credit.'); }
  }

  function sendToAdmin(row) {
    const note = window.prompt(`Send ${row.customerName} · ₹${money(row.amount)} to the administrator for review.${hasChoice(row) ? '\nThe invoices selected on it will be removed.' : ''}\n\nReason (optional):`, '');
    if (note !== null) mark(row, 'reject', note);
  }
  function exportList(list) {
    const cell = v => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
    const lines = [['Date', 'Bank', 'Company', 'UTR', 'Salesman', 'Amount', 'Type', 'Invoices', 'ON ACC', 'Status'],
      ...list.map(r => [r.receiptDate, r.bank, r.customerName || 'Unmapped', r.utr, r.salesman, r.amount, kindLabel(r), (r.allocations || []).map(a => a.invoiceNumber).join(' '), r.onAccount, stage(r).label])];
    const url = URL.createObjectURL(new Blob(['\ufeff' + lines.map(l => l.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'Payments_list.csv'; a.click(); URL.revokeObjectURL(url);
  }
  const [onAcc, setOnAcc] = useState(null);

  const rows = useMemo(() => day?.rows || [], [day]);
  const table = useColumnTable(rows, COLUMNS, { filters: { status: { picked: ['To review', 'Ready for ✓'] } } });
  const [onlyUnmapped, setOnlyUnmapped] = useState(false);
  const unmappedCount = useMemo(() => rows.filter(r => !r.customerId && r.status !== 'APPROVED').length, [rows]);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const matches = useCallback(r => !needle || [r.customerName, r.companyName, r.utr, r.particulars, r.bank, r.salesman, r.chequeNo, String(r.amount), ...(r.allocations || []).map(a => a.invoiceNumber)]
    .some(v => String(v || '').toLowerCase().includes(needle)), [needle]);
  const visible = table.rows.filter(r => (!(isAdmin && onlyUnmapped && unmappedCount) || !r.customerId) && matches(r));
  useEffect(() => { setLimit(PAGE_SIZE); }, [table.filters, table.sort, needle]);
  // Best Case / FIFO / Manual is chosen automatically for the receipts on screen, a screenful at a time, after the table has appeared.
  // Nothing is saved by this: the salesman reviews the choice and saves it himself.
  const screenRows = visible.slice(0, limit);
  useEffect(() => {
    if (running.current) return undefined;                           // one request at a time; the next batch follows when it ends
    const wanted = screenRows.filter(r => mappable(r) && !asked.current.has(r.id)).slice(0, AUTO_BATCH).map(r => r.id);
    if (!wanted.length) return undefined;
    wanted.forEach(id => asked.current.add(id));
    running.current = true;
    (async () => {
      try {
        const response = await apiFetch('/api/reconciliation/sales/receipts/auto', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: wanted }) });
        if (!response.ok) throw new Error('auto');
        const { results = {}, later = [] } = await response.json();
        later.forEach(id => asked.current.delete(id));                 // not reached within the time limit: ask again
        setAuto(prev => ({ ...prev, ...results, ...Object.fromEntries(wanted.filter(id => !results[id] && !later.includes(id)).map(id => [id, { failed: true }])) }));
      } catch { setAuto(prev => ({ ...prev, ...Object.fromEntries(wanted.map(id => [id, { failed: true }])) })); }
      finally { running.current = false; setAutoTick(n => n + 1); }
    })();
    return undefined;
  }, [autoTick, screenRows.map(r => r.id).join(','), auto]); // eslint-disable-line react-hooks/exhaustive-deps
  // Only payments the salesman has marked paid go to Accounts (Excel and email). He need not finish every UTR first; the screen
  // says how many are still open. Those already emailed from this browser are left out unless he asks for them again.
  const openRows = rows.filter(r => r.status === 'PENDING' && !['ACCEPTED', 'REJECTED'].includes(r.salespersonStatus) && String(r.kind || '').toUpperCase() !== 'DISCOUNTING');
  const approvedRows = rows.filter(r => r.customerId && r.salespersonStatus === 'ACCEPTED' && r.status !== 'APPROVED' && hasChoice(r));
  const alreadySent = approvedRows.filter(r => sentIds.has(sentKey(r)));
  const readyForAccounts = includeSent ? approvedRows : approvedRows.filter(r => !sentIds.has(sentKey(r)));
  const [accountsMail, setAccountsMail] = useState(false);
  const [showHeld, setShowHeld] = useState(false);
  const [downloading, setDownloading] = useState(false);
  function accountsMailDone() {
    const next = new Set(sentIds);
    readyForAccounts.forEach(r => next.add(sentKey(r)));
    setSentIds(next); writeSent(next); setAccountsMail(false);
  }
  async function downloadExcel() {
    setDownloading(true); setError('');
    try { await downloadVoucherSheet(approvedRows.map(r => r.id)); }
    catch (err) { setError(err?.message || 'Could not download the Excel file.'); }
    finally { setDownloading(false); }
  }
  const emailAccountsBatch = () => { if (readyForAccounts.length) setAccountsMail(true); };

  const filtered = { ...table, active: table.active.filter(c => c.key !== 'status') };
  return <div className="flex flex-col gap-2.5">
    <div className="dash-toolbar">
      <button type="button" onClick={downloadExcel} disabled={!approvedRows.length || downloading} title={approvedRows.length ? 'Voucher sheet of the approved payments' : 'Approve a payment first'}
        className={`${btn} border border-emerald-600 bg-white text-emerald-700`}>{downloading ? 'Preparing…' : `⬇ Download Excel (${approvedRows.length})`}</button>
      <button type="button" onClick={emailAccountsBatch} disabled={!readyForAccounts.length} className={`${btn} bg-[#1b4f99] text-white`}
        title={readyForAccounts.length ? 'Email the approved payments to Accounts' : approvedRows.length ? 'All approved payments have already been emailed' : 'Approve a payment first'}>✉ Email ({readyForAccounts.length})</button>
      <button type="button" onClick={() => load(true)} disabled={loading} className={BTN_PLAIN}>↻ Refresh</button>
      {isAdmin && <button type="button" onClick={() => setOnlyUnmapped(v => !v)} aria-pressed={onlyUnmapped} disabled={!unmappedCount}
        className={`${btn} border ${onlyUnmapped && unmappedCount ? 'border-amber-500 bg-amber-100 text-amber-900' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>Unmapped ({unmappedCount})</button>}
      {alreadySent.length > 0 && <label className="inline-flex items-center gap-1 text-[10px] text-slate-500"><input type="checkbox" checked={includeSent} onChange={e => setIncludeSent(e.target.checked)} />re-send {alreadySent.length}</label>}
      <button type="button" onClick={() => setShowHeld(true)} className="text-[10px] font-semibold text-slate-500 underline">Do not chase</button>
      <button type="button" onClick={() => exportList(visible)} disabled={!visible.length} className="text-[10px] font-semibold text-slate-500 underline disabled:opacity-40">Export list</button>
      <div className="ml-auto flex items-center gap-2">
        <span className="whitespace-nowrap text-[10px] text-slate-400">{visible.length} of {rows.length}</span>
        <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search customer, UTR, amount…" aria-label="Search payments"
          className="dash-search" />
      </div>
    </div>
    <ActiveFilters table={filtered} />
    {notice && <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-[10px] font-semibold text-blue-800">✓ {notice}</div>}
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}

    {loading && !day ? <div className="forecast-panel"><div className="forecast-empty">Loading your receipts…</div></div>
      : !rows.length ? <div className="forecast-panel"><div className="forecast-empty">No bank payments have been received for your customers yet.</div></div>
        : <div className="dash-wrap payments-invoices-wrap">
          <table className="dash-table payments-invoices-table">
            <thead><tr>{['date', 'customer', 'salesman', 'amount', 'kind', 'invoices', 'status'].map(key => <ColumnHeader key={key} table={table} column={key} />)}</tr></thead>
            <tbody>{visible.slice(0, limit).map(row => {
              const st = stage(row), working = busy === row.id, choice = auto[row.id];
              const paid = st.key === 'PAID' || st.key === 'UPDATED';
              const discounting = String(row.kind).toUpperCase() === 'DISCOUNTING';
              const mappedList = row.allocations || [];
              const advance = !hasChoice(row) && (!row.hasInvoices || row.kindSource === 'no_invoice');
              const oneClick = !advance && !hasChoice(row) && choice?.decided && choice.oneClick !== false && !row.checkCustomer;
              const count = mappedList.length || (!row.onAccount && choice?.decided ? choice.count : 0);
              const selected = row.onAccount ? '' : mappedList.length ? String(row.matchMethod || 'MANUAL').toUpperCase() : choice?.decided ? choice.method : '';
              const canTick = row.canApprove && !paid && !discounting && !!row.customerId;
              const canEdit = isAdmin ? row.status !== 'APPROVED' : row.canEdit && !!row.customerId;
              const tick = () => (hasChoice(row) ? mark(row, 'accept') : oneClick ? acceptSuggestion(row) : setPicker({ row, method: 'AUTO' }));
              const edit = () => (isAdmin ? setAssigning(row) : setPicker({ row, method: hasChoice(row) ? (row.matchMethod || 'MANUAL') : 'AUTO' }));
              const tab = on => `whitespace-nowrap rounded-md px-3 py-1 text-[10.5px] font-bold disabled:opacity-35 ${on ? 'bg-[#1b4f99] text-white' : 'text-slate-600 hover:bg-white'}`;
              const ready = st.key === 'READY';
              return <tr key={row.id} className={`dash-row ${ready ? 'is-ready' : ''}`}>
                <td className="whitespace-nowrap leading-tight"><strong className="block">{shortDate(row.receiptDate)}</strong><small className="text-[10px] text-slate-400">{row.bank || '—'}</small></td>
                <td className="payments-invoices-company leading-tight">
                  <div title={row.customerName || row.companyName || ''}>{row.customerName ? <strong className="text-slate-900">{row.customerName}</strong>
                    : <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">Unmapped</span>}
                    {row.checkCustomer && <span className="ml-1 cursor-help text-amber-600" title={row.checkCustomer === 'not printed by the bank' ? 'Check customer: the bank line has no name' : `Check customer: bank says “${row.checkCustomer}”`}>⚠</span>}</div>
                  <div className="mt-0.5 break-all text-[10px] text-slate-500" title={row.particulars || ''}>
                    {row.utr || (row.bankReference ? `Bank ref ${row.bankReference}` : row.chequeNo ? `Cheque ${row.chequeNo}` : 'No UTR / bank reference')}
                  </div>
                  {st.key === 'NOTPAID' && row.adminNote && <div className="text-[10px] text-rose-600 whitespace-normal" title={row.adminNote}>{row.adminNote}</div>}
                </td>
                <td className="text-[12px] text-slate-600">{row.salesman || '—'}</td>
                <td className="text-right leading-tight"><strong className="block whitespace-nowrap text-slate-900">{formatRoleAmount(row.amount, me.role)}</strong>
                  <small className="text-[10px] text-slate-400">{!row.customerId || discounting ? '—' : [count ? `${count} invoice${count === 1 ? '' : 's'}${mappedList.length ? '' : ' suggested'}` : '', row.onAccount ? `ON ACC ${row.onAccount}` : ''].filter(Boolean).join(' · ') || (advance ? 'No open invoice' : '…')}</small></td>
                <td><div className="flex flex-wrap items-center gap-1 whitespace-nowrap">
                  <span title={row.kindWhy || ''} className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${KIND_CLS[row.kind] || KIND_CLS.REGULAR}`}>{KIND_LABEL[row.kind] || 'Bank transfer'}</span>
                  {/* Instrument and accounting treatment are independent: a cheque can also be an advance. */}
                  {row.isCheque && row.kind !== 'CHEQUE' && <span title="Identified from the cheque register" className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">Cheque</span>}
                </div></td>
                <td>{advance ? <span className="inline-flex rounded-md bg-emerald-50 px-2.5 py-1 text-[10.5px] font-semibold text-emerald-700">No Open Invoices</span>
                  : !row.customerId ? <span className="text-slate-300">—</span>
                  : discounting ? <span className="text-[10px] text-purple-700">Discount voucher (admin)</span> : <>
                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5" role="group" aria-label={`Invoice matching for ${row.customerName}`}>
                      {METHODS.map(([key, label]) => <button key={key} type="button" aria-pressed={selected === key} disabled={!row.canEdit && !mappedList.length && !row.canOnAccount}
                        onClick={() => (row.canEdit || row.canOnAccount ? setPicker({ row, method: key }) : setViewing(row))} className={tab(selected === key)}>{label}</button>)}
                    </div>
                  </>}</td>
                <td><div className="flex items-center gap-1.5 whitespace-nowrap">
                  <button type="button" aria-label="Approve" title={paid ? `Approved by ${row.salespersonBy || row.salesman} on ${shortDate(row.salespersonAt)}` : canTick ? (ready ? 'Approve: move to Collected' : 'Approve: mark paid') : 'Approving is for the salesman or admin'}
                    disabled={working || (!paid && !canTick)} onClick={() => !paid && tick()} className={`${icon} ${paid ? 'border-emerald-600 bg-emerald-600 text-white' : ready && canTick ? 'border-emerald-600 bg-white text-emerald-700 ring-2 ring-emerald-200' : 'border-emerald-200 bg-emerald-50 text-emerald-700'}`}>✓</button>
                  <button type="button" aria-label="Edit" title={isAdmin ? 'Edit customer and payment type' : 'Edit invoices'} disabled={working || !canEdit} onClick={edit} className={`${icon} border-slate-200 bg-white text-[#1b4f99]`}>✎</button>
                  <button type="button" aria-label="Send to admin" title={st.key === 'NOTPAID' ? 'Already with the administrator' : 'Send to admin for review'} disabled={working || !row.canSendToAdmin || st.key === 'NOTPAID'} onClick={() => sendToAdmin(row)}
                    className={`${icon} border-rose-200 bg-rose-50 text-rose-600`}>✕</button>
                </div></td>
              </tr>;
            })}
            {!visible.length && <tr><td colSpan={7} className="text-center text-slate-400">Nothing here. Change the Status / Action filter or clear the search.</td></tr>}</tbody>
          </table>
        </div>}
    <AutoMore when={visible.length > limit} onMore={() => setLimit(n => n + PAGE_SIZE)} />
    {picker && <VoucherModal row={picker.row} method={picker.method} userName={me.name || me.username} onClose={() => setPicker(null)} onSave={(items, method, paid, extra) => saveInvoices(picker.row, items, method, paid, extra)} onOnAccount={() => { setOnAcc(picker.row); setPicker(null); }} />}
    {accountsMail && <AccountsEmail rows={readyForAccounts} openCount={openRows.length} me={me} onDone={accountsMailDone} onNotice={setNotice} onClose={() => setAccountsMail(false)} />}
    {assigning && <AssignCustomer row={assigning} onClose={() => setAssigning(null)} onDone={message => { setAssigning(null); setNotice(message); load(true); }}
      onNotCustomer={assigning.customerId ? null : () => { notCustomer(assigning); setAssigning(null); }}
      onSendBack={assigning.salespersonStatus === 'REJECTED' ? () => { mark(assigning, 'reset'); setAssigning(null); } : null} />}
    {onAcc && <OnAccountModal row={onAcc} onClose={() => setOnAcc(null)} onDone={message => { setOnAcc(null); setNotice(message); load(true); }} />}
    {showHeld && <DoNotChase onClose={() => setShowHeld(false)} />}
    {viewing && <SelectedInvoicesModal row={viewing} onClose={() => setViewing(null)} />}
  </div>;
}
