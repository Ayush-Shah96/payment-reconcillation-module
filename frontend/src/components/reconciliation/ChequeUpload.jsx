'use client';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';

const inr = value => Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const day = value => (value ? value.split('-').reverse().join('-') : '—');
const STATUS = {
    MATCHED: ['Matched to a credit', 'text-green-700'],
    WAITING: ['Waiting for the credit', 'text-amber-700'],
    CUSTOMER_NOT_FOUND: ['Customer name not found', 'text-red-700'],
};

export default function ChequeUpload() {
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');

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
            setMessage(`${json.read} cheque entries read, ${json.added} new, ${json.newlyMatched} matched to bank credits now. ${skipped}`);
        } catch (err) { setError(err.message); }
        finally { setBusy(false); }
    }

    async function clearWaiting() {
        if (!window.confirm('Remove every cheque entry that is not matched to a bank credit?')) return;
        setError(''); setMessage('');
        try {
            const json = await request({ method: 'DELETE' }, 'Could not remove the entries');
            setData(json);
            setMessage(`${json.removed} unmatched entries removed.`);
        } catch (err) { setError(err.message); }
    }

    return (<div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm p-5">
      <h3 className="font-semibold text-[13px] text-gray-900 mb-1">Cheque Entries</h3>
      <p className="text-[12px] text-gray-500 mb-3">A cheque credit often shows only a number on the bank statement. Upload the cheques here so the customer is filled in. Use a sheet with the headings <strong>Cheque No, Customer, Amount</strong> (optional: Date, Bank, Invoice No), or the Bank Book export from your accounting system, from which the 6-digit cheque entries are taken. A cheque never marks an invoice paid; the salesman still confirms it.</p>
      <input type="file" multiple accept=".csv,.xls,.xlsx,.xlsm" onChange={upload} className="hidden" id="cheque-upload" />
      <label htmlFor="cheque-upload" className={`inline-flex px-4 py-2 rounded-lg bg-[#1b4f99] hover:bg-[#163d80] text-white text-[12px] font-semibold shadow-sm cursor-pointer ${busy ? 'opacity-60 pointer-events-none' : ''}`}>
        {busy ? 'Reading cheques…' : 'Upload cheque entries'}
      </label>
      {error && <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{error}</div>}
      {message && <div role="status" className="mt-3 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-[12px] text-green-800">{message}</div>}
      {data?.total > 0 && (<>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
          <span><strong>{data.total}</strong> cheques</span>
          <span className="text-green-700">{data.matched} matched</span>
          <span className="text-amber-700">{data.waiting} waiting</span>
          {data.customerNotFound > 0 && <span className="text-red-700">{data.customerNotFound} with an unknown customer name</span>}
          {data.total > data.matched && <button type="button" onClick={clearWaiting} className="ml-auto text-[11px] font-semibold text-[#1b4f99] underline">Remove unmatched entries</button>}
        </div>
        <div className="mt-2 max-h-[320px] overflow-auto">
          <table className="min-w-full text-[11.5px]">
            <thead className="sticky top-0 bg-white text-left text-gray-500"><tr>{['Cheque No', 'Date', 'Customer', 'Amount', 'Bank', 'Status'].map(h => <th key={h} className="py-1 pr-3 font-semibold">{h}</th>)}</tr></thead>
            <tbody>{data.entries.map((e, i) => (<tr key={`${e.chequeNo}-${e.customerName}-${i}`} className="border-t border-[#f0efe9]">
              <td className="py-1 pr-3 font-mono">{e.chequeNo}</td>
              <td className="py-1 pr-3 whitespace-nowrap">{day(e.date)}</td>
              <td className="py-1 pr-3">{e.customerName}</td>
              <td className="py-1 pr-3 tabular-nums">{inr(e.amount)}</td>
              <td className="py-1 pr-3">{e.creditBank || e.bank || '—'}</td>
              <td className={`py-1 whitespace-nowrap font-semibold ${STATUS[e.status][1]}`}>{STATUS[e.status][0]}{e.creditDate ? ` · ${day(e.creditDate)}` : ''}</td>
            </tr>))}</tbody>
          </table>
        </div>
      </>)}
    </div>);
}
