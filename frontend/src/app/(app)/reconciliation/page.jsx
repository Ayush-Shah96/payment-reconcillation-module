'use client';
import { Fragment, useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';

const STATUS_STYLE = {
    PENDING: 'bg-amber-50 text-amber-800 border-amber-200',
    APPROVED: 'bg-green-50 text-green-700 border-green-200',
    REJECTED: 'bg-red-50 text-red-700 border-red-200',
    MIXED: 'bg-gray-50 text-gray-700 border-gray-200',
};

function inr(value) {
    const n = Number(value || 0);
    return '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 0 });
}

function shortDate(iso) {
    if (!iso) return '—';
    const [y, m, d] = String(iso).slice(0, 10).split('-');
    return `${d}/${m}/${y}`;
}

async function errorFrom(res, fallback) {
    const json = await res.json().catch(() => ({}));
    return new Error(json.detail || `${fallback} (${res.status})`);
}

export default function ReconciliationPage() {
    const [day, setDay] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [actionError, setActionError] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState('');
    const [expanded, setExpanded] = useState({});

    const load = useCallback(async (isoDate) => {
        setLoading(true);
        setLoadError('');
        try {
            const query = isoDate ? `?request_date=${isoDate}` : '';
            const res = await apiFetch(`/api/reconciliation/daily${query}`, { cache: 'no-store' });
            if (!res.ok) throw await errorFrom(res, 'Could not load receipts');
            setDay(await res.json());
        } catch (error) {
            setLoadError(error?.message || 'Could not load receipts.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(''); }, [load]);

    async function post(path, body, busyKey, doneText) {
        setBusy(busyKey);
        setActionError('');
        setNotice('');
        try {
            const res = await apiFetch(path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) throw await errorFrom(res, 'Could not save');
            const json = await res.json().catch(() => ({}));
            if (doneText) setNotice(doneText(json));
            await load(day?.date);
        } catch (error) {
            setActionError(error?.message || 'Could not save.');
        } finally {
            setBusy('');
        }
    }

    const decide = (receiptId, action) => post(`/api/reconciliation/${receiptId}/decision`, { action }, receiptId);

    function markPayment(group, invoice) {
        const receipt = group.receipts.find(r => !r.allocatedInvoiceNumber && r.status !== 'REJECTED');
        if (!receipt) return;
        post(`/api/reconciliation/${receipt.id}/mark-payment`, { invoiceNumber: invoice.invoiceNumber }, `${group.key}|${invoice.invoiceNumber}`,
            (json) => `Invoice ${json.invoiceNumber}: ${inr(json.applied)} recorded as payment${json.unapplied > 0 ? `, ${inr(json.unapplied)} of the receipt is left for another invoice` : ''}.`);
    }

    function toggle(key) {
        setExpanded(prev => ({ ...prev, [key]: !prev[key] }));
    }

    const summary = day?.summary || {};
    const groups = day?.groups || [];

    return (<div className="reconciliation-page p-4 md:p-5 flex flex-col gap-4 min-h-full bg-[#f4f3ef]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold text-gray-900">Reconcillation</h2>
        <div className="flex items-center gap-2">
          <button onClick={() => day?.prevDate && load(day.prevDate)} disabled={!day?.prevDate}
            className="w-8 h-8 flex items-center justify-center rounded-lg border border-[#c5c2ae] bg-white disabled:opacity-40 text-gray-600">‹</button>
          <input type="date" value={day?.date || ''} onChange={e => e.target.value && load(e.target.value)}
            className="h-8 px-2 rounded-lg border border-[#c5c2ae] bg-white text-[12.5px] text-gray-800" />
          <button onClick={() => day?.nextDate && load(day.nextDate)} disabled={!day?.nextDate}
            className="w-8 h-8 flex items-center justify-center rounded-lg border border-[#c5c2ae] bg-white disabled:opacity-40 text-gray-600">›</button>
        </div>
      </div>

      {notice && <div role="status" className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-[12px] text-green-800">{notice}</div>}
      {loadError && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{loadError}</div>}
      {actionError && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{actionError}</div>}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {[
          ['Received', summary.receipts || 0, inr(summary.amount), 'text-gray-900'],
          ['Approved (added to Collected)', summary.approved || 0, inr(summary.approvedAmount), 'text-green-700'],
          ['Pending', summary.pending || 0, inr(summary.pendingAmount), 'text-amber-700'],
          ['Rejected', summary.rejected || 0, inr(summary.rejectedAmount), 'text-red-700'],
        ].map(([label, count, amount, tone]) => (<div key={label} className="bg-white border border-[#e0ddd4] rounded-xl px-3 py-2 shadow-sm">
          <p className="text-[11px] text-gray-500">{label}</p>
          <p className={`text-[15px] font-semibold tabular-nums ${tone}`}>{amount}</p>
          <p className="text-[11px] text-gray-400">{count} receipt{count === 1 ? '' : 's'} {day?.date ? `· ${shortDate(day.date)}` : ''}</p>
        </div>))}
      </div>

      {loading ? (<p className="text-[12px] text-gray-500 py-6 text-center">Loading receipts…</p>)
        : day?.empty ? (<div className="bg-white border border-dashed border-[#c5c2ae] rounded-xl px-4 py-8 text-center text-[12.5px] text-gray-500">
            No receipts for this date. Upload an account statement in Master Data to see the companies and amounts received.
          </div>)
        : (<div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm overflow-x-auto">
          <table className="min-w-full text-[12.5px]">
            <thead className="bg-[#f9f9f7] text-gray-500 text-left">
              <tr>
                <th className="px-3 py-2 font-medium">Company</th>
                <th className="px-3 py-2 font-medium">Salesman</th>
                <th className="px-3 py-2 font-medium text-right">Amount received</th>
                <th className="px-3 py-2 font-medium text-right">Receipts</th>
                <th className="px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(group => {
                const isOpen = !!expanded[group.key];
                return (<Fragment key={group.key}>
                  <tr onClick={() => toggle(group.key)} className="border-t border-[#f0efe9] hover:bg-[#fafaf7] cursor-pointer">
                    <td className="px-3 py-2">
                      <span className="inline-block w-4 text-gray-400">{isOpen ? '▾' : '▸'}</span>
                      <span className="font-medium text-gray-900">{group.customerName || group.companyName || 'Company name not found'}</span>
                      {!group.customerId && <span className="ml-2 text-[11px] text-amber-700">No matching customer</span>}
                    </td>
                    <td className="px-3 py-2 text-gray-600">{group.salesman || '—'}</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums text-gray-900">{inr(group.amount)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-gray-600">{group.receipts.length}</td>
                    <td className="px-3 py-2">
                      <span className={`inline-block px-2 py-0.5 rounded-full border text-[10.5px] font-semibold ${STATUS_STYLE[group.status] || ''}`}>{group.status}</span>
                    </td>
                  </tr>
                  {isOpen && (<tr className="bg-[#fbfaf6]">
                    <td colSpan={5} className="px-4 py-3">
                      <div className="grid gap-4 lg:grid-cols-2">
                        <div>
                          <p className="text-[11px] font-semibold text-gray-500 uppercase tracking-wide mb-1">Receipts from the statement</p>
                          <table className="min-w-full text-[11.5px]">
                            <tbody>
                              {group.receipts.map(r => (<tr key={r.id} className="border-t border-[#ece9de]">
                                <td className="py-1.5 pr-2 text-gray-500 whitespace-nowrap">{shortDate(r.receiptDate)}</td>
                                <td className="py-1.5 pr-2 max-w-[240px] truncate text-gray-700" title={r.particulars}>{r.particulars}</td>
                                <td className="py-1.5 pr-2 text-right tabular-nums font-semibold">{inr(r.amount)}</td>
                                <td className="py-1.5 pr-2"><span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${STATUS_STYLE[r.status] || ''}`}>{r.status}</span></td>
                                <td className="py-1.5 text-right whitespace-nowrap">
                                  {r.canDecide ? (<span className="inline-flex gap-1">
                                    <button onClick={() => decide(r.id, 'approve')} disabled={busy === r.id || r.status === 'APPROVED'}
                                      className="px-2 py-0.5 rounded bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white text-[10.5px] font-semibold">Approve</button>
                                    <button onClick={() => decide(r.id, 'reject')} disabled={busy === r.id || r.status === 'REJECTED'}
                                      className="px-2 py-0.5 rounded border border-red-300 text-red-700 hover:bg-red-50 disabled:opacity-40 text-[10.5px] font-semibold">Reject</button>
                                    {r.status !== 'PENDING' && <button onClick={() => decide(r.id, 'reset')} disabled={busy === r.id}
                                      className="px-1.5 py-0.5 rounded text-gray-500 hover:bg-gray-100 text-[10.5px]">Undo</button>}
                                  </span>) : <span className="text-[10.5px] text-gray-400">Not in your scope</span>}
                                </td>
                              </tr>))}
                            </tbody>
                          </table>
                        </div>
                        <div>
                          <p className="text-[11px] font-semibold text-gray-500 uppercase tracking-wide mb-1">Open invoices</p>
                          {!group.customerId ? (<p className="text-[11.5px] text-gray-500">This company is not matched to a customer, so its invoices cannot be listed. Check the company name in Master Data.</p>)
                            : group.invoices.length === 0 ? (<p className="text-[11.5px] text-gray-500">No open invoices for this customer.</p>)
                            : (<table className="min-w-full text-[11.5px]">
                              <thead className="text-gray-500 text-left">
                                <tr><th className="py-1 pr-2 font-medium">Invoice</th><th className="py-1 pr-2 font-medium">Due</th><th className="py-1 pr-2 font-medium text-right">Outstanding</th><th className="py-1 font-medium text-right">Payment</th></tr>
                              </thead>
                              <tbody>
                                {group.invoices.map(inv => {
                                  const key = `${group.key}|${inv.invoiceNumber}`;
                                  const canMark = group.canDecide && group.receipts.some(r => !r.allocatedInvoiceNumber && r.status !== 'REJECTED') && !inv.markedReceiptId && !inv.isPaid;
                                  return (<tr key={inv.invoiceNumber} className="border-t border-[#ece9de]">
                                    <td className="py-1.5 pr-2 font-medium text-gray-800">{inv.invoiceNumber}</td>
                                    <td className="py-1.5 pr-2 text-gray-500 whitespace-nowrap">{shortDate(inv.dueDate)}</td>
                                    <td className="py-1.5 pr-2 text-right tabular-nums">{inr(inv.outstanding)}</td>
                                    <td className="py-1.5 text-right whitespace-nowrap">
                                      {inv.markedReceiptId ? (<span className="inline-flex items-center gap-1 text-green-700 font-semibold">
                                        Paid {inr(inv.markedAmount)}
                                        <button onClick={() => decide(inv.markedReceiptId, 'reset')} disabled={busy === inv.markedReceiptId}
                                          className="px-1.5 py-0.5 rounded text-gray-500 hover:bg-gray-100 text-[10.5px] font-normal">Undo</button>
                                      </span>)
                                        : canMark ? (<button onClick={() => markPayment(group, inv)} disabled={busy === key}
                                          className="px-2.5 py-1 rounded-md bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-50 text-white text-[11px] font-semibold">
                                          {busy === key ? 'Saving…' : 'Mark as payment'}
                                        </button>)
                                          : <span className="text-gray-400">—</span>}
                                    </td>
                                  </tr>);
                                })}
                              </tbody>
                            </table>)}
                        </div>
                      </div>
                    </td>
                  </tr>)}
                </Fragment>);
              })}
            </tbody>
          </table>
        </div>)}

      <p className="text-[11px] text-gray-400">Approving a receipt adds its amount to Collected on the receipt date. Mark as payment records the receipt against one invoice and reduces that invoice's outstanding. Pending or rejected receipts add nothing.</p>
    </div>);
}
