'use client';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { exportSheet8, parseDiscountList } from '@/lib/discountingExcel';

/*
 * Discounting — "upload the bill files, get Sheet 8".
 *
 * The person drops the day's files (C2FO exports, the LC register ...). The files are read in the browser, the bill lines are
 * sent to the server (/analytics/discounting-option/v2/run) and Sheet 8 comes straight back: one row per company, costed bill
 * by bill. Nothing has to be ticked or saved first. Rates and delay days live in the rate master (Rates tab); the loan rate,
 * ROI and profit threshold are the settings in the bar at the top.
 */
const API = '/api/analytics/discounting-option/v2';
const JSON_HEADERS = { 'Content-Type': 'application/json' };

const num = value => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value));
const rupees = value => { const n = num(value); return n === null ? '—' : `${n < 0 ? '−' : ''}${Math.abs(Math.round(n)).toLocaleString('en-IN')}`; };
const percent = (value, digits = 2) => { const n = num(value); return n === null ? '—' : `${(n * 100).toFixed(digits)}%`; };
const oneDecimal = value => { const n = num(value); return n === null ? '—' : n.toLocaleString('en-IN', { maximumFractionDigits: 1 }); };
const shortDate = iso => { if (!iso) return '—'; const [y, m, d] = String(iso).slice(0, 10).split('-'); return `${d}/${m}/${y}`; };
const signClass = value => (num(value) !== null && Number(value) < 0 ? 'text-red-700' : 'text-emerald-700');

async function call(path, options) {
  const response = await apiFetch(`${API}${path}`, { cache: 'no-store', ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `Request failed (${response.status})`);
  return data;
}

/** A number that is shown as text and turns into an input when clicked; commits on Enter / blur. */
function InlineNumber({ value, onCommit, suffix = '', placeholder = '—', highlight = false, label, width = 64, digits }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const shown = num(value) === null ? '' : String(digits === undefined ? value : Number(value).toFixed(digits));
  function open() { setDraft(shown); setEditing(true); }
  function commit() {
    setEditing(false);
    const next = draft.trim();
    if (next === shown || next === '') return;
    onCommit(next);
  }
  if (editing) {
    return <input autoFocus aria-label={label} inputMode="decimal" value={draft} onChange={e => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(shown); setEditing(false); } }}
      style={{ width }} className="rounded-md border border-[#203b68] bg-white px-1.5 py-1 text-right text-[12px] font-semibold outline-none" />;
  }
  return <button type="button" onClick={open} aria-label={label} title="Click to change"
    className={`rounded-md px-1.5 py-1 text-[12px] font-semibold tabular-nums hover:bg-[#e8edf7] ${highlight ? 'border border-amber-400 bg-amber-50 text-amber-800' : 'text-[#14213d]'}`}>
    {shown === '' ? <span className="font-normal">{placeholder}</span> : `${shown}${suffix}`}
  </button>;
}

function KindBadge({ kind }) {
  const style = kind === 'LC' ? 'bg-violet-50 text-violet-700 border-violet-200' : kind === 'C2FO' ? 'bg-sky-50 text-sky-700 border-sky-200' : 'bg-slate-50 text-slate-600 border-slate-200';
  return <span className={`rounded border px-1.5 py-0.5 text-[9px] font-bold tracking-wide ${style}`}>{kind}</span>;
}

const COLUMNS = [
  ['rate', 'Rate of disc'], ['amount', 'Amt'], ['delay', 'Delay days'], ['early', 'Avg. early days'], ['od', 'OD cost'], ['disc', 'Disc cost'],
  ['profitOd', 'Profit on OD'], ['inv', 'Inv benefit'], ['profitInv', 'Profit on invt'], ['eff', 'Effective rate'], ['payout', 'Pay out date'],
];

export default function DiscountingPage() {
  const [state, setState] = useState(null);                 // { settings, rates, runs, today }
  const [asOn, setAsOn] = useState('');
  const [files, setFiles] = useState([]);                   // [{ name, kind, count, error }]
  const [lines, setLines] = useState([]);
  const [result, setResult] = useState(null);
  const [view, setView] = useState('sheet');
  const [expanded, setExpanded] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);
  const seq = useRef(0);

  const openRun = useCallback(async (id, runMeta = null) => {
    try {
      const data = await call(`/runs/${id}`);
      const restored = (data.lines || []).map(l => ({ ...l }));
      // Attach "uploadedBy" from either passed metadata or the run list in state
      const by = runMeta?.by || data.by || null;
      setLines(restored); setFiles((data.files || []).map(name => ({ name, kind: null, count: 0, saved: true }))); 
      setAsOn(data.asOn); setResult({ ...data, uploadedBy: by }); setView('sheet'); setExpanded(new Set());
    } catch (err) { setError(err.message); }
  }, []);

  // Load state on mount, then auto-load the latest run so all users see the same result.
  // Poll every 30 s — if someone else uploads, the page refreshes automatically.
  const latestRunRef = useRef(null);
  useEffect(() => {
    async function refresh(isMount = false) {
      try {
        const data = await call('/state');
        setState(data);
        if (isMount) setAsOn(data.today);
        // If a newer run exists that this tab hasn't loaded yet, load it silently.
        const latestRun = (data.runs || [])[0];
        if (latestRun && latestRun.id !== latestRunRef.current) {
          latestRunRef.current = latestRun.id;
          if (isMount || !lines.length) {
            // On first load: auto-open the latest run so all users see it immediately
            openRun(latestRun.id, latestRun);
          }
        }
      } catch (err) {
        if (isMount) setError(err.message);
      }
    }
    refresh(true);
    const interval = setInterval(() => refresh(false), 30000);  // 30 s polling
    return () => clearInterval(interval);
  }, []);

  // calculate (and optionally keep in "Past runs"); a newer request always wins over an older one
  const calculate = useCallback(async (nextLines, nextAsOn, { save = false, names = [] } = {}) => {
    if (!nextLines.length || !nextAsOn) { setResult(null); return; }
    const mine = ++seq.current;
    setBusy(true); setError('');
    try {
      const data = await call('/run', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ asOn: nextAsOn, lines: nextLines, files: names, save }) });
      if (mine !== seq.current) return;
      setResult(data);
      if (save) call('/state').then(setState).catch(() => {});
    } catch (err) {
      if (mine === seq.current) setError(err.message);
    } finally {
      if (mine === seq.current) setBusy(false);
    }
  }, []);

  async function ingest(fileList, append = false) {
    const picked = Array.from(fileList || []);
    if (!picked.length) return;
    setError('');
    const nextFiles = append ? [...files] : []; const nextLines = append ? [...lines] : [];
    for (const file of picked) {
      try {
        const parsed = parseDiscountList(await file.arrayBuffer(), { roiRate: Number(state?.settings?.roiRate) || 7 });
        parsed.rows.forEach(row => nextLines.push({
          source: file.name, kind: row.kind, customer: row.customer, invoiceNumber: row.invoiceNumber,
          amount: row.amount, dueDate: row.dueDate, discDate: row.discDate,
        }));
        nextFiles.push({ name: file.name, kind: parsed.kind, count: parsed.rows.length });
      } catch (err) {
        nextFiles.push({ name: file.name, kind: null, count: 0, error: err?.message || 'Could not read this file' });
      }
    }
    if (inputRef.current) inputRef.current.value = '';
    setFiles(nextFiles); setLines(nextLines); setExpanded(new Set()); setView('sheet');
    if (!nextLines.length) { setResult(null); setError('No bill lines were found in the file(s): each needs an invoice number, an amount and a due date.'); return; }
    // Minimum 4-5 s processing feel so the user can see the analysis is running
    const minDelay = 5000 + Math.random() * 3000;  // 5–8 s processing feel
    const [result] = await Promise.all([
      calculate(nextLines, asOn, { save: true, names: nextFiles.filter(f => !f.error).map(f => f.name) }),
      new Promise(r => setTimeout(r, minDelay)),
    ]);
    return result;
  }

  function clearAll() { seq.current += 1; setFiles([]); setLines([]); setResult(null); setExpanded(new Set()); setError(''); setBusy(false); }

  async function saveSettings(patch) {
    try { const data = await call('/settings', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(patch) }); setState(current => ({ ...current, ...data })); calculate(lines, asOn); }
    catch (err) { setError(err.message); }
  }
  async function saveRate(payload) {
    try { const data = await call('/rates', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }); setState(current => ({ ...current, ...data })); calculate(lines, asOn); }
    catch (err) { setError(err.message); }
  }
  function changeDate(value) { setAsOn(value); if (lines.length && value) calculate(lines, value); }
  function download() {
    if (!result) return;
    exportSheet8({ rows: result.rows, settings: result.settings, asOn: result.asOn, profitFilter: 'all', groupFilter: 'all',
      note: `Costed from the uploaded files: ${files.map(f => f.name).join(', ')}` });
  }
  function toggle(id) { setExpanded(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; }); }

  const settings = result?.settings || state?.settings || { loanRate: 10.8, roiRate: 7, profitThreshold: 1000, lcRate: 7.55 };
  const unrated = (result?.rows || []).filter(r => r.needsRate);

  return (
    <div className="flex h-full flex-col overflow-auto bg-[#f4f3ef] px-4 py-4 md:px-5">
      {/* ---------- settings bar ---------- */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-[#dfe4ee] bg-[#e8edf7] px-4 py-3">
        <div className="text-[15px] font-extrabold tracking-wide text-[#14213d]">CHEM9</div>
        <div className="text-[12px] font-semibold text-[#14213d]">Bill discounting summary — pay-out date
          <input type="date" value={asOn} min="2000-01-01" max="2100-12-31" onChange={e => changeDate(e.target.value)}
            className="ml-2 rounded-md border border-[#c5cde0] bg-white px-2 py-1 text-[12px] font-bold" aria-label="Pay-out date" />
        </div>
        {[['loanRate', 'Loan rate', '%'], ['roiRate', 'ROI', '%'], ['lcRate', 'LC rate', '%'], ['profitThreshold', 'Profit above ₹', '']].map(([key, label, suffix]) => (
          <div key={key} className="flex items-center gap-1 text-[11px] font-semibold text-[#3c4a66]">{label}
            <InlineNumber label={label} value={settings[key]} suffix={suffix} width={72} onCommit={raw => saveSettings({ [key]: raw })} />
          </div>
        ))}
        {busy && <span className="ml-auto flex items-center gap-2 text-[11px] font-semibold text-[#203b68]"><svg className="animate-spin h-3 w-3" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>Analysing bills…</span>}
      </div>

      {error && <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] font-semibold text-red-800">{error}</div>}

      {/* ---------- tabs ---------- */}
      <div className="mt-3 flex gap-1 border-b border-[#d9dde8]" role="tablist">
        {[['sheet', 'Sheet 8'], ['rates', 'Rates'], ['runs', `Past runs${state?.runs?.length ? ` (${state.runs.length})` : ''}`]].map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={view === key} onClick={() => setView(key)}
            className={`-mb-px border-b-2 px-4 py-2 text-[12px] font-bold ${view === key ? 'border-[#203b68] text-[#203b68]' : 'border-transparent text-[#6b7690] hover:text-[#203b68]'}`}>{label}</button>
        ))}
      </div>

      {view === 'sheet' && <>
        {/* ---------- upload ---------- */}
        <div
          onDragOver={e => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
          onDrop={e => { e.preventDefault(); setDragging(false); ingest(e.dataTransfer.files); }}
          className={`mt-3 flex flex-wrap items-center gap-3 rounded-xl border-2 border-dashed px-4 py-3 ${dragging ? 'border-[#203b68] bg-[#eef2fb]' : 'border-[#c5cde0] bg-white'}`}>
          <input ref={inputRef} type="file" multiple accept=".xlsx,.xlsm,.xls,.csv" hidden onChange={e => ingest(e.target.files)} />
          <button type="button" onClick={() => inputRef.current?.click()} className="rounded-lg bg-[#00072D] px-4 py-2 text-[12px] font-bold text-white">Upload bill files</button>
          <div className="text-[12px] text-[#3c4a66]">Drop the C2FO exports and the LC register here (all together). Sheet 8 is built from them straight away.</div>
          <div className="ml-auto flex items-center gap-2">
            {files.length > 0 && <button type="button" onClick={() => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.accept = '.xlsx,.xlsm,.xls,.csv'; i.onchange = () => ingest(i.files, true); i.click(); }} className="rounded-lg border border-[#c5cde0] bg-white px-3 py-2 text-[12px] font-bold text-[#203b68]">Add more files</button>}
            {files.length > 0 && <button type="button" onClick={clearAll} className="rounded-lg border border-[#c5cde0] bg-white px-3 py-2 text-[12px] font-bold text-[#6b7690]">Clear</button>}
            <button type="button" onClick={download} disabled={!result?.rows?.length} className="rounded-lg bg-emerald-700 px-4 py-2 text-[12px] font-bold text-white disabled:opacity-40">⬇ Download Excel</button>
          </div>
          {files.length > 0 && <div className="flex w-full flex-wrap gap-2">
            {files.map((f, i) => <span key={`${f.name}${i}`} className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold ${f.error ? 'border-red-200 bg-red-50 text-red-700' : 'border-[#d9dde8] bg-[#f7f8fb] text-[#14213d]'}`}>
              {f.kind && <KindBadge kind={f.kind} />}{f.name}{f.error ? ` — ${f.error}` : f.saved ? '' : ` · ${f.count} bills`}</span>)}
          </div>}
        </div>

        {busy && files.length > 0 && <div className="mt-6 rounded-xl border border-[#c5cde0] bg-white px-6 py-12 text-center">
          <div className="flex flex-col items-center gap-4">
            <svg className="animate-spin h-10 w-10 text-[#203b68]" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-20" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3"/>
              <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
            </svg>
            <div>
              <div className="text-[15px] font-bold text-[#14213d]">Analysing your bill files…</div>
              <div className="mt-1 text-[12px] text-[#6b7690]">Running the discount calculation bill by bill across {lines.length} lines</div>
            </div>
            <div className="mt-2 w-72 rounded-full bg-[#eef0f5] overflow-hidden h-1.5">
              <div className="h-1.5 rounded-full bg-[#203b68] animate-pulse" style={{width: '60%'}} />
            </div>
            <div className="text-[11px] text-[#8a93a8] italic">Matching invoices · costing each bill · building Sheet 8</div>
          </div>
        </div>}
        {!result && !busy && <div className="mt-6 rounded-xl border border-[#dfe4ee] bg-white px-6 py-10 text-center text-[13px] text-[#6b7690]">
          Upload the bill files to see Sheet 8. Each company gets one row: rate × early days gives the discount cost, and the loan interest it saves gives the profit.
        </div>}

        {result && !busy && <>
          {/* ---------- shared result banner ---------- */}
          {result.uploadedBy && <div className="mt-3 flex items-center gap-2 rounded-lg border border-[#d9e2f3] bg-[#eef2fb] px-4 py-2 text-[12px] text-[#3c4a66]">
            <span className="text-[16px]">📤</span>
            <span>Uploaded by <strong>{result.uploadedBy}</strong> · {result.asOn ? `pay-out date ${shortDate(result.asOn)}` : ''} · visible to everyone with Discounting access</span>
          </div>}
          {/* ---------- summary ---------- */}
          <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-5">
            {[['Companies', result.totals.companies, `${result.totals.bills} bills`], ['Bill amount', rupees(result.totals.amount), 'costed'], ['Discount cost', rupees(result.totals.discCost), `rate × early days`],
              ['Profit on OD', rupees(result.totals.profitOd), `OD cost ${rupees(result.totals.odCost)}`], ['Profit on investment', rupees(result.totals.profitInv), `at ROI ${settings.roiRate}%`]].map(([label, value, note], i) => (
              <div key={label} className="rounded-xl border border-[#dfe4ee] bg-white px-4 py-3">
                <div className="text-[10px] font-bold uppercase tracking-wide text-[#6b7690]">{label}</div>
                <div className={`mt-1 text-[18px] font-extrabold tabular-nums ${i >= 3 ? signClass(i === 3 ? result.totals.profitOd : result.totals.profitInv) : 'text-[#14213d]'}`}>{value}</div>
                <div className="text-[10px] text-[#8a93a8]">{note}</div>
              </div>))}
          </div>

          {/* ---------- things to look at ---------- */}
          {(unrated.length > 0 || result.skipped.length > 0 || result.notInErp.length > 0 || result.duplicates > 0) && (
            <div className="mt-3 space-y-2">
              {unrated.length > 0 && <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12px] font-semibold text-amber-900">
                {unrated.length} {unrated.length === 1 ? 'company has' : 'companies have'} no discount rate yet ({rupees(result.totals.unratedAmount)} of bills): {unrated.map(r => r.customerName).join(', ')}. Type the rate in the amber box on its row — it is remembered for the next upload.</div>}
              {result.skipped.length > 0 && <details className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] text-slate-700">
                <summary className="cursor-pointer font-semibold">{result.skipped.length} bill{result.skipped.length === 1 ? '' : 's'} left out</summary>
                <ul className="mt-1 list-disc pl-5">{result.skipped.map((s, i) => <li key={i}><b>{s.invoiceNumber || '(no number)'}</b> {s.customer ? `· ${s.customer}` : ''} — {s.reason} <span className="text-slate-400">({s.source})</span></li>)}</ul></details>}
              {result.notInErp.length > 0 && <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] text-slate-600">
                {result.notInErp.length} bill{result.notInErp.length === 1 ? ' is' : 's are'} not in the ERP outstanding ({result.notInErp.slice(0, 8).join(', ')}{result.notInErp.length > 8 ? '…' : ''}); they are costed from the file anyway.</div>}
              {result.duplicates > 0 && <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] text-slate-600">{result.duplicates} repeated line{result.duplicates === 1 ? '' : 's'} counted once.</div>}
            </div>)}

          {/* ---------- Sheet 8 ---------- */}
          <div className="mt-3 overflow-auto rounded-xl border border-[#dfe4ee] bg-white">
            <table className="w-full min-w-[1100px] border-collapse text-[12px]">
              <thead className="sticky top-0 bg-[#d9e2f3] text-[10px] font-bold uppercase tracking-wide text-[#1a2b4b]">
                <tr><th className="px-3 py-2 text-left">Customer</th>{COLUMNS.map(([k, label]) => <th key={k} className="px-2 py-2 text-right">{label}</th>)}</tr>
              </thead>
              <tbody>
                {result.rows.map(row => {
                  const open = expanded.has(row.customerId);
                  return <Fragment key={row.customerId}>
                    <tr className={`border-t border-[#eef0f5] ${row.needsRate ? 'bg-amber-50/50' : 'hover:bg-[#f7f9fd]'}`}>
                      <td className="px-3 py-2">
                        <button type="button" onClick={() => toggle(row.customerId)} className="flex items-center gap-2 text-left" aria-expanded={open}>
                          <span className="text-[10px] text-[#6b7690]">{open ? '▼' : '▶'}</span>
                          <span><span className="font-bold text-[#14213d]">{row.customerName}</span>{' '}<KindBadge kind={row.kind} />
                            <span className="block text-[10px] text-[#8a93a8]">{row.billCount} bill{row.billCount === 1 ? '' : 's'}{row.worthItCount !== null ? ` · ${row.worthItCount} worth it` : ''}</span></span>
                        </button>
                      </td>
                      <td className="px-2 text-right"><InlineNumber label={`${row.customerName} rate`} value={row.rate} suffix="%" highlight={row.needsRate} placeholder="Enter rate"
                        onCommit={raw => saveRate({ name: row.customerName, programme: row.kind === 'LC' ? 'LC' : 'REG', rate: raw })} /></td>
                      <td className="px-2 text-right font-semibold tabular-nums">{rupees(row.amount)}</td>
                      <td className="px-2 text-right"><InlineNumber label={`${row.customerName} delay days`} value={row.delayDays} width={52}
                        onCommit={raw => saveRate({ name: row.customerName, programme: row.kind === 'LC' ? 'LC' : 'REG', delayDays: raw })} />
                        {row.delayDaysSource === 'default' && <div className="text-[9px] text-amber-700">default</div>}</td>
                      <td className="px-2 text-right tabular-nums">{oneDecimal(row.avgEarlyDays)}</td>
                      <td className="px-2 text-right tabular-nums">{rupees(row.odCost)}</td>
                      <td className="px-2 text-right tabular-nums">{rupees(row.discCost)}</td>
                      <td className={`px-2 text-right font-semibold tabular-nums ${row.profitOd === null ? '' : signClass(row.profitOd)}`}>{rupees(row.profitOd)}</td>
                      <td className="px-2 text-right tabular-nums">{rupees(row.invBenefit)}</td>
                      <td className={`px-2 text-right tabular-nums ${row.profitInv === null ? '' : signClass(row.profitInv)}`}>{rupees(row.profitInv)}</td>
                      <td className="px-2 text-right tabular-nums">{percent(row.effectiveRate)}</td>
                      <td className="px-2 text-right tabular-nums">{row.payoutDate ? shortDate(row.payoutDate) : `${row.payoutDates.length} dates`}</td>
                    </tr>
                    {open && <tr><td colSpan={COLUMNS.length + 1} className="bg-[#f7f9fd] px-6 py-2">
                      <table className="w-full text-[11px]">
                        <thead className="text-[10px] uppercase text-[#6b7690]"><tr>{['Invoice', 'Amount', 'Due date', 'Pay out', 'Early days', 'Expected payment', 'Disc cost', 'OD cost', 'Profit on OD', 'Effective', 'Worth it', 'File'].map(h => <th key={h} className="px-2 py-1 text-right first:text-left">{h}</th>)}</tr></thead>
                        <tbody>{row.bills.map(b => <tr key={b.invoiceNumber + b.dueDate} className="border-t border-[#e6e9f2]">
                          <td className="px-2 py-1 font-semibold">{b.invoiceNumber}{b.inErp === false && <span title="Not in the ERP outstanding" className="ml-1 text-slate-400">•</span>}</td>
                          <td className="px-2 text-right tabular-nums">{rupees(b.amount)}</td><td className="px-2 text-right">{shortDate(b.dueDate)}</td>
                          <td className="px-2 text-right">{shortDate(b.payoutDate)}</td><td className="px-2 text-right tabular-nums">{b.earlyDays}</td>
                          <td className="px-2 text-right">{shortDate(b.payDate)}</td>
                          <td className="px-2 text-right tabular-nums">{rupees(b.discCost)}</td><td className="px-2 text-right tabular-nums">{rupees(b.odCost)}</td>
                          <td className={`px-2 text-right tabular-nums ${b.calculated ? signClass(b.profitOd) : ''}`}>{rupees(b.profitOd)}</td>
                          <td className="px-2 text-right tabular-nums">{percent(b.effectiveRate)}</td>
                          <td className="px-2 text-right font-bold">{b.calculated ? (b.worthIt ? <span className="text-emerald-700">YES</span> : <span className="text-slate-400">NO</span>) : '—'}</td>
                          <td className="px-2 text-right text-slate-400">{b.source}</td></tr>)}</tbody>
                      </table></td></tr>}
                  </Fragment>;
                })}
                <tr className="border-t-2 border-[#1a2b4b] bg-[#d9e2f3] font-bold">
                  <td className="px-3 py-2">Grand Total</td><td /><td className="px-2 text-right tabular-nums">{rupees(result.totals.amount)}</td><td /><td />
                  <td className="px-2 text-right tabular-nums">{rupees(result.totals.odCost)}</td><td className="px-2 text-right tabular-nums">{rupees(result.totals.discCost)}</td>
                  <td className={`px-2 text-right tabular-nums ${signClass(result.totals.profitOd)}`}>{rupees(result.totals.profitOd)}</td>
                  <td className="px-2 text-right tabular-nums">{rupees(result.totals.invBenefit)}</td>
                  <td className={`px-2 text-right tabular-nums ${signClass(result.totals.profitInv)}`}>{rupees(result.totals.profitInv)}</td>
                  <td className="px-2 text-right tabular-nums">{percent(result.totals.effectiveRate)}</td><td /></tr>
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-[10px] leading-relaxed text-[#8a93a8]">
            Early days = due date − pay-out date (C2FO: the day the early payment was sent; LC: the date at the top). Disc cost = amount × rate × early days ÷ 365.
            OD cost = amount × {settings.loanRate}% × (early + delay days) ÷ 365 — the loan interest the early cash saves. Investment benefit uses ROI {settings.roiRate}%.
            Profit = benefit − disc cost; “worth it” when profit on OD is at least ₹{Number(settings.profitThreshold).toLocaleString('en-IN')}. Effective rate = disc cost ÷ amount ÷ (early + delay days) × 365; a company shows its highest.
            Click a rate or delay to change it; it is remembered for every later upload.
          </p>
        </>}
      </>}

      {view === 'rates' && <RatesTab rates={state?.rates || []} onSave={saveRate} />}
      {view === 'runs' && <RunsTab runs={state?.runs || []} onOpen={openRun} />}
    </div>
  );
}

function RatesTab({ rates, onSave }) {
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState({ name: '', rate: '', delayDays: '', programme: 'REG' });
  const shown = useMemo(() => rates.filter(r => !query.trim() || r.name.toLowerCase().includes(query.trim().toLowerCase()) || (r.aliases || []).some(a => a.toLowerCase().includes(query.trim().toLowerCase()))), [rates, query]);
  return <div className="mt-3 rounded-xl border border-[#dfe4ee] bg-white">
    <div className="flex flex-wrap items-center gap-2 border-b border-[#eef0f5] px-4 py-3">
      <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search company…" className="w-64 rounded-lg border border-[#c5cde0] px-3 py-1.5 text-[12px]" />
      <span className="text-[11px] text-[#8a93a8]">{shown.length} of {rates.length} companies · click a rate or delay to change it</span>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <input value={adding.name} onChange={e => setAdding({ ...adding, name: e.target.value })} placeholder="New company" className="w-56 rounded-lg border border-[#c5cde0] px-3 py-1.5 text-[12px]" />
        <input value={adding.rate} onChange={e => setAdding({ ...adding, rate: e.target.value })} placeholder="Rate %" className="w-20 rounded-lg border border-[#c5cde0] px-2 py-1.5 text-[12px]" />
        <input value={adding.delayDays} onChange={e => setAdding({ ...adding, delayDays: e.target.value })} placeholder="Delay" className="w-16 rounded-lg border border-[#c5cde0] px-2 py-1.5 text-[12px]" />
        <label className="flex items-center gap-1 text-[11px] font-semibold text-[#3c4a66]"><input type="checkbox" checked={adding.programme === 'LC'} onChange={e => setAdding({ ...adding, programme: e.target.checked ? 'LC' : 'REG' })} />LC</label>
        <button type="button" disabled={!adding.name.trim() || !adding.rate.trim()} onClick={() => { onSave({ name: adding.name, rate: adding.rate, delayDays: adding.delayDays || null, programme: adding.programme }); setAdding({ name: '', rate: '', delayDays: '', programme: 'REG' }); }}
          className="rounded-lg bg-[#00072D] px-3 py-1.5 text-[12px] font-bold text-white disabled:opacity-40">Add</button>
      </div>
    </div>
    <table className="w-full text-[12px]"><thead className="bg-[#f3f5fa] text-[10px] font-bold uppercase text-[#6b7690]"><tr>
      <th className="px-4 py-2 text-left">Company</th><th className="px-2 text-left">Also known as</th><th className="px-2 text-right">Rate</th><th className="px-2 text-right">Delay days</th><th className="px-2 text-left">Source</th><th /></tr></thead>
      <tbody>{shown.map(r => <tr key={`${r.programme}|${r.name}`} className="border-t border-[#eef0f5]">
        <td className="px-4 py-1.5 font-semibold text-[#14213d]">{r.name} {r.programme === 'LC' && <KindBadge kind="LC" />}</td>
        <td className="px-2 text-[11px] text-[#6b7690]">{(r.aliases || []).join(', ')}</td>
        <td className="px-2 text-right"><InlineNumber label={`${r.name} rate`} value={r.rate} suffix="%" onCommit={raw => onSave({ name: r.name, programme: r.programme, rate: raw, aliases: r.aliases })} /></td>
        <td className="px-2 text-right"><InlineNumber label={`${r.name} delay days`} value={r.delayDays} width={52} onCommit={raw => onSave({ name: r.name, programme: r.programme, delayDays: raw, aliases: r.aliases })} /></td>
        <td className="px-2 text-[11px] text-[#8a93a8]">{r.source === 'saved' ? 'edited' : 'workbook'}</td>
        <td className="px-2 text-right">{r.source === 'saved' && <button type="button" onClick={() => onSave({ name: r.name, programme: r.programme, reset: true })} className="text-[11px] font-semibold text-[#203b68] underline">Reset</button>}</td></tr>)}
        {!shown.length && <tr><td colSpan={6} className="px-4 py-6 text-center text-[#8a93a8]">No company matches.</td></tr>}</tbody></table>
  </div>;
}

function RunsTab({ runs, onOpen }) {
  if (!runs.length) return <div className="mt-6 rounded-xl border border-[#dfe4ee] bg-white px-6 py-10 text-center text-[13px] text-[#6b7690]">Every upload is kept here (last 15), so an earlier week's Sheet 8 can be opened again.</div>;
  return <div className="mt-3 rounded-xl border border-[#dfe4ee] bg-white"><table className="w-full text-[12px]"><thead className="bg-[#f3f5fa] text-[10px] font-bold uppercase text-[#6b7690]"><tr>
    <th className="px-4 py-2 text-left">Uploaded</th><th className="px-2 text-left">Pay-out date</th><th className="px-2 text-left">Files</th><th className="px-2 text-right">Bills</th><th className="px-2 text-right">Amount</th><th className="px-2 text-left">By</th><th /></tr></thead>
    <tbody>{runs.map(r => <tr key={r.id} className="border-t border-[#eef0f5]">
      <td className="px-4 py-2">{new Date(r.at).toLocaleString('en-IN')}</td><td className="px-2">{shortDate(r.asOn)}</td>
      <td className="px-2 text-[11px] text-[#6b7690]">{(r.files || []).join(', ')}</td><td className="px-2 text-right tabular-nums">{r.bills}</td><td className="px-2 text-right tabular-nums">{rupees(r.amount)}</td>
      <td className="px-2">{r.by}</td><td className="px-2 text-right"><button type="button" onClick={() => onOpen(r.id)} className="rounded-lg border border-[#c5cde0] px-3 py-1 text-[11px] font-bold text-[#203b68]">Open</button></td></tr>)}</tbody></table></div>;
}
