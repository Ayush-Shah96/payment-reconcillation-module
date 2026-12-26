'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx-js-style';
import { formatCurrency } from '@/lib/shared/utils';
import { apiFetch } from '@/lib/shared/apiFetch';
import { useToast } from '@/lib/shared/toast';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/app/shared/ColumnFilters';
const money = value => formatCurrency(Number(value || 0));

export default function DiscountsReview({ day, setDay, onRefresh }) {
  const [data, setData] = useState({ rows: [], summary: {}, review: null });
  const [selected, setSelected] = useState(new Set());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [searches, setSearches] = useState({});
  const [openCustomerRow, setOpenCustomerRow] = useState(null);
  const [customers, setCustomers] = useState([]);
  const [rates, setRates] = useState({});
  const [reopenReason, setReopenReason] = useState('');
  const [showReopen, setShowReopen] = useState(false);
  const [quickSearch, setQuickSearch] = useState('');
  const [mappingFilter, setMappingFilter] = useState('all');
  const [decisionFilter, setDecisionFilter] = useState('all');
  const [voucherReceipt, setVoucherReceipt] = useState(null);
  const [voucherData, setVoucherData] = useState(null);
  const [voucherSelected, setVoucherSelected] = useState(new Set());
  const [voucherRate, setVoucherRate] = useState('0');
  const [voucherLoading, setVoucherLoading] = useState(false);
  const { toast } = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/payments/discounts/daily?date=${encodeURIComponent(day)}`, { cache: 'no-store' });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.detail || 'Could not load daily payment review.');
      setData(payload);
      setSelected(new Set((payload.rows || []).filter(r => r.paymentKind === 'DISCOUNTING').map(r => r.id)));
      setRates(Object.fromEntries((payload.rows || []).map(r => [r.id, String(r.discountRate ?? '')])));
    } catch (error) { toast(error.message || 'Could not load review.', 'error'); }
    finally { setLoading(false); }
  }, [day, toast]);
  useEffect(() => { load(); }, [load]);
  const [unassigned, setUnassigned] = useState([]);
  const loadUnassigned = useCallback(async () => {
    try {
      const res = await apiFetch('/api/payments/discounts/unassigned', { cache: 'no-store' });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.detail || 'Could not load unassigned discounting payments.');
      setUnassigned(payload.rows || []);
    } catch (error) { toast(error.message || 'Could not load unassigned discounting payments.', 'error'); }
  }, [toast]);
  useEffect(() => { loadUnassigned(); }, [loadUnassigned, day]);

  const loadCustomers = async () => {
    if (customers.length) return;
    try {
      const res = await apiFetch('/api/reconciliation/customers?limit=10000');
      const payload = await res.json().catch(() => ({}));
      if (res.ok) setCustomers(payload.customers || []);
    } catch { toast('Could not load customer master.', 'error'); }
  };
  const assignCustomer = async (row, customer) => {
    const res = await apiFetch(`/api/reconciliation/${row.id}/customer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customerId: customer.id }) });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) { toast(payload.detail || 'Could not assign customer.', 'error'); return; }
    toast(`Assigned to ${customer.name}`); setSearches(prev => ({ ...prev, [row.id]: '' })); setOpenCustomerRow(null); await load();
  };
  const openVoucher = async row => {
    setVoucherReceipt(row); setVoucherData(null); setVoucherLoading(true);
    try {
      const res = await apiFetch(`/api/payments/discounts/${row.id}/invoices`, { cache: 'no-store' });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.detail || 'Could not load customer invoices.');
      setVoucherData(payload);
      setVoucherSelected(new Set((payload.invoices || []).filter(i => i.selected).map(i => i.invoiceId)));
      setVoucherRate(String(rates[row.id] ?? payload.discountRate ?? '0'));
    } catch (error) { toast(error.message || 'Could not load invoices.', 'error'); setVoucherReceipt(null); }
    finally { setVoucherLoading(false); }
  };
  const toggle = async id => {
    const row = (data.rows || []).find(r => r.id === id);
    const discounting = !selected.has(id);
    if (discounting && !row?.customerId) { toast('Assign a customer before selecting Discounting.', 'error'); return; }
    setSaving(true);
    try {
      const res = await apiFetch(`/api/payments/discounts/${id}/mark`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ discounting }) });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.detail || 'Could not update the payment.');
      setSelected(prev => { const next = new Set(prev); if (discounting) next.add(id); else next.delete(id); return next; });
      setData(prev => ({ ...prev, rows: (prev.rows || []).map(r => r.id === id ? { ...r, paymentKind: payload.paymentKind, ...(discounting ? {} : { voucherCount: 0, discountRate: 0 }) } : r) }));
      if (!discounting) setRates(prev => ({ ...prev, [id]: '0' }));
      toast(discounting ? 'Marked as Discounting. Rate and invoices can be assigned later.' : 'Marked as Regular.');
      await loadUnassigned();
    } catch (error) { toast(error.message || 'Could not update the payment.', 'error'); }
    finally { setSaving(false); }
  };
  const saveVoucher = async () => {
    if (!voucherReceipt) return;
    if (!voucherSelected.size) { toast('Select at least one discounted invoice.', 'error'); return; }
    const rate = Number(voucherRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) { toast('Enter a valid discounting rate from 0 to 100%.', 'error'); return; }
    setVoucherLoading(true);
    try {
      const res = await apiFetch(`/api/payments/discounts/${voucherReceipt.id}/vouchers`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoiceIds: [...voucherSelected], discountRate: rate }) });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.detail || 'Could not save discounted invoices.');
      setRates(prev => ({ ...prev, [voucherReceipt.id]: String(rate) }));
      setData(prev => ({ ...prev, rows: (prev.rows || []).map(r => r.id === voucherReceipt.id ? { ...r, voucherCount: payload.invoiceCount } : r) }));
      toast(`Saved ${payload.invoiceCount} discounted invoice(s).`);
      setVoucherReceipt(null); setVoucherData(null); await loadUnassigned();
    } catch (error) { toast(error.message || 'Could not save voucher.', 'error'); }
    finally { setVoucherLoading(false); }
  };
  const exportVouchers = async () => {
    try {
      const res = await apiFetch(`/api/payments/discounts/vouchers?date=${encodeURIComponent(day)}`, { cache: 'no-store' });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.detail || 'Could not download vouchers.');
      if (!payload.rows?.length) { toast('No saved Discounting vouchers for this date.', 'error'); return; }
      const headers = ['Customer','Customer Code','RATE OF DISC','INV AMT','TDS','INV After TDS','INV NO','INV DATE','DUE DATE AS PER BOOKS','Due date','EARLY DAYS','ACTUAL PAYMENT DATE','LC DISCOUNTING CHARGES','NET AMT','Effective rate','Credited into Bank','BANK INTEREST','DESCREPANCY CHARGES'];
      const sum = key => payload.rows.reduce((n,r)=>n+Number(r[key]||0),0);
      const rows = [
        ['LC DISCOUNT'],
        ['CHEMNINE LLP'],
        ['Discount Voucher'],
        ['','','','','','','','','','','','Discount Date','',day],
        ['','', 'Total >>', sum('invoiceAmount'), sum('tdsAmount'), sum('invoiceAmount')-sum('tdsAmount'), '', '', '', '', 'Avg days >>',
          payload.rows.length ? Math.round(payload.rows.reduce((n,r)=>n+Number(r.earlyDays||0),0)/payload.rows.length) : 0,
          'Totals >>', sum('discountAmount'), sum('netAmount'), '', sum('bankAmount'), 0, 0],
        headers
      ];
      const seenReceipts = new Set();
      for (const r of payload.rows) {
        const firstForReceipt = !seenReceipts.has(r.receiptId);
        seenReceipts.add(r.receiptId);
        rows.push([r.customer || '', '', Number(r.discountRate || 0) / 100, Number(r.invoiceAmount || 0), Number(r.tdsAmount || 0),
          Number(r.invoiceAmount || 0) - Number(r.tdsAmount || 0), r.invoiceNumber || '', r.invoiceDate || '', r.dueDate || '', r.dueDate || '',
          Number(r.earlyDays || 0), r.receiptDate || '', Number(r.discountAmount || 0), Number(r.netAmount || 0), '',
          firstForReceipt ? Number(r.bankAmount || 0) : '', '', '']);
      }
      rows.push([], ['', 'Please approve voucher discount']);
      const ws = XLSX.utils.aoa_to_sheet(rows);
      ws['!cols'] = [42,14,13,16,14,18,16,14,20,14,12,20,22,16,15,20,18,20].map(wch=>({wch}));
      ws['!merges'] = [{s:{r:0,c:0},e:{r:0,c:4}},{s:{r:1,c:0},e:{r:1,c:4}},{s:{r:2,c:0},e:{r:2,c:4}}];
      ws['!autofilter'] = { ref: `A6:R${Math.max(rows.length-1,6)}` };
      ws['!freeze'] = { xSplit: 0, ySplit: 6 };
      const border = {style:'thin',color:{rgb:'C9D1E0'}};
      const box = {top:border,bottom:border,left:border,right:border};
      for (let c=0;c<18;c++) {
        const h = XLSX.utils.encode_cell({r:5,c});
        if (ws[h]) ws[h].s = {font:{bold:true,color:{rgb:'1A2B4B'}},fill:{fgColor:{rgb:'D9E2F3'}},alignment:{horizontal:'center',vertical:'center',wrapText:true},border:box};
        const totalCell = XLSX.utils.encode_cell({r:4,c});
        if (ws[totalCell]) ws[totalCell].s = {font:{bold:true},fill:{fgColor:{rgb:'D9E2F3'}},border:box};
      }
      for (let r=6;r<rows.length;r++) for (let c=0;c<18;c++) {
        const ref=XLSX.utils.encode_cell({r,c}); if(ws[ref]) ws[ref].s={...(ws[ref].s||{}),border:box};
      }
      for (let r=6;r<rows.length;r++) for (const c of [3,4,5,12,13,15,16,17]) {
        const ref=XLSX.utils.encode_cell({r,c}); if(ws[ref] && typeof ws[ref].v==='number') ws[ref].z='#,##,##0.00';
      }
      for (let r=6;r<rows.length;r++) { const ref=XLSX.utils.encode_cell({r: r,c:2}); if(ws[ref]) ws[ref].z='0.00%'; }
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Discount Voucher');
      XLSX.writeFile(wb, `Discount_Vouchers_${day}.xlsx`);
    } catch (error) { toast(error.message || 'Could not export vouchers.', 'error'); }
  };
  const totals = useMemo(() => {
    const rows = data.rows || [], discounting = rows.filter(r => selected.has(r.id)), regular = rows.filter(r => !selected.has(r.id));
    return { discountCount: discounting.length, discountAmount: discounting.reduce((s,r)=>s+Number(r.amount||0),0), regularCount: regular.length, regularAmount: regular.reduce((s,r)=>s+Number(r.amount||0),0) };
  }, [data.rows, selected]);
  const save = async () => {
    const unmapped = (data.rows || []).filter(r => selected.has(r.id) && !r.customerId);
    if (unmapped.length) { toast('Assign a customer to every selected Discounting transaction first.', 'error'); return; }
    for (const row of data.rows || []) if (selected.has(row.id)) {
      const rate = Number(rates[row.id] || 0);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) { toast(`Enter a valid discount rate (0–100%) for ${row.utr || row.id}.`, 'error'); return; }
    }
    const msg = `Finalise ${day}?\n\nDiscounting: ${totals.discountCount} · ${money(totals.discountAmount)}\nRegular: ${totals.regularCount} · ${money(totals.regularAmount)}\n\nAll unselected eligible credits become Regular.`;
    if (!window.confirm(msg)) return;
    setSaving(true);
    try {
      const discountRates = Object.fromEntries([...selected].map(id => [id, Number(rates[id] || 0)]));
      const res = await apiFetch('/api/payments/discounts/review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: day, discountingReceiptIds: [...selected], discountRates }) });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.detail || 'Could not save review.');
      toast('Daily payment classification finalised. Discounting receipts are now available in Invoices.'); await load(); onRefresh?.();
    } catch (error) { toast(error.message || 'Could not save review.', 'error'); }
    finally { setSaving(false); }
  };
  const reopen = async () => {
    if (reopenReason.trim().length < 5) { toast('Enter a reason of at least 5 characters.', 'error'); return; }
    if (!window.confirm(`Reopen the ${day} review?`)) return;
    setSaving(true);
    try {
      const res = await apiFetch('/api/payments/discounts/reopen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: day, reason: reopenReason }) });
      const payload = await res.json().catch(() => ({})); if (!res.ok) throw new Error(payload.detail || 'Could not reopen review.');
      setShowReopen(false); setReopenReason(''); toast('Review reopened.'); await load(); await loadUnassigned();
    } catch (error) { toast(error.message || 'Could not reopen review.', 'error'); } finally { setSaving(false); }
  };
  const finalized = data.review?.status === 'FINALIZED';
  const columns = useMemo(() => [
    { key: 'receiptDate', label: 'Date', type: 'date', value: r => r.receiptDate },
    { key: 'bank', label: 'Bank', type: 'text', value: r => r.bank || 'Unknown' },
    { key: 'utr', label: 'UTR / Narration', type: 'text', value: r => r.utr || '', search: r => r.particulars || '' },
    { key: 'customerName', label: 'Customer', type: 'text', value: r => r.customerName || 'Unmapped' },
    { key: 'amount', label: 'Credit amount', type: 'number', value: r => Number(r.amount || 0) },
    { key: 'discountRate', label: 'Discount rate', type: 'number', value: r => Number(r.discountRate || 0) },
    { key: 'decision', label: 'Decision', type: 'text', value: r => selected.has(r.id) ? 'Discounting' : 'Regular' },
  ], [selected]);
  const table = useColumnTable(data.rows || [], columns, { sort: { key: 'receiptDate', dir: 'desc' } });
  const visibleRows = table.rows.filter(r => (!quickSearch || [r.utr, r.particulars, r.customerName, r.bank].some(v => String(v || '').toLowerCase().includes(quickSearch.toLowerCase())))
    && (mappingFilter === 'all' || (mappingFilter === 'mapped' ? !!r.customerId : !r.customerId))
    && (decisionFilter === 'all' || (decisionFilter === 'discounting' ? selected.has(r.id) : decisionFilter === 'unassigned' ? selected.has(r.id) && !Number(r.voucherCount || 0) : !selected.has(r.id))));
  return <div className="flex flex-col gap-3">
    <div className="grid grid-cols-2 gap-2 xl:grid-cols-4">
      <Metric label="Eligible credits" value={data.summary?.count || 0}/><Metric label="Total credited" value={money(data.summary?.amount)}/><Metric label="Unmapped" value={`${data.summary?.unmappedCount || 0} · ${money(data.summary?.unmappedAmount)}`}/><Metric label="Discounting selected" value={selected.size}/>
    </div>
    {finalized && <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2"><div className="text-xs text-emerald-900">Discounting {data.review.discountingCount} · {money(data.review.discountingAmount)} <span className="mx-2">|</span> Regular {data.review.regularCount} · {money(data.review.regularAmount)}</div><button onClick={() => setShowReopen(v=>!v)} className="rounded-md border border-emerald-300 bg-white px-3 py-1.5 text-xs">Reopen / Edit</button></div>}
    {showReopen && <div className="flex gap-2 rounded-lg border bg-white p-2"><input value={reopenReason} onChange={e=>setReopenReason(e.target.value)} placeholder="Reason for reopening" className="min-w-0 flex-1 rounded-md border px-2 py-1.5 text-xs"/><button disabled={saving} onClick={reopen} className="rounded-md bg-slate-900 px-3 py-1.5 text-xs text-white">Confirm</button></div>}
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
        <input value={quickSearch} onChange={e=>setQuickSearch(e.target.value)} placeholder="Search UTR, narration, customer or bank…" className="min-w-[220px] flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] outline-none focus:border-blue-500" />
        <select value={mappingFilter} onChange={e=>setMappingFilter(e.target.value)} className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-[11px]"><option value="all">All customers</option><option value="mapped">Mapped</option><option value="unmapped">Unmapped</option></select>
        <select value={decisionFilter} onChange={e=>setDecisionFilter(e.target.value)} className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-[11px]"><option value="all">All decisions</option><option value="discounting">Discounting</option><option value="unassigned">Unassigned</option><option value="regular">Regular</option></select>
        <ActiveFilters table={table}/>
        <button type="button" onClick={exportVouchers} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100">↓ Export Discounting Vouchers</button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1000px] border-collapse text-left">
          <thead className="bg-slate-50 text-[10px] font-semibold uppercase tracking-wide text-slate-500"><tr>
            <th className="w-10 px-2 py-2">Select</th>
            <ColumnHeader table={table} column="receiptDate"/><ColumnHeader table={table} column="bank"/><ColumnHeader table={table} column="utr"/><ColumnHeader table={table} column="customerName"/><ColumnHeader table={table} column="amount"/><ColumnHeader table={table} column="discountRate"/><ColumnHeader table={table} column="decision"/>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {visibleRows.map(row => {
              const q = searches[row.id] ?? '';
              const filtered = customers.filter(c => !q || c.name.toLowerCase().includes(q.toLowerCase())).slice(0, 80);
              return <tr key={row.id} className="align-middle hover:bg-slate-50">
                <td className="px-2 py-2"><input type="checkbox" disabled={finalized || saving} checked={selected.has(row.id)} onChange={()=>toggle(row.id)} aria-label={`Mark ${row.id} as Discounting`} className="h-4 w-4 accent-blue-700"/></td>
                <td className="whitespace-nowrap px-2 py-2 text-[10px] text-slate-600">{row.receiptDate}</td>
                <td className="px-2 py-2 text-[10px] text-slate-700">{row.bank || 'Unknown'}</td>
                <td className="max-w-[200px] px-2 py-2"><div className="truncate text-[10px] font-semibold text-slate-800" title={row.utr || ''}>{row.utr || 'No UTR'}</div><div className="max-w-[200px] truncate text-[9px] text-slate-500" title={row.particulars}>{row.particulars}</div></td>
                <td className="min-w-[170px] px-2 py-2">{row.customerId ? <div className="max-w-[230px] truncate text-[10px] font-semibold text-slate-800" title={row.customerName || ''}>{row.customerName || 'Mapped customer'}</div> : <div className="relative" onFocus={loadCustomers}><div className="mb-0.5 text-[9px] font-medium text-amber-700">Unmapped</div><input value={q} onChange={e=>setSearches(prev=>({...prev,[row.id]:e.target.value}))} onFocus={()=>{setOpenCustomerRow(row.id);loadCustomers();}} onBlur={()=>setOpenCustomerRow(null)} disabled={finalized || saving} placeholder="Search customer master…" className="w-full rounded border border-slate-300 px-2 py-1 text-[10px] outline-none focus:border-blue-500"/>{!finalized && openCustomerRow===row.id && <div className="absolute z-30 mt-1 max-h-56 w-full overflow-auto rounded-md border border-slate-200 bg-white shadow-lg">{filtered.map(c=><button key={c.id} type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>assignCustomer(row,c)} className="block w-full px-2 py-1.5 text-left text-[10px] hover:bg-blue-50">{c.name}</button>)}{!filtered.length && <div className="p-2 text-[10px] text-slate-500">No customer found</div>}</div>}</div>}</td>
                <td className="whitespace-nowrap px-2 py-2 text-right text-[10px] font-semibold tabular-nums text-slate-800">{money(row.amount)}</td>
                <td className="px-2 py-2">{selected.has(row.id) ? <button type="button" onClick={()=>openVoucher(row)} className="text-[10px] font-semibold text-purple-700 underline">{Number(rates[row.id] || 0).toFixed(2)}% · Edit</button> : <span className="text-[10px] text-slate-400">—</span>}</td>
                <td className="px-2 py-2"><button type="button" disabled={finalized || saving} onClick={()=>toggle(row.id)} title={finalized ? 'Reopen the date to change this' : selected.has(row.id) ? 'Click to mark as Regular' : 'Click to mark as Discounting'} className={`inline-flex rounded-full px-2 py-1 text-[9px] font-medium enabled:hover:ring-1 enabled:hover:ring-purple-400 ${selected.has(row.id) ? 'bg-purple-100 text-purple-800' : 'bg-slate-100 text-slate-600'}`}>{selected.has(row.id) ? 'Discounting' : 'Regular'}</button>{selected.has(row.id) && <button type="button" onClick={()=>openVoucher(row)} className="ml-2 text-[9px] font-semibold text-blue-700 underline">Select invoices</button>}{selected.has(row.id) && !Number(row.voucherCount || 0) && <span className="mt-1 flex w-fit rounded-full bg-amber-100 px-2 py-1 text-[9px] font-medium text-amber-800">Unassigned</span>}</td>
              </tr>;
            })}
            {!loading && !visibleRows.length && <tr><td colSpan={8} className="p-8 text-center text-xs text-slate-500">No transactions match these filters.</td></tr>}
            {loading && <tr><td colSpan={8} className="p-6 text-center text-xs text-slate-500">Loading bank credits…</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
    {voucherReceipt && <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-3" role="dialog" aria-modal="true" aria-label="Select discounted invoices">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b px-4 py-3"><div><div className="text-sm font-bold text-slate-900">Discounting voucher · {voucherData?.customer || voucherReceipt.customerName}</div><div className="text-[10px] text-slate-500">{voucherReceipt.utr || voucherReceipt.bank} · Receipt ₹{money(voucherReceipt.amount)}</div></div><button type="button" onClick={()=>{setVoucherReceipt(null);setVoucherData(null);}} className="rounded-md border px-2 py-1 text-xs">Close</button></div>
        <div className="flex flex-wrap items-center gap-3 border-b bg-slate-50 px-4 py-2"><label className="text-[11px] font-semibold">Discounting rate (% p.a.) <input type="number" min="0" max="100" step="0.01" value={voucherRate} onChange={e=>setVoucherRate(e.target.value)} className="ml-2 w-24 rounded border bg-white px-2 py-1 text-right text-xs"/></label><span className="text-[10px] text-slate-500">Applied to each selected invoice for days paid early.</span><span className="ml-auto text-[10px] font-semibold">{voucherSelected.size} invoices selected</span></div>
        <div className="min-h-0 flex-1 overflow-auto">{voucherLoading ? <div className="p-8 text-center text-xs text-slate-500">Loading invoices…</div> : <table className="w-full text-left text-[11px]"><thead className="sticky top-0 bg-slate-100 text-[10px] uppercase text-slate-600"><tr><th className="p-2">Select</th><th className="p-2">Invoice</th><th className="p-2">Invoice date</th><th className="p-2">Due date</th><th className="p-2 text-right">Outstanding</th><th className="p-2 text-right">Taxable value</th></tr></thead><tbody className="divide-y">{(voucherData?.invoices || []).map(inv=><tr key={inv.invoiceId} className="hover:bg-blue-50"><td className="p-2"><input type="checkbox" checked={voucherSelected.has(inv.invoiceId)} onChange={()=>setVoucherSelected(prev=>{const next=new Set(prev);next.has(inv.invoiceId)?next.delete(inv.invoiceId):next.add(inv.invoiceId);return next;})} className="h-4 w-4 accent-blue-700"/></td><td className="p-2 font-semibold">{inv.invoiceNumber}</td><td className="p-2">{inv.invoiceDate || '—'}</td><td className="p-2">{inv.dueDate || '—'}</td><td className="p-2 text-right">{money(inv.outstanding)}</td><td className="p-2 text-right">{inv.taxableValue == null ? 'Not provided' : money(inv.taxableValue)}</td></tr>)}</tbody></table>}{!voucherLoading && !(voucherData?.invoices || []).length && <div className="p-8 text-center text-xs text-slate-500">No open invoices found for this customer.</div>}</div>
        <div className="flex justify-end gap-2 border-t bg-slate-50 px-4 py-3"><button type="button" onClick={()=>{setVoucherReceipt(null);setVoucherData(null);}} className="rounded-md border bg-white px-3 py-2 text-xs">Cancel</button><button type="button" disabled={voucherLoading || saving || !voucherSelected.size} onClick={saveVoucher} className="rounded-md bg-blue-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">Save discounted invoices</button></div>
      </div>
    </div>}
    <div className="overflow-hidden rounded-lg border border-amber-200 bg-white">
      <div className="border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">Unassigned discounting payments (all dates) · {unassigned.length} · {money(unassigned.reduce((s,r)=>s+Number(r.amount||0),0))}</div>
      <div className="max-h-72 overflow-auto">
        <table className="w-full min-w-[760px] border-collapse text-left text-[10px]">
          <thead className="sticky top-0 bg-slate-50 font-semibold uppercase tracking-wide text-slate-500"><tr><th className="px-2 py-2">Date</th><th className="px-2 py-2">Bank</th><th className="px-2 py-2">UTR / Narration</th><th className="px-2 py-2">Customer</th><th className="px-2 py-2 text-right">Credit amount</th><th className="px-2 py-2">Category</th><th className="px-2 py-2">Action</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {unassigned.map(row => <tr key={row.id} className="hover:bg-slate-50">
              <td className="whitespace-nowrap px-2 py-2">{row.receiptDate}</td>
              <td className="px-2 py-2">{row.bank || 'Unknown'}</td>
              <td className="max-w-[260px] px-2 py-2"><div className="truncate font-semibold" title={row.utr || ''}>{row.utr || 'No UTR'}</div><div className="truncate text-[9px] text-slate-500" title={row.particulars}>{row.particulars}</div></td>
              <td className="px-2 py-2 font-semibold">{row.customerName || 'Unmapped'}</td>
              <td className="whitespace-nowrap px-2 py-2 text-right font-semibold tabular-nums">{money(row.amount)}</td>
              <td className="px-2 py-2"><span className="inline-flex rounded-full bg-amber-100 px-2 py-1 text-[9px] font-medium text-amber-800">Unassigned</span></td>
              <td className="whitespace-nowrap px-2 py-2"><button type="button" onClick={()=>openVoucher(row)} className="font-semibold text-blue-700 underline">Assign rate &amp; invoices</button></td>
            </tr>)}
            {!unassigned.length && <tr><td colSpan={7} className="p-4 text-center text-slate-500">No discounting payments are waiting for invoices.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
    <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-md"><div className="text-xs"><strong>{totals.discountCount}</strong> Discounting · {money(totals.discountAmount)} <span className="mx-2 text-slate-300">|</span> <strong>{totals.regularCount}</strong> Regular · {money(totals.regularAmount)}</div>{!finalized ? <button disabled={saving||loading} onClick={save} className="rounded-md bg-blue-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{saving?'Saving…':'Double-check & Finalise date'}</button> : <span className="text-xs font-medium text-emerald-700">Date finalised</span>}</div>
  </div>;
}
function Metric({label,value}) { return <div className="rounded-lg border border-slate-200 bg-white px-3 py-2"><div className="text-[10px] text-slate-500">{label}</div><div className="mt-0.5 text-base font-semibold text-slate-900 tabular-nums">{value}</div></div>; }
