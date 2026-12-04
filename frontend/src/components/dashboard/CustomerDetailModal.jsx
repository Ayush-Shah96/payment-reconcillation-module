'use client';
import { useState, useEffect } from 'react';
import { formatCurrency, formatDate, agingBadgeColor, getCustomerEmails, getCustomerCcEmails } from '@/lib/utils';
import { useCompanyName } from '@/hooks/useCompanyName';
import { useToast } from '@/lib/toast';
import { confirmMarkPaid } from '@/lib/confirmMarkPaid';
export function CustomerDetailModal({ customer, onClose, onRefresh }) {
    const companyName = useCompanyName();
    const [tab, setTab] = useState('overview');
    const { toast } = useToast();
    function copyText(text, label) {
        navigator.clipboard.writeText(text).then(() => toast(`${label} copied`));
    }
    const [markingPaid, setMarkingPaid] = useState(null);
    const [actions, setActions] = useState([]);
    const [actionsLoading, setActionsLoading] = useState(false);
    useEffect(() => {
        function onKey(e) { if (e.key === 'Escape')
            onClose(); }
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);
    useEffect(() => {
        if (tab !== 'activity')
            return;
        setActionsLoading(true);
        fetch(`/api/actions?customerId=${customer.id}&limit=100`)
            .then((r) => r.json()).then((d) => setActions(Array.isArray(d.actions) ? d.actions : [])).finally(() => setActionsLoading(false));
    }, [tab, customer.id]);
    const overdueInvoices = customer.invoices.filter((i) => i.daysOverdue >= 0 && !i.isPaid);
    const currentInvoices = customer.invoices.filter((i) => i.daysOverdue < 0 && !i.isPaid);
    const paidInvoices = customer.invoices.filter((i) => i.isPaid);
    async function handleMarkPaid(inv, paid) {
        if (paid && !confirmMarkPaid({ invoiceNumber: inv.invoiceNumber }))
            return;
        setMarkingPaid(inv.id);
        await fetch('/api/invoices', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: inv.id, isPaid: paid, outstandingAmount: paid ? 0 : undefined }),
        });
        setMarkingPaid(null);
        onRefresh();
    }
    async function handleSnooze(days) {
        const until = new Date();
        until.setDate(until.getDate() + days);
        await fetch(`/api/customers/${customer.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ isSnoozed: true, snoozedUntil: until.toISOString() }),
        });
        onRefresh();
        onClose();
    }
    function openWhatsApp() {
        const phone = customer.phone?.replace(/[^0-9]/g, '') || '';
        if (!phone) {
            toast('No phone number on file', 'error');
            return;
        }
        const overdueLines = overdueInvoices.slice(0, 5)
            .map((i) => `  • ${i.invoiceNumber} — ${formatCurrency(i.outstandingAmount)} (${i.daysOverdue}d overdue)`)
            .join('\n');
        const msg = `Dear ${customer.name},\n\nThis is a reminder regarding your outstanding invoices:\n\n${overdueLines}\n\nTotal Outstanding: ${formatCurrency(customer.totalOutstanding)}\n\nKindly arrange payment at the earliest.\n\nRegards,\n${companyName}`;
        window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, '_blank');
    }
    const tabs = [
        { key: 'overview', label: 'Overview' },
        { key: 'invoices', label: 'Invoices', count: customer.invoices.length },
        { key: 'commitments', label: 'Commitments', count: customer.commitments?.length || 0 },
        { key: 'activity', label: 'Activity' },
    ];
    return (<div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-gray-200 flex items-start justify-between">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-semibold text-gray-900 text-[16px] truncate">{customer.name}</h2>
              {customer.maxDaysOverdue > 90 && (<span className="px-2 py-0.5 text-[10px] font-bold rounded bg-red-100 text-red-700 border border-red-200">CRITICAL</span>)}
              {customer.isSnoozed && (<span className="px-2 py-0.5 text-[10px] font-medium rounded bg-gray-100 text-gray-500 border border-gray-200">Snoozed</span>)}
            </div>
            <div className="flex gap-2 mt-1 text-[12px] text-gray-500 flex-wrap items-center">
              {getCustomerEmails(customer).map((em) => (<button key={em} onClick={() => copyText(em, 'Email')} title="Copy email" className="flex items-center gap-1 hover:text-[#1b4f99] hover:underline group">
                  {em}
                  <svg className="w-3 h-3 opacity-0 group-hover:opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>
                </button>))}
              {getCustomerCcEmails(customer).map((em) => (<span key={em} className="flex items-center gap-1 text-gray-400" title="CC">
                  <span className="px-1 py-0.5 bg-gray-100 text-[9px] font-semibold rounded">CC</span>{em}
                </span>))}
              {customer.phone && (<button onClick={() => copyText(customer.phone, 'Phone')} title="Copy phone" className="flex items-center gap-1 hover:text-[#1b4f99] hover:underline group">
                  📞 {customer.phone}
                  <svg className="w-3 h-3 opacity-0 group-hover:opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>
                </button>)}
              <span className="text-[12px] text-gray-500">Customer</span>
            </div>
          </div>
          <div className="flex items-center gap-2 ml-4 flex-shrink-0">
            <button onClick={openWhatsApp} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#128C7E] text-white text-[12px] font-medium hover:bg-[#0f7567]">
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
              WhatsApp
            </button>
            <button onClick={onClose} className="text-gray-400 hover:text-gray-600 p-1">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/>
              </svg>
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-gray-200">
          {tabs.map((t) => (<button key={t.key} onClick={() => setTab(t.key)} className={`px-5 py-2.5 text-[12.5px] font-medium border-b-2 transition-colors -mb-px
                ${tab === t.key ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-500 hover:text-gray-700 hover:bg-gray-50'}`}>
              {t.label}
              {t.count !== undefined && t.count > 0 && (<span className={`ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold
                  ${tab === t.key ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-500'}`}>
                  {t.count}
                </span>)}
            </button>))}
        </div>

        {/* Tab Body */}
        <div className="flex-1 overflow-y-auto">
          {tab === 'overview' && (<div className="p-6 space-y-4">
              {/* Key metrics */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <MetricCard label="Total Outstanding" value={formatCurrency(customer.totalOutstanding)} color="text-gray-900"/>
                <MetricCard label="Total Overdue" value={formatCurrency(customer.totalOverdue)} color="text-red-600"/>
                <MetricCard label="Max Days Overdue" value={customer.maxDaysOverdue > 0 ? `${customer.maxDaysOverdue}d` : 'Current'} color={customer.maxDaysOverdue > 90 ? 'text-red-700 font-bold' : 'text-gray-700'}/>
                <MetricCard label="Invoices" value={`${customer.overdueCount} overdue / ${customer.invoiceCount} total`} color="text-gray-700"/>
              </div>

              {/* Note */}
              {customer.note && (<div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3">
                  <p className="text-[10.5px] font-semibold uppercase tracking-wide text-amber-600 mb-1">Note</p>
                  <p className="text-[13px] text-gray-700">{customer.note}</p>
                </div>)}

              {/* Contact info */}
              <div className="border border-gray-200 rounded-lg overflow-hidden">
                <div className="bg-gray-50 px-4 py-2 border-b border-gray-200">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">Contact Information</p>
                </div>
                <div className="px-4 py-3 grid grid-cols-2 gap-3 text-[13px]">
                  {getCustomerEmails(customer).length > 0 && (<>
                      <div className="col-span-2">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1">TO Mails</p>
                        <div className="space-y-1">{getCustomerEmails(customer).map((em) => <InfoRow key={em} label="To" value={em}/>)}</div>
                      </div>
                      <div className="col-span-2">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400 mb-1">CC Mails</p>
                        <div className="space-y-1">
                          {getCustomerCcEmails(customer).length > 0
                    ? getCustomerCcEmails(customer).map((em) => <InfoRow key={em} label="CC" value={em}/>)
                    : <p className="text-[12px] text-gray-400">No CC mails</p>}
                        </div>
                      </div>
                    </>)}
                  {getCustomerEmails(customer).length === 0 && (<>
                      <InfoRow label="Email 1" value={customer.email1}/>
                      <InfoRow label="Email 2" value={customer.email2}/>
                      <InfoRow label="Email 3" value={customer.email3}/>
                    </>)}
                  <InfoRow label="Phone" value={customer.phone}/>
                  <InfoRow label="Phone 2" value={customer.phone2}/>
                </div>
              </div>

              {/* Quick snooze */}
              <div className="border border-gray-200 rounded-lg overflow-hidden">
                <div className="bg-gray-50 px-4 py-2 border-b border-gray-200">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">Snooze Customer</p>
                </div>
                <div className="px-4 py-3 flex gap-2 flex-wrap">
                  {[3, 7, 14, 30].map((d) => (<button key={d} onClick={() => handleSnooze(d)} className="px-3 py-1.5 text-[12px] border border-gray-300 rounded-lg hover:bg-gray-50 text-gray-600">
                      {d} days
                    </button>))}
                </div>
              </div>
            </div>)}

          {tab === 'invoices' && (<div className="p-4">
              {overdueInvoices.length > 0 && (<InvoiceSection title="Overdue Invoices" invoices={overdueInvoices} onMarkPaid={handleMarkPaid} markingPaid={markingPaid}/>)}
              {currentInvoices.length > 0 && (<InvoiceSection title="Not Yet Due" invoices={currentInvoices} onMarkPaid={handleMarkPaid} markingPaid={markingPaid}/>)}
              {paidInvoices.length > 0 && (<InvoiceSection title="Paid Invoices" invoices={paidInvoices} onMarkPaid={handleMarkPaid} markingPaid={markingPaid} isPaid/>)}
              {customer.invoices.length === 0 && (<p className="text-center text-gray-400 py-12 text-[13px]">No invoices</p>)}
            </div>)}

          {tab === 'activity' && (<div className="p-4">
              {actionsLoading ? (<p className="text-center text-gray-400 py-12 text-[13px]">Loading…</p>) : actions.length === 0 ? (<p className="text-center text-gray-400 py-12 text-[13px]">No activity recorded yet</p>) : (<div className="space-y-1">
                  {actions.map((a) => (<div key={a.id} className="flex items-start gap-3 px-3 py-2.5 rounded-lg hover:bg-gray-50 border border-transparent hover:border-gray-100">
                      <div className="mt-0.5 shrink-0">
                        <span className={`inline-block w-2 h-2 rounded-full ${a.type.includes('EMAIL') ? 'bg-blue-400' :
                        a.type.includes('WHATSAPP') ? 'bg-green-400' :
                            a.type.includes('PAYMENT') ? 'bg-emerald-500' :
                                a.type.includes('COMMIT') ? 'bg-purple-400' :
                                    a.type.includes('NOTE') ? 'bg-amber-400' :
                                        'bg-gray-300'}`}/>
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[12px] font-medium text-gray-700">{a.type.replace(/_/g, ' ')}</span>
                          {a.performedBy && <span className="text-[11px] text-gray-400">· {a.performedBy.name}</span>}
                        </div>
                        {a.description && <p className="text-[12px] text-gray-500 mt-0.5 truncate">{a.description}</p>}
                      </div>
                      <span className="text-[11px] text-gray-400 shrink-0 tabular-nums">
                        {new Date(a.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })}
                      </span>
                    </div>))}
                </div>)}
            </div>)}

          {tab === 'commitments' && (<div className="p-4 space-y-2">
              {!customer.commitments?.length ? (<p className="text-center text-gray-400 py-12 text-[13px]">No commitments recorded</p>) : customer.commitments.map((cm) => (<div key={cm.id} className={`border rounded-lg p-4 ${cm.status === 'BROKEN' ? 'border-red-200 bg-red-50' :
                    cm.status === 'FULFILLED' ? 'border-green-200 bg-green-50' :
                        'border-blue-200 bg-blue-50'}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-gray-900 text-[14px]">{formatCurrency(cm.amount)}</span>
                        <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${cm.status === 'BROKEN' ? 'bg-red-100 text-red-700' :
                    cm.status === 'FULFILLED' ? 'bg-green-100 text-green-700' :
                        cm.status === 'PARTIAL' ? 'bg-orange-100 text-orange-700' :
                            'bg-blue-100 text-blue-700'}`}>{cm.status}</span>
                      </div>
                      <p className="text-[12px] text-gray-600 mt-1">
                        Promised by: <strong>{formatDate(cm.promisedDate)}</strong>
                        {cm.committedBy && <> · {cm.committedBy}</>}
                      </p>
                      {cm.note && <p className="text-[12px] text-gray-500 mt-0.5">{cm.note}</p>}
                      {cm.fulfilledAmount > 0 && (<p className="text-[11.5px] text-green-700 mt-1">Fulfilled: {formatCurrency(cm.fulfilledAmount)}</p>)}
                    </div>
                  </div>
                </div>))}
            </div>)}
        </div>
      </div>
    </div>);
}
function MetricCard({ label, value, color }) {
    return (<div className="bg-gray-50 border border-gray-200 rounded-lg px-4 py-3">
      <p className="text-[10.5px] font-semibold uppercase tracking-wide text-gray-400 mb-1">{label}</p>
      <p className={`text-[15px] font-semibold ${color}`}>{value}</p>
    </div>);
}
function InfoRow({ label, value }) {
    if (!value)
        return null;
    return (<div>
      <span className="text-[11px] text-gray-400 uppercase tracking-wide">{label}: </span>
      <span className="text-gray-700">{value}</span>
    </div>);
}
function InvoiceSection({ title, invoices, onMarkPaid, markingPaid, isPaid }) {
    return (<div className="mb-4">
      <p className="text-[10.5px] font-semibold uppercase tracking-wide text-gray-400 mb-2">{title} ({invoices.length})</p>
      <div className="border border-gray-200 rounded-lg overflow-hidden">
        <table className="w-full text-[12.5px]">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-200">
              <th className="text-left px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-gray-400">Invoice #</th>
              <th className="text-center px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-gray-400">Invoice Date</th>
              <th className="text-center px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-gray-400">Due Date</th>
              <th className="text-right px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-gray-400">Inv Amt</th>
              <th className="text-right px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-gray-400">Outstanding</th>
              <th className="text-center px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-gray-400">Days O/D</th>
              {!isPaid && <th className="text-right px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-gray-400">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {invoices.map((inv) => (<tr key={inv.id} className="hover:bg-gray-50">
                <td className="px-3 py-2 font-mono text-blue-700">{inv.invoiceNumber}</td>
                <td className="px-3 py-2 text-center text-gray-600">{formatDate(inv.invoiceDate)}</td>
                <td className="px-3 py-2 text-center text-gray-600">{formatDate(inv.dueDate)}</td>
                <td className="px-3 py-2 text-right text-gray-700 tabular-nums">{formatCurrency(inv.invoiceAmount)}</td>
                <td className="px-3 py-2 text-right font-medium text-gray-900 tabular-nums">{formatCurrency(inv.outstandingAmount)}</td>
                <td className="px-3 py-2 text-center">
                  {inv.daysOverdue >= 0 ? (<span className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${agingBadgeColor(inv.daysOverdue)}`}>{inv.daysOverdue}d</span>) : <span className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-green-100 text-green-900 border border-green-300">{inv.daysOverdue}d</span>}
                </td>
                {!isPaid && (<td className="px-3 py-2 text-right">
                    <button onClick={() => onMarkPaid(inv, true)} disabled={markingPaid === inv.id} className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-green-50 text-green-700 border border-green-200 hover:bg-green-100 disabled:opacity-50">
                      {markingPaid === inv.id ? '…' : 'Mark Paid'}
                    </button>
                  </td>)}
              </tr>))}
          </tbody>
        </table>
      </div>
    </div>);
}
