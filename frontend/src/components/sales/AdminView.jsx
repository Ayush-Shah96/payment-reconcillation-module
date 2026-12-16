'use client';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { salesApi } from './api';
import { Modal, inputCls, labelCls, btnPrimary, btnGhost, DetailsDialog } from './Dialogs';
import { LineChart, Leaderboard } from './Scorecard';
import { shortDate, crore, PLACES, daysAgoText } from './util';

const TABS = [['offered', 'Offered'], ['overdue', 'Overdue offers'], ['people', 'Salespeople'], ['leaderboard', 'Leaderboard'], ['customers', 'Customers']];

export default function AdminView({ data, reload, onError, notify }) {
  const [tab, setTab] = useState('offered');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1 border-b border-[#e4e9f1]" role="tablist">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm ${tab === k ? 'border-[#315bd6] font-semibold text-[#2448b6]' : 'border-transparent text-[#77839a]'}`}>{l}</button>
        ))}
      </div>
      {tab === 'offered' && <AdminOffered data={data} onError={onError} />}
      {tab === 'overdue' && <AdminOverdue data={data} reload={reload} onError={onError} notify={notify} />}
      {tab === 'people' && <AdminPeople data={data} onError={onError} />}
      {tab === 'leaderboard' && <Leaderboard />}
      {tab === 'customers' && <AdminCustomers data={data} reload={reload} onError={onError} notify={notify} />}
    </div>
  );
}

/* ---------- Offered ---------- */
const GROUPS = [['none', 'No grouping'], ['sp', 'Salesperson'], ['day', 'Day'], ['product', 'Product'], ['customer', 'Customer'], ['status', 'Status']];

function AdminOffered({ data, onError }) {
  const today = data.today;
  const monthAgo = new Date(new Date(today).getTime() - 30 * 86400000).toISOString().slice(0, 10);
  const [from, setFrom] = useState(monthAgo);
  const [to, setTo] = useState(today);
  const [soldOnly, setSoldOnly] = useState(false);
  const [sp, setSp] = useState('');
  const [q, setQ] = useState('');
  const [group, setGroup] = useState('sp');
  const [rows, setRows] = useState([]);
  const [period, setPeriod] = useState('day');
  const [byPerson, setByPerson] = useState(null);

  useEffect(() => {
    salesApi(`/admin/offers?from=${from}&to=${to}`).then((d) => setRows(d.rows)).catch((e) => onError(e.message));
  }, [from, to, onError]);
  useEffect(() => {
    salesApi(`/admin/by-salesperson?period=${period}`).then(setByPerson).catch((e) => onError(e.message));
  }, [period, onError]);

  const filtered = useMemo(() => rows.filter((r) => (!soldOnly || r.sold)
    && (!sp || r.salesperson_id === sp)
    && (!q || r.customer.toLowerCase().includes(q.toLowerCase()))), [rows, soldOnly, sp, q]);

  const keyOf = (r) => ({
    sp: r.sp, day: r.entry_date, customer: r.customer, status: r.sold ? 'Sold' : 'Offered',
    product: r.lines.map((l) => l.product).filter(Boolean)[0] || '—',
  }[group] || 'All');

  const groups = useMemo(() => {
    if (group === 'none') return [{ key: 'All', items: filtered }];
    const map = new Map();
    for (const r of filtered) {
      const k = keyOf(r);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(r);
    }
    return [...map.entries()].map(([key, items]) => ({ key, items })).sort((a, b) => String(a.key).localeCompare(String(b.key)));
  }, [filtered, group]); // eslint-disable-line react-hooks/exhaustive-deps

  const totals = useMemo(() => ({
    offered: filtered.length,
    sold: filtered.filter((r) => r.sold).length,
    mt: filtered.reduce((s, r) => s + r.lines.reduce((a, l) => a + (Number(l.qty) || 0), 0), 0),
    value: filtered.reduce((s, r) => s + r.value_crore, 0),
  }), [filtered]);

  function copyTable() {
    const head = ['Date', 'Salesperson', 'Customer', 'Product', 'MT', 'Rate', 'Value Cr', 'Dispatch', 'Payment', 'Freight', 'Status'];
    const lines = filtered.flatMap((r) => (r.lines.length ? r.lines : [{}]).map((l) => [
      r.entry_date, r.sp, r.customer, l.product || '', l.qty ?? '', l.rate ?? '', '', l.deliver || '', l.pay || '', l.freight || '', r.sold ? 'Sold' : 'Offered']));
    navigator.clipboard?.writeText([head, ...lines].map((x) => x.join('\t')).join('\n'));
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-[14px] border border-[#e4e9f1] bg-white p-4">
        <label className={labelCls}>From<input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className={labelCls}>To<input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className={labelCls}>Salesperson
          <select className={inputCls} value={sp} onChange={(e) => setSp(e.target.value)}>
            <option value="">All</option>{data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className={labelCls}>Customer<input className={inputCls} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" /></label>
        <label className={labelCls}>Subtotals by
          <select className={inputCls} value={group} onChange={(e) => setGroup(e.target.value)}>
            {GROUPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={soldOnly} onChange={(e) => setSoldOnly(e.target.checked)} /> Sold only</label>
        <button className={btnGhost} onClick={copyTable}>Copy table</button>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Offered" value={totals.offered} /><Stat label="Sold" value={totals.sold} />
        <Stat label="Metric tonnes" value={totals.mt.toFixed(2)} /><Stat label="Value" value={crore(totals.value)} />
      </div>

      <div className="overflow-x-auto rounded-[14px] border border-[#e4e9f1] bg-white">
        <table className="w-full min-w-[900px] text-left text-sm">
          <thead className="sticky top-0 bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] text-[#77839a]">
            <tr><th className="px-3 py-2 !text-left">Date</th><th className="px-3 py-2 !text-left">Salesperson</th><th className="px-3 py-2 !text-left">Customer</th><th className="px-3 py-2 !text-left">Products</th><th className="px-3 py-2 text-right">MT</th><th className="px-3 py-2 text-right">Value</th><th className="px-3 py-2 !text-left">Status</th></tr>
          </thead>
          <tbody>
            {groups.map((g) => {
              const gMt = g.items.reduce((s, r) => s + r.lines.reduce((a, l) => a + (Number(l.qty) || 0), 0), 0);
              const gSold = g.items.filter((r) => r.sold).length;
              const gVal = g.items.reduce((s, r) => s + r.value_crore, 0);
              return (
                <Fragment key={g.key}>
                  {group !== 'none' && (
                    <tr className="bg-[#315bd6] text-center text-sm font-medium text-white">
                      <td colSpan={7} className="px-3 py-1.5">{String(g.key)}: {g.items.length} offered, {gSold} sold · {gMt.toFixed(2)} MT · {crore(gVal)}</td>
                    </tr>
                  )}
                  {g.items.map((r) => (
                    <tr key={r.id} className="border-t border-[#f0f2f6]">
                      <td className="px-3 py-2">{shortDate(r.entry_date)}</td>
                      <td className="px-3 py-2">{r.sp}</td>
                      <td className="px-3 py-2">{r.customer}</td>
                      <td className="px-3 py-2">{r.lines.map((l) => [l.product, l.qty != null ? `${l.qty} MT` : 'blank', l.rate != null ? `₹${l.rate}` : ''].filter(Boolean).join(' ')).join('; ') || <span className="text-[#9aa5b5]">—</span>}</td>
                      <td className="px-3 py-2 text-right">{r.lines.reduce((a, l) => a + (Number(l.qty) || 0), 0) || '—'}</td>
                      <td className="px-3 py-2 text-right">{r.sold ? r.value_crore.toFixed(2) : '—'}</td>
                      <td className="px-3 py-2">{r.sold ? <span className="text-[#1f8a5b]">Sold</span> : 'Offered'}</td>
                    </tr>
                  ))}
                </Fragment>
              );
            })}
            {!filtered.length && <tr><td colSpan={7} className="px-4 py-8 text-center text-[#77839a]">No offers in this range.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="rounded-[14px] border border-[#e4e9f1] bg-white p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-[#1b2943]">By salesperson</h3>
          <select className={inputCls} value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Period">
            <option value="day">Today</option><option value="week">This week</option><option value="month">This month</option>
            <option value="quarter">This quarter</option><option value="year">This financial year</option><option value="all">Since start</option>
          </select>
        </div>
        {byPerson && (
          <table className="w-full text-sm">
            <thead className="text-xs uppercase text-[#77839a]"><tr><th className="py-1 !text-left">Salesperson</th><th className="text-center">Offered</th><th className="text-center">Sold</th><th className="text-center">Offers a day</th><th className="text-center">Sold a day</th><th className="text-center">Value</th></tr></thead>
            <tbody className="divide-y divide-[#f0f2f6]">
              {byPerson.rows.map((r) => (
                <tr key={r.id}><td className="py-1.5">{r.name}</td><td className="text-center">{r.offered}</td><td className="text-center">{r.sold}</td><td className="text-center">{r.offered_per_day}</td><td className="text-center">{r.sold_per_day}</td><td className="text-center">{r.value_crore.toFixed(2)} Cr</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}


function Stat({ label, value }) {
  return (
    <div className="rounded-[14px] border border-[#e4e9f1] bg-white p-4">
      <div className="text-xs text-[#77839a]">{label}</div>
      <div className="mt-1 text-xl font-semibold text-[#1b2943]">{value}</div>
    </div>
  );
}

/* ---------- Overdue ---------- */
const MODE_LABEL = { offer: 'By offer', sale: 'By sale', meet: 'By meeting' };

function AdminOverdue({ data, reload, onError, notify }) {
  const [mode, setMode] = useState('offer');
  const [chip, setChip] = useState('overdue');
  const steps = mode === 'sale' ? [30, 60, 90] : [15, 30, 45];
  const dueKey = `due_${mode}`;
  const daysKey = `days_${mode}`;
  const overKey = `overdue_${mode}`;

  const rows = useMemo(() => data.customers.filter((c) => !c.is_ignored).filter((c) => {
    if (chip === 'overdue') return c[overKey];
    if (chip === 'everyone') return true;
    const n = steps[Number(chip.replace('t', ''))];
    return c[daysKey] === null || c[daysKey] >= n;
  }).sort((a, b) => (b[daysKey] ?? 1e9) - (a[daysKey] ?? 1e9)), [data.customers, chip, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  const summary = useMemo(() => {
    const m = new Map();
    for (const c of data.customers.filter((x) => !x.is_ignored && x[overKey])) m.set(c.owner, (m.get(c.owner) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [data.customers, overKey]);

  async function toggleStar(c) {
    try { await salesApi(`/customers/${c.id}`, { method: 'PATCH', body: { is_star: !c.is_star } }); notify(c.is_star ? 'Star removed' : 'Star marked'); reload(); } catch (e) { onError(e.message); }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {Object.entries(MODE_LABEL).map(([k, l]) => (
          <button key={k} onClick={() => { setMode(k); setChip('overdue'); }} className={`rounded-full px-3 py-1.5 text-xs ${mode === k ? 'bg-[#315bd6] text-white' : 'border border-[#e4e9f1]'}`}>{l}</button>
        ))}
        <span className="mx-2 text-[#b5bfcd]">|</span>
        {[['overdue', 'Overdue (by the rules)'], ['everyone', 'Everyone'], ['t0', `${steps[0]}+ days`], ['t1', `${steps[1]}+ days`], ['t2', `${steps[2]}+ days`]].map(([k, l]) => (
          <button key={k} onClick={() => setChip(k)} className={`rounded-full px-3 py-1.5 text-xs ${chip === k ? 'bg-[#ECEBE7] text-white' : 'border border-[#e4e9f1]'}`}>{l}</button>
        ))}
      </div>
      <div className="overflow-x-auto rounded-[14px] border border-[#e4e9f1] bg-white">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] text-[#77839a]"><tr><th className="px-3 py-2 !text-left">Customer</th><th className="px-3 py-2 !text-left">Owner</th><th className="px-3 py-2 !text-left">Last {mode === 'meet' ? 'meeting' : mode === 'sale' ? 'sale' : 'offer'}</th><th className="px-3 py-2 text-right">Days since</th><th className="px-3 py-2 text-right">Due every</th><th className="px-3 py-2 text-center">Star</th></tr></thead>
          <tbody className="divide-y divide-[#f0f2f6]">
            {rows.map((c) => (
              <tr key={c.id} className={c[overKey] ? 'bg-[#fdf1f1]' : ''}>
                <td className="px-3 py-2">{c.name}</td>
                <td className="px-3 py-2">{c.owner}</td>
                <td className="px-3 py-2">{c[`last_${mode === 'meet' ? 'meeting' : mode === 'sale' ? 'sale' : 'offer'}`] ? shortDate(c[`last_${mode === 'meet' ? 'meeting' : mode === 'sale' ? 'sale' : 'offer'}`]) : 'Never'}</td>
                <td className="px-3 py-2 text-right tabular-nums">{daysAgoText(c[daysKey])}</td>
                <td className="px-3 py-2 text-right">{c[dueKey]} days</td>
                <td className="px-3 py-2 text-center"><button onClick={() => toggleStar(c)} aria-label="Toggle star" className="text-amber-500">{c.is_star ? '★' : '☆'}</button></td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="px-4 py-8 text-center text-[#77839a]">Nobody in this list.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="rounded-[14px] border border-[#e4e9f1] bg-white p-4">
        <h3 className="mb-2 font-semibold text-[#1b2943]">Overdue by salesperson ({MODE_LABEL[mode].toLowerCase()})</h3>
        {summary.length ? <ul className="grid grid-cols-1 gap-1 text-sm sm:grid-cols-3">{summary.map(([n, k]) => <li key={n}>{n}: <b>{k}</b></li>)}</ul> : <p className="text-sm text-[#77839a]">Nobody is overdue.</p>}
      </div>
    </div>
  );
}

/* ---------- Salespeople ---------- */
const BUCKETS = [['day', 'Daily'], ['week', 'Weekly'], ['month', 'Monthly'], ['quarter', 'Quarterly'], ['year', 'Annually'], ['since', 'Since start']];

function AdminPeople({ data, onError }) {
  const [period, setPeriod] = useState('week');
  const [series, setSeries] = useState(null);
  const [hidden, setHidden] = useState({});
  const [bucket, setBucket] = useState('week');
  const [table, setTable] = useState(null);
  const [avgMode, setAvgMode] = useState(false);
  const [metric, setMetric] = useState('offered');
  const [personIdx, setPersonIdx] = useState(0);
  const [person, setPerson] = useState(null);
  const colours = ['#2563eb', '#059669', '#dc2626', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#4f46e5', '#ea580c', '#0d9488', '#9333ea'];

  useEffect(() => { salesApi(`/series?period=${period}`).then(setSeries).catch((e) => onError(e.message)); }, [period, onError]);
  useEffect(() => { salesApi(`/admin/team-table?bucket=${bucket}`).then(setTable).catch((e) => onError(e.message)); }, [bucket, onError]);
  const pid = data.people[personIdx]?.id;
  useEffect(() => {
    if (!pid) return;
    salesApi(`/admin/person/${pid}`).then(setPerson).catch((e) => onError(e.message));
  }, [pid, onError]);

  const lines = series ? data.people.map((p, i) => ({
    name: p.name, values: series.offered[p.id] || [], color: colours[i % colours.length], hidden: !!hidden[p.id], id: p.id,
  })).filter((l) => !l.hidden) : [];
  const avgLine = series ? { name: 'Company average', values: series.offered_average, color: '#000', dash: '6 4', width: 3 } : null;

  return (
    <div className="space-y-5">
      <div className="rounded-[14px] border border-[#e4e9f1] bg-white p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-[#1b2943]">Everyone together · offers a day</h3>
          <div className="flex flex-wrap gap-1">
            {[['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year'], ['since', 'Since start']].map(([k, l]) => (
              <button key={k} onClick={() => setPeriod(k)} className={`rounded-full px-3 py-1 text-xs ${period === k ? 'bg-[#315bd6] text-white' : 'border border-[#e4e9f1]'}`}>{l}</button>
            ))}
          </div>
        </div>
        {series && <LineChart labels={series.labels} series={[...lines, avgLine]} height={260} />}
        <div className="mt-2 flex flex-wrap gap-2 text-xs">
          {data.people.map((p) => (
            <button key={p.id} onClick={() => setHidden((h) => ({ ...h, [p.id]: !h[p.id] }))} className={`rounded-full border px-2 py-0.5 ${hidden[p.id] ? 'opacity-40' : ''}`}>{p.name}</button>
          ))}
          <button className="rounded-full border px-2 py-0.5 border-[#e2e8f0]" onClick={() => setHidden({})}>Show all</button>
          <button className="rounded-full border px-2 py-0.5 border-[#e2e8f0]" onClick={() => setHidden(Object.fromEntries(data.people.map((p) => [p.id, true])))}>Hide all</button>
        </div>
      </div>

      <div className="rounded-[14px] border border-[#e4e9f1] bg-white p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1">
            {BUCKETS.map(([k, l]) => (
              <button key={k} onClick={() => setBucket(k)} className={`rounded-full px-3 py-1 text-xs ${bucket === k ? 'bg-[#315bd6] text-white' : 'border border-[#e4e9f1]'}`}>{l}</button>
            ))}
          </div>
          <div className="flex gap-2 text-xs">
            <button className={`rounded px-2 py-1 ${metric === 'offered' ? 'bg-[#ECEBE7] text-white' : 'border'}`} onClick={() => setMetric('offered')}>Offered</button>
            <button className={`rounded px-2 py-1 ${metric === 'sold' ? 'bg-[#ECEBE7] text-white' : 'border'}`} onClick={() => setMetric('sold')}>Sold</button>
            <label className="flex items-center gap-1"><input type="checkbox" checked={avgMode} onChange={(e) => setAvgMode(e.target.checked)} /> Average</label>
          </div>
        </div>
        {table && <TeamTable table={table} metric={metric} avgMode={avgMode} />}
      </div>

      <div className="rounded-[14px] border border-[#e4e9f1] bg-white p-4">
        <div className="mb-3 flex items-center justify-between">
          <button className={btnGhost} onClick={() => setPersonIdx((i) => (i - 1 + data.people.length) % data.people.length)}>←</button>
          <h3 className="font-semibold text-[#1b2943]">{person?.name || data.people[personIdx]?.name}</h3>
          <button className={btnGhost} onClick={() => setPersonIdx((i) => (i + 1) % data.people.length)}>→</button>
        </div>
        {person && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Offered today" value={`${person.scorecard.offered_today} of ${person.scorecard.target_offers}`} />
            <Stat label="Sold today" value={person.scorecard.sold_today} />
            <Stat label="Streak" value={`${person.scorecard.streak} days`} />
            <Stat label="Best day" value={person.scorecard.best_day.offered} />
          </div>
        )}
      </div>
    </div>
  );
}

function TeamTable({ table, metric, avgMode }) {
  const cols = table.columns;
  const avgRow = table.average[avgMode ? `${metric}_per_day` : metric];
  const value = (count, i) => (avgMode ? (count / Math.max(cols[i].days, 1)) : count);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-center text-sm">
        <thead className="text-xs uppercase text-[#77839a]"><tr><th className="py-1 !text-left">Salesperson</th>{cols.map((c) => <th key={c.label} className="px-2">{c.label}</th>)}</tr></thead>
        <tbody className="divide-y divide-[#f0f2f6]">
          <tr className="bg-[#315bd6] font-semibold text-white"><td className="py-1 !text-left">Total</td>{cols.map((c, i) => (
            <td key={c.label}>{table.people.reduce((s, p) => s + p[metric][i], 0)}</td>
          ))}</tr>
          <tr className="bg-[#f1f2f5] font-medium"><td className="py-1 !text-left">Company average{avgMode ? ' /day' : ''}</td>{cols.map((c, i) => <td key={c.label}>{Number(avgRow[i]).toFixed(avgMode ? 1 : 0)}</td>)}</tr>
          {table.people.map((p) => (
            <tr key={p.id}>
              <td className="py-1.5 !text-left">{p.name}</td>
              {cols.map((c, i) => {
                const v = value(p[metric][i], i);
                const avg = avgRow[i];
                const cls = v >= avg ? 'text-[#1f8a5b]' : 'text-[#c0392b]';
                return <td key={c.label} className={cls}>{avgMode ? v.toFixed(1) : v}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- Customers ---------- */
function AdminCustomers({ data, reload, onError, notify }) {
  const [view, setView] = useState('all');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(false);
  const [uploading, setUploading] = useState(false);

  const rows = data.customers.filter((c) => (view === 'ignored' ? c.is_ignored : true)
    && (!q || c.name.toLowerCase().includes(q.toLowerCase()) || (c.owner || '').toLowerCase().includes(q.toLowerCase())));

  async function patch(c, body, ok) {
    try { await salesApi(`/customers/${c.id}`, { method: 'PATCH', body }); notify(ok); reload(); } catch (e) { onError(e.message); }
  }

  function downloadList() {
    const head = ['Customer', 'Salesperson', 'Email', 'CC', 'Dear', 'Payment', 'Deliver from', 'Star', 'Ignore'];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const body = data.customers.map((c) => [c.name, c.owner, c.email_to, c.email_cc, c.contact, c.pay, c.deliver, c.is_star ? 'Yes' : 'No', c.is_ignored ? 'Yes' : 'No'].map(esc).join(','));
    const blob = new Blob([[head.join(','), ...body].join('\r\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'customer-master.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${inputCls} max-w-xs`} placeholder="Search customer or owner" value={q} onChange={(e) => setQ(e.target.value)} />
        {[['all', 'All customers'], ['ignored', 'Ignore list']].map(([k, l]) => (
          <button key={k} onClick={() => setView(k)} className={`rounded-full px-3 py-1.5 text-xs ${view === k ? 'bg-[#315bd6] text-white' : 'border border-[#e4e9f1]'}`}>{l}</button>
        ))}
        <div className="ml-auto flex gap-2">
          <button className={btnGhost} onClick={downloadList}>Download list</button>
          <button className={btnGhost} onClick={() => setUploading(true)}>Upload or paste a list</button>
          <button className={btnPrimary} onClick={() => setAdding(true)}>Add customer</button>
        </div>
      </div>
      <div className="overflow-x-auto rounded-[14px] border border-[#e4e9f1] bg-white">
        <table className="w-full min-w-[860px] text-left text-sm">
          <thead className="bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] text-[#77839a]"><tr><th className="px-3 py-2 !text-left">Customer</th><th className="px-3 py-2 !text-left">Salesperson</th><th className="px-3 py-2 text-center">Star</th><th className="px-3 py-2 text-center">Ignore</th><th className="px-3 py-2 !text-left">Emails</th><th className="px-3 py-2 !text-left"></th></tr></thead>
          <tbody className="divide-y divide-[#f0f2f6]">
            {rows.map((c) => (
              <tr key={c.id}>
                <td className="px-3 py-2">{c.name}</td>
                <td className="px-3 py-2">
                  <select aria-label={`Salesperson for ${c.name}`} className="rounded-[9px] border px-2 py-1 text-xs border-[#e2e8f0]" value={c.salesperson_id || ''}
                    onChange={(e) => patch(c, { salesperson_id: e.target.value || null }, 'Owner changed')}>
                    <option value="">Unassigned</option>
                    {data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </td>
                <td className="px-3 py-2 text-center"><button className="text-amber-500" aria-label="Toggle star" onClick={() => patch(c, { is_star: !c.is_star }, c.is_star ? 'Star removed' : 'Star marked')}>{c.is_star ? '★' : '☆'}</button></td>
                <td className="px-3 py-2 text-center"><input type="checkbox" aria-label={`Ignore ${c.name}`} checked={!!c.is_ignored} onChange={(e) => patch(c, { is_ignored: e.target.checked }, e.target.checked ? 'Added to ignore list' : 'Removed from ignore list')} /></td>
                <td className="max-w-[260px] truncate px-3 py-2 text-xs text-[#77839a]">{c.email_to || '—'}</td>
                <td className="px-3 py-2"><button className="text-sm text-[#315bd6]" onClick={() => setEditing(c)}>Edit</button></td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={6} className="px-4 py-8 text-center text-[#77839a]">No customers.</td></tr>}
          </tbody>
        </table>
      </div>
      {editing && <DetailsDialog customer={editing} onClose={() => setEditing(null)} onError={onError}
        onSaved={() => { setEditing(null); notify('Customer saved.'); reload(); }} />}
      {adding && <AddCustomer people={data.people} onClose={() => setAdding(false)} onError={onError} onAdded={() => { setAdding(false); notify('Customer added.'); reload(); }} />}
      {uploading && <UploadList onClose={() => setUploading(false)} onError={onError} onApplied={(msg) => { setUploading(false); notify(msg); reload(); }} />}
    </div>
  );
}

function AddCustomer({ people, onClose, onAdded, onError }) {
  const [f, setF] = useState({ name: '', salesperson_id: '', email_to: '', email_cc: '', contact_name: 'Sir/Madam', payment_terms: '', deliver_from: '', is_star: false, is_ignored: false });
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await salesApi('/customers', { method: 'POST', body: f }); onAdded(); } catch (e) { onError(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal title="Add customer" onClose={onClose} width="max-w-2xl">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className={labelCls}>Customer name<input className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className={labelCls}>Salesperson
          <select className={inputCls} value={f.salesperson_id} onChange={(e) => setF({ ...f, salesperson_id: e.target.value })}>
            <option value="">Unassigned</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className={labelCls}>Email (To)<input className={inputCls} value={f.email_to} onChange={(e) => setF({ ...f, email_to: e.target.value })} /></label>
        <label className={labelCls}>CC<input className={inputCls} value={f.email_cc} onChange={(e) => setF({ ...f, email_cc: e.target.value })} /></label>
        <label className={labelCls}>Dear (contact)<input className={inputCls} value={f.contact_name} onChange={(e) => setF({ ...f, contact_name: e.target.value })} /></label>
        <label className={labelCls}>Payment<input className={inputCls} value={f.payment_terms} onChange={(e) => setF({ ...f, payment_terms: e.target.value })} /></label>
        <label className={labelCls}>Deliver from
          <input className={inputCls} list="sales-places-admin" value={f.deliver_from} onChange={(e) => setF({ ...f, deliver_from: e.target.value })} />
          <datalist id="sales-places-admin">{PLACES.map((p) => <option key={p} value={p} />)}</datalist>
        </label>
        <div className="flex items-center gap-4 pt-6 text-sm">
          <label className="flex items-center gap-1"><input type="checkbox" checked={f.is_star} onChange={(e) => setF({ ...f, is_star: e.target.checked })} /> Star</label>
          <label className="flex items-center gap-1"><input type="checkbox" checked={f.is_ignored} onChange={(e) => setF({ ...f, is_ignored: e.target.checked })} /> Ignore</label>
        </div>
      </div>
      <div className="mt-2 flex justify-end gap-2"><button className={btnGhost} onClick={onClose}>Cancel</button><button className={btnPrimary} disabled={busy || !f.name.trim()} onClick={save}>Add customer</button></div>
    </Modal>
  );
}

/* A small CSV reader for pasted or uploaded customer lists (quoted fields supported). */
export function parseCsv(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"') { if (src[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else if (ch === '\t' && !rows.length && !row.length) { /* tab-separated paste: handled below */ cur += ch; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const clean = rows.filter((r) => r.some((x) => x.trim()));
  if (!clean.length) return [];
  const tabbed = clean[0].length === 1 && clean[0][0].includes('\t');
  const table = tabbed ? clean.map((r) => r[0].split('\t')) : clean;
  const [head, ...body] = table;
  const keys = head.map((h) => h.trim());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

function UploadList({ onClose, onApplied, onError }) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  async function run(apply) {
    const rows = parseCsv(text);
    if (!rows.length) { onError('Paste or choose a list with a header row first'); return; }
    setBusy(true);
    try {
      const res = await salesApi('/customers/import', { method: 'POST', body: { rows, apply } });
      if (apply) onApplied(`Imported: ${Object.entries(res.counts).map(([k, v]) => `${v} ${k}`).join(', ')}`);
      else setPreview(res);
    } catch (e) { onError(e.message); } finally { setBusy(false); }
  }
  async function onFile(file) {
    if (!file) return;
    setText(await file.text());
  }
  return (
    <Modal title="Upload or paste a customer list" onClose={onClose} width="max-w-4xl">
      <p className="mb-2 text-sm text-[#77839a]">The first row holds the column names. Needed: <b>Customer</b>, <b>Salesperson</b>. Optional: Email, CC, Dear, Payment, Deliver from, Star (Yes/No), Ignore (Yes/No).</p>
      <input type="file" accept=".csv,text/csv" className="mb-2 text-sm" onChange={(e) => onFile(e.target.files?.[0])} />
      <textarea rows={6} className={inputCls} value={text} onChange={(e) => { setText(e.target.value); setPreview(null); }} placeholder="Paste from Excel here (with the header row)" />
      {!preview && <div className="mt-3 flex justify-end"><button className={btnPrimary} disabled={busy || !text.trim()} onClick={() => run(false)}>Preview</button></div>}
      {preview && (
        <div className="mt-4">
          <p className="mb-2 text-sm">
            {Object.entries(preview.counts || {}).map(([k, v]) => <span key={k} className="mr-3"><b>{v}</b> {k}</span>)}
          </p>
          <div className="max-h-[40vh] overflow-auto rounded-[10px] border border-[#e4e9f1]">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] text-[#77839a]"><tr><th className="px-3 py-2 !text-left">Customer</th><th className="px-3 py-2 !text-left">Salesperson</th><th className="px-3 py-2 !text-left">Result</th></tr></thead>
              <tbody className="divide-y divide-[#f0f2f6]">
                {(preview.plan || []).map((p, i) => (
                  <tr key={i} className={p.action === 'skipped' ? 'text-[#9aa5b5]' : ''}><td className="px-3 py-1.5">{p.customer}</td><td className="px-3 py-1.5">{p.salesperson}</td><td className="px-3 py-1.5">{p.action}{p.reason ? ` — ${p.reason}` : ''}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <button className={btnGhost} onClick={() => setPreview(null)}>Back</button>
            <button className={btnPrimary} disabled={busy || !((preview.counts || {}).new || (preview.counts || {}).moved || (preview.counts || {}).updated)} onClick={() => run(true)}>Apply {(preview.counts || {}).new || 0} new, {(preview.counts || {}).moved || 0} moved, {(preview.counts || {}).updated || 0} updated</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

