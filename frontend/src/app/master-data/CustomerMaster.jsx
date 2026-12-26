'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '@/lib/shared/toast';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/app/shared/ColumnFilters';
import { IconButton, TH, Toolbar } from '@/app/shared/ui';
import { useCanUpload } from '@/lib/shared/useCanUpload';
import { money, inLakhs } from '@/lib/shared/money';
import { FLAGS, Flag, FlagButton, nextLevel } from '@/app/shared/PriorityFlag';

/* Customer Data: the customer master. Click a master cell to change it; the columns after Status are read only.
   Filters and sort are in the column headers. */
const COLUMNS = [
  { key: 'name', label: 'Customer Name', type: 'text', value: r => r.name },
  { key: 'priority', label: 'Priority', type: 'text', value: r => FLAGS[r.priority || 1].name, sortValue: r => r.priority || 1, flag: true },
  { key: 'paymentTerms', label: 'Payment Terms', type: 'text', value: r => r.paymentTerms, list: 'paymentTerms' },
  { key: 'salesman', label: 'Salesman', type: 'text', value: r => r.salesman, list: 'salesman' },
  { key: 'quarterTargetMt', label: 'Target (MT / quarter)', type: 'number', value: r => r.quarterTargetMt, num: true },
  { key: 'reviewer', label: 'Reviewer', type: 'text', value: r => r.reviewer, list: 'reviewer' },
  { key: 'avgEarly', label: 'Avg Early Days', type: 'number', value: r => r.avgEarly, num: true },
  { key: 'avgDelay', label: 'Avg Delay Days', type: 'number', value: r => r.avgDelay, num: true },
  { key: 'status', label: 'Status', type: 'text', value: r => r.status, select: ['Active', 'Not Active'] },
];
// Held elsewhere (Offers, Customer Directory, Credit Limit, Targets) and shown here read only.
const DETAILS = [
  { key: 'goal', label: 'Salesman target', type: 'text', value: r => r.goal },
  { key: 'goalDone', label: 'Salesman progress %', type: 'number', value: r => r.goalDone, num: true },
  { key: 'contact', label: 'Contact', type: 'text', value: r => r.contact },
  { key: 'phone', label: 'Phone', type: 'text', value: r => r.phone },
  { key: 'toMails', label: 'TO Mails', type: 'text', value: r => r.toMails, wide: true },
  { key: 'ccMails', label: 'CC Mails', type: 'text', value: r => r.ccMails, wide: true },
  { key: 'credit', get label() { return inLakhs() ? 'Credit (₹ L)' : 'Credit (₹)'; }, type: 'number', value: r => (r.credit == null ? null : r.credit / (inLakhs() ? 1e5 : 1)), money: true },
  { key: 'expo', get label() { return inLakhs() ? 'Expo (₹ L)' : 'Expo (₹)'; }, type: 'number', value: r => (r.expo == null ? null : r.expo / (inLakhs() ? 1e5 : 1)), money: true },
];
const ALL_COLUMNS = [...COLUMNS, ...DETAILS];
function detail(r, c) {
  if (c.money) return r[c.key] == null ? '' : money(r[c.key]);
  return r[c.key] == null ? '' : String(r[c.key]);
}
const show = (r, c) => (r[c.key] == null || r[c.key] === '' ? '' : c.num ? Number(r[c.key]).toLocaleString('en-IN', { maximumFractionDigits: 1 }) : String(r[c.key]));
const inp = 'w-full rounded border border-[#1b4f99] bg-white px-1.5 py-0.5 text-[12px] focus:outline-none';
const PAGE = 200;
const BLANK_ROW = { name: '', paymentTerms: '', salesman: '', reviewer: '', avgEarly: '', avgDelay: '', status: 'Active', quarterTargetMt: '', priority: 1 };

export default function CustomerMaster({ canEdit = true }) {
  const { toast } = useToast();
  const [data, setData] = useState({ rows: [], options: {} });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [edit, setEdit] = useState(null);           // { key, col, value }
  const [adding, setAdding] = useState(null);
  const fileRef = useRef(null);
  const canUpload = useCanUpload();

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/master-data/customer-master', { cache: 'no-store' });
      if (!res.ok) throw new Error('Unable to load the customer master');
      setData(await res.json());
    } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function call(url, options, working) {
    setBusy(working); setError('');
    try {
      const res = await fetch(url, options);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof body.detail === 'string' ? body.detail : 'The change was not saved');
      setData({ rows: body.rows, options: body.options, targets: body.targets });
      return body;
    } catch (e) { setError(e.message); return null; } finally { setBusy(''); }
  }
  const put = (row, originalName) => call('/api/master-data/customer-master/row', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...row, originalName }) }, 'Saving…');

  async function commit() {
    if (!edit) return;
    const row = data.rows.find((r) => r.key === edit.key);
    const col = COLUMNS.find((c) => c.key === edit.col);
    setEdit(null);
    if (!row || String(row[col.key] ?? '') === String(edit.value)) return;
    // The old name always goes along: without it the server reads the edit as a second customer of the same name and refuses it.
    if (await put({ ...row, [col.key]: edit.value }, row.name)) toast('Saved');
  }
  async function upload(file) {
    if (!file) return;
    const fd = new FormData(); fd.append('file', file);
    const body = await call('/api/master-data/customer-master/upload', { method: 'POST', body: fd }, 'Reading the file…');
    if (body) setNotice({ message: body.message, problems: body.problems || [], more: Math.max(0, (body.problemCount || 0) - (body.problems || []).length) });
    if (fileRef.current) fileRef.current.value = '';
  }
  async function download() {
    setBusy('Preparing the Excel…');
    try {
      const res = await fetch('/api/master-data/customer-master/download', { cache: 'no-store' });
      if (!res.ok) throw new Error('Download failed');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a'); a.href = url; a.download = `Customer_Master_${new Date().toISOString().slice(0, 10)}.xlsx`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  }
  async function remove(r) {
    if (!window.confirm(`Remove "${r.name}" from the customer master?`)) return;
    if (await call(`/api/master-data/customer-master/row?name=${encodeURIComponent(r.name)}`, { method: 'DELETE' }, 'Removing…')) toast('Removed');
  }

  const table = useColumnTable(data.rows, ALL_COLUMNS, { sort: { key: 'name', dir: 'asc' } });
  const view = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? table.rows.filter((r) => `${r.name} ${r.salesman} ${r.reviewer} ${r.paymentTerms} ${r.contact} ${r.phone} ${r.toMails}`.toLowerCase().includes(q)) : table.rows;
  }, [table.rows, search]);
  useEffect(() => setLimit(PAGE), [search, table.filters, table.sort]);
  const opts = data.options || {};

  function cell(r, c) {
    if (c.flag) {
      const level = r.priority || 1;
      if (!canEdit) return <Flag level={level} />;
      return <FlagButton level={level} name={r.name} disabled={!!busy} onClick={async () => { if (await put({ ...r, priority: nextLevel(level) }, r.name)) toast(`${r.name}: ${FLAGS[nextLevel(level)].name} flag`); }} />;
    }
    if (!canEdit) return <span>{show(r, c)}</span>;
    if (edit && edit.key === r.key && edit.col === c.key) {
      const common = { autoFocus: true, className: inp, value: edit.value ?? '', onChange: (e) => setEdit({ ...edit, value: e.target.value }), onBlur: commit,
        onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setEdit(null); } };
      if (c.select) return <select {...common}>{c.select.map((o) => <option key={o}>{o}</option>)}</select>;
      return <input {...common} type={c.num ? 'number' : 'text'} min={c.num ? 0 : undefined} step={c.num ? 0.1 : undefined} list={c.list ? `cm-${c.list}` : undefined} />;
    }
    const text = show(r, c);
    const chip = c.key === 'status' ? (r.status === 'Active' ? 'rounded bg-green-50 px-1.5 py-0.5 text-[11px] text-green-700' : 'rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-500') : '';
    return <button type="button" title="Click to change" className="block min-h-[20px] w-full rounded px-1 text-left hover:bg-[#eef3fb]" onClick={() => setEdit({ key: r.key, col: c.key, value: r[c.key] ?? '' })}>
      {text ? <span className={chip}>{text}</span> : <span className="text-gray-300">—</span>}</button>;
  }

  return <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[#e0ddd4] bg-white">
    <Toolbar search={search} onSearch={setSearch} placeholder="Search customers" count={`${view.length.toLocaleString('en-IN')} of ${data.rows.length.toLocaleString('en-IN')}`}>
      {canEdit && <>
        {canUpload && <input ref={fileRef} type="file" accept=".xlsx,.xls,.xlsm,.csv" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />}
        {canUpload && <IconButton icon="upload" label="Upload Excel / CSV" onClick={() => fileRef.current?.click()} disabled={!!busy} />}
        <IconButton icon="download" label="Download Excel" onClick={download} disabled={!!busy} />
        <IconButton icon="plus" label="Add customer" tone="primary" onClick={() => setAdding({ ...BLANK_ROW })} />
      </>}
      {!canEdit && <IconButton icon="download" label="Download Excel" onClick={download} disabled={!!busy} />}
    </Toolbar>
    {busy && <p role="status" className="bg-blue-50 px-3 py-1.5 text-[12px] text-blue-900">{busy}</p>}
    {error && <p role="alert" className="bg-red-50 px-3 py-1.5 text-[12px] text-red-600">{error}</p>}
    {notice && <div role="status" className="border-b border-green-100 bg-green-50 px-3 py-1.5 text-[12px] text-green-800">
      <div className="flex justify-between gap-2"><span>{notice.message}</span><button className="text-green-900" onClick={() => setNotice(null)} aria-label="Dismiss">✕</button></div>
      {notice.problems.length > 0 && <ul className="mt-1 list-disc pl-5 text-amber-800">{notice.problems.map((p) => <li key={p}>{p}</li>)}{notice.more > 0 && <li>…and {notice.more} more</li>}</ul>}
    </div>}
    {(data.targets || []).length > 0 && <div className="flex flex-wrap items-center gap-2 border-b border-[#eceadf] px-3 py-2 text-[11.5px]" aria-label="Quarterly target of each salesman">
      <span className="font-semibold text-gray-500">{data.targets[0].quarter} target (MT)</span>
      {data.targets.map((t) => <span key={t.name} className="rounded-full border border-[#dbe3f3] bg-[#f4f7fd] px-2.5 py-1" title={`${t.customers} customers with a target`}>
        <b className="text-[#1b2943]">{t.name}</b> · <b className="text-[#315bd6]">{t.mt.toLocaleString('en-IN')} MT</b> · sold {t.done.toLocaleString('en-IN')} MT ({t.pct}%)</span>)}
    </div>}
    <ActiveFilters table={table} />
    <datalist id="cm-paymentTerms">{(opts.paymentTerms || []).map((o) => <option key={o} value={o} />)}</datalist>
    <datalist id="cm-salesman">{(opts.salesman || []).map((o) => <option key={o} value={o} />)}</datalist>
    <datalist id="cm-reviewer">{(opts.reviewer || []).map((o) => <option key={o} value={o} />)}</datalist>
    <div className="flex-1 overflow-auto">
      <table className="w-full min-w-[2100px] text-[12px]">
        <thead className="sticky top-0 z-10 bg-[#f0efe9]"><tr>
          {COLUMNS.map((c) => <ColumnHeader key={c.key} table={table} column={c.key} className={TH} />)}
          {DETAILS.map((c) => <ColumnHeader key={c.key} table={table} column={c.key} className={TH} />)}
          {canEdit && <th className="w-10" />}
        </tr></thead>
        <tbody className="divide-y divide-gray-100">
          {loading ? <tr><td colSpan={19} className="py-8 text-center text-gray-400">Loading…</td></tr> : view.slice(0, limit).map((r) => <tr key={r.key} className={r.status === 'Active' ? 'hover:bg-[#fafbfc]' : 'text-gray-500 hover:bg-[#fafbfc]'}>
            {COLUMNS.map((c) => <td key={c.key} className="px-3 py-1.5">
              {cell(r, c)}
              {c.key === 'name' && !r.saved && <span className="ml-2 text-[10px] text-gray-400" title="Not saved in the master yet. Any change here saves it.">from directory</span>}
            </td>)}
            {DETAILS.map((c) => <td key={c.key} className={`px-3 py-1.5 ${c.num || c.money ? 'text-right tabular-nums' : ''} ${c.money ? (c.key === 'credit' ? 'text-[#c0392b]' : 'text-[#7c3aed]') : 'text-gray-700'}`}>
              <span className={`block truncate ${c.wide ? 'max-w-[240px]' : 'max-w-[180px]'}`} title={detail(r, c)}>{detail(r, c) || <span className="text-gray-300">—</span>}</span>
            </td>)}
            {canEdit && <td className="px-2 py-1 text-right">{r.saved && <IconButton icon="trash" label="Remove from master" tone="danger" size="sm" onClick={() => remove(r)} />}</td>}
          </tr>)}
          {!loading && !view.length && <tr><td colSpan={19} className="py-8 text-center text-gray-400">No customers match.</td></tr>}
        </tbody>
      </table>
      {view.length > limit && <div className="p-3 text-center"><button className="rounded-lg border border-[#d5d9e2] px-3 py-1.5 text-[12px]" onClick={() => setLimit((n) => n + 500)}>Show more ({(view.length - limit).toLocaleString('en-IN')} left)</button></div>}
    </div>

    {adding && <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/35 p-4 sm:p-10" onMouseDown={(e) => { if (e.target === e.currentTarget) setAdding(null); }}>
      <div role="dialog" aria-label="Add customer" className="w-full max-w-xl rounded-2xl bg-white p-6 shadow-xl">
        <h3 className="mb-4 text-[15px] font-semibold text-gray-900">Add customer</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {COLUMNS.filter((c) => !c.flag).map((c) => <label key={c.key} className={`text-[11px] font-semibold text-gray-500 ${c.key === 'name' ? 'sm:col-span-2' : ''}`}>{c.label}
            {c.select ? <select className="mt-1 w-full rounded-lg border border-[#d5d9e2] px-2.5 py-1.5 text-[12.5px]" value={adding[c.key]} onChange={(e) => setAdding({ ...adding, [c.key]: e.target.value })}>{c.select.map((o) => <option key={o}>{o}</option>)}</select>
              : <input className="mt-1 w-full rounded-lg border border-[#d5d9e2] px-2.5 py-1.5 text-[12.5px] focus:border-[#1b4f99] focus:outline-none" type={c.num ? 'number' : 'text'} min={c.num ? 0 : undefined} step={c.num ? 0.1 : undefined}
                list={c.list ? `cm-${c.list}` : undefined} value={adding[c.key]} onChange={(e) => setAdding({ ...adding, [c.key]: e.target.value })} />}
          </label>)}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <IconButton icon="close" label="Cancel" onClick={() => setAdding(null)} />
          <IconButton icon="save" label="Save customer" tone="primary" disabled={!!busy || !adding.name.trim()} onClick={async () => { if (await put(adding)) { setAdding(null); toast('Customer added'); } }} />
        </div>
      </div>
    </div>}
  </div>;
}
