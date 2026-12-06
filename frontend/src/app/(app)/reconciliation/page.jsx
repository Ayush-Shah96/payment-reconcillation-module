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

export default function ReconciliationPage() {
  const [day, setDay] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [expanded, setExpanded] = useState({});
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState('invoices');
  const [acceptTarget, setAcceptTarget] = useState(null);
  const [acceptInvoice, setAcceptInvoice] = useState('');
  const [editTarget, setEditTarget] = useState(null);
  const [editForm, setEditForm] = useState({ amount: '', receiptDate: '' });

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

  async function post(path, body, busyKey, successMessage) {
    setBusy(busyKey); setActionError(''); setNotice('');
    try {
      const response = await apiFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw await responseError(response, 'Could not save');
      const result = await response.json().catch(() => ({}));
      setNotice(successMessage ? successMessage(result) : result.message || 'Saved successfully.');
      await load(day?.date || '');
      return result;
    } catch (err) { setActionError(err?.message || 'Could not save.'); return null; }
    finally { setBusy(''); }
  }
  async function decide(receipt, action) {
    await post(`/api/reconciliation/${receipt.id}/decision`, { action }, receipt.id,
      () => action === 'reject' ? 'Receipt rejected. Any linked payment was reversed.' : 'Receipt status updated.');
  }
  function openAccept(receipt, group, preferredInvoiceNumber = '') {
    const candidates = (receipt.candidates?.length ? receipt.candidates : group.invoices || []).filter(invoice => !invoice.isPaid && Number(invoice.outstanding) > 0);
    if (!receipt.customerId || candidates.length === 0) {
      setActionError('This receipt must be matched to a customer with an open invoice before it can be accepted into the Payments ledger.');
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
      json => `Accepted ${inr(json.applied)} against invoice ${json.invoiceNumber}${json.unapplied > 0 ? ` · ${inr(json.unapplied)} remains unallocated` : ''}. Payment ledger updated.`);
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
      setNotice(result.message || (result.paymentUpdated ? 'Payment updated in the Payments ledger.' : 'Receipt updated.'));
      setEditTarget(null); await load(day?.date || '');
    } catch (err) { setActionError(err?.message || 'Could not update payment.'); }
    finally { setBusy(''); }
  }
  function toggleGroup(key) { setExpanded(current => ({ ...current, [key]: !current[key] })); }

  return <div className="recon-workspace recon-dashboard-workspace">
    <div className="recon-head">
      <div className="forecast-action-row">
        <div className="forecast-control">
          <button type="button" onClick={() => day?.prevDate && load(day.prevDate)} disabled={!day?.prevDate} className="px-1 text-lg disabled:opacity-30">‹</button>
          <input type="date" value={day?.date || ''} onChange={event => event.target.value && load(event.target.value)} className="border-0 bg-transparent px-1 text-[10px] font-bold text-slate-700 outline-none"/>
          <button type="button" onClick={() => day?.nextDate && load(day.nextDate)} disabled={!day?.nextDate} className="px-1 text-lg disabled:opacity-30">›</button>
        </div>
        <button type="button" onClick={() => load(day?.date || '')} className="forecast-control" disabled={loading}>↻ Refresh</button>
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
        <div className="recon-kpi-label">{card.label}</div><div className="recon-kpi-value">{inr(card.amount)}</div><div className="mt-1 text-[9px] text-slate-400">{card.count} receipt{card.count === 1 ? '' : 's'} · {dateLabel(day?.date)}</div>
      </div>)}
    </div>

    <div className="recon-table-toolbar">
      <div className="recon-table-caption"><strong>{activeTab === 'invoices' ? 'Invoice allocation' : 'Account statements'}</strong><span>{groups.length} company groups · {groups.reduce((sum, group) => sum + group.receipts.length, 0)} receipts</span></div>
      <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search company, invoice, salesman or narration…" className="recon-search-input"/>
    </div>

    <div className="recon-view-tabs" role="tablist" aria-label="Reconciliation view">
      <button type="button" role="tab" aria-selected={activeTab === 'invoices'} className={activeTab === 'invoices' ? 'is-active' : ''} onClick={() => setActiveTab('invoices')}>By Invoices</button>
      <button type="button" role="tab" aria-selected={activeTab === 'statements'} className={activeTab === 'statements' ? 'is-active' : ''} onClick={() => setActiveTab('statements')}>By Account Statements</button>
    </div>

    {loading ? <div className="forecast-panel"><div className="forecast-empty">Loading reconciliation…</div></div>
      : groups.length === 0 ? <div className="forecast-panel"><div className="forecast-empty">{day?.empty ? 'No receipts are available for this date. Upload a bank statement to begin reconciliation.' : 'No companies match this search.'}</div></div>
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
                          <button type="button" title={`Accept and allocate to ${invoice.invoiceNumber}`} aria-label="Accept receipt" disabled={!receipt.canDecide || busy === receipt.id || !!receipt.allocatedPaymentId || receipt.status === 'REJECTED'} onClick={() => openAccept(receipt, group, invoice.invoiceNumber)} className="recon-action accept"><Icon d="M5 12l4 4L19 6"/></button>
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
                const approvedCount = group.receipts.filter(r => r.status === 'APPROVED' && r.allocatedPaymentId).length;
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
                    <td className="recon-table-amount">{inr(receipt.amount)}</td><td className="recon-table-allocation">{receipt.allocatedInvoiceNumber ? <><strong>{receipt.allocatedInvoiceNumber}</strong><small>{inr(receipt.allocatedAmount)} posted to Payments</small></> : <span className="text-slate-400">Not allocated</span>}</td>
                    <td><span className={`recon-status ${STATUS_CLASS[receipt.status] || 'pending'}`}>{receipt.status}</span></td>
                    <td><div className="flex items-center justify-end gap-1.5">
                      <button type="button" title="Accept and post to Payments" aria-label="Accept receipt" disabled={!receipt.canDecide || busy === receipt.id || !!receipt.allocatedPaymentId || receipt.status === 'REJECTED'} onClick={() => openAccept(receipt, group)} className="recon-action accept"><Icon d="M5 12l4 4L19 6"/></button>
                      <button type="button" title="Reject receipt" aria-label="Reject receipt" disabled={!receipt.canDecide || busy === receipt.id || receipt.status === 'REJECTED'} onClick={() => decide(receipt, 'reject')} className="recon-action reject"><Icon d="M18 6 6 18M6 6l12 12"/></button>
                      <button type="button" title={receipt.allocatedPaymentId ? 'Edit linked payment' : 'Edit receipt before allocation'} aria-label="Edit receipt or linked payment" disabled={!receipt.canEdit || busy === receipt.id} onClick={() => openEdit(receipt)} className="recon-action edit"><Icon d="m14 5 5 5M4 20l4.5-1 10.8-10.8a2.1 2.1 0 0 0-3-3L5.5 16 4 20Z"/></button>
                    </div></td>
                  </tr>)}
                </React.Fragment>;
              })}
            </tbody>
          </table>
        </div>}

    <div className="recon-page-note">The statement matcher uses the full 2,052-company reference from Customer -Avg Payment Date.xlsx, then resolves the canonical name to one active Customer ID. High-confidence unique matches are backfilled for older pending receipts; ambiguous companies remain unmatched for safe review. Accepted receipts are posted to Payments against the selected invoice.</div>

    {acceptTarget && <div className="recon-modal-backdrop" onClick={() => setAcceptTarget(null)}>
      <div className="recon-modal" role="dialog" aria-modal="true" onClick={event => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-3"><div><h2 className="recon-modal-title">Accept receipt · post payment</h2><p className="mt-1 text-[10px] text-slate-500">{acceptTarget.group.customerName || acceptTarget.group.companyName} · {inr(acceptTarget.receipt.amount)}</p></div><button type="button" onClick={() => setAcceptTarget(null)} className="text-xl text-slate-400">×</button></div>
        <label className="recon-modal-label">Allocate to invoice</label>
        <select value={acceptInvoice} onChange={event => setAcceptInvoice(event.target.value)} className="recon-modal-input">
          {acceptTarget.candidates.map(invoice => <option key={invoice.invoiceNumber} value={invoice.invoiceNumber}>{invoice.invoiceNumber} · Due {dateLabel(invoice.dueDate)} · Outstanding {inr(invoice.outstanding)}</option>)}
        </select>
        <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[9px] leading-5 text-slate-500">The payment amount will be applied up to the invoice's outstanding balance. The allocated amount, date and invoice link will be saved in the Payments table.</div>
        <div className="recon-modal-actions"><button type="button" onClick={() => setAcceptTarget(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-[10px] font-bold text-slate-600">Cancel</button><button type="button" disabled={busy === acceptTarget.receipt.id || !acceptInvoice} onClick={confirmAccept} className="rounded-lg bg-[#00072D] px-4 py-2 text-[10px] font-bold text-white disabled:opacity-50">{busy === acceptTarget.receipt.id ? 'Posting…' : '✓ Accept & post'}</button></div>
      </div>
    </div>}

    {editTarget && <div className="recon-modal-backdrop" onClick={() => setEditTarget(null)}>
      <div className="recon-modal" role="dialog" aria-modal="true" onClick={event => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-3"><div><h2 className="recon-modal-title">Edit receipt / payment</h2><p className="mt-1 text-[10px] text-slate-500">{editTarget.customerName || editTarget.companyName || 'Company'}{editTarget.allocatedInvoiceNumber ? ` · Invoice ${editTarget.allocatedInvoiceNumber}` : ' · Not yet allocated'}</p></div><button type="button" onClick={() => setEditTarget(null)} className="text-xl text-slate-400">×</button></div>
        <label className="recon-modal-label">Payment amount (₹)</label><input type="number" min="0.01" step="0.01" value={editForm.amount} onChange={event => setEditForm(current => ({ ...current, amount: event.target.value }))} className="recon-modal-input"/>
        <label className="recon-modal-label">Payment date</label><input type="date" value={editForm.receiptDate} onChange={event => setEditForm(current => ({ ...current, receiptDate: event.target.value }))} className="recon-modal-input"/>
        <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-[9px] leading-5 text-slate-500">{editTarget.allocatedPaymentId ? 'Saving updates the full bank receipt and synchronises the allocated portion in the Payments table. Any amount above the invoice allocation remains unallocated.' : 'This receipt is not allocated yet. Saving updates the receipt details; accepting it against an invoice will create the Payment row.'}</div>
        <div className="recon-modal-actions"><button type="button" onClick={() => setEditTarget(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-[10px] font-bold text-slate-600">Cancel</button><button type="button" onClick={saveEdit} disabled={busy === editTarget.id} className="rounded-lg bg-[#00072D] px-4 py-2 text-[10px] font-bold text-white disabled:opacity-50">{busy === editTarget.id ? 'Saving…' : 'Save changes'}</button></div>
      </div>
    </div>}
  </div>;
}
