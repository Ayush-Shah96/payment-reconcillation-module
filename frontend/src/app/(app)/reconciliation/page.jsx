'use client';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';

const STATUS_CLASS = { PENDING: 'pending', APPROVED: 'approved', REJECTED: 'rejected', MIXED: 'pending' };
function inr(value) {
  const n = Number(value || 0), abs = Math.abs(n);
  if (abs >= 10000000) return `₹${(n / 10000000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr`;
  if (abs >= 100000) return `₹${(n / 100000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} L`;
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}
function dateLabel(value) {
  if (!value) return '—';
  const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
async function responseError(response, fallback) {
  const payload = await response.json().catch(() => ({}));
  return new Error(payload.detail || payload.message || `${fallback} (${response.status})`);
}
function Icon({ d, size = 15 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d}/></svg>;
}


function InvoiceMapper({ row, saving, onSave }) {
  const initial = Object.fromEntries((row.invoices || []).filter(i => i.mappedAmount).map(i => [i.invoiceNumber, String(i.mappedAmount)]));
  const [picked, setPicked] = useState(initial);
  const total = Object.values(picked).reduce((sum, v) => sum + (Number(v) || 0), 0);
  const left = Number(row.amount || 0) - total;
  function toggle(invoice) {
    setPicked(current => {
      const next = { ...current };
      if (invoice.invoiceNumber in next) { delete next[invoice.invoiceNumber]; return next; }
      const remaining = Number(row.amount || 0) - Object.values(next).reduce((sum, v) => sum + (Number(v) || 0), 0);
      next[invoice.invoiceNumber] = String(Math.max(0, Math.min(Number(invoice.outstanding), Math.round(remaining * 100) / 100)));
      return next;
    });
  }
  const items = Object.entries(picked).map(([invoiceNumber, amount]) => ({ invoiceNumber, amount: Number(amount) })).filter(i => i.amount > 0);
  const tooMuch = left < -0.005 || (row.invoices || []).some(i => i.invoiceNumber in picked && Number(picked[i.invoiceNumber]) > Number(i.outstanding) + 0.005);
  return <div className="recon-mapper rounded-lg border border-[#e0ddd4] bg-white p-3">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-600">
      <span><strong>{row.customerName}</strong> · open invoices in the system. Tick the invoices this receipt of {inr(row.amount)} pays.</span>
      <span className={tooMuch ? 'font-bold text-red-600' : 'font-semibold'}>Mapped {inr(total)} · Left {inr(left)}</span>
    </div>
    <table className="w-full text-[10px]">
      <thead><tr className="text-left text-slate-500"><th className="w-8" /><th>Invoice</th><th>Due date</th><th className="text-right">Outstanding</th><th>Hint</th><th className="text-right">Amount to map</th></tr></thead>
      <tbody>{(row.invoices || []).map(invoice => {
        const on = invoice.invoiceNumber in picked;
        return <tr key={invoice.invoiceNumber} className="border-t border-slate-100">
          <td><input type="checkbox" aria-label={`Map invoice ${invoice.invoiceNumber}`} checked={on} disabled={!row.canEdit || saving} onChange={() => toggle(invoice)} /></td>
          <td className="font-semibold">{invoice.invoiceNumber}</td><td>{dateLabel(invoice.dueDate)}</td><td className="text-right">{inr(invoice.outstanding)}</td>
          <td className="text-slate-400">{invoice.hint || ''}</td>
          <td className="text-right">{on ? <input type="number" min="0" step="0.01" aria-label={`Amount for ${invoice.invoiceNumber}`} value={picked[invoice.invoiceNumber]} disabled={!row.canEdit || saving}
            onChange={event => setPicked(current => ({ ...current, [invoice.invoiceNumber]: event.target.value }))} className="w-28 rounded border border-slate-300 px-1 py-0.5 text-right" /> : '—'}</td>
        </tr>;
      })}</tbody>
    </table>
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <button type="button" disabled={!row.canEdit || saving || tooMuch} onClick={() => onSave(items, false)} className="rounded-lg border border-[#1b4f99] px-3 py-1.5 text-[10px] font-bold text-[#1b4f99] disabled:opacity-40">{saving ? 'Saving…' : 'Save mapping'}</button>
      <button type="button" disabled={!row.canEdit || saving || tooMuch || !items.length} onClick={() => onSave(items, true)} className="rounded-lg bg-[#00072D] px-3 py-1.5 text-[10px] font-bold text-white disabled:opacity-40">Save &amp; accept</button>
      {row.mappedBy && <span className="text-[10px] text-slate-500">Mapped by {row.mappedBy}</span>}
    </div>
  </div>;
}

function TransactionRow({ row, busy, onAccept, onReject, onEdit, onSalesperson, onMap }) {
  const [open, setOpen] = useState(false);
  const accountsBusy = busy === row.id;
  const spBusy = busy === `sp-${row.id}`;
  const invoice = row.allocations?.length
    ? <>{row.allocations.map(a => <strong key={a.invoiceNumber} className="block">{a.invoiceNumber} <span className="font-normal text-slate-500">· {inr(a.amount)}</span></strong>)}<small className="recon-linked-note">Mapped by {row.mappedBy || '-'}</small></>
    : row.suggestedInvoice
      ? <><strong>{row.suggestedInvoice.invoiceNumber}</strong><small>Suggested · {row.suggestedInvoice.reason} · {inr(row.suggestedInvoice.outstanding)} due</small></>
      : <span className="text-slate-400">{row.customerId ? 'No open invoice' : 'Match customer first'}</span>;
  return <><tr className="recon-table-receipt">
    <td className="recon-receipt-description"><strong>{row.particulars || 'Bank credit'}</strong>
      <small>₹{Number(row.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{row.utr ? ` · UTR ${row.utr}` : ''}{row.type ? ` · ${row.type}` : ''}</small>
      {row.closedInvoiceRefs?.length > 0 && !row.allocatedInvoiceNumber && <em>References closed invoices: {row.closedInvoiceRefs.join(', ')}</em>}
      {row.hasInvoices && <button type="button" aria-expanded={open} aria-label="Show invoices" onClick={() => setOpen(v => !v)} className="mt-1 text-left text-[10px] font-bold text-[#1b4f99]">{open ? '▾' : '▸'} Invoices ({(row.invoices || []).length}){row.allocations?.length ? ' · mapped' : ''}</button>}</td>
    <td>{row.customerName || <span className="recon-company-match is-unmatched">{row.companyName ? `Unmatched: ${row.companyName}` : 'Match required'}</span>}</td>
    <td className="recon-table-salesman">{row.salesman || '—'}</td>
    <td className="recon-table-allocation">{invoice}</td>
    <td>{row.bank || '—'}</td>
    <td className="recon-table-date">{dateLabel(row.receiptDate)}</td>
    <td><div className="flex flex-col items-start gap-1">
      <span className={`recon-status ${STATUS_CLASS[row.status] || 'pending'}`}>{row.status === 'APPROVED' ? 'ACCEPTED' : row.status}</span>
      <div className="flex items-center gap-1.5">
        <button type="button" title={row.allocations?.length ? 'Accept using the mapped invoices' : 'Map invoices first'} aria-label="Accept receipt" disabled={!row.canDecide || accountsBusy || row.status === 'REJECTED' || row.status === 'APPROVED'} onClick={() => row.allocations?.length ? onAccept() : setOpen(true)} className="recon-action accept"><Icon d="M5 12l4 4L19 6"/></button>
        <button type="button" title="Reject receipt" aria-label="Reject receipt" disabled={!row.canDecide || accountsBusy || row.status === 'REJECTED'} onClick={onReject} className="recon-action reject"><Icon d="M18 6 6 18M6 6l12 12"/></button>
        <button type="button" title={row.allocationId ? 'Edit linked payment' : 'Edit receipt before allocation'} aria-label="Edit receipt or linked payment" disabled={!row.canEdit || accountsBusy} onClick={onEdit} className="recon-action edit"><Icon d="m14 5 5 5M4 20l4.5-1 10.8-10.8a2.1 2.1 0 0 0-3-3L5.5 16 4 20Z"/></button>
      </div></div></td>
    <td><div className="flex flex-col items-start gap-1">
      <span className="recon-salesperson-accepted font-semibold text-slate-800">{row.salespersonStatus === 'ACCEPTED' && row.salespersonBy ? row.salespersonBy : '-'}</span>
      {row.salespersonStatus === 'ACCEPTED' && row.salespersonAt && <small className="text-slate-400">{dateLabel(row.salespersonAt)}</small>}
      {row.salespersonStatus === 'REJECTED' && <small className="text-red-500">Rejected{row.salespersonBy ? ` by ${row.salespersonBy}` : ''}</small>}
      <div className="flex items-center gap-1.5">
        <button type="button" title="Salesperson accepts this receipt" aria-label="Salesperson accepts" disabled={!row.canDecide || spBusy || row.salespersonStatus === 'ACCEPTED'} onClick={() => onSalesperson('accept')} className="recon-action accept"><Icon d="M5 12l4 4L19 6"/></button>
        <button type="button" title="Salesperson rejects this receipt" aria-label="Salesperson rejects" disabled={!row.canDecide || spBusy || row.salespersonStatus === 'REJECTED'} onClick={() => onSalesperson('reject')} className="recon-action reject"><Icon d="M18 6 6 18M6 6l12 12"/></button>
        <button type="button" title="Reset to pending" aria-label="Reset salesperson acknowledgement" disabled={!row.canDecide || spBusy || row.salespersonStatus === 'PENDING'} onClick={() => onSalesperson('reset')} className="recon-action edit"><Icon d="M4 4v6h6M20 20v-6h-6M5.6 14A8 8 0 0 0 20 12M18.4 10A8 8 0 0 0 4 12"/></button>
      </div></div></td>
  </tr>
  {open && row.hasInvoices && <tr className="recon-mapper-row"><td colSpan="8" className="bg-slate-50 p-3"><InvoiceMapper key={JSON.stringify(row.allocations)} row={row} saving={busy === `map-${row.id}`} onSave={(items, accept) => onMap(items, accept)} /></td></tr>}
  </>;
}

export default function ReconciliationPage() {
  const [day, setDay] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [expanded, setExpanded] = useState({});
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState('transactions');
  const [acceptTarget, setAcceptTarget] = useState(null);
  const [acceptInvoice, setAcceptInvoice] = useState('');
  const [editTarget, setEditTarget] = useState(null);
  const [editForm, setEditForm] = useState({ amount: '', receiptDate: '' });
  const [matchFilter, setMatchFilter] = useState('matched');
  const [exporting, setExporting] = useState(false);
  const [exportRange, setExportRange] = useState({ start: '', end: '' });

  const load = useCallback(async (isoDate = '') => {
    setLoading(true); setLoadError('');
    try {
      const query = isoDate ? `?request_date=${isoDate}` : '';
      const response = await apiFetch(`/api/reconciliation/daily${query}`, { cache: 'no-store' });
      if (!response.ok) throw await responseError(response, 'Could not load reconciliation');
      setDay(await response.json());
    } catch (err) { setLoadError(err?.message || 'Could not load reconciliation.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(''); }, [load]);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (day?.groups || []).filter(group => !q || [group.customerName, group.companyName, group.salesman, ...group.receipts.map(r => r.particulars)].some(v => String(v || '').toLowerCase().includes(q)));
  }, [day, search]);
  const summary = day?.summary || {};
  const groupByKey = useMemo(() => Object.fromEntries((day?.groups || []).map(group => [group.key, group])), [day]);
  // Only credits whose customer is in the system AND has open invoices are worked here; the rest are under 'Other credits'.
  const matchState = row => row.customerId && row.hasInvoices ? 'matched' : 'other';
  const matchCounts = useMemo(() => (day?.rows || []).reduce((acc, row) => { acc.all += 1; acc[matchState(row)] += 1; return acc; }, { all: 0, matched: 0, other: 0 }), [day]);
  const transactions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (day?.rows || []).filter(row => (matchFilter === 'all' || matchState(row) === matchFilter) && (!q || [row.customerName, row.companyName, row.salesman, row.particulars, row.utr, row.bank, row.type,
      row.allocatedInvoiceNumber, row.suggestedInvoice?.invoiceNumber].some(v => String(v || '').toLowerCase().includes(q))));
  }, [day, search, matchFilter]);
  const groupOf = row => groupByKey[row.customerId ? `c:${row.customerId}` : `n:${(row.companyName || row.particulars || '').toLowerCase()}`]
    || { customerName: row.customerName, companyName: row.companyName, invoices: [] };
  async function salespersonDecide(receipt, action) {
    await post(`/api/reconciliation/${receipt.id}/salesperson`, { action }, `sp-${receipt.id}`,
      () => action === 'accept' ? 'Salesperson acceptance recorded.' : action === 'reject' ? 'Salesperson rejection recorded.' : 'Salesperson acknowledgement reset.');
  }

  async function post(path, body, busyKey, successMessage) {
    setBusy(busyKey); setActionError(''); setNotice('');
    try {
      const response = await apiFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw await responseError(response, 'Could not save');
      const result = await response.json().catch(() => ({}));
      setNotice(successMessage ? successMessage(result) : result.message || 'Saved successfully.');
      await load(day?.mode === 'day' ? day.date : '');
      return result;
    } catch (err) { setActionError(err?.message || 'Could not save.'); return null; }
    finally { setBusy(''); }
  }
  async function mapInvoices(receipt, items, accept) {
    const saved = await post(`/api/reconciliation/${receipt.id}/allocations`, { allocations: items }, `map-${receipt.id}`,
      json => json.allocations.length ? `Mapped ${inr(json.mapped)} to ${json.allocations.map(a => a.invoiceNumber).join(', ')}${json.unmapped > 0.005 ? ` · ${inr(json.unmapped)} not mapped` : ''}.` : 'Mapping cleared.');
    if (saved && accept && items.length) await post(`/api/reconciliation/${receipt.id}/mark-payment`, {}, receipt.id, () => 'Receipt accepted against the mapped invoices.');
  }
  async function acceptMapped(receipt) {
    await post(`/api/reconciliation/${receipt.id}/mark-payment`, {}, receipt.id, () => 'Receipt accepted against the mapped invoices.');
  }
  async function decide(receipt, action) {
    await post(`/api/reconciliation/${receipt.id}/decision`, { action }, receipt.id,
      () => action === 'reject' ? 'Receipt rejected. Any linked payment was reversed.' : 'Receipt status updated.');
  }
  function openAccept(receipt, group, preferredInvoiceNumber = '') {
    const candidates = (receipt.candidates?.length ? receipt.candidates : group.invoices || []).filter(invoice => !invoice.isPaid && Number(invoice.outstanding) > 0);
    if (!receipt.customerId || candidates.length === 0) {
      setActionError('This receipt must be matched to a customer with an open invoice before it can be accepted. The system has no open invoice for it in the Outstanding Invoices data.');
      return;
    }
    setAcceptTarget({ receipt, group, candidates });
    setAcceptInvoice((preferredInvoiceNumber && candidates.some(invoice => invoice.invoiceNumber === preferredInvoiceNumber))
      ? preferredInvoiceNumber : candidates[0].invoiceNumber);
    setActionError('');
  }
  async function confirmAccept() {
    if (!acceptTarget || !acceptInvoice) return;
    const { receipt } = acceptTarget;
    const result = await post(`/api/reconciliation/${receipt.id}/mark-payment`, { invoiceNumber: acceptInvoice }, receipt.id,
      json => `Accepted ${inr(json.applied)} against invoice ${json.invoiceNumber}${json.unapplied > 0 ? ` · ${inr(json.unapplied)} remains unallocated` : ''}.`);
    if (result) setAcceptTarget(null);
  }
  function openEdit(receipt) {
    setEditTarget(receipt);
    setEditForm({ amount: String(receipt.amount ?? ''), receiptDate: String(receipt.receiptDate || day?.date || '').slice(0, 10) });
    setActionError('');
  }
  async function saveEdit() {
    if (!editTarget) return;
    const amount = Number(editForm.amount);
    if (!Number.isFinite(amount) || amount <= 0) { setActionError('Enter a payment amount greater than zero.'); return; }
    setBusy(editTarget.id); setActionError(''); setNotice('');
    try {
      const response = await apiFetch(`/api/reconciliation/${editTarget.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount, receiptDate: editForm.receiptDate }),
      });
      if (!response.ok) throw await responseError(response, 'Could not update payment');
      const result = await response.json().catch(() => ({}));
      setNotice(result.message || (result.paymentUpdated ? 'Allocation updated.' : 'Receipt updated.'));
      setEditTarget(null); await load(day?.mode === 'day' ? day.date : '');
    } catch (err) { setActionError(err?.message || 'Could not update payment.'); }
    finally { setBusy(''); }
  }
  async function downloadExcel() {
    setExporting(true); setActionError('');
    try {
      const params = new URLSearchParams();
      if (exportRange.start) params.set('start', exportRange.start);
      if (exportRange.end) params.set('end', exportRange.end);
      const response = await apiFetch(`/api/reconciliation/export${params.toString() ? `?${params}` : ''}`, { cache: 'no-store' });
      if (!response.ok) throw await responseError(response, 'Could not download the Excel');
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = (response.headers.get('Content-Disposition') || '').match(/filename="?([^";]+)"?/)?.[1] || 'Reconciliation_consolidated.xlsx';
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch (err) { setActionError(err?.message || 'Could not download the Excel.'); }
    finally { setExporting(false); }
  }
  function toggleGroup(key) { setExpanded(current => ({ ...current, [key]: !current[key] })); }

  return <div className="recon-workspace recon-dashboard-workspace">
    <div className="recon-head">
      <div className="forecast-action-row">
        <div className="forecast-control">
          <button type="button" onClick={() => day?.prevDate && load(day.prevDate)} disabled={!day?.prevDate} className="px-1 text-lg disabled:opacity-30">‹</button>
          <input type="date" value={day?.mode === 'day' ? day.date : ''} onChange={event => event.target.value && load(event.target.value)} className="border-0 bg-transparent px-1 text-[10px] font-bold text-slate-700 outline-none"/>
          <button type="button" onClick={() => day?.nextDate && load(day.nextDate)} disabled={!day?.nextDate} className="px-1 text-lg disabled:opacity-30">›</button>
        </div>
        <button type="button" onClick={() => load('')} aria-pressed={day?.mode !== 'day'} className={`forecast-control ${day?.mode !== 'day' ? 'font-bold' : ''}`}>All dates ({(day?.dates || []).reduce((n, d) => n + d.count, 0)})</button>
        {(day?.dates || []).map(d => <button key={d.date} type="button" onClick={() => load(d.date)} aria-pressed={day?.mode === 'day' && day.date === d.date}
          className={`forecast-control ${day?.mode === 'day' && day.date === d.date ? 'font-bold' : ''}`}>{dateLabel(d.date)} · {d.count}</button>)}
        <button type="button" onClick={() => load(day?.mode === 'day' ? day.date : '')} className="forecast-control" disabled={loading}>↻ Refresh</button>
        <div className="forecast-control" title="Leave both dates empty to download everything">
          <input type="date" aria-label="Excel from date" value={exportRange.start} onChange={event => setExportRange(r => ({ ...r, start: event.target.value }))} className="border-0 bg-transparent px-1 text-[10px] font-bold text-slate-700 outline-none"/>
          <span className="text-[10px] text-slate-400">to</span>
          <input type="date" aria-label="Excel to date" value={exportRange.end} onChange={event => setExportRange(r => ({ ...r, end: event.target.value }))} className="border-0 bg-transparent px-1 text-[10px] font-bold text-slate-700 outline-none"/>
        </div>
        <button type="button" onClick={downloadExcel} className="forecast-control" disabled={exporting}>{exporting ? 'Preparing…' : '⬇ Download Excel'}</button>
      </div>
    </div>

    {notice && <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-[10px] font-semibold text-blue-800">✓ {notice}</div>}
    {(loadError || actionError) && <div role="alert" className="forecast-inline-error">{loadError || actionError}</div>}

    <div className="recon-kpi-grid kpi-scroll-row">
      {[
        { label: 'Total received', amount: summary.amount, count: summary.receipts || 0, color: '#416b9f' },
        { label: 'Accepted · in payments', amount: summary.approvedAmount, count: summary.approved || 0, color: '#203b68' },
        { label: 'Awaiting review', amount: summary.pendingAmount, count: summary.pending || 0, color: '#8493a8' },
        { label: 'Rejected', amount: summary.rejectedAmount, count: summary.rejected || 0, color: '#b56b65' },
      ].map(card => <div className="recon-kpi" key={card.label} style={{ borderTop: `3px solid ${card.color}` }}>
        <div className="recon-kpi-label">{card.label}</div><div className="recon-kpi-value">{inr(card.amount)}</div><div className="mt-1 text-[9px] text-slate-400">{card.count} receipt{card.count === 1 ? '' : 's'} · {day?.mode === 'day' ? dateLabel(day?.date) : 'all dates'}</div>
      </div>)}
    </div>

    <div className="recon-table-toolbar">
      <div className="recon-table-caption"><strong>{activeTab === 'transactions' ? 'Bank transactions' : activeTab === 'invoices' ? 'Invoice allocation' : 'Account statements'}</strong><span>{activeTab === 'transactions' ? `${transactions.length} credits · salesperson accepted ${summary.spAccepted || 0}, pending ${summary.spPending || 0}, rejected ${summary.spRejected || 0}` : `${groups.length} company groups · ${groups.reduce((sum, group) => sum + group.receipts.length, 0)} receipts`}</span></div>
      <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search customer, narration, invoice or salesperson…" className="recon-search-input"/>
    </div>

    {activeTab === 'transactions' && <div className="recon-match-filter flex flex-wrap items-center gap-2 text-[10px]" role="group" aria-label="Matching filter">
      <span className="font-bold text-slate-500">1 · Credits</span>
      {[['matched', 'Customer & invoices matched'], ['other', 'Other credits'], ['all', 'All credits']].map(([key, label]) =>
        <button key={key} type="button" onClick={() => setMatchFilter(key)} aria-pressed={matchFilter === key}
          className={`rounded-full border px-3 py-1 font-semibold ${matchFilter === key ? 'border-[#1b4f99] bg-[#1b4f99] text-white' : 'border-slate-300 bg-white text-slate-600'}`}>{label} ({matchCounts[key]})</button>)}
    </div>}

    <div className="recon-view-tabs" role="tablist" aria-label="Reconciliation view">
      <button type="button" role="tab" aria-selected={activeTab === 'transactions'} className={activeTab === 'transactions' ? 'is-active' : ''} onClick={() => setActiveTab('transactions')}>Transactions</button>
      <button type="button" role="tab" aria-selected={activeTab === 'invoices'} className={activeTab === 'invoices' ? 'is-active' : ''} onClick={() => setActiveTab('invoices')}>By Invoices</button>
      <button type="button" role="tab" aria-selected={activeTab === 'statements'} className={activeTab === 'statements' ? 'is-active' : ''} onClick={() => setActiveTab('statements')}>By Account Statements</button>
    </div>

    {loading ? <div className="forecast-panel"><div className="forecast-empty">Loading reconciliation…</div></div>
      : (activeTab === 'transactions' ? transactions.length === 0 : groups.length === 0) ? <div className="forecast-panel"><div className="forecast-empty">{day?.empty ? 'No credits are available for this date. Upload the bank statements in Master Data to begin reconciliation.' : 'No transactions match this search.'}</div></div>
        : activeTab === 'transactions' ? <div className="recon-table-wrap recon-table-wrap-dashboard">
          <table className="recon-table recon-transaction-table">
            <thead><tr><th>UTR / Narration</th><th>Customer</th><th>Sales person</th><th>Invoice</th><th>Bank</th><th>Date</th><th>Action</th><th>Sales person accepted</th></tr></thead>
            <tbody>{transactions.map(row => <TransactionRow key={row.id} row={row} busy={busy} onAccept={() => acceptMapped(row)} onMap={(items, accept) => mapInvoices(row, items, accept)} onReject={() => decide(row, 'reject')} onEdit={() => openEdit(row)} onSalesperson={action => salespersonDecide(row, action)} />)}</tbody>
          </table>
        </div>
        : activeTab === 'invoices' ? <div className="recon-table-wrap recon-table-wrap-dashboard">
          <table className="recon-table recon-invoice-table">
            <thead><tr><th>Invoice</th><th>Due date</th><th className="text-right">Outstanding</th><th>Bank receipt / narration</th><th>Date</th><th className="text-right">Received</th><th>Status</th><th className="text-right">Actions</th></tr></thead>
            <tbody>
              {groups.map(group => {
                const isOpen = expanded[group.key] ?? false;
                const invoices = group.invoices || [];
                return <React.Fragment key={group.key}>
                  <tr className="recon-company-band"><td colSpan="8">
                    <button type="button" className="recon-company-band-button recon-company-invoice-heading" onClick={() => toggleGroup(group.key)} aria-expanded={isOpen}>
                      <span className="recon-company-chevron" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
                      <span className="recon-company-band-name">{group.customerName || group.companyName || 'Unmatched company'}</span>
                      <span className={`recon-company-match ${group.customerId ? 'is-matched' : 'is-unmatched'}`}>{group.customerId ? 'Matched' : 'Match required'}</span>
                      <span className="recon-company-band-total">{inr(group.amount)}</span>
                      <span className="recon-company-band-count">{invoices.length} invoice{invoices.length === 1 ? '' : 's'} · {group.receipts.length} receipt{group.receipts.length === 1 ? '' : 's'}</span>
                    </button>
                  </td></tr>
                  {isOpen && (!invoices.length
                    ? <tr key={`${group.key}-no-invoices`}><td colSpan="8" className="recon-invoice-empty">No open invoices are available for this company. Receipts remain in Account Statements for review.</td></tr>
                    : invoices.flatMap(invoice => {
                      const related = group.receipts.filter(receipt => {
                        if (receipt.allocatedInvoiceNumber) return receipt.allocatedInvoiceNumber === invoice.invoiceNumber;
                        return receipt.status === 'PENDING' && (receipt.candidates || []).some(candidate => candidate.invoiceNumber === invoice.invoiceNumber);
                      });
                      if (!related.length) return [<tr className="recon-invoice-row" key={`${group.key}-${invoice.invoiceNumber}-empty`}>
                        <td><strong>{invoice.invoiceNumber}</strong></td><td>{dateLabel(invoice.dueDate)}</td><td className="text-right font-bold">{inr(invoice.outstanding)}</td><td className="text-slate-400">No candidate receipt</td><td>—</td><td className="text-right">—</td><td><span className="recon-status pending">UNMATCHED</span></td><td>—</td>
                      </tr>];
                      return related.map(receipt => <tr className="recon-invoice-row" key={`${group.key}-${invoice.invoiceNumber}-${receipt.id}`}>
                        <td><strong>{invoice.invoiceNumber}</strong>{receipt.allocatedInvoiceNumber === invoice.invoiceNumber && <small className="recon-linked-note">Linked payment</small>}</td>
                        <td>{dateLabel(invoice.dueDate)}</td>
                        <td className="text-right font-bold">{inr(invoice.outstanding)}</td>
                        <td className="recon-receipt-description"><strong>{receipt.particulars || 'Bank receipt'}</strong><small>{receipt.bank || 'Bank statement'}</small></td>
                        <td className="recon-table-date">{dateLabel(receipt.receiptDate)}</td>
                        <td className="recon-table-amount">{inr(receipt.amount)}</td>
                        <td><span className={`recon-status ${STATUS_CLASS[receipt.status] || 'pending'}`}>{receipt.status}</span></td>
                        <td><div className="flex items-center justify-end gap-1.5">
                          <button type="button" title={`Accept and allocate to ${invoice.invoiceNumber}`} aria-label="Accept receipt" disabled={!receipt.canDecide || busy === receipt.id || !!receipt.allocationId || receipt.status === 'REJECTED'} onClick={() => openAccept(receipt, group, invoice.invoiceNumber)} className="recon-action accept"><Icon d="M5 12l4 4L19 6"/></button>
                          <button type="button" title="Reject receipt" aria-label="Reject receipt" disabled={!receipt.canDecide || busy === receipt.id || receipt.status === 'REJECTED'} onClick={() => decide(receipt, 'reject')} className="recon-action reject"><Icon d="M18 6 6 18M6 6l12 12"/></button>
                          <button type="button" title="Edit receipt or linked payment" aria-label="Edit receipt or linked payment" disabled={!receipt.canEdit || busy === receipt.id} onClick={() => openEdit(receipt)} className="recon-action edit"><Icon d="m14 5 5 5M4 20l4.5-1 10.8-10.8a2.1 2.1 0 0 0-3-3L5.5 16 4 20Z"/></button>
                        </div></td>
                      </tr>);
                    }))}
                </React.Fragment>;
              })}
            </tbody>
          </table>
        </div> : <div className="recon-table-wrap recon-table-wrap-dashboard">
          <table className="recon-table">
            <thead><tr><th>Receipt details</th><th>Date</th><th>Bank</th><th>Salesman</th><th className="text-right">Received</th><th>Invoice allocation</th><th>Status</th><th className="text-right">Actions</th></tr></thead>
            <tbody>
              {groups.map(group => {
                const isOpen = expanded[group.key] ?? false;
                const approvedCount = group.receipts.filter(r => r.status === 'APPROVED' && r.allocationId).length;
                const pendingCount = group.receipts.filter(r => r.status === 'PENDING').length;
                const rejectedCount = group.receipts.filter(r => r.status === 'REJECTED').length;
                return <React.Fragment key={group.key}>
                  <tr className="recon-company-band"><td colSpan="8">
                    <button type="button" onClick={() => toggleGroup(group.key)} aria-expanded={isOpen} className="recon-company-band-button">
                      <span className="recon-company-chevron">{isOpen ? '▾' : '▸'}</span>
                      <span className="recon-company-band-name">{group.customerName || group.companyName || 'Unmatched company'}</span>
                      <span className={`recon-company-match ${group.customerId ? 'is-matched' : 'is-unmatched'}`}>{group.customerId ? 'Customer matched' : 'Customer match required'}</span>
                      {group.companyName && group.customerName && group.companyName !== group.customerName && <span className="recon-company-statement">Statement: {group.companyName}</span>}
                      <span className="recon-company-band-total">{inr(group.amount)}</span>
                      <span className="recon-company-band-count">{group.receipts.length} receipt{group.receipts.length === 1 ? '' : 's'}</span>
                      <span className="recon-company-band-stats">{approvedCount} accepted · {pendingCount} pending · {rejectedCount} rejected</span>
                    </button>
                  </td></tr>
                  {isOpen && group.receipts.map(receipt => <tr className="recon-table-receipt" key={receipt.id}>
                    <td className="recon-receipt-description"><strong>{receipt.particulars || 'Bank receipt'}</strong><small>{receipt.bank || 'Bank statement'}{receipt.utr ? ` · ${receipt.utr}` : ''}</small>{receipt.closedInvoiceRefs?.length > 0 && !receipt.allocatedInvoiceNumber && <em>References closed invoices: {receipt.closedInvoiceRefs.join(', ')}</em>}</td>
                    <td className="recon-table-date">{dateLabel(receipt.receiptDate)}</td><td>{receipt.bank || '—'}</td><td className="recon-table-salesman">{receipt.salesman || group.salesman || '—'}</td>
                    <td className="recon-table-amount">{inr(receipt.amount)}</td><td className="recon-table-allocation">{receipt.allocatedInvoiceNumber ? <><strong>{receipt.allocatedInvoiceNumber}</strong><small>{inr(receipt.allocatedAmount)} allocated</small></> : <span className="text-slate-400">Not allocated</span>}</td>
                    <td><span className={`recon-status ${STATUS_CLASS[receipt.status] || 'pending'}`}>{receipt.status}</span></td>
                    <td><div className="flex items-center justify-end gap-1.5">
                      <button type="button" title="Accept and allocate to an invoice" aria-label="Accept receipt" disabled={!receipt.canDecide || busy === receipt.id || !!receipt.allocationId || receipt.status === 'REJECTED'} onClick={() => openAccept(receipt, group)} className="recon-action accept"><Icon d="M5 12l4 4L19 6"/></button>
                      <button type="button" title="Reject receipt" aria-label="Reject receipt" disabled={!receipt.canDecide || busy === receipt.id || receipt.status === 'REJECTED'} onClick={() => decide(receipt, 'reject')} className="recon-action reject"><Icon d="M18 6 6 18M6 6l12 12"/></button>
                      <button type="button" title={receipt.allocationId ? 'Edit linked payment' : 'Edit receipt before allocation'} aria-label="Edit receipt or linked payment" disabled={!receipt.canEdit || busy === receipt.id} onClick={() => openEdit(receipt)} className="recon-action edit"><Icon d="m14 5 5 5M4 20l4.5-1 10.8-10.8a2.1 2.1 0 0 0-3-3L5.5 16 4 20Z"/></button>
                    </div></td>
                  </tr>)}
                </React.Fragment>;
              })}
            </tbody>
          </table>
        </div>}

    <div className="recon-page-note">Credits come from the bank statements uploaded in Master Data (YES, Kotak, RBL, ICICI, HSBC), after the configured exclusions. The Sales person accepted column shows the name of the user who accepted it (- when nobody has) and never posts a payment; only the Action column (accounts) does. Each credit is matched to a customer (company reference list) and then to that customer's open invoices in the system's Outstanding Invoices data: invoice number in the narration, then exact amount, then oldest due first. Open a credit's Invoices dropdown, tick the invoices it pays and save; accepting uses that mapping. Mapping is recorded in this module only; the system's invoices and Payments are not changed. Use Download Excel for the consolidated file.</div>

    {acceptTarget && <div className="recon-modal-backdrop" onClick={() => setAcceptTarget(null)}>
      <div className="recon-modal" role="dialog" aria-modal="true" onClick={event => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-3"><div><h2 className="recon-modal-title">Accept receipt · allocate to invoice</h2><p className="mt-1 text-[10px] text-slate-500">{acceptTarget.group.customerName || acceptTarget.group.companyName} · {inr(acceptTarget.receipt.amount)}</p></div><button type="button" onClick={() => setAcceptTarget(null)} className="text-xl text-slate-400">×</button></div>
        <label className="recon-modal-label">Allocate to invoice</label>
        <select value={acceptInvoice} onChange={event => setAcceptInvoice(event.target.value)} className="recon-modal-input">
          {acceptTarget.candidates.map(invoice => <option key={invoice.invoiceNumber} value={invoice.invoiceNumber}>{invoice.invoiceNumber} · Due {dateLabel(invoice.dueDate)} · Outstanding {inr(invoice.outstanding)}</option>)}
        </select>
        <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[9px] leading-5 text-slate-500">The amount is applied up to the invoice's outstanding balance (the system's figure less allocations accepted here). Nothing is posted to the Collections system.</div>
        <div className="recon-modal-actions"><button type="button" onClick={() => setAcceptTarget(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-[10px] font-bold text-slate-600">Cancel</button><button type="button" disabled={busy === acceptTarget.receipt.id || !acceptInvoice} onClick={confirmAccept} className="rounded-lg bg-[#00072D] px-4 py-2 text-[10px] font-bold text-white disabled:opacity-50">{busy === acceptTarget.receipt.id ? 'Saving…' : '✓ Accept & allocate'}</button></div>
      </div>
    </div>}

    {editTarget && <div className="recon-modal-backdrop" onClick={() => setEditTarget(null)}>
      <div className="recon-modal" role="dialog" aria-modal="true" onClick={event => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-3"><div><h2 className="recon-modal-title">Edit receipt / payment</h2><p className="mt-1 text-[10px] text-slate-500">{editTarget.customerName || editTarget.companyName || 'Company'}{editTarget.allocatedInvoiceNumber ? ` · Invoice ${editTarget.allocatedInvoiceNumber}` : ' · Not yet allocated'}</p></div><button type="button" onClick={() => setEditTarget(null)} className="text-xl text-slate-400">×</button></div>
        <label className="recon-modal-label">Payment amount (₹)</label><input type="number" min="0.01" step="0.01" value={editForm.amount} onChange={event => setEditForm(current => ({ ...current, amount: event.target.value }))} className="recon-modal-input"/>
        <label className="recon-modal-label">Payment date</label><input type="date" value={editForm.receiptDate} onChange={event => setEditForm(current => ({ ...current, receiptDate: event.target.value }))} className="recon-modal-input"/>
        <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[9px] leading-5 text-slate-500">{editTarget.allocationId ? 'Saving updates the bank receipt and keeps the invoice balance in step. Any amount above the invoice balance stays unallocated.' : 'This receipt is not allocated yet. Saving updates the receipt details; accepting it against an invoice will allocate it.'}</div>
        <div className="recon-modal-actions"><button type="button" onClick={() => setEditTarget(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-[10px] font-bold text-slate-600">Cancel</button><button type="button" onClick={saveEdit} disabled={busy === editTarget.id} className="rounded-lg bg-[#00072D] px-4 py-2 text-[10px] font-bold text-white disabled:opacity-50">{busy === editTarget.id ? 'Saving…' : 'Save changes'}</button></div>
      </div>
    </div>}
  </div>;
}
