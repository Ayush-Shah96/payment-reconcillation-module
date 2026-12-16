'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@/lib/toast';
import { useNavAccess } from '@/components/layout/NavAccess';
import MoreMenu from './MoreMenu';

const COLUMNS = {
    outstanding: [
        { col: 'Customer Name', req: 'Required' },
        { col: 'Invoice No', req: 'Required' },
        { col: 'Invoice Amount', req: 'Optional' },
        { col: 'Outstanding Amount', req: 'Optional' },
        { col: 'Invoice Date', req: 'Optional' },
        { col: 'Due Date', req: 'Optional' },
        { col: 'Credit Period', req: 'Optional' },
        { col: 'Days Overdue', req: 'Optional' },
        { col: 'Email', req: 'Optional' },
        { col: 'Phone', req: 'Optional' },
        { col: 'Credit Limit', req: 'Optional' },
        { col: 'Original Credit Limit', req: 'Optional' },
        { col: 'Shortage / Deduction?', req: 'Optional' },
    ],
};
function getSampleValue(col, row) {
    const c = col.toLowerCase();
    if (c.includes('customer'))
        return row === 1 ? 'ABC Pvt Ltd' : 'XYZ Industries';
    if (c.includes('invoice no'))
        return row === 1 ? 'INV-2024-001' : 'INV-2024-002';
    if (c.includes('invoice amount'))
        return row === 1 ? '100000' : '75000';
    if (c.includes('outstanding'))
        return row === 1 ? '50000' : '75000';
    if (c.includes('invoice date'))
        return row === 1 ? '01/01/2024' : '15/01/2024';
    if (c.includes('due date'))
        return row === 1 ? '31/01/2024' : '15/02/2024';
    if (c.includes('credit period'))
        return '30';
    if (c.includes('days overdue'))
        return row === 1 ? '15' : '0';
    if (c.includes('email'))
        return row === 1 ? 'accounts@abc.com' : 'billing@xyz.com';
    if (c.includes('phone'))
        return row === 1 ? '9876543210' : '9123456789';
    if (c.includes('original credit limit'))
        return row === 1 ? '400000' : '250000';
    if (c.includes('credit limit'))
        return row === 1 ? '500000' : '300000';
    return '';
}
function uploadWithProgress(url, formData, onProgress) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', url);
        // This app authenticates API requests with a bearer token in localStorage.
        // XMLHttpRequest does not pass through the fetch() compatibility shim,
        // so it must attach the token explicitly or /api/upload returns 401.
        try {
            const token = window.localStorage.getItem('collections_access_token');
            if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        } catch {
            // Let the API return its normal 401 if browser storage is unavailable.
        }
        xhr.withCredentials = true;
        xhr.upload.onprogress = (event) => {
            if (event.lengthComputable) onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        };
        xhr.onload = () => {
            let data = {};
            try { data = xhr.responseText ? JSON.parse(xhr.responseText) : {}; }
            catch { data = { detail: xhr.responseText || 'The server returned an unreadable response.' }; }
            if (xhr.status >= 200 && xhr.status < 300) resolve({ ok: true, data });
            else reject(new Error(data.detail || data.error || `Upload failed (HTTP ${xhr.status})`));
        };
        xhr.onerror = () => reject(new Error('Network error while uploading. Check that the backend is running and reachable.'));
        xhr.onabort = () => reject(new Error('Upload was cancelled.'));
        xhr.ontimeout = () => reject(new Error('Upload timed out. Please retry; do not refresh while the upload is processing.'));
        // Allow large workbooks to finish parsing and importing after transfer completes.
        xhr.timeout = 0;
        xhr.send(formData);
    });
}

const rupees = value => (value == null ? '—' : `${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`);
const dayOf = value => (value ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const timeOf = value => (value ? new Date(value).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');

async function downloadSample() {
  const XLSX = await import('xlsx');
                const cols = COLUMNS.outstanding;
                const headers = cols.map(c => c.col);
                const sampleRows = [
                    Object.fromEntries(headers.map(h => [h, getSampleValue(h, 1)])),
                    Object.fromEntries(headers.map(h => [h, getSampleValue(h, 2)])),
                ];
                const ws = XLSX.utils.json_to_sheet(sampleRows);
                const wb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(wb, ws, 'Sample Outstanding');
                XLSX.writeFile(wb, 'Sample_Outstanding_Invoices.xlsx');
}

/** Master Data > Outstanding Invoices: upload the file, and the history of files uploaded. */
export default function OutstandingTab() {
  const [upload, setUpload] = useState({ uploading: false, progress: 0, result: null, error: '' });
  const [history, setHistory] = useState({ loading: true, rows: [], error: '' });
  const [search, setSearch] = useState('');
  const [hideNegative, setHideNegative] = useState(true);
  const fileRef = useRef(null);
  const { toast } = useToast();
  const { canAccess } = useNavAccess();

  const loadHistory = useCallback(async () => {
    setHistory(h => ({ ...h, loading: true, error: '' }));
    try {
      const response = await fetch('/api/upload/history', { cache: 'no-store' });
      if (!response.ok) throw new Error(`Could not load the upload history (${response.status})`);
      setHistory({ loading: false, rows: (await response.json()).uploads || [], error: '' });
    } catch (e) { setHistory({ loading: false, rows: [], error: e.message }); }
  }, []);
  useEffect(() => { loadHistory(); }, [loadHistory]);
  useEffect(() => {
    fetch('/api/settings').then(r => r.json()).then(s => setHideNegative(s.hide_negative_invoices ? s.hide_negative_invoices !== 'false' : true)).catch(() => { });
  }, []);

  async function toggleHideNegative(next) {
    setHideNegative(next);
    try {
      const response = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hide_negative_invoices: next ? 'true' : 'false' }) });
      if (!response.ok) throw new Error('save failed');
      toast(next ? 'Negative-amount invoices will be hidden' : 'Negative-amount invoices will be shown');
    } catch { setHideNegative(!next); toast('Failed to save setting', 'error'); }
  }

  async function handleFile(file) {
    if (!file || upload.uploading) return;
    const reject = error => setUpload({ uploading: false, progress: 0, result: null, error });
    if (!/\.(xlsx|xlsm|xls|csv)$/i.test(file.name)) return reject('Only .xlsx, .xlsm, .xls, and .csv files are supported');
    if (file.size < 50) return reject('File appears to be empty.');
    setUpload({ uploading: true, progress: 0, result: null, error: '' });
    const body = new FormData();
    body.append('file', file);
    try {
      const { data } = await uploadWithProgress('/api/upload', body, progress => setUpload(s => ({ ...s, progress })));
      setUpload({ uploading: false, progress: 100, result: data, error: '' });
      toast(`Upload complete — ${data.imported || 0} imported, ${data.skipped || 0} skipped`);
      loadHistory();
    } catch (e) { reject(e.message || 'Upload failed. Check the backend terminal for details.'); }
  }

  const q = search.trim().toLowerCase();
  const rows = history.rows.filter(r => !q || `${r.filename} ${r.uploadedBy || ''} ${dayOf(r.asOn)}`.toLowerCase().includes(q));
  async function exportHistory() {
    const { exportToExcel } = await import('@/lib/excel');
    exportToExcel(rows.map(r => ({ 'As On': String(r.asOn).slice(0, 10), 'File': r.filename, 'Uploaded At': timeOf(r.uploadedAt), 'Uploaded By': r.uploadedBy || '',
      'Rows Imported': r.rowCount, 'Customers': r.customers ?? '', 'Open Invoices': r.openInvoices ?? '', 'Total Outstanding': r.outstanding ?? '', 'Overdue': r.overdue ?? '', 'Change': r.change ?? '' })), 'Upload_History', 'Upload History');
  }

  const th = 'px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-500 bg-[#f3f4f7] whitespace-nowrap';
  const result = upload.result;
  const card = 'rounded-xl border border-[#e0e4ec] bg-white p-3';
  const uploading = upload.uploading;
  return <div className="flex flex-col lg:flex-row gap-3 flex-1 min-h-0 overflow-y-auto lg:overflow-hidden">
    <div className="flex flex-col gap-3 shrink-0 lg:w-[360px] lg:min-h-0 lg:overflow-y-auto">
      <div className={card}>
        <h3 className="text-[13px] font-semibold text-gray-900 mb-2">Upload outstanding invoices</h3>
        <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading}
          onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); handleFile(e.dataTransfer.files[0]); }}
          className="w-full rounded-xl border-2 border-dashed border-[#c3cad8] px-4 py-7 text-center hover:border-[#1b4f99] hover:bg-[#f6f8fc] disabled:opacity-70">
          <span className="block text-[13px] font-semibold text-[#1b4f99]">{uploading ? (upload.progress >= 99 ? 'Importing rows…' : `Uploading… ${upload.progress}%`) : 'Drag & drop or click to browse'}</span>
          <span className="mt-1 block text-[11px] text-gray-400">.xlsx, .xlsm, .xls, .csv</span>
        </button>
        <input ref={fileRef} type="file" accept=".xlsx,.xlsm,.xls,.csv" className="hidden" onChange={e => { handleFile(e.target.files?.[0]); e.target.value = ''; }} />
        {upload.error && <p role="alert" className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{upload.error}</p>}
        {result && <div role="status" className="mt-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-[12px] text-green-800">
          <p><strong>✓ {result.imported || 0} imported</strong> · {result.skipped || 0} skipped{result.extraCount ? ` · ${result.extraCount} extra columns stored` : ''}. {result.message}</p>
          {result.reasons?.length > 0 && <details className="mt-1 text-[11px] text-amber-800"><summary className="cursor-pointer">View {result.reasons.length} row error(s)</summary>
            <div className="mt-1 max-h-28 overflow-auto">{result.reasons.slice(0, 20).map((item, i) => <p key={i}>Row {item.row}: {item.error}</p>)}</div></details>}
        </div>}
      </div>

      <div className={`${card} flex flex-col gap-3 text-[12px]`}>
        <label className="flex items-start justify-between gap-3 cursor-pointer">
          <span><span className="block font-semibold text-gray-900">Hide negative amount invoices</span>
            <span className="block text-[11px] text-gray-500">Stored, but left out of dashboard, invoices and reports.</span></span>
          <input type="checkbox" checked={hideNegative} onChange={e => toggleHideNegative(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#1b4f99]" />
        </label>
        <button type="button" onClick={downloadSample} className="self-start h-8 rounded-lg border border-[#d5d9e2] px-3 font-medium text-gray-700 hover:bg-[#f6f7fa]">⬇ Download sample file</button>
        <details>
          <summary className="cursor-pointer font-semibold text-gray-900">Expected columns</summary>
          <div className="mt-2 flex flex-wrap gap-1.5">{COLUMNS.outstanding.map(({ col, req }) => <span key={col}
            className={`rounded-full border px-2 py-0.5 text-[11px] ${req === 'Required' ? 'border-red-200 bg-red-50 text-red-700 font-semibold' : 'border-gray-200 bg-gray-50 text-gray-600'}`}>{col}{req === 'Required' ? ' *' : ''}</span>)}</div>
        </details>
        <details>
          <summary className="cursor-pointer font-semibold text-gray-900">How uploads work</summary>
          <ul className="mt-2 list-disc pl-4 text-[11.5px] text-gray-600">
            <li>An invoice missing from the next upload is marked paid; a lower balance is collected.</li>
            <li>Upload the full outstanding file: a much smaller file marks nothing as paid.</li>
            <li>Customer records are created or updated automatically.</li>
          </ul>
        </details>
      </div>
    </div>

    <div className="rounded-xl border border-[#e0e4ec] bg-white flex flex-col flex-1 min-w-0 min-h-[320px] lg:min-h-0 overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-[#e0e4ec] shrink-0">
        <h3 className="text-[13px] font-semibold text-gray-900">Upload history</h3>
        <span className="text-[11px] text-gray-500">{rows.length} file{rows.length === 1 ? '' : 's'}</span>
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search file, date or person…" aria-label="Search upload history" className="ml-auto h-8 w-56 rounded-lg border border-[#d5d9e2] px-2 text-[12px]" />
        <MoreMenu items={[
          { label: 'Export to Excel', onClick: exportHistory, disabled: !rows.length },
          { label: 'Refresh', onClick: loadHistory },
          { label: 'Delete or roll back uploads', onClick: () => { window.location.href = '/settings?tab=history'; }, hidden: !canAccess('settings') },
        ]} />
      </div>
      <div className="overflow-auto flex-1 min-h-0">
        <table className="w-full min-w-[1100px] text-[12px]">
          <thead className="sticky top-0"><tr>
            {['As on', 'File', 'Uploaded', 'By'].map(h => <th key={h} className={`${th} text-left`}>{h}</th>)}
            {['Rows', 'Customers', 'Open invoices', 'Total outstanding', 'Overdue', 'Change'].map(h => <th key={h} className={`${th} text-right`}>{h}</th>)}
          </tr></thead>
          <tbody>{rows.map(r => <tr key={r.id} className="border-t border-[#f0f1f4] hover:bg-[#fafbfc]">
            <td className="px-3 py-2 font-semibold whitespace-nowrap">{dayOf(r.asOn)}{r.isActive && <span className="ml-2 rounded-full bg-green-100 px-1.5 py-0.5 text-[10px] font-semibold text-green-800">Latest</span>}</td>
            <td className="px-3 py-2 max-w-[220px] truncate" title={r.filename}>{r.filename}</td>
            <td className="px-3 py-2 whitespace-nowrap text-gray-600">{timeOf(r.uploadedAt)}</td>
            <td className="px-3 py-2 text-gray-600">{r.uploadedBy || '—'}</td>
            <td className="px-3 py-2 text-right tabular-nums">{Number(r.rowCount).toLocaleString('en-IN')}</td>
            <td className="px-3 py-2 text-right tabular-nums">{r.customers == null ? '—' : Number(r.customers).toLocaleString('en-IN')}</td>
            <td className="px-3 py-2 text-right tabular-nums">{r.openInvoices == null ? '—' : r.openInvoices.toLocaleString('en-IN')}</td>
            <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{rupees(r.outstanding)}</td>
            <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap text-red-700">{rupees(r.overdue)}</td>
            <td className={`px-3 py-2 text-right tabular-nums whitespace-nowrap ${r.change > 0 ? 'text-red-700' : r.change < 0 ? 'text-green-700' : 'text-gray-400'}`}>{r.change == null ? '—' : `${r.change > 0 ? '+' : r.change < 0 ? '-' : ''}${rupees(Math.abs(r.change))}`}</td>
          </tr>)}
          {!rows.length && <tr><td colSpan={10} className={`px-3 py-8 text-center ${history.error ? 'text-red-700' : 'text-gray-400'}`}>{history.loading ? 'Loading…' : history.error || 'No uploads found.'}</td></tr>}</tbody>
        </table>
      </div>
    </div>
  </div>;
}
