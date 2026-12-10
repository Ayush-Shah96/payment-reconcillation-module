'use client';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, cachedGet } from '@/lib/apiFetch';
import InvoiceMenu from '@/components/reconciliation/InvoiceMenu';
import { SelectedInvoicesModal } from '@/components/reconciliation/InvoiceModal';
import AssignCustomer from '@/components/reconciliation/AssignCustomer';
import VoucherModal from '@/components/payments/VoucherModal';
import { useSession } from 'next-auth/react';
import { useEffectiveSession } from '@/lib/effective-session';
import { dateLabel, inr, money, responseError } from '@/components/reconciliation/format';
import { ActiveFilters, ColumnHeader, filterRows, useColumnTable } from '@/components/table/ColumnFilters';

/* Payments > Invoices (and the salesman's payment inbox): one row per bank credit of the salesman's customers.
   He picks the invoices it pays (Best Case / FIFO / Manual), then marks it Paid or Not paid.
   Paid receipts move on to the accounts team (Reconciliation -> Approved Invoices). */
const PAGE_SIZE = 100;
const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'SUPERADMIN'];

function stage(row) {
  if (row.status === 'APPROVED') return { key: 'UPDATED', label: 'Updated by accounts', cls: 'approved' };
  if (row.salespersonStatus === 'ACCEPTED') return { key: 'PAID', label: 'Paid · with accounts', cls: 'approved' };
  if (row.salespersonStatus === 'REJECTED') return { key: 'NOTPAID', label: 'Not paid', cls: 'rejected' };
  return { key: 'REVIEW', label: 'To review', cls: 'pending' };
}
const bucketOf = row => (stage(row).key === 'UPDATED' ? 'PAID' : stage(row).key);
const COLUMNS = [
  { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank },
  { key: 'date', label: 'Date', type: 'date', value: r => r.receiptDate },
  { key: 'utr', label: 'UTR', type: 'text', value: r => r.utr, search: r => r.particulars },
  { key: 'customer', label: 'Customer', type: 'text', value: r => r.customerName || (r.companyName ? `Unmatched: ${r.companyName}` : 'Unmatched'), search: r => r.particulars },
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

  const load = useCallback(async (force = false) => {
    setLoading(true); setError('');
    try { setDay(await cachedGet('/api/reconciliation/sales/receipts', { force: force === true })); }
    catch (err) { setError(err?.message || 'Could not load your receipts.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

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

  async function notCustomer(row) {
    setError(''); setNotice('');
    try {
      await send(`/api/reconciliation/${row.id}/exclusion`, { excluded: true, reason: 'Not a customer payment (marked by administrator)' });
      setNotice('Removed from customer receipts. It stays listed under Master Data → Excluded credits.'); await load(true);
    } catch (err) { setError(err?.message || 'Could not exclude this credit.'); }
  }

  const rows = useMemo(() => day?.rows || [], [day]);
  const table = useColumnTable(rows, COLUMNS, { filters: { status: { picked: [stage({}).label] } } });
  const visible = table.rows;
  useEffect(() => { setLimit(PAGE_SIZE); }, [table.filters, table.sort]);
  // The cards count every status within the other column filters.
  const counts = useMemo(() => {
    const c = { REVIEW: { n: 0, amt: 0 }, PAID: { n: 0, amt: 0 }, NOTPAID: { n: 0, amt: 0 }, ALL: { n: 0, amt: 0 } };
    filterRows(rows, COLUMNS, table.filters, 'status').forEach(r => { [bucketOf(r), 'ALL'].forEach(k => { c[k].n += 1; c[k].amt += Number(r.amount); }); });
    return c;
  }, [rows, table.filters]);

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
        <button type="button" onClick={() => load(true)} disabled={loading} className="forecast-control">↻ Refresh</button>
      </div>
    </div>
    {notice && <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-[10px] font-semibold text-blue-800">✓ {notice}</div>}
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}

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
                <td className="recon-utr-cell">{row.utr ? <strong title={row.particulars}>{row.utr}</strong> : <span className="text-slate-400" title={row.particulars}>No UTR</span>}<small className="recon-utr-narration" title={row.particulars}>{row.particulars}</small></td>
                <td>{row.customerName ? <><strong>{row.customerName}</strong>
                  {isAdmin && row.status !== 'APPROVED' && <button type="button" onClick={() => setAssigning(row)} className="text-[10px] font-semibold text-[#1b4f99] underline">Change customer</button>}</>
                  : <div className="flex flex-col items-start gap-1"><span className="recon-company-match is-unmatched">{row.companyName ? `Unmatched: ${row.companyName}` : 'Unmatched'}</span>
                    {isAdmin && row.status !== 'APPROVED' && <div className="flex gap-3"><button type="button" onClick={() => setAssigning(row)} className="text-[10px] font-bold text-[#1b4f99] underline">Assign customer</button>
                      <button type="button" onClick={() => notCustomer(row)} className="text-[10px] font-semibold text-slate-500 underline">Not a customer payment</button></div>}</div>}</td>
                <td>{row.salesman || '—'}</td>
                <td className="whitespace-nowrap text-right font-semibold">₹{money(row.amount)}</td>
                <td><InvoiceMenu row={row} onPick={method => setPicker({ row, method })} onView={() => setViewing(row)} />
                  {row.allocations?.length > 0 && row.customerId && <button type="button" onClick={() => setPicker({ row, method: null })} className="mt-1 block text-[10px] font-bold text-[#1b4f99] underline">✉ Mail voucher</button>}</td>
                <td>{row.salespersonStatus === 'ACCEPTED' ? <><strong>{row.salespersonBy || row.salesman}</strong><small className="block text-slate-400">{dateLabel(row.salespersonAt)}</small></> : <span className="text-slate-400">—</span>}</td>
                <td><span className={`recon-status ${st.cls}`}>{st.label}</span>
                  {!locked && <div className="mt-1 flex items-center gap-2 whitespace-nowrap">
                    {st.key !== 'PAID' && <button type="button" disabled={working || !row.allocations?.length} title={row.allocations?.length ? 'Mark as paid against the selected invoices' : 'Select the invoices first'} onClick={() => mark(row, 'accept')} className="text-[10px] font-bold text-[#1b4f99] underline disabled:text-slate-400 disabled:no-underline">Mark paid</button>}
                    {st.key !== 'NOTPAID' && <button type="button" disabled={working} onClick={() => mark(row, 'reject')} className="text-[10px] font-semibold text-red-600 underline">Not paid</button>}
                    {st.key !== 'REVIEW' && <button type="button" disabled={working} onClick={() => mark(row, 'reset')} className="text-[10px] font-semibold text-slate-500 underline">Undo</button>}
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
