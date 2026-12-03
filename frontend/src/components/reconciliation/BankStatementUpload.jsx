'use client';
import { useRef, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';

function inr(value) {
    const n = Number(value || 0);
    return '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 0 });
}

export default function BankStatementUpload() {
    const fileRef = useRef(null);
    const [uploading, setUploading] = useState(false);
    const [report, setReport] = useState(null);
    const [error, setError] = useState('');

    async function upload(event) {
        const file = event.target.files?.[0];
        if (!file) return;
        setUploading(true);
        setError('');
        setReport(null);
        try {
            const fd = new FormData();
            fd.append('file', file);
            const res = await apiFetch('/api/reconciliation/upload', { method: 'POST', body: fd });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json.detail || `Upload failed (${res.status})`);
            setReport(json.summary);
        } catch (err) {
            setError(err?.message || 'Upload failed.');
        } finally {
            setUploading(false);
            if (fileRef.current) fileRef.current.value = '';
        }
    }

    return (<div className="flex flex-col gap-3 max-w-[640px]">
      <div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm p-5">
        <h3 className="font-semibold text-[13px] text-gray-900 mb-1">Bank Statements</h3>
        <p className="text-[12px] text-gray-500 mb-4">Upload the bank account statement (.xlsx, .xls or .csv) with Date, Particulars and AMT columns. Credits are imported to the Reconcillation page, where each company's receipts can be matched to invoices.</p>
        <input ref={fileRef} type="file" accept=".xlsx,.xlsm,.xls,.csv" onChange={upload} className="hidden" id="bank-statement-upload" />
        <label htmlFor="bank-statement-upload"
          className={`inline-flex px-4 py-2 rounded-lg bg-[#1b4f99] hover:bg-[#163d80] text-white text-[12px] font-semibold shadow-sm cursor-pointer ${uploading ? 'opacity-60 pointer-events-none' : ''}`}>
          {uploading ? 'Reading statement…' : 'Upload bank statement'}
        </label>
        {error && <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{error}</div>}
        {report && (<div role="status" className="mt-3 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-[12px] text-green-800 flex flex-col gap-0.5">
          <span className="font-semibold">{report.filename}: {report.imported} receipts imported, {report.alreadyPresent} already present.</span>
          <span>Total in file {inr(report.sourceTotal)} · imported {inr(report.importedTotal)} · company name found on {report.companyNamesFound} of {report.receiptRows} rows · matched to a customer: {report.matchedToCustomer}, not matched: {report.unmatchedToCustomer}.</span>
        </div>)}
      </div>
    </div>);
}
