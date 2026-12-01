'use client';
import { Fragment, useEffect, useState, useCallback, useRef } from 'react';
import { formatCurrency, agingBadgeColor, formatDate } from '@/lib/utils';
import { EmailModal } from '@/components/dashboard/EmailModal';
import { WhatsAppModal } from '@/components/dashboard/WhatsAppModal';
import { CommitmentModal } from '@/components/dashboard/CommitmentModal';
import { CustomerDetailModal } from '@/components/dashboard/CustomerDetailModal';
import { NoteModal } from '@/components/dashboard/NoteModal';
import { useToast } from '@/lib/toast';
import { confirmMarkPaid } from '@/lib/confirmMarkPaid';
export default function MonitoringPage() {
    const [all, setAll] = useState([]);
    const [pinned, setPinned] = useState([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [sortKey, setSortKey] = useState('days');
    const [sortDir, setSortDir] = useState('desc');
    const [expandedIds, setExpandedIds] = useState(new Set());
    const { toast, toastWithUndo } = useToast();
    const [emailModal, setEmailModal] = useState(null);
    const [whatsAppModal, setWhatsAppModal] = useState(null);
    const [commitmentModal, setCommitmentModal] = useState(null);
    const [detailModal, setDetailModal] = useState(null);
    const [noteModal, setNoteModal] = useState(null);
    const [snoozeMenu, setSnoozeMenu] = useState(null);
    const [snoozeCustomDate, setSnoozeCustomDate] = useState('');
    const snoozeRef = useRef(null);
    const load = useCallback(async () => {
        setLoading(true);
        try {
            const [customerRes, invoiceRes] = await Promise.all([
                fetch('/api/customers?showPaid=false&pageSize=1000'),
                fetch('/api/invoices?page=1&pageSize=5000&includePayments=false'),
            ]);
            const raw = customerRes.ok ? await customerRes.json() : { customers: [] };
            const invoiceRaw = invoiceRes.ok ? await invoiceRes.json() : { invoices: [] };
            const data = Array.isArray(raw.customers) ? raw.customers : [];
            const invoiceRows = Array.isArray(invoiceRaw.invoices) ? invoiceRaw.invoices : (Array.isArray(invoiceRaw.data) ? invoiceRaw.data : []);
            const byCustomer = new Map();
            for (const invoice of invoiceRows) {
                const cid = invoice.customerId || invoice.customer?.id;
                if (!cid) continue;
                if (!byCustomer.has(cid)) byCustomer.set(cid, []);
                byCustomer.get(cid).push({ ...invoice, invoiceAmount: Number(invoice.invoiceAmount || 0), outstandingAmount: Number(invoice.outstandingAmount || 0), daysOverdue: Number(invoice.daysOverdue || 0) });
            }
            const joined = data.map(c => ({ ...c, invoices: byCustomer.get(c.id) || [], invoiceCount: Number(c.invoiceCount ?? c.totalInvoices ?? (byCustomer.get(c.id) || []).length), totalOutstanding: Number(c.totalOutstanding ?? c.outstanding ?? 0), totalOverdue: Number(c.totalOverdue ?? c.overdue ?? 0), maxDaysOverdue: Number(c.maxDaysOverdue ?? c.daysOverdue ?? 0) }));
            setAll(joined);
            setPinned(joined.filter(c => c.isPinned));
        } catch (error) {
            console.error('Monitoring data load failed:', error);
            setAll([]); setPinned([]);
        } finally { setLoading(false); }
    }, []);
    useEffect(() => { load(); }, [load]);
    useEffect(() => {
        function handler(e) {
            if (snoozeRef.current && !snoozeRef.current.contains(e.target))
                setSnoozeMenu(null);
        }
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, []);
    async function togglePin(customer) {
        const newVal = !customer.isPinned;
        await fetch(`/api/customers/${customer.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ isPinned: newVal }),
        });
        toast(newVal ? `${customer.name} pinned` : `${customer.name} unpinned`);
        load();
    }
    function toggleExpand(id) {
        setExpandedIds(prev => {
            const next = new Set(prev);
            next.has(id) ? next.delete(id) : next.add(id);
            return next;
        });
    }
    function handleSort(key) {
        if (sortKey === key)
            setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
        else {
            setSortKey(key);
            setSortDir('desc');
        }
    }
    async function handleMarkPaid(invoiceId, isPaid) {
        await fetch('/api/invoices', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: invoiceId, isPaid }),
        });
        if (isPaid) {
            toastWithUndo('Invoice marked as paid', () => handleMarkPaid(invoiceId, false));
        }
        else {
            toast('Invoice marked as unpaid', 'info');
        }
        load();
    }
    async function handleSnooze(customerId, days) {
        const until = new Date();
        until.setDate(until.getDate() + days);
        await fetch(`/api/customers/${customerId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ isSnoozed: true, snoozedUntil: until.toISOString() }),
        });
        setSnoozeMenu(null);
        toastWithUndo('Customer snoozed', async () => {
            await fetch(`/api/customers/${customerId}`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isSnoozed: false, snoozedUntil: null }),
            });
            load();
        });
        load();
    }
    const searchFiltered = all.filter(c => !search || c.name.toLowerCase().includes(search.toLowerCase()));
    const sorted = [...pinned].sort((a, b) => {
        let va, vb;
        switch (sortKey) {
            case 'outstanding':
                va = a.totalOutstanding;
                vb = b.totalOutstanding;
                break;
            case 'overdue':
                va = a.totalOverdue;
                vb = b.totalOverdue;
                break;
            case 'days':
                va = a.maxDaysOverdue;
                vb = b.maxDaysOverdue;
                break;
            case 'invoices':
                va = a.invoiceCount;
                vb = b.invoiceCount;
                break;
            case 'payPattern': return sortDir === 'desc' ? (b.payPattern ?? -999) - (a.payPattern ?? -999) : (a.payPattern ?? -999) - (b.payPattern ?? -999);
            default: return a.name.localeCompare(b.name);
        }
        return sortDir === 'desc' ? vb - va : va - vb;
    });
    if (loading)
        return (<div className="p-6 flex flex-col gap-3 bg-[#f4f3ef] h-full">
      {Array.from({ length: 6 }).map((_, i) => (<div key={i} className="h-12 bg-white rounded-xl animate-pulse border border-[#e0ddd4]"/>))}
    </div>);
    return (<div className="p-3 md:p-4 flex flex-col gap-2.5 bg-[#f4f3ef] h-full">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-[15px] font-semibold text-gray-900 tracking-tight">Monitoring</h2>
          <p className="text-[12px] text-gray-500 mt-0.5">Pin customers to watch closely — {pinned.length} pinned</p>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 bg-white border border-[#e0ddd4] rounded-lg px-3 py-2 shadow-sm sticky top-0 z-20">
        <div className="relative">
          <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2" strokeWidth="2.5"/>
          </svg>
          <input type="text" placeholder="Search customer to pin…" value={search} onChange={e => setSearch(e.target.value)} className={`pl-8 pr-3 py-1.5 border rounded-full text-[12.5px] w-52 focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 ${search ? 'border-[#1b4f99] ring-2 ring-blue-100' : 'border-[#c5c2ae]'}`}/>
        </div>
        <button onClick={() => setSearch('')} className="px-3 py-1.5 rounded-lg text-[12px] font-medium border border-[#c5c2ae] bg-white hover:bg-[#f4f3ef] text-gray-600 transition-colors">
          Clear
        </button>
        <span className="ml-auto text-[12px] text-gray-400 tabular-nums">{pinned.length} pinned</span>
      </div>

      {/* Search results for pinning */}
      {search && (<div className="bg-white border border-[#e0ddd4] rounded-lg shadow-sm max-h-48 overflow-y-auto">
          {searchFiltered.filter(c => !c.isPinned).slice(0, 15).map(c => (<div key={c.id} className="flex items-center justify-between px-3 py-2 hover:bg-[#f4f3ef] text-[13px] border-b border-[#f0efe9] last:border-0">
              <div>
                <span className="font-medium text-gray-900">{c.name}</span>
                <span className="ml-2 text-gray-500 text-[12px] tabular-nums">{formatCurrency(c.totalOutstanding)}</span>
                {c.maxDaysOverdue > 0 && <span className={`ml-2 px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${agingBadgeColor(c.maxDaysOverdue)}`}>{c.maxDaysOverdue}d</span>}
              </div>
              <button onClick={() => togglePin(c)} className="px-2.5 py-1 bg-[#1b4f99] text-white text-[11px] rounded-md hover:bg-[#163d80] font-medium">Pin</button>
            </div>))}
          {searchFiltered.filter(c => !c.isPinned).length === 0 && <p className="text-[12px] text-gray-400 text-center py-4">No unpinned customers match</p>}
        </div>)}

      {/* Pinned table */}
      {pinned.length === 0 ? (<div className="bg-white border border-[#e0ddd4] rounded-xl p-12 text-center flex-1 flex flex-col items-center justify-center">
          <div className="text-3xl mb-3">⭐</div>
          <p className="text-[14px] font-semibold text-gray-700">No customers pinned yet</p>
          <p className="text-[12px] text-gray-400 mt-1">Search above and click Pin to add customers to your monitoring view</p>
        </div>) : (<div className="bg-white rounded-lg border border-[#e0ddd4] overflow-hidden shadow-sm flex-1 min-h-0 flex flex-col">
          <div className="flex flex-col h-full overflow-x-auto overflow-y-auto flex-1 min-h-0">
            <table className="w-full text-[13px] min-w-[900px]">
              <thead className="sticky top-0 z-10">
                <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
                  <th className="w-6 px-2 py-2.5"/>
                  <SortTh col="name" current={sortKey} dir={sortDir} onSort={handleSort} align="left">Customer</SortTh>
                  <SortTh col="invoices" current={sortKey} dir={sortDir} onSort={handleSort} align="right">Inv</SortTh>
                  <SortTh col="outstanding" current={sortKey} dir={sortDir} onSort={handleSort} align="right">Outstanding</SortTh>
                  <SortTh col="overdue" current={sortKey} dir={sortDir} onSort={handleSort} align="right">Overdue</SortTh>
                  <SortTh col="days" current={sortKey} dir={sortDir} onSort={handleSort} align="center">Max Days</SortTh>
                  <SortTh col="payPattern" current={sortKey} dir={sortDir} onSort={handleSort} align="center" tight>Pay Pattern</SortTh>
                  <th className="text-right px-3 py-2.5 font-semibold text-gray-500 text-[10px] uppercase tracking-[0.07em]">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f0efe9]">
                {sorted.map(c => {
                const expanded = expandedIds.has(c.id);
                return (<Fragment key={c.id}>
                      <tr className={`hover:bg-[#fafaf7] cursor-pointer transition-colors ${expanded ? 'bg-[#f3f2ed]' : c.note ? 'bg-yellow-50/60' : ''}`}>
                        <td className="px-2 py-2.5 text-gray-400" onClick={() => toggleExpand(c.id)}>
                          <svg className={`w-3.5 h-3.5 transition-transform ${expanded ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7"/>
                          </svg>
                        </td>
                        <td className="px-3 py-2.5" onClick={() => toggleExpand(c.id)}>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-gray-900">{c.name}</span>
                            {c.isSnoozed && <span className="px-1.5 py-0.5 text-[9.5px] font-semibold rounded bg-amber-50 text-amber-600 border border-amber-100">💤 Snoozed</span>}
                            {c.note && <span className="text-[10.5px] text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-100">{c.note}</span>}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right text-gray-500 tabular-nums" onClick={() => toggleExpand(c.id)}>{c.invoiceCount}</td>
                        <td className="px-3 py-2.5 text-right" onClick={() => toggleExpand(c.id)}>
                          <span className="font-semibold text-gray-800 tabular-nums">{formatCurrency(c.totalOutstanding)}</span>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums" onClick={() => toggleExpand(c.id)}>
                          {c.totalOverdue > 0
                        ? <span className="font-semibold text-red-600">{formatCurrency(c.totalOverdue)}</span>
                        : <span className="text-gray-300">—</span>}
                        </td>
                        <td className="px-3 py-2.5 text-center" onClick={() => toggleExpand(c.id)}>
                          {c.maxDaysOverdue > 0 ? (<span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${agingBadgeColor(c.maxDaysOverdue)}`}>{c.maxDaysOverdue}d</span>) : <span className="text-[11px] text-green-600 font-medium">Current</span>}
                        </td>
                        <td className="px-2 py-2.5 text-center" onClick={() => toggleExpand(c.id)}>
                          {c.payPattern == null ? (<span className="text-gray-300 text-[12px]">—</span>) : (<PayPatternBadge customer={c}/>)}
                        </td>
                        <td className="px-3 py-2.5" onClick={e => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-0.5">
                            <ActionBtn title="View Detail" onClick={() => setDetailModal({ customer: c })} icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>} hoverClass="hover:bg-blue-50 hover:text-blue-600"/>
                            <ActionBtn title="Send Email" onClick={() => setEmailModal({ customer: c })} icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>} hoverClass="hover:bg-blue-50 hover:text-blue-600"/>
                            <ActionBtn title="WhatsApp" onClick={() => setWhatsAppModal({ customer: c })} icon={<svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>} hoverClass="hover:bg-green-50 hover:text-green-600"/>
                            <ActionBtn title="Record Commitment" onClick={() => setCommitmentModal({ customer: c })} icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>} hoverClass="hover:bg-purple-50 hover:text-purple-600"/>
                            <ActionBtn title="Add Note" onClick={() => setNoteModal({ customer: c })} icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>} hoverClass="hover:bg-gray-100 hover:text-gray-700"/>
                            <ActionBtn title="Snooze" onClick={(e) => {
                        const rect = e.target.closest('button').getBoundingClientRect();
                        setSnoozeMenu({ customerId: c.id, x: rect.left, y: rect.bottom + 4 });
                    }} icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>} hoverClass="hover:bg-gray-100 hover:text-gray-700"/>
                            <button onClick={() => togglePin(c)} title="Unpin" className="p-1.5 rounded-md text-[#1b4f99] hover:text-[#163d80] hover:bg-blue-50 transition-colors">
                              <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24"><path d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z"/></svg>
                            </button>
                          </div>
                        </td>
                      </tr>
                      {expanded && (<tr className="bg-[#eeede7]">
                          <td colSpan={8} className="px-3 pb-4 pt-1">
                            <InvoiceSubTable customer={c} handleMarkPaid={handleMarkPaid} setEmailModal={setEmailModal} openWhatsApp={(c, inv) => setWhatsAppModal({ customer: c, invoice: inv })} setNoteModal={setNoteModal}/>
                          </td>
                        </tr>)}
                    </Fragment>);
            })}
              </tbody>
            </table>
          </div>
        </div>)}

      {/* Snooze dropdown */}
      {snoozeMenu && (<div ref={snoozeRef} className="fixed z-50 bg-white border border-[#e0ddd4] rounded-lg shadow-xl py-1 min-w-[160px]" style={{
                top: snoozeMenu.y > window.innerHeight - 300 ? window.innerHeight - 320 : snoozeMenu.y,
                left: snoozeMenu.x > window.innerWidth - 220 ? window.innerWidth - 230 : snoozeMenu.x
            }}>
          <div className="px-3 py-1.5 bg-amber-50 border-b border-[#e0ddd4]">
            <p className="text-[10px] text-amber-700 leading-relaxed">💤 While snoozed, customer won't receive any automated emails, WhatsApp messages, or rule-based actions.</p>
          </div>
          {[{ label: '3 days', days: 3 }, { label: '7 days', days: 7 }, { label: '14 days', days: 14 }, { label: '30 days', days: 30 }].map((o) => (<button key={o.days} onClick={() => handleSnooze(snoozeMenu.customerId, o.days)} className="flex items-center w-full px-4 py-2 text-[12.5px] hover:bg-[#f4f3ef] text-gray-700">{o.label}</button>))}
          <div className="border-t border-[#e0ddd4] mt-1 pt-1 px-3 pb-2">
            <p className="text-[10px] text-gray-400 font-semibold uppercase tracking-wide mb-1">Custom date</p>
            <div className="flex gap-1">
              <input type="date" value={snoozeCustomDate} onChange={(e) => setSnoozeCustomDate(e.target.value)} min={new Date().toISOString().split('T')[0]} className="flex-1 border border-[#c5c2ae] rounded px-2 py-1 text-[11.5px] focus:outline-none focus:border-[#1b4f99]"/>
              <button disabled={!snoozeCustomDate} onClick={() => {
                if (!snoozeCustomDate)
                    return;
                const days = Math.ceil((new Date(snoozeCustomDate).getTime() - Date.now()) / 86400000);
                handleSnooze(snoozeMenu.customerId, Math.max(1, days));
                setSnoozeCustomDate('');
            }} className="px-2 py-1 bg-[#18181b] text-white rounded text-[11px] disabled:opacity-40 hover:bg-[#2d2c28]">Set</button>
            </div>
          </div>
        </div>)}

      {emailModal && <EmailModal customer={emailModal.customer} onClose={() => setEmailModal(null)} onSent={load}/>}
      {whatsAppModal && <WhatsAppModal customer={whatsAppModal.customer} invoice={whatsAppModal.invoice} onClose={() => setWhatsAppModal(null)} onSent={load}/>}
      {commitmentModal && <CommitmentModal customer={commitmentModal.customer} onClose={() => setCommitmentModal(null)} onSaved={load}/>}
      {detailModal && <CustomerDetailModal customer={detailModal.customer} onClose={() => setDetailModal(null)} onRefresh={load}/>}
      {noteModal && <NoteModal customer={noteModal.customer} invoice={noteModal.invoice} onClose={() => setNoteModal(null)} onSaved={load}/>}
    </div>);
}
function SortTh({ col, current, dir, onSort, align, tight, children }) {
    const active = current === col;
    return (<th className={`${tight ? 'px-2' : 'px-3'} py-2.5 font-semibold text-[10px] uppercase tracking-[0.07em] cursor-pointer select-none transition-colors text-${align} ${active ? 'text-[#1b4f99]' : 'text-gray-500 hover:text-gray-700'}`} onClick={() => onSort(col)}>
      {children}{' '}
      <span className={`text-[9px] ${active ? 'text-[#1b4f99]' : 'text-gray-300'}`}>
        {active ? (dir === 'asc' ? '↑' : '↓') : '↕'}
      </span>
    </th>);
}
function InvoiceSubTable({ customer, handleMarkPaid, setEmailModal, openWhatsApp, setNoteModal }) {
    const invs = [...(Array.isArray(customer.invoices) ? customer.invoices : [])].sort((a, b) => b.daysOverdue - a.daysOverdue);
    const filteredOutstanding = invs.reduce((s, i) => s + i.outstandingAmount, 0);
    const filteredOverdue = invs.filter(i => i.daysOverdue >= 0).reduce((s, i) => s + i.outstandingAmount, 0);
    return (<div className="ml-7 mt-2">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-500">
          {invs.length} Invoice{invs.length !== 1 ? 's' : ''}
        </span>
        <div className="flex gap-3 text-[11px] text-gray-500">
          <span>Outstanding: <strong className="text-gray-800">{formatCurrency(filteredOutstanding)}</strong></span>
          <span>·</span>
          <span>Overdue: <strong className="text-red-600">{formatCurrency(filteredOverdue)}</strong></span>
        </div>
      </div>
      <div className="bg-white border border-[#e0ddd4] rounded-lg overflow-hidden shadow-sm border-l-4 border-l-[#1b4f99]">
        <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
          <table className="w-full min-w-[720px] text-[12.5px] border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#f2f0ea] border-b border-[#e0ddd4]">
                <th className="text-left px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Invoice #</th>
                <th className="text-center px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Invoice Date</th>
                <th className="text-center px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Due Date</th>
                <th className="text-right px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Inv Amt</th>
                <th className="text-right px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Outstanding</th>
                <th className="text-center px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">O/D Days</th>
                <th className="text-center px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Status</th>
                <th className="text-right px-3 py-2 font-semibold text-gray-500 text-[9.5px] uppercase tracking-[0.07em]">Actions</th>
              </tr>
            </thead>
            <tbody>
              {invs.map(inv => (<tr key={inv.id} className="border-b border-[#edecea] hover:bg-[#fafaf7]">
                  <td className="px-3 py-2 font-mono text-[#1b4f99] font-medium text-[11.5px]">{inv.invoiceNumber}</td>
                  <td className="px-3 py-2 text-center text-gray-500 text-[11.5px]">{formatDate(inv.invoiceDate)}</td>
                  <td className="px-3 py-2 text-center text-gray-500 text-[11.5px]">{formatDate(inv.dueDate)}</td>
                  <td className="px-3 py-2 text-right text-gray-600 tabular-nums">{formatCurrency(inv.invoiceAmount)}</td>
                  <td className="px-3 py-2 text-right font-semibold text-gray-900 tabular-nums">{formatCurrency(inv.outstandingAmount)}</td>
                  <td className="px-3 py-2 text-center">
                    {inv.daysOverdue >= 0 ? (<span className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${agingBadgeColor(inv.daysOverdue)}`}>{inv.daysOverdue}d</span>) : (<span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-green-100 text-green-700">Current</span>)}
                  </td>
                  <td className="px-3 py-2 text-center">
                    <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${inv.isPaid ? 'bg-green-100 text-green-700' : inv.daysOverdue >= 0 ? 'bg-red-50 text-red-700' : 'bg-blue-50 text-blue-700'}`}>
                      {inv.isPaid ? 'Paid' : inv.daysOverdue >= 0 ? 'Overdue' : 'Not Due'}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center justify-end gap-0.5">
                      <ActionBtn title="Email" onClick={() => setEmailModal({ customer, invoice: inv })} icon={<svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>} hoverClass="hover:bg-blue-50 hover:text-blue-600"/>
                      <ActionBtn title="WhatsApp" onClick={() => openWhatsApp(customer, inv)} icon={<svg className="w-3 h-3" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>} hoverClass="hover:bg-green-50 hover:text-green-600"/>
                      <ActionBtn title="Note" onClick={() => setNoteModal({ customer, invoice: inv })} icon={<svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>} hoverClass="hover:bg-gray-100 hover:text-gray-700"/>
                      {!inv.isPaid && (<ActionBtn title="Mark as Paid" onClick={() => { if (confirmMarkPaid({ invoiceNumber: inv.invoiceNumber }))
                handleMarkPaid(inv.id, true); }} icon={<svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7"/></svg>} hoverClass="hover:bg-green-50 hover:text-green-700"/>)}
                    </div>
                  </td>
                </tr>))}
            </tbody>
          </table>
        </div>
      </div>
    </div>);
}
function ActionBtn({ title, onClick, icon, hoverClass }) {
    return (<button title={title} onClick={onClick} className={`p-1.5 rounded-md text-gray-400 transition-colors ${hoverClass}`}>
      {icon}
    </button>);
}
function PayPatternBadge({ customer: c }) {
    const badgeCls = c.payPattern <= 0 ? 'bg-green-50 text-green-700 border-green-200' :
        c.payPattern <= 15 ? 'bg-gray-100 text-gray-600 border-gray-200' :
            c.payPattern <= 45 ? 'bg-amber-50 text-amber-700 border-amber-200' :
                'bg-red-50 text-red-700 border-red-200';
    return (<span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold border ${badgeCls}`}>
      {c.payPattern > 0 ? `+${c.payPattern}d` : `${c.payPattern}d`}
    </span>);
}
