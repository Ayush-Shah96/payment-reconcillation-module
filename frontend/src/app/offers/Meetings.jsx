'use client';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { salesApi } from '@/lib/offers/api';
import { inputCls, labelCls, btnPrimary, btnGhost } from './Dialogs';
import { todayIsoLocal } from '@/lib/offers/util';

const fmtDate = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const fmtStamp = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

/* Meetings: add a meeting (date, customer, place, notes), and see every meeting with its history (who added or changed what, and when).
   A salesperson sees their own meetings; an admin sees everyone's. */
export default function Meetings({ data, onError, notify, reload }) {
  const isAdmin = !!data.is_admin;
  const blank = { id: null, date: todayIsoLocal(), customer: '', place: '', notes: '' };
  const [form, setForm] = useState(blank);
  const [list, setList] = useState(null);
  const [q, setQ] = useState('');
  const [customerFilter, setCustomerFilter] = useState(null);       // {id, name}: the history of one customer
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(false);

  const byName = useMemo(() => new Map(data.customers.map((c) => [c.name.toLowerCase(), c])), [data.customers]);
  const picked = byName.get(form.customer.trim().toLowerCase()) || null;

  const load = useCallback(async () => {
    const p = new URLSearchParams();
    if (customerFilter) p.set('customer_id', customerFilter.id);
    if (q.trim()) p.set('q', q.trim());
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    try { setList((await salesApi(`/meetings?${p}`)).meetings); } catch (e) { onError(e.message); }
  }, [customerFilter, q, from, to, onError]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);

  const places = useMemo(() => [...new Set((list || []).map((m) => m.place).filter(Boolean))].slice(0, 30), [list]);

  async function save() {
    if (!form.id && !picked) { onError('Choose the customer from the list'); return; }
    setBusy(true);
    try {
      if (form.id) await salesApi(`/meetings/${form.id}`, { method: 'PUT', body: { date: form.date, place: form.place, notes: form.notes } });
      else await salesApi('/meetings', { method: 'POST', body: { customer_id: picked.id, date: form.date, place: form.place, notes: form.notes } });
      notify(form.id ? 'Meeting updated' : `Meeting saved: ${picked.name}`);
      setForm(blank);
      await load();
      reload?.();
    } catch (e) { onError(e.message); } finally { setBusy(false); }
  }
  async function remove(m) {
    if (!window.confirm(`Delete the meeting with ${m.customer} on ${fmtDate(m.date)}?`)) return;
    try { await salesApi(`/meetings/${m.id}`, { method: 'DELETE' }); notify('Meeting deleted'); setOpen(null); await load(); reload?.(); } catch (e) { onError(e.message); }
  }

  const editing = form.id != null;
  return (
    <div>
      <section className="mb-4 rounded-[12px] border border-[#e4e9f1] bg-[#fafbfe] p-4" aria-label={editing ? 'Edit meeting' : 'Add meeting'}>
        <h3 className="mb-3 text-sm font-semibold text-[#1b2943]">{editing ? `Edit meeting · ${form.customer}` : 'Add a meeting'}</h3>
        <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-[150px_minmax(0,1.3fr)_minmax(0,1fr)]">
          <label className={labelCls}>Date<input type="date" className={inputCls} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
          <label className={labelCls}>Customer
            <input className={inputCls} list="meeting-customers" value={form.customer} disabled={editing} placeholder="Type a customer name"
              onChange={(e) => setForm({ ...form, customer: e.target.value })} />
            <datalist id="meeting-customers">{data.customers.slice(0, 2000).map((c) => <option key={c.id} value={c.name} />)}</datalist>
          </label>
          <label className={labelCls}>Place
            <input className={inputCls} list="meeting-places" value={form.place} placeholder="City, plant or office" onChange={(e) => setForm({ ...form, place: e.target.value })} />
            <datalist id="meeting-places">{places.map((p) => <option key={p} value={p} />)}</datalist>
          </label>
        </div>
        <label className={labelCls}>Notes<textarea rows={3} className={inputCls} value={form.notes} placeholder="What was discussed, next steps" onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!editing && form.customer && !picked && <span className="mr-auto text-xs text-[#9a6b1f]">Pick a customer from the list.</span>}
          {editing && <button className={btnGhost} onClick={() => setForm(blank)}>Cancel edit</button>}
          <button className={btnPrimary} disabled={busy || !form.date || (!editing && !picked)} onClick={save}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Save meeting'}</button>
        </div>
      </section>

      <div className="mb-2 flex flex-wrap items-center gap-2">
        <input className={`${inputCls} !w-56`} placeholder="Search customer, place or notes" aria-label="Search meetings" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="flex items-center gap-1 text-xs text-[#77839a]">From <input type="date" className={`${inputCls} !w-36`} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="flex items-center gap-1 text-xs text-[#77839a]">To <input type="date" className={`${inputCls} !w-36`} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        {customerFilter && <button className="rounded-full bg-[#eef3ff] px-3 py-1 text-xs font-semibold text-[#1b3c8c]" onClick={() => setCustomerFilter(null)}>History of {customerFilter.name} ✕</button>}
        <span className="ml-auto text-xs text-[#77839a]">{list ? `${list.length} meeting${list.length === 1 ? '' : 's'}` : 'Loading…'}</span>
      </div>

      <div className="max-h-[48vh] overflow-auto rounded-[10px] border border-[#e4e9f1]">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="sticky top-0 bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] text-[#77839a]">
            <tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Place</th><th className="px-3 py-2">Notes</th>{isAdmin && <th className="px-3 py-2">Met by</th>}<th className="px-3 py-2" /></tr>
          </thead>
          <tbody className="divide-y divide-[#f0f2f6]">
            {(list || []).map((m) => (
              <Fragment key={m.id}>
                <tr className="cursor-pointer hover:bg-[#f7f9fd]" onClick={() => setOpen(open === m.id ? null : m.id)}>
                  <td className="whitespace-nowrap px-3 py-2">{fmtDate(m.date)}</td>
                  <td className="px-3 py-2 font-medium">{m.customer}</td>
                  <td className="px-3 py-2">{m.place || '—'}</td>
                  <td className="max-w-[320px] truncate px-3 py-2 text-[#4c5a71]">{m.notes || '—'}</td>
                  {isAdmin && <td className="px-3 py-2">{m.salesperson}</td>}
                  <td className="whitespace-nowrap px-3 py-2 text-right text-xs text-[#315bd6]">{open === m.id ? 'Hide' : 'History'}</td>
                </tr>
                {open === m.id && (
                  <tr className="bg-[#fafbfe]"><td colSpan={isAdmin ? 6 : 5} className="px-4 py-3">
                    {m.notes && <p className="mb-2 whitespace-pre-wrap text-sm text-[#1b2943]">{m.notes}</p>}
                    <ol className="mb-3 space-y-1 border-l-2 border-[#d6e0f5] pl-3 text-xs text-[#4c5a71]">
                      {(m.history || []).map((h, i) => <li key={i}><b>{h.what}</b> · {h.by} · {fmtStamp(h.at)}</li>)}
                      {!(m.history || []).length && <li>Added {fmtStamp(m.saved_at)}</li>}
                    </ol>
                    <div className="flex flex-wrap gap-2">
                      <button className={btnGhost} onClick={() => setCustomerFilter({ id: m.customer_id, name: m.customer })}>All meetings with this customer</button>
                      <button className={btnGhost} onClick={() => { setForm({ id: m.id, date: m.date, customer: m.customer, place: m.place, notes: m.notes }); window.scrollTo?.({ top: 0 }); }}>Edit</button>
                      <button className={`${btnGhost} !text-[#a23f3f]`} onClick={() => remove(m)}>Delete</button>
                    </div>
                  </td></tr>
                )}
              </Fragment>
            ))}
            {list && !list.length && <tr><td colSpan={isAdmin ? 6 : 5} className="px-3 py-8 text-center text-[#77839a]">No meetings yet. Add the first one above.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
