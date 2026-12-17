'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '@/lib/toast';
import { extractEmails } from '@/lib/utils';
import { useNavAccess } from '@/components/layout/NavAccess';
import LocationGroupModal from './LocationGroupModal';
import MoreMenu from './MoreMenu';
import { useCanUpload } from '@/lib/useCanUpload';

const DATA_URL = '/api/customers/directory/data';
const PAY_URL = '/api/master-data/customer-average-payment-days';
const PAY_FIELDS = [['averageDaysToPay', 'Avg delay days'], ['averageEarlyDays', 'Avg early days'], ['tdsPercent', 'TDS %', 20]];
const SREPS = ['srep1', 'srep2', 'srep3'];
const FILTERS = [['all', 'All customers'], ['directory', 'In directory'], ['unlisted', 'Only on payment list'], ['conflict', 'Conflicting values']];
const PAGE = 100;
const CONTACT_FIELDS = ['phone', 'emailsText', 'ccMailsText', 'srep1Id', 'srep2Id', 'srep3Id', 'custom'];
const keyOf = row => row.id || `name:${row.name}`;
const text = value => (value === null || value === undefined ? '' : String(value));

/** What a row's inputs show before anything is typed. */
function saved(c) {
  const to = c.toMails?.length ? c.toMails : c.emails?.length ? c.emails : [c.email1].filter(Boolean);
  return { phone: c.phone || '', emailsText: to.join(', '), ccMailsText: (c.ccMails || []).join(', '),
    srep1Id: c.srep1?.id || '', srep2Id: c.srep2?.id || '', srep3Id: c.srep3?.id || '',
    ...Object.fromEntries(PAY_FIELDS.map(([key]) => [key, text(c[key])])) };
}

async function failure(response) {
  const payload = await response.json().catch(() => ({}));
  return new Error(typeof payload.detail === 'string' ? payload.detail : `Request failed (${response.status})`);
}
const asJson = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Master Data > Customer Data: the customer directory and each customer's payment days in one table.
 *  The table is for reading; a row opens in a side panel for editing. */
export default function CustomerDataTab() {
  const [data, setData] = useState({ customers: [], unlisted: [], fields: [], meta: {}, globalTdsPercent: 0.1 });
  const [staff, setStaff] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState(null);              // {row, draft} of the customer in the side panel
  const [panel, setPanel] = useState('');              // '', 'customer' or 'settings'
  const [newCustomer, setNewCustomer] = useState({ name: '', emailsText: '', ccMailsText: '', phone: '' });
  const [newColumn, setNewColumn] = useState('');
  const [globalTds, setGlobalTds] = useState('0.1');
  const [splitCustomer, setSplitCustomer] = useState(null);
  const payFile = useRef(null), contactsFile = useRef(null);
  const canUpload = useCanUpload();
  const { toast } = useToast();
  const { role } = useNavAccess();
  const isAdmin = ['ADMIN', 'SUPER_ADMIN', 'SUPERADMIN'].includes(String(role || '').toUpperCase());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [response, people] = await Promise.all([fetch(DATA_URL, { cache: 'no-store' }), fetch('/api/staff')]);
      if (!response.ok) throw await failure(response);
      const next = await response.json();
      setData(next); setGlobalTds(String(next.globalTdsPercent));
      if (people.ok) setStaff(await people.json());
    } catch (e) { setError(e.message || 'Could not load customer data.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setLimit(PAGE); }, [search, filter]);

  /** Run one action, show what happened, and reload so the table shows what the database holds. */
  async function run(name, action) {
    setBusy(name); setError(''); setMessage('');
    try { const done = await action(); if (done) setMessage(done); await load(); return true; }
    catch (e) { setError(e.message || 'Could not save.'); await load(); return false; }
    finally { setBusy(''); }
  }
  const call = async (url, options) => {
    const response = await fetch(url, options);
    if (!response.ok) throw await failure(response);
    return response.json();
  };

  const all = useMemo(() => [...data.customers, ...data.unlisted], [data]);
  const conflicted = r => Object.keys(r.conflicts || {}).length > 0;
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all.filter(r => (!q || r.name.toLowerCase().includes(q))
      && (filter === 'all' || (filter === 'directory' && r.inDirectory) || (filter === 'unlisted' && !r.inDirectory) || (filter === 'conflict' && conflicted(r))));
  }, [all, search, filter]);

  const openRow = row => { setError(''); setMessage(''); setOpen({ row, draft: { ...saved(row), custom: { ...(row.custom || {}) } } }); };
  const setValue = (field, value) => setOpen(o => ({ ...o, draft: { ...o.draft, [field]: value } }));
  const changed = () => {
    if (!open) return [];
    const before = { ...saved(open.row), custom: open.row.custom || {} };
    return [...CONTACT_FIELDS, ...PAY_FIELDS.map(([key]) => key)].filter(k => JSON.stringify(open.draft[k]) !== JSON.stringify(before[k]));
  };
  const close = () => { if (!changed().length || window.confirm('Discard the changes you have not saved?')) setOpen(null); };

  async function save(event) {
    event.preventDefault();
    const { row, draft } = open, keys = changed();
    if (!keys.length) { setOpen(null); return; }
    const lost = PAY_FIELDS.filter(([key]) => row.conflicts?.[key] && draft[key] === '').map(([, label]) => label);
    const payChanged = PAY_FIELDS.some(([key]) => keys.includes(key));
    if (payChanged && lost.length && !window.confirm(`The file has different values for ${lost.join(', ')}. Saving with it blank removes them. Continue?`)) return;
    const ok = await run('save', async () => {
      if (row.id && keys.some(k => CONTACT_FIELDS.includes(k))) {
        const body = { id: row.id };
        if (keys.includes('phone')) body.phone = draft.phone;
        if (keys.includes('emailsText') || keys.includes('ccMailsText')) {
          body.toMails = extractEmails(draft.emailsText).slice(0, 100);
          body.ccMails = extractEmails(draft.ccMailsText).slice(0, 100);
        }
        if (SREPS.some(r => keys.includes(`${r}Id`))) SREPS.forEach(r => { body[`${r}Id`] = draft[`${r}Id`]; });
        if (keys.includes('custom')) body.custom = draft.custom;
        await call('/api/customers/directory', asJson('PATCH', body));
      }
      if (payChanged) await call(`${PAY_URL}/row`, asJson('PUT', { customerName: row.name, ...Object.fromEntries(PAY_FIELDS.map(([key]) => [key, draft[key]])) }));
      toast(`Saved ${row.name}`);
    });
    if (ok) setOpen(null);                        // on failure the panel stays open with what was typed
  }
  async function addCustomer(event) {
    event.preventDefault();
    const done = await run('add', async () => {
      await call('/api/customers/directory', asJson('POST', { name: newCustomer.name, phone: newCustomer.phone,
        toMails: extractEmails(newCustomer.emailsText).slice(0, 100), ccMails: extractEmails(newCustomer.ccMailsText).slice(0, 100) }));
      return `${newCustomer.name} added.`;
    });
    if (done) { setNewCustomer({ name: '', emailsText: '', ccMailsText: '', phone: '' }); setPanel(''); }
  }
  async function addColumn(event) {
    event.preventDefault();
    const done = await run('column', async () => {
      const field = await call('/api/customers/directory/fields', asJson('POST', { label: newColumn }));
      return `Column "${field.label}" added. Open a customer to type its value, or upload a file with a "${field.label}" column.`;
    });
    if (done) setNewColumn('');
  }
  function removeColumn(field) {
    if (!window.confirm(`Delete the column "${field.label}" and every value in it?`)) return;
    run('column', async () => { await call(`/api/customers/directory/fields/${field.id}`, { method: 'DELETE' }); return `Column "${field.label}" deleted.`; });
  }
  function addListed(names) {
    if (!names && !window.confirm(`Add all ${data.unlisted.length.toLocaleString('en-IN')} names that are only on the payment list to the customer directory?`)) return;
    run('listed', async () => {
      const { added } = await call('/api/customers/directory/add-listed', asJson('POST', names ? { names } : { all: true }));
      setOpen(null);
      return `${added} customer${added === 1 ? '' : 's'} added to the directory.`;
    });
  }
  function remove(row) {
    if (!window.confirm(`Delete "${row.name}"?\nIf they have invoice data, only contact fields will be cleared.`)) return;
    run('delete', async () => {
      const result = await call(`/api/customers/directory?id=${row.id}`, { method: 'DELETE' });
      setOpen(null);
      return result.action === 'cleared' ? `${row.name}: contact fields cleared (has invoice data).` : `${row.name} removed.`;
    });
  }
  function upload(url, file, describe) {
    if (!file) return;
    const body = new FormData(); body.append('file', file);
    run('upload', async () => describe(await call(url, { method: 'POST', body })));
  }
  const uploaded = result => [result.message || 'File read.',
    result.restampedInvoices !== undefined ? `${Number(result.restampedInvoices).toLocaleString('en-IN')} latest-upload invoice(s) restamped.` : '',
    result.addedColumnCustomers ? `Added columns filled for ${result.addedColumnCustomers} customer(s).` : '',
    result.ignoredColumns?.length ? `Columns not imported (add them first as columns): ${result.ignoredColumns.join(', ')}.` : ''].filter(Boolean).join(' ');

  async function exportRows() {
    const { exportToExcel } = await import('@/lib/excel');
    exportToExcel(filtered.map(r => {
      const v = saved(r);
      return { 'Customer': r.name, 'In Directory': r.inDirectory ? 'Yes' : 'No',
        ...Object.fromEntries(PAY_FIELDS.map(([key, label]) => [label, r[key] ?? ''])),
        'Phone': v.phone, 'TO Mails': v.emailsText, 'CC Mails': v.ccMailsText,
        'SRep 1': r.srep1?.name || '', 'SRep 2': r.srep2?.name || '', 'SRep 3': r.srep3?.name || '', 'Credit Limit': r.creditLimit ?? '',
        ...Object.fromEntries(data.fields.map(f => [f.label, r.custom?.[f.id] || ''])) };
    }), 'Customer_Data', 'Customer Data');
  }

  const salesTeam = staff.filter(s => ['SALES_TEAM', 'SREP1', 'SREP2', 'SREP3'].includes(s.role));
  const input = 'w-full h-8 rounded-lg border border-[#d5d9e2] bg-white px-2 text-[12px] focus:outline-none focus:border-[#1b4f99] focus:ring-2 focus:ring-blue-100';
  const button = 'h-8 px-3 rounded-lg border border-[#d5d9e2] bg-white text-[12px] font-medium text-gray-700 hover:bg-[#f6f7fa] disabled:opacity-50';
  const primary = 'h-8 px-3 rounded-lg bg-[#1b4f99] hover:bg-[#163d80] text-white text-[12px] font-semibold disabled:opacity-60';
  const th = 'px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-500 bg-[#f3f4f7] whitespace-nowrap';
  const label = 'block text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-500 mb-1';
  const notices = <>
    {error && <p role="alert" className="mx-3 mt-2 text-[12px] text-red-700 bg-red-50 border border-red-200 p-2 rounded">{error}</p>}
    {message && <p role="status" className="mx-3 mt-2 text-[12px] text-green-800 bg-green-50 border border-green-100 p-2 rounded">{message}</p>}
  </>;

  return (<div className="rounded-xl border border-[#e0e4ec] bg-white flex flex-col h-full min-h-[320px] overflow-hidden">
    <div className="px-3 py-2 border-b border-[#e0e4ec] flex flex-wrap items-center gap-2 shrink-0">
      <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search customers…" aria-label="Search customers" className={`${input} !w-56`} />
      <select value={filter} onChange={e => setFilter(e.target.value)} aria-label="Show" className={`${input} !w-auto`}>{FILTERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <span className="text-[11.5px] text-gray-500">{filtered.length.toLocaleString('en-IN')} customers</span>
      <div className="ml-auto flex gap-2">
        <button type="button" onClick={() => setPanel(panel === 'customer' ? '' : 'customer')} className={button}>+ Customer</button>
        {canUpload && <button type="button" onClick={() => payFile.current?.click()} disabled={!!busy} className={primary} title="Customer plus any of: Avg Delay Days, Avg Early Days, TDS %, or a column you added">{busy === 'upload' ? 'Uploading…' : 'Upload file'}</button>}
        <MoreMenu items={[
          { label: 'Columns and TDS settings', onClick: () => setPanel('settings') },
          ...(canUpload ? [{ label: 'Import contacts', onClick: () => contactsFile.current?.click(), disabled: !!busy }] : []),
          { label: 'Export to Excel', onClick: exportRows, disabled: !filtered.length },
          { label: 'Refresh', onClick: load, disabled: loading },
        ]} />
      </div>
      <input ref={payFile} type="file" accept=".xlsx,.xlsm,.xls,.csv" className="hidden" onChange={e => { upload(PAY_URL, e.target.files?.[0], uploaded); e.target.value = ''; }} />
      <input ref={contactsFile} type="file" accept=".xlsx,.xlsm,.xls,.csv" className="hidden" onChange={e => { upload('/api/upload?type=contacts', e.target.files?.[0], r => r.message || `Contacts imported: ${r.imported ?? 0}.`); e.target.value = ''; }} />
    </div>

    {panel === 'customer' && <form className="px-3 py-2 bg-[#f9fafb] border-b border-[#e0e4ec] flex flex-wrap items-center gap-2" onSubmit={addCustomer}>
      <input value={newCustomer.name} onChange={e => setNewCustomer(p => ({ ...p, name: e.target.value }))} placeholder="Customer name *" required autoFocus className={`${input} !w-56`} />
      <input value={newCustomer.emailsText} onChange={e => setNewCustomer(p => ({ ...p, emailsText: e.target.value }))} placeholder="TO emails, comma separated" className={`${input} !w-64`} />
      <input value={newCustomer.ccMailsText} onChange={e => setNewCustomer(p => ({ ...p, ccMailsText: e.target.value }))} placeholder="CC emails, comma separated" className={`${input} !w-56`} />
      <input value={newCustomer.phone} onChange={e => setNewCustomer(p => ({ ...p, phone: e.target.value }))} placeholder="+91…" className={`${input} !w-32`} />
      <button disabled={!!busy || !newCustomer.name.trim()} className={primary}>Add customer</button>
      <button type="button" onClick={() => setPanel('')} className={button}>Cancel</button>
    </form>}
    {panel === 'settings' && <div className="px-3 py-2 bg-[#f9fafb] border-b border-[#e0e4ec] flex flex-wrap items-center gap-x-6 gap-y-2 text-[12px]">
      <form className="flex items-center gap-2" onSubmit={addColumn}>
        <input value={newColumn} onChange={e => setNewColumn(e.target.value)} placeholder="New column, e.g. GSTIN" maxLength={60} required className={`${input} !w-52`} />
        <button disabled={!!busy || !newColumn.trim()} className={primary}>Add column</button>
      </form>
      {data.fields.length > 0 && <div className="flex flex-wrap items-center gap-1.5">{data.fields.map(f => <span key={f.id} className="inline-flex items-center rounded-full border border-[#d5d9e2] bg-white px-2 py-0.5 text-[11px]">{f.label}
        {isAdmin && <button type="button" onClick={() => removeColumn(f)} aria-label={`Delete column ${f.label}`} className="ml-1.5 text-red-500">×</button>}</span>)}</div>}
      <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); run('tds', async () => { const r = await call(`${PAY_URL}/tds`, asJson('PUT', { globalTdsPercent: globalTds })); return `Global TDS set to ${r.globalTdsPercent}%.`; }); }}>
        <label className="flex items-center gap-2 text-gray-600">Global TDS %<input type="number" min="0" max="20" step="any" required value={globalTds} onChange={e => setGlobalTds(e.target.value)} className={`${input} !w-20`} /></label>
        <button disabled={!!busy} className={button}>Save</button>
      </form>
      <button type="button" onClick={() => setPanel('')} className={`${button} ml-auto`}>Close</button>
    </div>}
    {data.unlisted.length > 0 && <div className="px-3 py-1.5 border-b border-[#f3e2bd] bg-amber-50 text-[11.5px] text-amber-800 flex flex-wrap items-center gap-x-3">
      <span>{data.unlisted.length.toLocaleString('en-IN')} names on the payment list are not in the directory.</span>
      <button type="button" onClick={() => setFilter('unlisted')} className="font-semibold underline">Show them</button>
      <button type="button" onClick={() => addListed()} disabled={!!busy} className="font-semibold underline">{busy === 'listed' ? 'Adding…' : 'Add all to directory'}</button>
    </div>}
    {!open && notices}

    <div className="overflow-auto flex-1 min-h-0">
      <table className="w-full text-[12px]">
        <thead className="sticky top-0 z-10"><tr>
          <th className={`${th} text-left`}>Customer</th>
          <th className={`${th} text-right`}>Delay days</th><th className={`${th} text-right`}>Early days</th><th className={`${th} text-right`}>TDS %</th>
          <th className={`${th} text-left`}>Salesman</th><th className={`${th} text-left`}>Contact</th><th className={`${th} text-right`}>Credit limit</th>
          {data.fields.map(f => <th key={f.id} className={`${th} text-left`}>{f.label}</th>)}
        </tr></thead>
        <tbody>
          {loading && !all.length ? <tr><td colSpan={7 + data.fields.length} className="text-center py-10 text-gray-400">Loading…</td></tr>
            : filtered.slice(0, limit).map(row => {
              const v = saved(row), mails = v.emailsText ? v.emailsText.split(', ') : [];
              const reps = SREPS.map(r => row[r]?.name).filter(Boolean);
              const number = key => row.conflicts?.[key] ? <span className="text-amber-700" title="The file has different values">{row.conflicts[key].join(' / ')}</span>
                : row[key] == null ? <span className="text-gray-300">—</span> : Number(row[key]).toLocaleString('en-IN', { maximumFractionDigits: 2 });
              return <tr key={keyOf(row)} onClick={() => openRow(row)} className={`border-t border-[#f0f1f4] cursor-pointer hover:bg-[#f5f8fd] ${open && keyOf(open.row) === keyOf(row) ? 'bg-[#eef3fb]' : ''}`}>
                <td className="px-3 py-2 max-w-[320px]">
                  <button type="button" className="text-left font-semibold text-gray-900 hover:text-[#1b4f99]">{row.name}</button>
                  {!row.inDirectory && <span className="ml-2 rounded-full bg-amber-100 px-1.5 text-[10px] text-amber-800">Not in directory</span>}
                  {row.parentId && <span className="ml-2 rounded-full bg-amber-50 px-1.5 text-[10px] text-[#b08a2e]">Location group</span>}
                  {row.sameName && <span className="ml-2 rounded-full bg-amber-100 px-1.5 text-[10px] text-amber-800" title="Two directory customers have this name, so the forecast uses the fallback days">Same name twice</span>}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{number('averageDaysToPay')}</td>
                <td className="px-3 py-2 text-right tabular-nums">{number('averageEarlyDays')}</td>
                <td className="px-3 py-2 text-right tabular-nums">{number('tdsPercent')}</td>
                <td className="px-3 py-2 text-gray-700">{reps.length ? reps.join(', ') : <span className="text-gray-300">—</span>}</td>
                <td className="px-3 py-2 text-gray-700 max-w-[240px] truncate">{mails[0] || v.phone || <span className="text-gray-300">—</span>}{mails.length > 1 && <span className="text-gray-400"> +{mails.length - 1}</span>}</td>
                <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{row.creditLimit == null ? <span className="text-gray-300">—</span> : Number(row.creditLimit).toLocaleString('en-IN')}</td>
                {data.fields.map(f => <td key={f.id} className="px-3 py-2 max-w-[180px] truncate">{row.custom?.[f.id] || <span className="text-gray-300">—</span>}</td>)}
              </tr>;
            })}
          {!loading && !filtered.length && <tr><td colSpan={7 + data.fields.length} className="text-center py-10 text-gray-400">No customers found.</td></tr>}
        </tbody>
      </table>
      {filtered.length > limit && <div className="p-3 text-center"><button type="button" onClick={() => setLimit(n => n + PAGE)} className={button}>Show more ({(filtered.length - limit).toLocaleString('en-IN')} remaining)</button></div>}
    </div>

    {open && <div className="fixed inset-0 z-[70] flex justify-end bg-[rgba(14,23,43,.35)]" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <form onSubmit={save} role="dialog" aria-modal="true" aria-label={open.row.name} onKeyDown={e => { if (e.key === 'Escape') close(); }} className="flex h-full w-full max-w-[440px] flex-col bg-white shadow-2xl">
        <div className="flex items-start gap-3 border-b border-[#e0e4ec] px-4 py-3">
          <div className="min-w-0"><h3 className="text-[14px] font-bold text-gray-900 break-words">{open.row.name}</h3>
            <p className="text-[11px] text-gray-500">{!open.row.inDirectory ? 'On the payment list, not in the directory' : open.row.creditLimit == null ? 'No credit limit set' : `Credit limit ${Number(open.row.creditLimit).toLocaleString('en-IN')}`}</p></div>
          <button type="button" onClick={close} aria-label="Close" className="ml-auto px-2 text-lg leading-none text-gray-500">×</button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3 flex flex-col gap-4">
          <div className="grid grid-cols-3 gap-2">
            {PAY_FIELDS.map(([key, name, max], i) => <label key={key}><span className={label}>{name}</span>
              <input type="number" min="0" max={max} step="any" autoFocus={i === 0} value={open.draft[key]} onChange={e => setValue(key, e.target.value)}
                placeholder={open.row.conflicts?.[key] ? open.row.conflicts[key].join(' / ') : key === 'tdsPercent' ? `${data.globalTdsPercent}` : '—'} className={input} /></label>)}
          </div>
          {open.row.inDirectory && <>
            <label><span className={label}>Phone</span><input value={open.draft.phone} onChange={e => setValue('phone', e.target.value)} placeholder="+91…" className={input} /></label>
            <label><span className={label}>TO mails</span><textarea rows={2} value={open.draft.emailsText} onChange={e => setValue('emailsText', e.target.value)} placeholder="Comma separated" className={`${input} !h-auto py-1.5`} /></label>
            <label><span className={label}>CC mails</span><textarea rows={2} value={open.draft.ccMailsText} onChange={e => setValue('ccMailsText', e.target.value)} placeholder="Comma separated" className={`${input} !h-auto py-1.5`} /></label>
            <div className="grid grid-cols-3 gap-2">{SREPS.map((r, i) => <label key={r}><span className={label}>SRep {i + 1}</span>
              <select value={open.draft[`${r}Id`]} onChange={e => setValue(`${r}Id`, e.target.value)} className={input}><option value="">—</option>{salesTeam.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>)}</div>
            {data.fields.map(f => <label key={f.id}><span className={label}>{f.label}</span>
              <input value={open.draft.custom[f.id] || ''} maxLength={500} onChange={e => setValue('custom', { ...open.draft.custom, [f.id]: e.target.value })} className={input} /></label>)}
            {!open.row.parentId && <button type="button" onClick={() => { setSplitCustomer(open.row); setOpen(null); }} className="self-start text-[12px] font-semibold text-[#1b4f99] underline">
              {open.row.groups?.length ? `Location split (${open.row.groups.length})` : 'Split by location'}</button>}
          </>}
        </div>
        {notices}
        <div className="flex items-center gap-2 border-t border-[#e0e4ec] px-4 py-3">
          {open.row.inDirectory && !open.row.parentId && <button type="button" onClick={() => remove(open.row)} disabled={!!busy} className="h-8 px-3 rounded-lg border border-red-200 text-[12px] text-red-600 hover:bg-red-50">Delete</button>}
          {!open.row.inDirectory && <button type="button" onClick={() => addListed([open.row.name])} disabled={!!busy} className={button}>Add to directory</button>}
          <button type="button" onClick={close} className={`${button} ml-auto`}>Cancel</button>
          <button disabled={!!busy || !changed().length} className={primary}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>}
    {splitCustomer && <LocationGroupModal cust={splitCustomer} onClose={() => setSplitCustomer(null)} onSaved={() => { setSplitCustomer(null); load(); }} />}
  </div>);
}
