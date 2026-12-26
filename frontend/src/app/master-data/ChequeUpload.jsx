'use client';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/shared/apiFetch';
import { useCanUploadAccounts } from '@/lib/shared/useCanUpload';

const inr = value => Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const day = value => (value ? value.split('-').reverse().join('-') : '—');
const STATUS = {
    MATCHED: ['Matched to a credit', 'text-green-700'],
    WAITING: ['Waiting for the credit', 'text-amber-700'],
    CUSTOMER_NOT_FOUND: ['Customer name not found', 'text-red-700'],
    UPCOMING: ['PDC · to be banked', 'text-sky-700'],
    DUE: ['PDC · due, not yet credited', 'text-orange-700'],
};
const TYPE = { DEPOSIT: 'Direct deposit', PDC: 'PDC' };
const dueText = n => (n === null || n === undefined ? '' : n > 0 ? ` · in ${n} day${n === 1 ? '' : 's'}` : n === 0 ? ' · today' : ` · ${-n} day${n === -1 ? '' : 's'} overdue`);

export default function ChequeUpload() {
    const canUpload = useCanUploadAccounts();
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const [manual, setManual] = useState(false);
    const [view, setView] = useState('ALL');
    const [pdcPopup, setPdcPopup] = useState(false);
    const [pdcForm, setPdcForm] = useState({ type: 'PDC', chequeNo: '', customer: '', amount: '', date: '', bank: '', invoices: '', notes: '' });
    const [form, setForm] = useState({ type: 'DEPOSIT', chequeNo: '', customer: '', amount: '', date: '', bank: '', invoices: '' });

    async function request(options, fallback) {
        const res = await apiFetch('/api/reconciliation/upload/cheques', options);
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.detail || `${fallback} (${res.status})`);
        return json;
    }
    useEffect(() => {
        request({ cache: 'no-store' }, 'Could not load the cheque register').then(setData).catch(err => setError(err.message));
    }, []);

    async function upload(event) {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        if (!files.length) return;
        setBusy(true); setError(''); setMessage('');
        try {
            const body = new FormData();
            files.forEach(file => body.append('files', file));
            const json = await request({ method: 'POST', body }, 'Upload failed');
            setData(json);
            const skipped = json.files.filter(f => f.message).map(f => `${f.file}: ${f.message}`).join(' ');
            setMessage(`${json.read} cheque entries read (${json.readDeposit} direct deposit, ${json.readPdc} PDC), ${json.added} new, ${json.newlyMatched} matched to bank credits now. ${json.pdcWithoutDate ? `${json.pdcWithoutDate} PDC rows have no cheque date, so they show as due. ` : ''}${skipped}`);
        } catch (err) { setError(err.message); }
        finally { setBusy(false); }
    }

    async function addManual(event) {
        event.preventDefault();
        setBusy(true); setError(''); setMessage('');
        try {
            const json = await request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) }, 'Could not add the cheque');
            setData(json);
            const where = json.status === 'MATCHED' ? 'and matched to a bank credit' : json.status === 'CUSTOMER_NOT_FOUND' ? 'but the customer name was not found in your customers' : json.status === 'UPCOMING' ? 'as a post-dated cheque to be banked on its date' : 'and is waiting for the bank credit';
            setMessage(json.added ? `Cheque ${form.chequeNo} added ${where}.` : `Cheque ${form.chequeNo} was already in the register and has been updated ${where}.`);
            setForm({ type: form.type, chequeNo: '', customer: '', amount: '', date: '', bank: '', invoices: '' });
        } catch (err) { setError(err.message); }
        finally { setBusy(false); }
    }
    const field = (key, label, props = {}) => (<label className="block text-[10.5px] font-semibold text-gray-500">{label}
        <input value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value })} className="mt-1 w-full rounded-lg border border-[#d5d9e2] px-2.5 py-1.5 text-[12.5px] font-normal text-gray-900 focus:border-[#1b4f99] focus:outline-none" {...props} /></label>);

    async function clearWaiting(kind) {
        const what = kind === 'pdc' ? 'post-dated cheque' : kind === 'deposit' ? 'direct deposit cheque' : 'cheque';
        if (!window.confirm(`Remove every ${what} entry that is not matched to a bank credit?`)) return;
        setError(''); setMessage('');
        try {
            const res = await apiFetch(`/api/reconciliation/upload/cheques?type=${kind}`, { method: 'DELETE' });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json.detail || `Could not remove the entries (${res.status})`);
            setData(json);
            setMessage(`${json.removed} unmatched entries removed.`);
        } catch (err) { setError(err.message); }
    }

    return (<div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm p-5">
      <h3 className="font-semibold text-[13px] text-gray-900 mb-1">Cheque Entries</h3>
      <p className="text-[12px] text-gray-500 mb-3 max-w-3xl">A cheque credit often shows only a number on the bank statement. Upload the cheques here so the customer is filled in. Use a sheet with the headings <strong>Cheque No, Customer, Amount</strong> (optional: <strong>Type</strong>, Date, Bank, Invoice No), or the Bank Book export from your accounting system, from which the 6-digit cheque entries are taken. A cheque never marks an invoice paid; the salesman still confirms it.</p>
      <p className="text-[12px] text-gray-500 mb-3 max-w-3xl"><strong>Direct deposit</strong> = banked now by the customer or our accounts team; the credit is expected within days. <strong>PDC</strong> = post-dated cheque kept in hand and banked on its date: it shows as <em>to be banked</em> until that date, then <em>due</em>, and is matched when the credit arrives. Put <strong>Direct Deposit</strong> or <strong>PDC</strong> in the Type column. Without a Type column, a sheet or file named PDC is taken as PDC, and otherwise a cheque dated in the future is a PDC.</p>
      {canUpload && <input type="file" multiple accept=".csv,.xls,.xlsx,.xlsm" onChange={upload} className="hidden" id="cheque-upload" />}
      {canUpload && <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="cheque-upload" className={`inline-flex px-4 py-2 rounded-lg bg-[#1b4f99] hover:bg-[#163d80] text-white text-[12px] font-semibold shadow-sm cursor-pointer ${busy ? 'opacity-60 pointer-events-none' : ''}`}>
          {busy ? 'Working…' : 'Upload Excel / CSV'}
        </label>
        <button type="button" onClick={() => setManual(m => !m)} className={`px-4 py-2 rounded-lg border text-[12px] font-semibold ${manual ? 'border-[#1b4f99] bg-[#f0f5fc] text-[#1b4f99]' : 'border-[#d5d9e2] text-gray-700 hover:bg-[#f6f7fa]'}`}>+ Manual entry</button>
        <button type="button" onClick={() => { setPdcForm({ type: 'PDC', chequeNo: '', customer: '', amount: '', date: '', bank: '', invoices: '', notes: '' }); setPdcPopup(true); }} className="px-4 py-2 rounded-lg border border-[#e8a33d] bg-[#fffbf0] text-[#8a5a10] text-[12px] font-semibold hover:bg-[#fef3c7]">+ Add PDC</button>
      </div>}
      {manual && (<form onSubmit={addManual} className="mt-3 grid grid-cols-1 gap-3 rounded-xl border border-[#e0ddd4] bg-[#fafaf7] p-4 sm:grid-cols-2 lg:grid-cols-3">
        <label className="block text-[10.5px] font-semibold text-gray-500">Type
          <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })} className="mt-1 w-full rounded-lg border border-[#d5d9e2] px-2.5 py-1.5 text-[12.5px] font-normal text-gray-900 focus:border-[#1b4f99] focus:outline-none">
            <option value="DEPOSIT">Direct deposit (banked now)</option><option value="PDC">PDC (post-dated, banked later)</option></select></label>
        {field('chequeNo', 'Cheque number *', { required: true, inputMode: 'numeric', placeholder: 'e.g. 008539' })}
        {field('customer', 'Customer *', { required: true, placeholder: 'As in your customer list' })}
        {field('amount', 'Amount (₹) *', { required: true, inputMode: 'decimal', placeholder: '125000' })}
        {field('date', form.type === 'PDC' ? 'Cheque date * (when it can be banked)' : 'Cheque / deposit date', { type: 'date', required: form.type === 'PDC' })}
        {field('bank', 'Deposit bank', { placeholder: 'Kotak, ICICI, HSBC, RBL, Yes' })}
        {field('invoices', 'Invoice numbers', { placeholder: 'Optional, separated by commas' })}
        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-3">
          <button type="submit" disabled={busy} className="rounded-lg bg-[#1b4f99] px-4 py-2 text-[12px] font-semibold text-white disabled:opacity-60">Add cheque</button>
          <button type="button" onClick={() => setManual(false)} className="rounded-lg border border-[#d5d9e2] px-4 py-2 text-[12px] text-gray-600">Close</button>
          <span className="text-[11px] text-gray-500">It is matched to a bank credit the same way as an uploaded row.</span>
        </div>
      </form>)}
      {error && <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{error}</div>}
      {message && <div role="status" className="mt-3 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-[12px] text-green-800">{message}</div>}
      {data?.total > 0 && (<>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
          <span><strong>{data.total}</strong> cheques</span>
          <span className="text-green-700">{data.matched} matched</span>
          <span className="text-amber-700">{data.waiting} direct deposits waiting{data.waitingAmount ? ` (₹${inr(data.waitingAmount)})` : ''}</span>
          <span className="text-sky-700">{data.pdcUpcoming} PDC to be banked{data.pdcUpcomingAmount ? ` (₹${inr(data.pdcUpcomingAmount)})` : ''}</span>
          <span className="text-orange-700">{data.pdcDue} PDC due{data.pdcDueAmount ? ` (₹${inr(data.pdcDueAmount)})` : ''}</span>
          {data.customerNotFound > 0 && <span className="text-red-700">{data.customerNotFound} with an unknown customer name</span>}
          {canUpload && data.total > data.matched && <span className="ml-auto flex gap-3">
            <button type="button" onClick={() => clearWaiting('deposit')} className="text-[11px] font-semibold text-[#1b4f99] underline">Remove unmatched deposits</button>
            <button type="button" onClick={() => clearWaiting('pdc')} className="text-[11px] font-semibold text-[#1b4f99] underline">Remove unmatched PDCs</button>
          </span>}
        </div>
        <div className="mt-2 flex gap-1.5 text-[11.5px]">
          {[['ALL', 'All'], ['DEPOSIT', 'Direct deposit'], ['PDC', 'PDC']].map(([k, label]) => (
            <button key={k} type="button" onClick={() => setView(k)} className={`rounded-full border px-3 py-1 font-semibold ${view === k ? 'border-[#1b4f99] bg-[#f0f5fc] text-[#1b4f99]' : 'border-[#d5d9e2] text-gray-600 hover:bg-[#f6f7fa]'}`}>{label}</button>))}
        </div>
        <div className="mt-2 max-h-[320px] overflow-auto">
          <table className="min-w-full text-[11.5px]">
            <thead className="sticky top-0 bg-white text-left text-gray-500"><tr>{['Cheque No', 'Type', 'Date', 'Customer', 'Amount', 'Bank', 'Status'].map(h => <th key={h} className="py-1 pr-3 font-semibold">{h}</th>)}</tr></thead>
            <tbody>{data.entries.filter(e => view === 'ALL' || e.type === view).map((e, i) => (<tr key={`${e.chequeNo}-${e.customerName}-${i}`} className="border-t border-[#f0efe9]">
              <td className="py-1 pr-3 font-mono">{e.chequeNo}</td>
              <td className="py-1 pr-3 whitespace-nowrap">{TYPE[e.type] || e.type}</td>
              <td className="py-1 pr-3 whitespace-nowrap">{day(e.date)}</td>
              <td className="py-1 pr-3">{e.customerName}</td>
              <td className="py-1 pr-3 tabular-nums">{inr(e.amount)}</td>
              <td className="py-1 pr-3">{e.creditBank || e.bank || '—'}</td>
              <td className={`py-1 whitespace-nowrap font-semibold ${STATUS[e.status][1]}`}>{STATUS[e.status][0]}{e.creditDate ? ` · ${day(e.creditDate)}` : dueText(e.daysToDue)}</td>
            </tr>))}</tbody>
          </table>
        </div>
      </>)}
      {/* PDC Popup */}
      {pdcPopup && (<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setPdcPopup(false)}>
        <div className="bg-white rounded-2xl shadow-xl p-6 w-full max-w-lg mx-4" onClick={e => e.stopPropagation()}>
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-[14px] text-gray-900">Add Post-Dated Cheque</h3>
            <button onClick={() => setPdcPopup(false)} className="text-gray-400 hover:text-gray-600 text-xl leading-none">×</button>
          </div>
          <form onSubmit={async e => {
            e.preventDefault();
            setBusy(true); setError(''); setMessage('');
            try {
              const res = await apiFetch('/api/reconciliation/upload/cheques', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ ...pdcForm, type: 'PDC' }) });
              const json = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(json.detail || 'Could not add the cheque');
              setData(json);
              setMessage(`PDC cheque ${pdcForm.chequeNo} added.`);
              setPdcPopup(false);
            } catch(err) { setError(err.message); } finally { setBusy(false); }
          }} className="grid grid-cols-2 gap-3">
            <label className="block text-[10.5px] font-semibold text-gray-500 col-span-2">Customer name *
              <input required value={pdcForm.customer} onChange={e => setPdcForm(f => ({...f, customer: e.target.value}))} placeholder="As in your customer list" className="mt-1 w-full rounded-lg border border-[#d5d9e2] px-2.5 py-1.5 text-[12.5px] font-normal text-gray-900 focus:border-[#1b4f99] focus:outline-none"/></label>
            <label className="block text-[10.5px] font-semibold text-gray-500">Cheque number *
              <input required value={pdcForm.chequeNo} onChange={e => setPdcForm(f => ({...f, chequeNo: e.target.value}))} placeholder="e.g. 008539" inputMode="numeric" className="mt-1 w-full rounded-lg border border-[#d5d9e2] px-2.5 py-1.5 text-[12.5px] font-normal text-gray-900 focus:border-[#1b4f99] focus:outline-none"/></label>
            <label className="block text-[10.5px] font-semibold text-gray-500">Amount (₹) *
              <input required value={pdcForm.amount} onChange={e => setPdcForm(f => ({...f, amount: e.target.value}))} placeholder="125000" inputMode="decimal" className="mt-1 w-full rounded-lg border border-[#d5d9e2] px-2.5 py-1.5 text-[12.5px] font-normal text-gray-900 focus:border-[#1b4f99] focus:outline-none"/></label>
            <label className="block text-[10.5px] font-semibold text-gray-500">Cheque date * (when to bank it)
              <input required type="date" value={pdcForm.date} onChange={e => setPdcForm(f => ({...f, date: e.target.value}))} className="mt-1 w-full rounded-lg border border-[#d5d9e2] px-2.5 py-1.5 text-[12.5px] font-normal text-gray-900 focus:border-[#1b4f99] focus:outline-none"/></label>
            <label className="block text-[10.5px] font-semibold text-gray-500">Deposit bank
              <input value={pdcForm.bank} onChange={e => setPdcForm(f => ({...f, bank: e.target.value}))} placeholder="Kotak, ICICI, RBL…" className="mt-1 w-full rounded-lg border border-[#d5d9e2] px-2.5 py-1.5 text-[12.5px] font-normal text-gray-900 focus:border-[#1b4f99] focus:outline-none"/></label>
            <label className="block text-[10.5px] font-semibold text-gray-500 col-span-2">Invoice numbers (optional)
              <input value={pdcForm.invoices} onChange={e => setPdcForm(f => ({...f, invoices: e.target.value}))} placeholder="e.g. M06489, M06501 — for future payment matching" className="mt-1 w-full rounded-lg border border-[#d5d9e2] px-2.5 py-1.5 text-[12.5px] font-normal text-gray-900 focus:border-[#1b4f99] focus:outline-none"/></label>
            <p className="col-span-2 text-[11px] text-[#8a5a10] bg-[#fffbf0] border border-[#fde68a] rounded-lg px-3 py-2">This PDC will show as <b>Upcoming</b> until its date, then <b>Due</b>. When the bank credit arrives, the system matches it automatically.</p>
            <div className="col-span-2 flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setPdcPopup(false)} className="px-4 py-2 rounded-lg border border-[#d5d9e2] text-[12px] text-gray-600">Cancel</button>
              <button type="submit" disabled={busy} className="px-4 py-2 rounded-lg bg-[#e8a33d] hover:bg-[#d4912a] text-white text-[12px] font-semibold disabled:opacity-60">{busy ? 'Adding…' : 'Add PDC'}</button>
            </div>
          </form>
        </div>
      </div>)}
    </div>);
}
