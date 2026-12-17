'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import InvoiceMenu from '@/components/reconciliation/InvoiceMenu';
import { SelectedInvoicesModal } from '@/components/reconciliation/InvoiceModal';
import AssignCustomer from '@/components/reconciliation/AssignCustomer';
import VoucherModal from '@/components/payments/VoucherModal';
import { voucherHtml, voucherText, emlDraft } from '@/components/payments/voucher';
import { useSession } from 'next-auth/react';
import { useEffectiveSession } from '@/lib/effective-session';
import { dateLabel, inr, money, responseError } from '@/components/reconciliation/format';
import { ActiveFilters, ColumnHeader, filterRows, useColumnTable } from '@/components/table/ColumnFilters';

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
const mappable = row => row.customerId && row.canEdit && row.hasInvoices && !(row.allocations || []).length && row.status === 'PENDING' && !['ACCEPTED', 'REJECTED'].includes(row.salespersonStatus);

// Receipts already emailed to Accounts are remembered in this browser so that the next email carries only the new ones.
function readSent() { try { return new Set(JSON.parse(window.localStorage.getItem(SENT_KEY) || '[]')); } catch { return new Set(); } }
function writeSent(ids) { try { window.localStorage.setItem(SENT_KEY, JSON.stringify([...ids].slice(-3000))); } catch { /* remembering is a convenience only */ } }

function stage(row) {
  if (row.status === 'APPROVED') return { key: 'UPDATED', label: 'Updated by accounts', cls: 'approved' };
  if (row.salespersonStatus === 'ACCEPTED') return { key: 'PAID', label: 'Paid · with accounts', cls: 'approved' };
  if (row.salespersonStatus === 'REJECTED') return { key: 'NOTPAID', label: 'Not paid', cls: 'rejected' };
  return { key: 'REVIEW', label: 'To review', cls: 'pending' };
}
const bucketOf = row => (stage(row).key === 'UPDATED' ? 'PAID' : stage(row).key);
const KIND_LABEL = { REGULAR: 'Bank transfer', CHEQUE: 'Cheque', ADVANCE: 'Advance', DISCOUNTING: 'Discounting', LC: 'LC', OTHER: 'Other' };
const KIND_CLS = { REGULAR: 'bg-slate-100 text-slate-600', CHEQUE: 'bg-amber-50 text-amber-700', ADVANCE: 'bg-emerald-50 text-emerald-700', DISCOUNTING: 'bg-purple-50 text-purple-700', LC: 'bg-sky-50 text-sky-700', OTHER: 'bg-rose-50 text-rose-700' };
const COLUMNS = [
  { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
  { key: 'date', label: 'Date', type: 'date', value: r => r.receiptDate },
  { key: 'utr', label: 'UTR', type: 'text', value: r => r.utr || (r.chequeNo ? `Cheque ${r.chequeNo}` : ''), search: r => r.particulars },
  { key: 'customer', label: 'Customer', type: 'text', value: r => r.customerName || (r.companyName ? `Unmatched: ${r.companyName}` : 'Unmatched'), search: r => r.particulars },
  { key: 'kind', label: 'Type', type: 'text', value: r => KIND_LABEL[r.kind] || 'Bank transfer' },
  { key: 'salesman', label: 'Salesman', type: 'text', value: r => r.salesman },
  { key: 'amount', label: 'Amount', type: 'number', value: r => r.amount },
  { key: 'invoices', label: 'Invoices', type: 'text', value: r => (r.allocations?.length ? 'Selected' : r.customerId ? 'Not selected' : 'Customer needed'),
    search: r => (r.allocations || []).map(a => a.invoiceNumber).join(' ') },
  { key: 'approvedBy', label: 'Approved by', type: 'text', value: r => (r.salespersonStatus === 'ACCEPTED' ? r.salespersonBy || r.salesman : '') },
  { key: 'status', label: 'Status', type: 'text', value: r => stage(r).label },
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
  async function mark(row, action) {
    setBusy(row.id); setError(''); setNotice('');
    try {
      await send(`/api/reconciliation/${row.id}/salesperson`, { action });
      setNotice(action === 'accept' ? 'Marked paid. Accounts can now see these invoices.' : action === 'reject' ? 'Marked not paid.' : 'Set back to review.');
      await load(true);
    } catch (err) { setError(err?.message || 'Could not save.'); }
    finally { setBusy(''); }
  }
  // Errors are shown inside the popup, which stays open so that nothing the salesman ticked is lost.
  async function saveInvoices(row, items, method, markPaid) {
    setNotice('');
    await send(`/api/reconciliation/${row.id}/allocations`, { allocations: items, method });
    try {
      if (markPaid && items.length) await send(`/api/reconciliation/${row.id}/salesperson`, { action: 'accept' });
      setNotice(markPaid && items.length ? 'Marked paid. Accounts can now see these invoices.' : items.length ? 'Invoices saved.' : 'Invoices cleared.');
    } finally { await load(true); }
  }

  // One click: the automatic choice is saved as it stands and the payment is marked paid.
  async function acceptSuggestion(row) {
    const choice = auto[row.id];
    if (!choice || !choice.decided || choice.oneClick === false || !choice.invoices?.length) return;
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

  const rows = useMemo(() => day?.rows || [], [day]);
  const table = useColumnTable(rows, COLUMNS, { filters: { status: { picked: [stage({}).label] } } });
  const [onlyUnmapped, setOnlyUnmapped] = useState(false);
  const unmappedCount = useMemo(() => rows.filter(r => !r.customerId && r.status !== 'APPROVED').length, [rows]);
  const visible = isAdmin && onlyUnmapped ? table.rows.filter(r => !r.customerId) : table.rows;
  useEffect(() => { setLimit(PAGE_SIZE); }, [table.filters, table.sort]);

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
  // The cards count every status within the other column filters.
  const counts = useMemo(() => {
    const c = { REVIEW: { n: 0, amt: 0 }, PAID: { n: 0, amt: 0 }, NOTPAID: { n: 0, amt: 0 }, ALL: { n: 0, amt: 0 } };
    filterRows(rows, COLUMNS, table.filters, 'status').forEach(r => { [bucketOf(r), 'ALL'].forEach(k => { c[k].n += 1; c[k].amt += Number(r.amount); }); });
    return c;
  }, [rows, table.filters]);

  // The Accounts email can go as soon as ONE UTR has its invoices saved; the salesman does not have to finish every UTR first.
  // It carries the UTRs that have a customer and saved invoices and that Accounts has not updated yet. UTRs already emailed from
  // this browser are left out of the next email unless he asks for them again.
  const mappingRows = rows.filter(r => r.status !== 'REJECTED' && r.salespersonStatus !== 'REJECTED');
  const mappedRows = mappingRows.filter(r => r.customerId && (r.allocations || []).length > 0 && r.status !== 'APPROVED');
  const alreadySent = mappedRows.filter(r => sentIds.has(r.id));
  const readyForAccounts = includeSent ? mappedRows : mappedRows.filter(r => !sentIds.has(r.id));
  async function emailAccountsBatch() {
    if (!readyForAccounts.length) return;
    const to = window.prompt('Accounts team email address:');
    if (!to || !to.trim()) return;
    setBusy('accounts-email'); setError(''); setNotice('');
    try {
      const vouchers = await Promise.all(readyForAccounts.map(async r => {
        const response = await apiFetch(`/api/reconciliation/sales/receipts/${r.id}/voucher`, { cache: 'no-store' });
        if (!response.ok) throw await responseError(response, `Could not load voucher for ${r.customerName || r.id}`);
        return response.json();
      }));
      const meta = { company: 'CHEMNINE LLP', preparedBy: me.name || me.username || 'Sales', message: '' };
      const html = `<h1>Receipt Vouchers</h1>${vouchers.map(v => voucherHtml(v, v.lines || [], meta)).join('<div style="page-break-after:always;margin:28px 0"></div>')}`;
      const textBody = vouchers.map(v => voucherText(v, v.lines || [], meta)).join('\n\n========================================\n\n');
      const subject = vouchers.length === 1 ? `UTR Invoice Mapping - ${vouchers[0].customerName || 'receipt'}` : `UTR Invoice Mappings - ${vouchers.length} receipts`;
      const response = await apiFetch('/api/email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to: to.trim(), subject, text: textBody, html, automationType: 'EMAIL_SENT' }) });
      if (!response.ok) throw await responseError(response, 'Could not prepare the Accounts email');
      const result = await response.json();
      if (result.provider === 'smtp') setNotice(`${vouchers.length} receipt voucher${vouchers.length === 1 ? '' : 's'} emailed to Accounts.`);
      else {
        const eml = emlDraft({ to: to.trim(), subject, html, text: textBody });
        const href = URL.createObjectURL(new Blob([eml], { type: 'message/rfc822' }));
        const a = Object.assign(document.createElement('a'), { href, download: 'Receipt_Vouchers.eml' });
        document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(href);
        setNotice(`One email draft containing ${vouchers.length} voucher${vouchers.length === 1 ? '' : 's'} was downloaded.`);
      }
      const next = new Set(sentIds);
      readyForAccounts.forEach(r => next.add(r.id));
      setSentIds(next); writeSent(next);
    } catch (err) { setError(err?.message || 'Could not email Accounts.'); }
    finally { setBusy(''); }
  }

  return <div className="flex flex-col gap-[11px]">
    <div className="recon-kpi-grid kpi-scroll-row">
      {[['To review', counts.REVIEW, '#8493a8'], ['Marked paid', counts.PAID, '#203b68'], ['Not paid', counts.NOTPAID, '#b56b65'], ['All receipts', counts.ALL, '#416b9f']].map(([label, c, color]) =>
        <div className="recon-kpi" key={label} style={{ borderTop: `3px solid ${color}` }}><div className="recon-kpi-label">{label}</div><div className="recon-kpi-value">{inr(c.amt)}</div>
          <div className="mt-1 text-[9px] text-slate-400">{c.n} receipt{c.n === 1 ? '' : 's'}</div></div>)}
    </div>
    <div className="recon-table-toolbar">
      <div className="recon-table-caption"><strong>Payments received and the invoices they settle</strong><span>Choose the invoices, then mark the payment Paid, or report it as not paid.</span></div>
      <div className="flex flex-wrap items-center gap-2">
        <ActiveFilters table={table} />
        {isAdmin && <button type="button" onClick={() => setOnlyUnmapped(v => !v)} aria-pressed={onlyUnmapped} title="Show only the payments with no customer, so you can map them and set their type"
          className={`rounded-lg border px-3 py-1.5 text-[10px] font-bold ${onlyUnmapped ? 'border-rose-300 bg-rose-50 text-rose-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>{onlyUnmapped ? '● Unmapped only' : '○ Unmapped only'} ({unmappedCount})</button>}
        {mappingRows.length > 0 && <div className="flex flex-col items-end gap-1">
          <span className="text-[9px] text-slate-500">Invoices saved for {mappedRows.length} of {mappingRows.length} payments{alreadySent.length ? ` · ${alreadySent.length} already emailed` : ''}</span>
          <button type="button" onClick={emailAccountsBatch} disabled={!readyForAccounts.length || busy === 'accounts-email'}
            title={readyForAccounts.length ? 'Email the payments whose invoices are saved to Accounts' : mappedRows.length ? 'Everything saved has already been emailed' : 'Save the invoices of at least one payment first'}
            className="rounded-lg bg-[#1b4f99] px-3 py-2 text-[10px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-40">
            {busy === 'accounts-email' ? 'Preparing email…' : readyForAccounts.length ? `✉ Email Accounts (${readyForAccounts.length} saved)` : '✉ Email Accounts - save a payment’s invoices first'}
          </button>
          {alreadySent.length > 0 && <label className="flex items-center gap-1 text-[9px] text-slate-500"><input type="checkbox" checked={includeSent} onChange={e => setIncludeSent(e.target.checked)} />Include the {alreadySent.length} already emailed</label>}
        </div>}
        <button type="button" onClick={() => load(true)} disabled={loading} className="forecast-control">↻ Refresh</button>
      </div>
    </div>
    {notice && <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-[10px] font-semibold text-blue-800">✓ {notice}</div>}
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}
    {more && <div role="status" className="text-[10px] font-semibold text-slate-500">Loading more receipts… {more.loaded.toLocaleString('en-IN')} of {more.total.toLocaleString('en-IN')}. The cards above count what has loaded so far.</div>}

    {loading && !day ? <div className="forecast-panel"><div className="forecast-empty">Loading your receipts…</div></div>
      : !rows.length ? <div className="forecast-panel"><div className="forecast-empty">No bank payments have been received for your customers yet.</div></div>
        : <div className="recon-table-wrap">
          <table className="recon-table recon-utr-table">
            <thead><tr>{COLUMNS.map(c => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr></thead>
            <tbody>{visible.slice(0, limit).map(row => {
              const st = stage(row), locked = !row.canApprove, working = busy === row.id;
              return <tr key={row.id} className="recon-table-receipt">
                <td className="whitespace-nowrap font-semibold">{row.bank || '—'}</td>
                <td className="recon-table-date whitespace-nowrap">{dateLabel(row.receiptDate)}</td>
                <td className="recon-utr-cell">{row.utr ? <strong title={row.particulars}>{row.utr}</strong>
                  : row.isCheque ? <strong title={row.particulars}>Cheque{row.chequeNo ? ` ${row.chequeNo}` : ''}</strong>
                    : <span className="text-slate-400" title={row.particulars}>No UTR</span>}{row.isCheque && row.utr && <span className="ml-1 rounded bg-amber-50 px-1 text-[9px] font-bold text-amber-700">Cheque{row.chequeNo ? ` ${row.chequeNo}` : ''}</span>}<small className="recon-utr-narration" title={row.particulars}>{row.particulars}</small></td>
                <td>{row.customerName ? <><strong>{row.customerName}</strong>
                  {isAdmin && row.status !== 'APPROVED' && <button type="button" onClick={() => setAssigning(row)} className="text-[10px] font-semibold text-[#1b4f99] underline">Change customer</button>}</>
                  : <div className="flex flex-col items-start gap-1"><span className="recon-company-match is-unmatched">{row.companyName ? `Unmatched: ${row.companyName}` : 'Unmatched'}</span>
                    {isAdmin && row.status !== 'APPROVED' && <div className="flex gap-3"><button type="button" onClick={() => setAssigning(row)} className="text-[10px] font-bold text-[#1b4f99] underline">Map customer &amp; type</button>
                      <button type="button" onClick={() => notCustomer(row)} className="text-[10px] font-semibold text-slate-500 underline">Not a customer payment</button></div>}</div>}</td>
                <td className="whitespace-nowrap"><span className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${KIND_CLS[row.kind] || KIND_CLS.REGULAR}`} title={row.kindWhy || (row.kindSource === 'remembered' ? 'Remembered from an earlier payment by this payer' : '')}>{KIND_LABEL[row.kind] || 'Bank transfer'}</span>
                  {row.kindSource === 'suggested' && row.kindWhy && <small className="block text-[9px] text-slate-400">{row.kindWhy}</small>}
                  {isAdmin && row.status !== 'APPROVED' && <button type="button" onClick={() => setAssigning(row)} className="block text-[10px] font-semibold text-[#1b4f99] underline">Set type</button>}</td>
                <td>{row.salesman || '—'}</td>
                <td className="whitespace-nowrap text-right font-semibold">₹{money(row.amount)}</td>
                <td><InvoiceMenu row={row} auto={auto[row.id]} onPick={method => setPicker({ row, method })} onView={() => setViewing(row)} /></td>
                <td>{row.salespersonStatus === 'ACCEPTED' ? <><strong>{row.salespersonBy || row.salesman}</strong><small className="block text-slate-400">{dateLabel(row.salespersonAt)}</small></> : <span className="text-slate-400">—</span>}</td>
                <td><span className={`recon-status ${st.cls}`}>{st.label}</span>
                  {!locked && <div className="mt-1 flex items-center gap-1.5 whitespace-nowrap">
                    <button type="button" disabled={working || !row.customerId} title="Edit invoice selection" aria-label="Edit invoice selection" onClick={() => setPicker({ row, method: row.allocations?.length ? (row.matchMethod || 'MANUAL') : 'AUTO' })} className="rounded-md border border-slate-200 px-2 py-1 text-[13px] font-bold text-blue-700 disabled:opacity-40">✎</button>
                    <button type="button" disabled={working || (!row.allocations?.length && !(auto[row.id]?.decided && auto[row.id]?.oneClick !== false)) || st.key === 'PAID'} title={row.allocations?.length ? 'Mark paid' : 'Save the suggested invoices and mark paid'} aria-label="Save and mark paid" onClick={() => (row.allocations?.length ? mark(row, 'accept') : acceptSuggestion(row))} className="rounded-md border border-green-200 bg-green-50 px-2 py-1 text-[13px] font-bold text-green-700 disabled:opacity-40">✓</button>
                    <button type="button" disabled={working || !row.customerId} title="Change invoice selection" aria-label="Change invoice selection" onClick={() => setPicker({ row, method: 'MANUAL' })} className="rounded-md border border-red-200 bg-red-50 px-2 py-1 text-[13px] font-bold text-red-600 disabled:opacity-40">×</button>
                  </div>}</td>
              </tr>;
            })}
            {!visible.length && <tr><td colSpan={COLUMNS.length} className="text-center text-slate-400">Nothing matches the column filters. {table.filters.status && 'Clear the Status filter to see all receipts.'}</td></tr>}</tbody>
          </table>
        </div>}
    {visible.length > limit && <button type="button" onClick={() => setLimit(n => n + PAGE_SIZE)} className="forecast-control self-center font-bold">Show more ({visible.length - limit} remaining)</button>}
    {picker && <VoucherModal row={picker.row} method={picker.method} userName={me.name || me.username} onClose={() => setPicker(null)} onSave={(items, method, paid) => saveInvoices(picker.row, items, method, paid)} />}
    {assigning && <AssignCustomer row={assigning} onClose={() => setAssigning(null)} onDone={message => { setAssigning(null); setNotice(message); load(true); }} />}
    {viewing && <SelectedInvoicesModal row={viewing} onClose={() => setViewing(null)} />}
  </div>;
}
