'use client';
import { useState, useRef, useEffect, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useToast } from '@/lib/toast';
import { extractEmails, BLANK_LOCATION, BLANK_LOCATION_LABEL } from '@/lib/utils';
import BankStatementUpload from '@/components/reconciliation/BankStatementUpload';
import ChequeUpload from '@/components/reconciliation/ChequeUpload';
const TABS = [
    {
        key: 'outstanding', label: 'Outstanding Invoices', desc: 'Upload AR outstanding / invoice data snapshot',
        icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>,
    },
    {
        key: 'people', label: 'People Directory', desc: 'Manage internal roles — sales reps, escalation contacts',
        icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/></svg>,
    },
    {
        key: 'directory', label: 'Customer Directory', desc: 'Edit customer contacts, emails, phones and salesman assignments',
        icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"/></svg>,
    },
    {
        key: 'avg-payment-date', label: 'Customer Average Payment Days', desc: 'Upload and review average calendar days after invoice due date',
        icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M8 7V3m8 4V3M4 11h16M5 5h14a1 1 0 011 1v14H4V6a1 1 0 011-1z"/></svg>,
    },
    {
        key: 'statements', label: 'Bank Statements', desc: 'Upload bank statements (.xlsx, .xls - several files at once) for the Reconcillation page',
        icon: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M3 10l9-6 9 6M5 10v8m4-8v8m6-8v8m4-8v8M3 20h18" /></svg>,
    },
];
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

export default function MasterDataPage() {
    const searchParams = useSearchParams();
    const [activeTab, setActiveTab] = useState(() => searchParams.get('tab') || 'outstanding');
    const router = useRouter();
    const { toast } = useToast();
    const [uploadState, setUploadState] = useState({ uploading: false, result: null, error: '' });
    const fileRef = useRef(null);
    const [hideNegative, setHideNegative] = useState(true);
    const [savingSetting, setSavingSetting] = useState(false);
    useEffect(() => {
        fetch('/api/settings').then(r => r.json()).then((s) => {
            setHideNegative(s.hide_negative_invoices ? s.hide_negative_invoices !== 'false' : true);
        }).catch(() => { });
    }, []);
    async function toggleHideNegative(next) {
        const prev = hideNegative;
        setHideNegative(next);
        setSavingSetting(true);
        try {
            await fetch('/api/settings', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ hide_negative_invoices: next ? 'true' : 'false' }),
            });
            toast(next ? 'Negative-amount invoices will be hidden' : 'Negative-amount invoices will be shown');
        }
        catch {
            setHideNegative(prev);
            toast('Failed to save setting', 'error');
        }
        finally {
            setSavingSetting(false);
        }
    }
    async function handleFile(file) {
        if (!file.name.match(/\.(xlsx|xlsm|xls|csv)$/i)) {
            setUploadState(s => ({ ...s, error: 'Only .xlsx, .xlsm, .xls, and .csv files are supported' }));
            return;
        }
        if (file.size < 50) {
            setUploadState(s => ({ ...s, error: 'File appears to be empty.' }));
            return;
        }
        // Do not parse the workbook in the browser. The backend is the single
        // source of truth for file validation and parsing; this avoids reading a
        // large workbook twice and shows progress from the beginning.
        setUploadState({ uploading: true, progress: 0, result: null, error: '' });
        const fd = new FormData();
        fd.append('file', file);
        try {
            const { data } = await uploadWithProgress('/api/upload', fd, (progress) => {
                setUploadState(s => ({ ...s, progress }));
            });
            setUploadState({ uploading: false, progress: 100, result: { imported: data.imported || 0, skipped: data.skipped || 0, message: data.message, columnMap: data.columnMap, extraCount: data.extraCount, reasons: data.reasons || [] }, error: '' });
            toast(`Upload complete — ${data.imported || 0} imported, ${data.skipped || 0} skipped`);
        }
        catch (error) {
            setUploadState({ uploading: false, progress: 0, result: null, error: error.message || 'Upload failed. Check the backend terminal for details.' });
        }
    }
    return (<div className="master-data-page p-4 md:p-5 flex flex-col gap-3 h-full overflow-hidden bg-[#f4f3ef]">
      {/* Header */}
      <div className="master-data-heading">
        <h2 className="text-[15px] font-semibold text-gray-900 tracking-tight">Master Data</h2>
        <p className="text-[12px] text-gray-500 mt-0.5">Upload data files or manage records directly.</p>
      </div>

      {/* Tab bar */}
      <div className="master-data-tabs flex gap-1 p-1 bg-white border border-[#e0ddd4] rounded-lg shadow-sm" role="tablist" aria-label="Master data sections">
        {TABS.map((t) => (<button key={t.key} type="button" role="tab" aria-selected={activeTab === t.key} onClick={() => { setActiveTab(t.key); router.replace(`/upload?tab=${t.key}`, { scroll: false }); }} className={`master-data-tab flex items-center gap-2 px-4 py-2 rounded-md text-[12.5px] font-medium transition-all ${activeTab === t.key ? 'bg-[#18181b] text-white shadow-sm' : 'text-gray-500 hover:text-gray-700 hover:bg-[#f4f3ef]'}`}>
            {t.icon}
            <span className="master-data-tab-label">{t.label}</span>
            <small className="master-data-tab-desc">{t.desc}</small>
          </button>))}
      </div>

      {/* Outstanding Invoices Upload */}
      {activeTab === 'outstanding' && (<div className="master-data-outstanding flex gap-4 flex-1 min-h-0 overflow-hidden">
          {/* Upload zone */}
          <div className="master-data-upload-column flex flex-col gap-3 w-[420px] shrink-0">
            <div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm p-5">
              <h3 className="font-semibold text-[13px] text-gray-900 mb-1">{TABS.find(t => t.key === 'outstanding').label}</h3>
              <p className="text-[12px] text-gray-500 mb-4">{TABS.find(t => t.key === 'outstanding').desc}</p>

              {/* Drop zone */}
              <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f && !uploadState.uploading)
            handleFile(f); }} onClick={() => !uploadState.uploading && fileRef.current?.click()} className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors ${uploadState.uploading ? 'border-[#1b4f99] bg-blue-50' : 'border-[#c5c2ae] hover:border-[#1b4f99] hover:bg-[#f4f3ef]'}`}>
                {uploadState.uploading ? (<div className="text-[#1b4f99]">
                    <svg className="w-8 h-8 mx-auto mb-2 animate-spin" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                    </svg>
                    <p className="text-[13px] font-medium">{uploadState.progress >= 99 ? 'Importing and validating rows…' : `Uploading… ${uploadState.progress || 0}%`}</p>
                    <div className="h-1.5 bg-blue-100 rounded-full mt-3 overflow-hidden"><div className="h-full bg-[#1b4f99] transition-all" style={{ width: `${uploadState.progress || 0}%` }}/></div>
                  </div>) : (<>
                    <svg className="w-8 h-8 mx-auto mb-2 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/>
                    </svg>
                    <p className="text-[13px] font-medium text-gray-700">Drag & drop or click to browse</p>
                    <p className="text-[11.5px] text-gray-400 mt-1">.xlsx, .xlsm, .xls, .csv</p>
                  </>)}
              </div>
              <input ref={fileRef} type="file" accept=".xlsx,.xlsm,.xls,.csv" className="hidden" disabled={uploadState.uploading} onChange={(e) => { const f = e.target.files?.[0]; if (f) {
            handleFile(f);
            e.target.value = '';
        } }}/>

              {uploadState.error && (<div className="mt-3 bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-4 py-3 rounded-lg">
                  <div className="flex items-start gap-2">
                    <svg className="w-4 h-4 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                    <span>{uploadState.error}</span>
                  </div>
                </div>)}
              {uploadState.result && (<div className="mt-3 bg-green-50 border border-green-200 text-green-800 text-[12.5px] px-4 py-3 rounded-lg space-y-2">
                  <p className="font-semibold text-[13px]">✓ Upload successful!</p>
                  <p>{uploadState.result.imported} records imported · {uploadState.result.skipped} skipped{uploadState.result.extraCount ? ` · ${uploadState.result.extraCount} extra columns stored` : ''}</p>
                  {uploadState.result.message && <p className="text-[11.5px] text-green-600">{uploadState.result.message}</p>}
                  {uploadState.result.reasons?.length > 0 && <details className="text-[11px] text-amber-800"><summary className="cursor-pointer">View {uploadState.result.reasons.length} row error(s)</summary><div className="mt-1 max-h-32 overflow-auto space-y-1">{uploadState.result.reasons.slice(0, 20).map((item, index) => <p key={`${item.row}-${index}`}>Row {item.row}: {item.error}</p>)}</div></details>}
                  {uploadState.result.columnMap && (<div className="border-t border-green-200 pt-2 mt-2">
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-green-700 mb-1.5">Column Mapping Detected</p>
                      <div className="grid grid-cols-2 gap-1">
                        {Object.entries(uploadState.result.columnMap).map(([expected, detected]) => (<div key={expected} className="flex items-center gap-1.5 text-[11px]">
                            <span className={detected ? 'text-green-700' : 'text-gray-400'}>{detected ? '✓' : '—'}</span>
                            <span className="text-green-700 font-medium">{expected}</span>
                            {detected && <span className="text-green-500 truncate">→ "{detected}"</span>}
                          </div>))}
                      </div>
                    </div>)}
                  <p className="text-[11px] text-green-600">Redirecting to dashboard…</p>
                </div>)}
            </div>

            {/* Info card */}
            <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 text-[12px] text-blue-700">
              <p className="font-semibold mb-1">How uploads work</p>
              <ul className="space-y-0.5 text-[11.5px] text-blue-600">
                <li>• Each upload creates a snapshot of outstanding invoices</li>
                <li>• An invoice missing from the next upload is marked paid; a lower balance is collected</li>
                <li>• Upload the full outstanding file: a much smaller file marks nothing as paid</li>
                <li>• Customer records are created/updated automatically</li>
                <li>• Redirect to dashboard happens after successful upload</li>
              </ul>
            </div>

            {/* Negative-amount invoice visibility */}
            <div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[12.5px] font-semibold text-gray-900">Hide negative amount invoices?</p>
                  <p className="text-[11px] text-gray-500 mt-0.5">Negative balances are stored but hidden from dashboard, invoices and reports when ON.</p>
                </div>
                <button onClick={() => toggleHideNegative(!hideNegative)} disabled={savingSetting} className={`relative w-10 h-5.5 shrink-0 rounded-full transition-colors disabled:opacity-50 ${hideNegative ? 'bg-[#1b4f99]' : 'bg-gray-300'}`} style={{ height: 22 }} aria-pressed={hideNegative}>
                  <span className={`absolute top-0.5 w-4.5 h-4.5 bg-white rounded-full shadow transition-transform ${hideNegative ? 'translate-x-5' : 'translate-x-0.5'}`} style={{ width: 18, height: 18 }}/>
                </button>
              </div>
            </div>
          </div>

          {/* Column guide */}
          <div className="master-data-column-guide flex-1 min-h-0 overflow-y-auto">
            <div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm p-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="font-semibold text-[13px] text-gray-900">Expected Columns</h3>
                  <p className="text-[11.5px] text-gray-400 mt-0.5">Column names are flexible — the system auto-detects common variations</p>
                </div>
                <button onClick={async () => {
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
            }} className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-600 text-[12px] font-medium rounded-lg transition-colors">
                  <svg className="w-3.5 h-3.5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/>
                  </svg>
                  Download Sample
                </button>
              </div>
              <div className="space-y-1.5">
                {COLUMNS.outstanding.map(({ col, req }) => (<div key={col} className="flex items-center justify-between px-3 py-2 bg-[#f4f3ef] rounded-lg border border-[#e0ddd4]">
                    <span className="text-[12.5px] text-gray-700 font-medium">{col}</span>
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${req === 'Required' ? 'bg-red-50 text-red-600 border border-red-200' : 'bg-gray-100 text-gray-400 border border-gray-200'}`}>{req}</span>
                  </div>))}
              </div>
            </div>
          </div>
        </div>)}

      {activeTab === 'statements' && (<div className="master-data-panel-wrap master-data-statements flex-1 min-h-0 overflow-y-auto"><BankStatementUpload /><div className="mt-4"><ChequeUpload /></div></div>)}
      {activeTab === 'people' && (<div className="master-data-panel-wrap master-data-people-wrap flex-1 min-h-0 overflow-y-auto">
          <PeopleDirectoryTab />
        </div>)}

      {activeTab === 'directory' && (<div className="master-data-panel-wrap master-data-directory-wrap flex-1 min-h-0 overflow-hidden flex flex-col">
          <CustomerDirectoryTab />
        </div>)}

      {activeTab === 'avg-payment-date' && (<div className="master-data-panel-wrap master-data-average-wrap flex-1 min-h-0 overflow-hidden flex flex-col">
          <CustomerAveragePaymentDateTab />
        </div>)}
    </div>);
}
function CustomerDirectoryTab() {
    const [customers, setCustomers] = useState([]);
    const [allStaff, setAllStaff] = useState([]);
    const [search, setSearch] = useState('');
    const [edits, setEdits] = useState({});
    const [saving, setSaving] = useState(null);
    const [loading, setLoading] = useState(true);
    const [splitCust, setSplitCust] = useState(null);
    const contactsRef = useRef(null);
    const { toast } = useToast();
    const load = useCallback(async () => {
        setLoading(true);
        const [cr, sr] = await Promise.all([
            fetch('/api/customers/directory'),
            fetch('/api/staff'),
        ]);
        if (cr.ok) {
            const raw = await cr.json();
            setCustomers(Array.isArray(raw) ? raw : []);
        }
        if (sr.ok) {
            const raw = await sr.json();
            setAllStaff(Array.isArray(raw) ? raw : []);
        }
        setLoading(false);
    }, []);
    useEffect(() => { load(); }, [load]);
    function getEdit(c) {
        return edits[c.id] ?? {
            emailsText: (Array.isArray(c.toMails) && c.toMails.length ? c.toMails
                : Array.isArray(c.emails) && c.emails.length ? c.emails
                    : [c.email1, c.email2, c.email3].filter((x) => !!x)).join(', '),
            ccMailsText: (Array.isArray(c.ccMails) && c.ccMails.length ? c.ccMails : []).join(', '),
            phone: c.phone || '', phone2: c.phone2 || '',
            srep1Id: c.srep1?.id || '', srep2Id: c.srep2?.id || '', srep3Id: c.srep3?.id || '',
        };
    }
    function emailsPayload(e) {
        const toMails = extractEmails(String(e.emailsText || '')).slice(0, 100);
        const ccMails = extractEmails(String(e.ccMailsText || '')).slice(0, 100);
        const { emailsText, ccMailsText, email1, email2, email3, ...rest } = e;
        return { ...rest, toMails, ccMails };
    }
    function setField(id, field, value) {
        setEdits(prev => ({ ...prev, [id]: { ...getEdit(customers.find(c => c.id === id)), ...prev[id], [field]: value } }));
    }
    async function saveRow(c) {
        const e = edits[c.id];
        if (!e)
            return;
        setSaving(c.id);
        await fetch('/api/customers/directory', {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: c.id, ...emailsPayload(e) }),
        });
        setSaving(null);
        setEdits(prev => { const n = { ...prev }; delete n[c.id]; return n; });
        toast('Saved');
        load();
    }
    async function saveAll() {
        setSaving('all');
        const ids = Object.keys(edits);
        for (const id of ids) {
            const c = customers.find(x => x.id === id);
            if (c)
                await fetch('/api/customers/directory', {
                    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id, ...emailsPayload(edits[id]) }),
                });
        }
        setSaving(null);
        setEdits({});
        toast(`Saved ${ids.length} customer${ids.length > 1 ? 's' : ''}`);
        load();
    }
    const [newCust, setNewCust] = useState({ name: '', emailsText: '', ccMailsText: '', phone: '' });
    const [addingCust, setAddingCust] = useState(false);
    async function addCustomer() {
        if (!newCust.name.trim()) {
            toast('Name required', 'error');
            return;
        }
        setSaving('new');
        const toMails = extractEmails(newCust.emailsText).slice(0, 100);
        const ccMails = extractEmails(newCust.ccMailsText).slice(0, 100);
        const res = await fetch('/api/customers/directory', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: newCust.name, toMails, ccMails, phone: newCust.phone }),
        });
        if (!res.ok) {
            toast('Failed to add customer', 'error');
        }
        else {
            toast('Customer added');
            setNewCust({ name: '', emailsText: '', ccMailsText: '', phone: '' });
            setAddingCust(false);
            load();
        }
        setSaving(null);
    }
    async function exportDirectory() {
        const { exportToExcel } = await import('@/lib/excel');
        exportToExcel(customers.map(c => ({
            'Customer Name': c.name,
            'Phone': c.phone || '',
            'Emails': (Array.isArray(c.toMails) && c.toMails.length ? c.toMails
                : Array.isArray(c.emails) && c.emails.length ? c.emails
                    : [c.email1, c.email2, c.email3].filter((x) => !!x)).join(', '),
            'CC Mails': (Array.isArray(c.ccMails) && c.ccMails.length ? c.ccMails : []).join(', '),
            'SRep 1': c.srep1?.name || '',
            'SRep 2': c.srep2?.name || '',
            'SRep 3': c.srep3?.name || '',
        })), 'Customer_Directory', 'Customer Directory');
        toast('Exported');
    }
    const salesTeamStaff = allStaff.filter(s => ['SALES_TEAM', 'SREP1', 'SREP2', 'SREP3'].includes(s.role));
    const filtered = customers.filter((c) => !search || c.name.toLowerCase().includes(search.toLowerCase()));
    const dirty = Object.keys(edits).length;
    const inp = 'w-full border border-[#c5c2ae] rounded px-1.5 py-1 text-[11.5px] focus:outline-none focus:border-[#1b4f99] focus:ring-1 focus:ring-blue-100 bg-white';
    const sInp = 'border border-[#c5c2ae] rounded px-1.5 py-1 text-[11.5px] focus:outline-none focus:border-[#1b4f99] bg-white w-full';
    // Sales Team staff shown in SRep dropdowns
    return (<div className="master-data-panel master-data-directory bg-white border border-[#e0ddd4] rounded-xl shadow-sm overflow-hidden flex flex-col h-full">
      {/* Toolbar */}
      <div className="master-data-panel-toolbar master-data-directory-toolbar px-4 py-2.5 border-b border-[#e0ddd4] flex items-center gap-3 shrink-0 bg-[#f0efe9]">
        <div className="relative">
          <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2" strokeWidth="2.5"/>
          </svg>
          <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customers…" className={`pl-8 pr-3 py-1.5 border rounded-full text-[12px] w-48 focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 bg-white ${search ? 'border-[#1b4f99] ring-2 ring-blue-100' : 'border-[#c5c2ae]'}`}/>
        </div>
        <span className="text-[11.5px] text-gray-500">{filtered.length} customers</span>
        {dirty > 0 && <span className="text-[11px] text-amber-600 font-medium">{dirty} unsaved</span>}
        <div className="ml-auto flex gap-2">
          {dirty > 0 && (<button onClick={saveAll} disabled={saving === 'all'} className="flex items-center gap-1.5 px-3 py-1.5 bg-[#1b4f99] hover:bg-[#163d80] text-white text-[12px] font-semibold rounded-lg disabled:opacity-60">
              {saving === 'all' ? 'Saving…' : `Save Changes (${dirty})`}
            </button>)}
          <button onClick={exportDirectory} className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-white text-gray-600 font-medium transition-colors">
            <svg className="w-3.5 h-3.5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
            Export
          </button>
          <button onClick={() => setAddingCust(v => !v)} className={`flex items-center gap-1.5 px-3 py-1.5 text-[12px] border rounded-lg font-medium transition-colors ${addingCust ? 'bg-[#18181b] text-white border-[#18181b]' : 'border-[#c5c2ae] hover:bg-white text-gray-600'}`}>
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4"/></svg>
            + Add
          </button>
          <button onClick={() => contactsRef.current?.click()} className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-white text-gray-600 font-medium transition-colors">
            <svg className="w-3.5 h-3.5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
            Import
          </button>
        </div>
        <input ref={contactsRef} type="file" accept=".xlsx,.xlsm,.xls,.csv" className="hidden" onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f)
                return;
            const fd = new FormData();
            fd.append('file', f);
            await fetch('/api/upload?type=contacts', { method: 'POST', body: fd });
            e.target.value = '';
            load();
        }}/>
      </div>

      {/* v16-style always-editable table */}
      {/* Add new customer row */}
      {addingCust && (<div className="px-4 py-3 bg-[#f9f9f7] border-b border-[#e0ddd4]">
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-400 mb-2">Add New Customer</p>
          <div className="flex items-center gap-2 flex-wrap">
            <input value={newCust.name} onChange={e => setNewCust(p => ({ ...p, name: e.target.value }))} placeholder="Customer name *" className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] w-52 bg-white" autoFocus/>
            <input value={newCust.emailsText} onChange={e => setNewCust(p => ({ ...p, emailsText: e.target.value }))} placeholder="TO emails: email@company.com, …" className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] w-64 bg-white"/>
            <input value={newCust.ccMailsText} onChange={e => setNewCust(p => ({ ...p, ccMailsText: e.target.value }))} placeholder="CC emails: cc@company.com, …" className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] w-60 bg-white"/>
            <input value={newCust.phone} onChange={e => setNewCust(p => ({ ...p, phone: e.target.value }))} placeholder="+91…" className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] w-28 bg-white"/>
            <button onClick={addCustomer} disabled={saving === 'new' || !newCust.name.trim()} className="px-3 py-1.5 bg-[#1b4f99] hover:bg-[#163d80] text-white text-[12px] font-medium rounded disabled:opacity-60">
              {saving === 'new' ? '…' : '+ Add'}
            </button>
            <button onClick={() => { setAddingCust(false); setNewCust({ name: '', emailsText: '', ccMailsText: '', phone: '' }); }} className="px-3 py-1.5 border border-[#c5c2ae] text-gray-600 text-[12px] rounded hover:bg-[#f4f3ef]">Cancel</button>
          </div>
        </div>)}

      <div className="master-data-table-wrap overflow-x-auto overflow-y-auto flex-1">
        <table className="w-full text-[12px] min-w-[1150px]">
          <thead className="sticky top-0 z-10">
            <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
              <th className="text-left px-3 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em] whitespace-nowrap">Customer</th>
              <th className="text-left px-2 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Phone</th>
              <th className="text-left px-2 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">TO Mails</th>
              <th className="text-left px-2 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">CC Mails</th>
              <th className="text-left px-2 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">SRep 1</th>
              <th className="text-left px-2 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">SRep 2</th>
              <th className="text-left px-2 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">SRep 3</th>
              <th className="px-2 py-2 w-16"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#f0efe9]">
            {loading ? (Array.from({ length: 5 }).map((_, i) => (<tr key={i} className="animate-pulse">
                  {Array.from({ length: 10 }).map((_, j) => <td key={j} className="px-2 py-2"><div className="h-6 bg-gray-200 rounded"/></td>)}
                </tr>))) : filtered.map((c) => {
            const e = getEdit(c);
            const dirty = !!edits[c.id];
            return (<tr key={c.id} className={`${c.isPaid ? 'bg-gray-50/50' : ''} ${dirty ? 'bg-blue-50/20' : 'hover:bg-[#fafaf7]'} transition-colors`}>
                  <td className="px-3 py-1.5 font-semibold text-gray-900 text-[12px] align-top">
                    <span className="inline-flex items-start gap-1.5">
                      {c.parentId && <span title="Split by location" className="shrink-0 text-[9px] uppercase tracking-wide text-[#b08a2e] bg-amber-50 border border-amber-200 rounded px-1 py-0.5 mt-0.5">Location</span>}
                      <span className="break-words whitespace-normal">{c.name}</span>
                      {(!c.parentId) && ((c.locations?.length ?? 0) >= 2 || (c.groups?.length ?? 0) > 0) && (<button onClick={() => setSplitCust(c)} title="Split by location" className="shrink-0 inline-flex items-center gap-1 text-white bg-[#1b4f99] hover:bg-[#163d80] rounded-md px-1.5 py-1 shadow-sm transition-colors mt-0.5">
                          <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.75} strokeLinecap="round" strokeLinejoin="miter" aria-hidden="true">
                            <path d="M2 12h8"/>
                            <path d="M10 12l3-6.5h5"/>
                            <path d="M10 12l3 6.5h5"/>
                            <path d="M18 2.5L22.5 5.5 18 8.5Z" fill="currentColor" stroke="none"/>
                            <path d="M18 15.5L22.5 18.5 18 21.5Z" fill="currentColor" stroke="none"/>
                          </svg>
                        </button>)}
                      {c.parentId && <span className="shrink-0 text-[9px] text-gray-400 italic">{c.name.split('(')[0].trim()}</span>}
                      {c.isPaid ? <span className="ml-1.5 text-[9px] text-gray-400 italic">inactive</span> : ''}
                    </span>
                  </td>
                  <td className="px-1.5 py-1"><input value={e.phone} onChange={ev => setField(c.id, 'phone', ev.target.value)} className={inp} placeholder="+91…" style={{ width: 110 }}/></td>
                  <td className="px-1.5 py-1"><input value={e.emailsText} onChange={ev => setField(c.id, 'emailsText', ev.target.value)} className={inp} placeholder="email@co.com, …" style={{ width: 300 }} title="Up to 100 TO mails, comma separated"/></td>
                  <td className="px-1.5 py-1"><input value={e.ccMailsText} onChange={ev => setField(c.id, 'ccMailsText', ev.target.value)} className={inp} placeholder="cc@co.com, …" style={{ width: 200 }} title="Up to 100 CC mails, comma separated"/></td>
                  <td className="px-1.5 py-1">
                    <select value={e.srep1Id} onChange={ev => setField(c.id, 'srep1Id', ev.target.value)} className={sInp} style={{ width: 110 }}>
                      <option value="">—</option>
                      {salesTeamStaff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </td>
                  <td className="px-1.5 py-1">
                    <select value={e.srep2Id} onChange={ev => setField(c.id, 'srep2Id', ev.target.value)} className={sInp} style={{ width: 110 }}>
                      <option value="">—</option>
                      {salesTeamStaff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </td>
                  <td className="px-1.5 py-1">
                    <select value={e.srep3Id} onChange={ev => setField(c.id, 'srep3Id', ev.target.value)} className={sInp} style={{ width: 110 }}>
                      <option value="">—</option>
                      {salesTeamStaff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </td>
                  <td className="px-2 py-1 text-right">
                    <div className="flex justify-end gap-1">
                      {dirty && (<button onClick={() => saveRow(c)} disabled={saving === c.id} className="px-2 py-1 text-[10.5px] bg-[#1b4f99] text-white rounded disabled:opacity-60 whitespace-nowrap">
                          {saving === c.id ? '…' : 'Save'}
                        </button>)}
                      {!c.parentId && (<button onClick={async () => {
                        if (!confirm(`Delete "${c.name}"?${'\n'}If they have invoice data, only contact fields will be cleared.`))
                            return;
                        setSaving(`del-${c.id}`);
                        const res = await fetch(`/api/customers/directory?id=${c.id}`, { method: 'DELETE' });
                        const data = await res.json();
                        if (!res.ok) {
                            toast(data.error || 'Delete failed', 'error');
                            setSaving(null);
                            return;
                        }
                        toast(data.action === 'cleared' ? `${c.name} contact fields cleared (has invoice data)` : `${c.name} removed`, 'info');
                        setSaving(null);
                        load();
                    }} disabled={saving === `del-${c.id}`} className="px-2 py-1 text-[10.5px] border border-red-200 text-red-500 rounded hover:bg-red-50 disabled:opacity-60">
                        {saving === `del-${c.id}` ? '…' : '✕'}
                      </button>)}
                    </div>
                  </td>
                </tr>);
        })}
          </tbody>
        </table>
      </div>
      <p className="px-4 py-2 text-[10.5px] text-gray-400 border-t border-[#f0efe9] bg-[#f4f3ef] shrink-0">
        Edit cells directly · Changes shown with blue tint · Save per-row or use Save Changes button above
      </p>
      {splitCust && (<LocationGroupModal cust={splitCust} onClose={() => setSplitCust(null)} onSaved={() => { setSplitCust(null); load(); }}/>)}
    </div>);
}
function LocationGroupModal({ cust, onClose, onSaved }) {
    const { toast } = useToast();
    const [allLocs, setAllLocs] = useState([]);
    const [groups, setGroups] = useState([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [picker, setPicker] = useState(null);
    function openPicker(gi, el) {
        if (picker?.gi === gi) {
            setPicker(null);
            return;
        }
        const r = el.getBoundingClientRect();
        const dropH = 224;
        const spaceBelow = window.innerHeight - r.bottom - 12;
        const openUp = spaceBelow < dropH && r.top > dropH;
        setPicker({
            gi,
            top: openUp ? Math.max(8, r.top - dropH - 8) : r.bottom + 6,
            left: r.left,
            width: r.width,
        });
    }
    useEffect(() => {
        ;
        (async () => {
            try {
                const res = await fetch(`/api/customers/groups?id=${cust.id}`);
                if (!res.ok)
                    throw new Error('Failed to load');
                const data = await res.json();
                const locs = Array.isArray(data.locations) ? data.locations : [];
                setAllLocs(locs);
                const existing = Array.isArray(data.groups) ? data.groups : [];
                setGroups(existing.map((g) => ({
                    id: g.id,
                    name: g.name,
                    locations: Array.isArray(g.locationTags) ? g.locationTags : [],
                    nameTouched: true,
                })));
            }
            catch {
                toast('Failed to load location data', 'error');
            }
            finally {
                setLoading(false);
            }
        })();
    }, [cust.id, toast]);
    const unassigned = allLocs.filter(l => !groups.some(g => g.locations.includes(l)));
    // Human-readable label for the BLANK pseudo-tag (raw sentinel is stored in DB).
    const locLabel = (l) => (l === BLANK_LOCATION ? BLANK_LOCATION_LABEL : l);
    function addGroup() {
        const name = `${cust.name} (${unassigned.map(locLabel).join(', ')})`;
        setGroups(prev => [...prev, { name, locations: [...unassigned], nameTouched: false }]);
    }
    function renameGroup(idx, name) {
        setGroups(prev => prev.map((g, i) => i === idx ? { ...g, name, nameTouched: true } : g));
    }
    function toggleLoc(idx, loc) {
        setGroups(prev => {
            const next = prev.map((g, i) => i === idx
                ? { ...g, locations: g.locations.includes(loc) ? g.locations.filter(l => l !== loc) : [...g.locations, loc] }
                : { ...g, locations: g.locations.filter(l => l !== loc) }); // a location can only be in one group
            // Auto-update the name until the user types their own
            return next.map((g, i) => {
                if (i !== idx || g.nameTouched)
                    return g;
                return { ...g, name: `${cust.name} (${g.locations.map(locLabel).join(', ')})` };
            });
        });
    }
    function removeGroup(idx) {
        setGroups(prev => prev.filter((_, i) => i !== idx));
    }
    async function save() {
        setSaving(true);
        try {
            const res = await fetch('/api/customers/groups', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    parentId: cust.id,
                    groups: groups.map(g => ({ id: g.id, name: g.name.trim(), locations: g.locations })),
                }),
            });
            const data = await res.json();
            if (!res.ok) {
                toast(data.error || 'Failed to save groups', 'error');
                setSaving(false);
                return;
            }
            toast(`Saved ${data.groups.length} group(s)` + (data.reassigned ? ` · ${data.reassigned} invoice(s) re-routed` : ''));
            onSaved();
        }
        catch {
            toast('Failed to save groups', 'error');
            setSaving(false);
        }
    }
    return (<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-[640px] max-h-[82vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3.5 border-b border-[#e0ddd4] bg-[#f4f3ef] flex items-center justify-between shrink-0">
          <div>
            <h3 className="text-[14px] font-semibold text-gray-900">Split <span className="text-[#1b4f99]">{cust.name}</span> by location</h3>
            <p className="text-[11px] text-gray-500 mt-0.5">
              Each group becomes its own customer line item with its own emails &amp; SREPs. A location can only belong to one group.
            </p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700 p-1">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
          {loading ? (<div className="space-y-3">
              {Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-16 bg-gray-100 rounded-lg animate-pulse"/>)}
            </div>) : allLocs.length === 0 ? (<p className="text-[12px] text-gray-500 bg-gray-50 border border-gray-200 rounded-lg px-4 py-6 text-center">
              No location/branch tags found for this customer's invoices. Upload files with a Branch/Location column to enable splitting.
            </p>) : (<div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-gray-500">
                  {allLocs.length} location(s): <span className="font-medium text-gray-700">{allLocs.map(locLabel).join(', ')}</span>
                </span>
                <button onClick={addGroup} className="flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600 font-medium">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4"/></svg>
                  + Add group
                </button>
              </div>

              {groups.length === 0 && (<p className="text-[11.5px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  No groups yet. Add a group, then tick which locations belong in it. Unticked locations stay under <b>{cust.name}</b>.
                </p>)}

              {groups.map((g, gi) => (<div key={gi} className="border border-[#e0ddd4] rounded-xl bg-white">
                  <div className="flex items-center gap-2 px-3 py-2 bg-[#f9f9f7] border-b border-[#e0ddd4] rounded-t-xl">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-400 whitespace-nowrap">Group {gi + 1} Name</span>
                    <input value={g.name} onChange={e => renameGroup(gi, e.target.value)} className="flex-1 min-w-0 border border-[#c5c2ae] rounded px-2 py-1 text-[12px] focus:outline-none focus:border-[#1b4f99] bg-white" placeholder="Group name"/>
                    {(<button onClick={() => removeGroup(gi)} title="Remove group" className="text-red-400 hover:text-red-600 p-1">
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                      </button>)}
                  </div>
                  <div className="px-3 py-2.5">
                    <div>
                      <button onClick={e => openPicker(gi, e.currentTarget)} className="w-full flex items-center justify-between border border-[#c5c2ae] rounded-lg px-3 py-2 bg-white text-[12px] hover:border-[#1b4f99] transition-colors">
                        <span className={g.locations.length ? 'text-gray-800' : 'text-gray-400'}>
                          {g.locations.length ? g.locations.map(locLabel).join(', ') : 'Select locations…'}
                        </span>
                        <svg className="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7"/></svg>
                      </button>
                      {picker?.gi === gi && (<div className="fixed z-[60] max-h-56 overflow-y-auto bg-white border border-[#c5c2ae] rounded-lg shadow-xl" style={{ top: picker.top, left: picker.left, width: picker.width }}>
                          <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-400 bg-[#f9f9f7] border-b border-[#e0ddd4] sticky top-0">
                            Locations
                          </div>
                          {allLocs.map(loc => {
                        const isChecked = g.locations.includes(loc);
                        const ownedElsewhere = groups.some((og, oi) => oi !== gi && og.locations.includes(loc));
                        return (<button key={loc} onClick={() => toggleLoc(gi, loc)} className={`w-full flex items-center gap-2 px-3 py-1.5 text-[12px] hover:bg-[#f4f3ef] ${isChecked ? 'text-gray-900' : ownedElsewhere ? 'text-gray-300' : 'text-gray-600'}`}>
                                <span className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${isChecked ? 'bg-[#1b4f99] border-[#1b4f99] text-white' : 'border-[#c5c2ae]'}`}>
                                  {isChecked && <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7"/></svg>}
                                </span>
                                {locLabel(loc)}
                                {ownedElsewhere && <span className="ml-auto text-[10px] text-gray-400 italic">in another group</span>}
                              </button>);
                    })}
                        </div>)}
                    </div>
                  </div>
                </div>))}
            </div>)}
        </div>

        <div className="px-5 py-3 border-t border-[#e0ddd4] bg-[#f9f9f7] flex items-center justify-between shrink-0">
          <span className="text-[11px] text-gray-500">
            {unassigned.length > 0
            ? <><b>{unassigned.map(locLabel).join(', ')}</b> stay under <b>{cust.name}</b> (unassigned)</>
            : 'All locations assigned to groups'}
          </span>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-3.5 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-[#f4f3ef] text-gray-600">
              Cancel
            </button>
            <button onClick={save} disabled={saving || loading || allLocs.length === 0} className="px-4 py-1.5 text-[12px] bg-[#1b4f99] hover:bg-[#163d80] text-white font-semibold rounded-lg disabled:opacity-50">
              {saving ? 'Saving…' : 'Save groups'}
            </button>
          </div>
        </div>
      </div>
    </div>);
}
// ── People Directory Tab ───────────────────────────────────────────────────────
const ROLE_LABELS = {
    '': '—', SALES_TEAM: 'Sales Team',
    COLLECTION_HEAD: 'Colln Head', OPS_HEAD: 'Ops Head',
};
const ROLE_KEYS = ['', 'SALES_TEAM', 'COLLECTION_HEAD', 'OPS_HEAD'];
function PeopleDirectoryTab() {
    const [staff, setStaff] = useState([]);
    const [loading, setLoading] = useState(true);
    const [rowEdits, setRowEdits] = useState({});
    const [newForm, setNewForm] = useState({ name: '', email: '', phone: '', role: 'SALES_TEAM' });
    const [saving, setSaving] = useState(null);
    const [search, setSearch] = useState('');
    const peopleRef = useRef(null);
    const { toast } = useToast();
    const load = useCallback(async () => {
        setLoading(true);
        const res = await fetch('/api/staff');
        if (res.ok) {
            const raw = await res.json();
            setStaff(Array.isArray(raw) ? raw : []);
        }
        setLoading(false);
    }, []);
    useEffect(() => { load(); }, [load]);
    async function handleAdd() {
        if (!newForm.name)
            return;
        setSaving('new');
        await fetch('/api/staff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newForm) });
        setSaving(null);
        setNewForm({ name: '', email: '', phone: '', role: 'SALES_TEAM' });
        toast('Person added');
        load();
    }
    async function handleSaveRow(s) {
        const e = rowEdits[s.id];
        if (!e)
            return;
        setSaving(s.id);
        await fetch('/api/staff', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: s.id, ...e }) });
        setSaving(null);
        setRowEdits(prev => { const n = { ...prev }; delete n[s.id]; return n; });
        toast('Updated');
        load();
    }
    async function handleDelete(id) {
        await fetch(`/api/staff?id=${id}`, { method: 'DELETE' });
        toast('Removed', 'info');
        load();
    }
    function getRowEdit(s) {
        return rowEdits[s.id] ?? { name: s.name, email: s.email || '', phone: s.phone || '', role: s.role };
    }
    const filtered = staff.filter(s => !search || s.name.toLowerCase().includes(search.toLowerCase()));
    const inp = 'border border-[#c5c2ae] rounded px-1.5 py-1 text-[12px] focus:outline-none focus:border-[#1b4f99] focus:ring-1 focus:ring-blue-100 w-full bg-white';
    return (<div className="master-data-panel master-data-people bg-white border border-[#e0ddd4] rounded-xl shadow-sm overflow-hidden flex flex-col">
      {/* Header */}
      <div className="master-data-panel-toolbar master-data-people-toolbar px-4 py-2.5 bg-[#f0efe9] border-b border-[#e0ddd4] flex items-center gap-3">
        <div className="relative">
          <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2" strokeWidth="2.5"/>
          </svg>
          <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search people…" className={`pl-8 pr-3 py-1.5 border rounded-full text-[12px] w-44 focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100 bg-white ${search ? 'border-[#1b4f99] ring-2 ring-blue-100' : 'border-[#c5c2ae]'}`}/>
        </div>
        <span className="text-[11.5px] text-gray-500">{staff.length} people</span>
        <div className="ml-auto flex gap-2">
          <button onClick={async () => {
            const { exportToExcel } = await import('@/lib/excel');
            exportToExcel(staff.map(s => ({
                Name: s.name, Email: s.email || '', Phone: s.phone || '', Role: ROLE_LABELS[s.role] || s.role,
            })), 'People_Directory', 'People Directory');
            toast('Exported');
        }} className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-white text-gray-600 font-medium transition-colors">
            <svg className="w-3.5 h-3.5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
            Export
          </button>
          <button onClick={() => peopleRef.current?.click()} className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] border border-[#c5c2ae] rounded-lg hover:bg-white text-gray-600 font-medium transition-colors">
            <svg className="w-3.5 h-3.5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
            Import Excel
          </button>
        </div>
        <input ref={peopleRef} type="file" accept=".xlsx,.xlsm,.xls,.csv" className="hidden" onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f)
                return;
            const fd = new FormData();
            fd.append('file', f);
            await fetch('/api/upload?type=people', { method: 'POST', body: fd });
            e.target.value = '';
            load();
        }}/>
      </div>

      {/* Add new person row - always visible like v16 */}
      <div className="master-data-add-form px-4 py-3 bg-[#f9f9f7] border-b border-[#e0ddd4]">
        <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-400 mb-2">Add New Person</p>
        <div className="flex items-center gap-2 flex-wrap">
          <input value={newForm.name} onChange={e => setNewForm({ ...newForm, name: e.target.value })} placeholder="Full name *" className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] w-40 bg-white"/>
          <input value={newForm.email} onChange={e => setNewForm({ ...newForm, email: e.target.value })} placeholder="email@company.com" className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] w-48 bg-white"/>
          <input value={newForm.phone} onChange={e => setNewForm({ ...newForm, phone: e.target.value })} placeholder="+91…" className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] w-28 bg-white"/>
          <select value={newForm.role} onChange={e => setNewForm({ ...newForm, role: e.target.value })} className="border border-[#c5c2ae] rounded px-2 py-1.5 text-[12px] focus:outline-none focus:border-[#1b4f99] bg-white w-36">
            {ROLE_KEYS.map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
          </select>
          <button onClick={handleAdd} disabled={saving === 'new' || !newForm.name} className="px-3 py-1.5 bg-[#1b4f99] hover:bg-[#163d80] text-white text-[12px] font-medium rounded disabled:opacity-60">
            {saving === 'new' ? '…' : '+ Add'}
          </button>
        </div>
      </div>

      {/* v16-style inline editable table */}
      <div className="master-data-table-wrap overflow-x-auto overflow-y-auto flex-1" style={{ maxHeight: 'calc(100vh - 380px)' }}>
        {loading ? (<div className="text-center py-10 text-gray-400 text-[13px]">Loading…</div>) : (<table className="w-full text-[12px]">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#f0efe9] border-b border-[#e0ddd4]">
                <th className="text-left px-4 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Name</th>
                <th className="text-left px-2 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Phone</th>
                <th className="text-left px-2 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Email</th>
                <th className="text-left px-2 py-2 text-[10px] font-semibold text-gray-500 uppercase tracking-[0.07em]">Role</th>
                <th className="px-2 py-2 w-[100px]"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f0efe9]">
              {filtered.map(s => {
                const e = getRowEdit(s);
                const dirty = !!rowEdits[s.id];
                return (<tr key={s.id} className={`${dirty ? 'bg-blue-50/20' : 'hover:bg-[#fafaf7]'} transition-colors`}>
                    <td className="px-4 py-1.5 font-semibold text-gray-900 whitespace-nowrap">{s.name}</td>
                    <td className="px-2 py-1">
                      <input value={e.phone} onChange={ev => setRowEdits(p => ({ ...p, [s.id]: { ...getRowEdit(s), ...p[s.id], phone: ev.target.value } }))} className={inp} placeholder="+91…" style={{ width: 120 }}/>
                    </td>
                    <td className="px-2 py-1">
                      <input value={e.email} onChange={ev => setRowEdits(p => ({ ...p, [s.id]: { ...getRowEdit(s), ...p[s.id], email: ev.target.value } }))} className={inp} placeholder="email@company.com" style={{ width: 180 }}/>
                    </td>
                    <td className="px-2 py-1">
                      <select value={e.role} onChange={ev => setRowEdits(p => ({ ...p, [s.id]: { ...getRowEdit(s), ...p[s.id], role: ev.target.value } }))} className="border border-[#c5c2ae] rounded px-1.5 py-1 text-[12px] focus:outline-none focus:border-[#1b4f99] bg-white w-28">
                        {ROLE_KEYS.map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                      </select>
                    </td>
                    <td className="px-2 py-1 text-right">
                      <div className="flex justify-end gap-1">
                        {dirty && (<button onClick={() => handleSaveRow(s)} disabled={saving === s.id} className="px-2 py-1 text-[10.5px] bg-[#1b4f99] text-white rounded disabled:opacity-60">
                            {saving === s.id ? '…' : 'Save'}
                          </button>)}
                        <button onClick={() => handleDelete(s.id)} className="px-2 py-1 text-[10.5px] border border-red-200 text-red-600 rounded hover:bg-red-50">✕</button>
                      </div>
                    </td>
                  </tr>);
            })}
            </tbody>
          </table>)}
      </div>
    </div>);
}


function CustomerAveragePaymentDateTab() {
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState({});
  const [mapping, setMapping] = useState({});
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');
  const fileRef = useRef(null);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/master-data/customer-average-payment-days', { cache: 'no-store' });
      if (!res.ok) throw new Error('Unable to load imported payment-delay data');
      const data = await res.json();
      setRows(data.rows || []); setMeta(data.meta || {}); setMapping(data.mapping || {});
    } catch (e) { setError(e.message || 'Unable to load data'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function upload(file) {
    if (!file) return;
    setUploading(true); setError(''); setMessage('');
    try {
      const fd = new FormData(); fd.append('file', file);
      const res = await fetch('/api/master-data/customer-average-payment-days', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Upload failed');
      setRows(data.rows || []); setMeta(data.meta || {}); setMapping(data.mapping || {});
      setMessage(`${data.message || 'Customer payment days imported.'} ${Number(data.restampedInvoices || 0).toLocaleString('en-IN')} latest-upload invoice(s) restamped.`);
    } catch (e) { setError(e.message || 'Upload failed'); }
    finally { setUploading(false); if (fileRef.current) fileRef.current.value = ''; }
  }
  const filtered = rows.filter(r => String(r.customerName || '').toLowerCase().includes(search.toLowerCase()));
  return <div className="master-data-panel master-data-average flex flex-col gap-3 min-h-0 flex-1 bg-white border border-[#e0ddd4] rounded-xl p-4 overflow-hidden">
    <div className="master-data-average-toolbar flex flex-wrap items-center justify-between gap-3">
      <div><h3 className="text-[13px] font-semibold text-gray-900">Customer – Average Payment Days</h3>
        <p className="text-[11px] text-gray-500 mt-1">Upload each customer's average number of calendar days after the invoice due date that payment is normally received.</p></div>
      <div className="flex gap-2">
        <input ref={fileRef} type="file" accept=".xlsx,.xls,.xlsm,.csv" className="hidden" onChange={e => upload(e.target.files?.[0])}/>
        <button onClick={() => fileRef.current?.click()} disabled={uploading} className="px-3 py-2 rounded-lg bg-[#1b4f99] text-white text-[12px] disabled:opacity-50">{uploading ? 'Uploading…' : 'Upload Excel / CSV'}</button>
        <button onClick={load} className="px-3 py-2 rounded-lg border border-[#e0ddd4] text-[12px]">Refresh</button>
      </div>
    </div>
    {error && <p className="text-[12px] text-red-600 bg-red-50 p-2 rounded">{error}</p>}
    {message && <p role="status" className="text-[12px] text-green-800 bg-green-50 border border-green-100 p-2 rounded">{message}</p>}
    <div className="master-data-average-meta flex items-center justify-between gap-2 text-[11px] text-gray-500">
      <span>{rows.length} customer records · {meta.duplicateCount || 0} duplicate names · {meta.skippedRows || 0} skipped rows · {meta.uploadedAt ? `Updated ${new Date(meta.uploadedAt).toLocaleString()}` : 'No upload yet'}</span>
      <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search customer..." className="w-56 px-3 py-1.5 border border-[#e0ddd4] rounded-lg text-[12px]"/>
    </div>
    {(mapping.customersInDatabase != null) && <div className="rounded-lg border border-blue-100 bg-blue-50/60 px-3 py-2 text-[11px] leading-5 text-blue-900">
      Customer-ID matching: <strong>{mapping.customersMatchedToExcel || 0}</strong> matched to Excel · <strong>{mapping.customersUsingDefault || 0}</strong> use the {mapping.defaultDelayDays || 15}-day fallback · <strong>{mapping.customersWithConflictingExcelRows || 0}</strong> have conflicting duplicate Excel values · <strong>{mapping.customersWithAmbiguousDatabaseNames || 0}</strong> have ambiguous database names.
      Conflicting or ambiguous names are not guessed; they use the fallback until the master data is corrected.
    </div>}
    <div className="master-data-table-wrap overflow-auto border border-[#e0ddd4] rounded-lg flex-1">
      <table className="w-full text-[12px]">
        <thead className="sticky top-0 bg-[#f7f6f2]"><tr>
          <th className="text-left px-3 py-2">Customer</th><th className="text-right px-3 py-2">Average days after invoice due date</th>
        </tr></thead>
        <tbody className="divide-y divide-gray-100">
          {loading ? <tr><td colSpan={2} className="text-center py-8 text-gray-400">Loading…</td></tr> :
            filtered.map((r, i) => <tr key={`${r.customerName}-${i}`}><td className="px-3 py-2">{r.customerName} {r.duplicate && <span className="ml-2 text-[10px] text-amber-700">Duplicate</span>}</td><td className="px-3 py-2 text-right tabular-nums">{r.averageDaysToPay == null ? '—' : Number(r.averageDaysToPay).toFixed(2)}</td></tr>)}
          {!loading && !filtered.length && <tr><td colSpan={2} className="text-center py-8 text-gray-400">No records found.</td></tr>}
        </tbody>
      </table>
    </div>
  </div>;
}
