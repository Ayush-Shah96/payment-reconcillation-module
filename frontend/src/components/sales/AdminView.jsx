'use client';
import { fromCrore, saleUnit, saleNumber, saleValue } from '@/lib/money';
import { useTabAccess, NO_VIEW } from '@/lib/useTabAccess';
import { useEffect, useMemo, useRef, useState } from 'react';
import { salesApi } from './api';
import { Modal, inputCls, labelCls, btnPrimary, btnGhost, DetailsDialog } from './Dialogs';
import { LineChart } from './Scorecard';
import { shortDate, crore, PLACES, daysAgoText, lineValue, offeredItems } from './util';
import FormatsAdmin from './FormatsAdmin';
import Meetings from './Meetings';
import { FLAGS, FlagButton, nextLevel } from '@/components/PriorityFlag';
import { ActiveFilters, ColumnHeader, useColumnTable } from '@/components/table/ColumnFilters';

const TABS = [['offered', 'Offered'], ['overdue', 'Overdue offers'], ['people', 'Salespeople'], ['targets', 'Targets'], ['customers', 'Customers'], ['meetings', 'Meetings'], ['formats', 'Offer formats']];

export default function AdminView({ data, reload, onError, notify, tick = 0 }) {
  const [picked, setTab] = useState('offered');
  const { ready, allowed } = useTabAccess();
  const tabs = TABS.filter(([k]) => allowed(`sales.${k}`));
  const tab = tabs.some(([k]) => k === picked) ? picked : tabs[0]?.[0];
  if (!ready) return <div className="text-sm text-[#77839a]">Loading…</div>;
  if (!tab) return <div className="text-sm text-[#77839a]">{NO_VIEW}</div>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1 border-b border-[#e4e9f1]" role="tablist">
        {tabs.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm ${tab === k ? 'border-[#315bd6] font-semibold text-[#2448b6]' : 'border-transparent text-[#77839a]'}`}>{l}</button>
        ))}
      </div>
      {tab === 'offered' && <AdminOffered data={data} tick={tick} onError={onError} />}
      {tab === 'overdue' && <AdminOverdue data={data} reload={reload} onError={onError} notify={notify} />}
      {tab === 'people' && <AdminPeople data={data} tick={tick} onError={onError} notify={notify} />}
      {tab === 'targets' && <AdminTargets data={data} tick={tick} onError={onError} notify={notify} />}
      {tab === 'meetings' && <Meetings data={data} onError={onError} notify={notify} reload={reload} />}
      {tab === 'formats' && <FormatsAdmin onError={onError} notify={notify} reload={reload} />}
      {tab === 'customers' && <AdminCustomers data={data} reload={reload} onError={onError} notify={notify} />}
    </div>
  );
}

/* ---------- Offered ---------- */
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00`); d.setDate(d.getDate() + n); return iso(d); };
const n2 = (v, d = 2) => Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const FREIGHT = (f) => (!f ? '' : f === 'Ex' ? 'Ex' : `₹${Number(f).toLocaleString('en-IN')}`);

// One row per sold line; an offer that was not sold is one "Offered" row (with the quote, if it was made by the email button).
function flatten(rows) {
  const out = [];
  for (const r of rows) {
    const base = { id: r.id, date: r.entry_date, sp: r.sp, spId: r.salesperson_id, customer: r.customer, note: r.note || '' };
    if (r.lines.length) r.lines.forEach((l, i) => out.push({ ...base, key: `${r.id}-${i}`, status: 'Sold', product: l.product || '', qty: l.qty == null ? null : Number(l.qty), rate: l.rate == null ? null : Number(l.rate),
      value: lineValue(l.qty, l.rate), deliver: l.deliver || '', pay: l.pay || '', freight: l.freight || '', notes: [r.note, l.notes].filter(Boolean).join(' · ') }));
    // Each chemical offered and not sold is its own row.
    const open = offeredItems(r).map((q, i) => ({ q, i })).filter(({ q }) => !q.sold);
    const rest = open.length || r.lines.length ? open : [{ q: {}, i: 0 }];
    rest.forEach(({ q, i }) => out.push({ ...base, key: `${r.id}-q${i}`, status: 'Offered', product: q.product || '', qty: q.qty ? Number(q.qty) : null, rate: q.rate ? Number(q.rate) : null, value: 0, deliver: '', pay: '', freight: '', notes: r.note || '' }));
  }
  return out;
}

const OFFER_COLS = [
  { key: 'date', label: 'Date', type: 'date', value: (r) => r.date },
  { key: 'sp', label: 'Salesperson', type: 'text', value: (r) => r.sp },
  { key: 'customer', label: 'Customer', type: 'text', value: (r) => r.customer },
  { key: 'status', label: 'Status', type: 'text', value: (r) => r.status },
  { key: 'product', label: 'Product', type: 'text', value: (r) => r.product },
  { key: 'qty', label: 'Qty (MT)', type: 'number', value: (r) => r.qty },
  { key: 'rate', label: 'Rate (₹/kg)', type: 'number', value: (r) => r.rate },
  { key: 'value', get label() { return `Value (${saleUnit()})`; }, type: 'number', value: (r) => (r.status === 'Sold' ? Math.round(fromCrore(r.value) * 100) / 100 : null) },
  { key: 'deliver', label: 'Deliver from', type: 'text', value: (r) => r.deliver },
  { key: 'pay', label: 'Payment', type: 'text', value: (r) => r.pay },
  { key: 'freight', label: 'Freight', type: 'text', value: (r) => FREIGHT(r.freight) },
  { key: 'notes', label: 'Notes', type: 'text', value: (r) => r.notes },
];
// How many rows the offers table draws at once. Totals, filters and Copy table always use every row.
const PAGE = 500;
// Logins left off the Offers screen's salesperson list, table and "No offers yet" card.
const NOT_ON_BOARD = ['dilip rajiwale', 'rajesh dholakia'];
const offerCount = (rs) => new Set(rs.map((r) => `${r.id}|${String(r.product || '').trim().toLowerCase()}`)).size;    // one offer per chemical
// Monday to Saturday, the same working days the server uses for "a day" averages.
function workingDays(a, b) {
  let n = 0;
  for (let d = a; d <= b; d = addDays(d, 1)) if (new Date(`${d}T00:00:00`).getDay() !== 0) n += 1;
  return n;
}

// Tick as many as you like; nothing ticked means everything.
function MultiPick({ label, all, options, picked, onChange }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const key = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', key); };
  }, [open]);
  const listed = options.filter((o) => o.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (o) => onChange(picked.includes(o) ? picked.filter((x) => x !== o) : [...picked, o]);
  return (
    <div ref={box} className={`${labelCls} relative`}>{label}
      <button type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={`${label} filter`} onClick={() => { setQ(''); setOpen((v) => !v); }}
        className={`${inputCls} mt-1 flex w-48 items-center justify-between gap-2 text-left normal-case ${picked.length ? '!border-[#1b4f99] !bg-[#EDF3FB]' : ''}`}>
        <span className="truncate">{!picked.length ? all : picked.length === 1 ? picked[0] : `${picked.length} selected`}</span><span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div role="dialog" aria-label={`Choose ${label.toLowerCase()}`} className="absolute left-0 top-full z-30 mt-1 w-64 rounded-[10px] border border-[#d5d9e3] bg-white p-2 text-xs font-medium normal-case tracking-normal text-[#374151] shadow-lg">
          <input autoFocus type="search" className={inputCls} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label={`Search ${label.toLowerCase()}`} />
          <div className="mt-1 max-h-56 overflow-auto">
            {listed.map((o) => (
              <label key={o} className="flex cursor-pointer items-center gap-2 px-1 py-1"><input type="checkbox" checked={picked.includes(o)} onChange={() => toggle(o)} /><span className="truncate" title={o}>{o}</span></label>
            ))}
            {!listed.length && <div className="px-1 py-2 text-[#848b98]">No matching value.</div>}
          </div>
          <div className="mt-1 flex justify-between border-t border-[#eef0f4] pt-1">
            <button type="button" className="px-2 py-1 font-bold text-[#1b4f99] disabled:text-[#a7acb8]" disabled={!picked.length} onClick={() => onChange([])}>Clear</button>
            <button type="button" className="rounded-md bg-[#00072d] px-3 py-1 font-bold text-white" onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}

function AdminOffered({ data, tick, onError }) {
  const today = data.today;
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [mode, setMode] = useState('all');         // all offers | sold only
  const [custQ, setCustQ] = useState('');
  const [people, setPeople] = useState([]);        // ticked salespeople
  const [products, setProducts] = useState([]);    // ticked products
  const [rows, setRows] = useState([]);
  const [span, setSpan] = useState({ from: today, to: today }); // the dates the server actually answered for
  const [hidden, setHidden] = useState(['date']);
  const [showCols, setShowCols] = useState(false);
  const [limit, setLimit] = useState(PAGE);

  useEffect(() => {
    let alive = true;                              // a slow answer for an older date range is ignored
    salesApi(`/admin/offers?from=${from}&to=${to}`)
      .then((d) => { if (alive) { setRows(d.rows); setSpan({ from: d.from || from, to: d.to || to }); } })
      .catch((e) => onError(e.message));
    return () => { alive = false; };
  }, [from, to, tick, onError]);
  useEffect(() => { setLimit(PAGE); }, [from, to, mode, custQ, people, products]);

  const all = useMemo(() => flatten(rows), [rows]);
  const team = useMemo(() => data.people.filter((p) => !NOT_ON_BOARD.includes(p.name.trim().toLowerCase())), [data.people]);
  const names = (list) => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const spOptions = useMemo(() => names([...team.map((p) => p.name), ...all.map((r) => r.sp).filter((n) => !NOT_ON_BOARD.includes(String(n).trim().toLowerCase())), ...people]), [team, all, people]);
  const productOptions = useMemo(() => names([...all.map((r) => r.product), ...products]), [all, products]);
  const custOptions = useMemo(() => names(all.map((r) => r.customer)), [all]);
  const flat = useMemo(() => all.filter((r) => (mode === 'all' || r.status === 'Sold')
    && (!people.length || people.includes(r.sp))
    && (!products.length || products.includes(r.product))
    && (!custQ.trim() || r.customer.toLowerCase().includes(custQ.trim().toLowerCase()))), [all, mode, custQ, people, products]);
  const columns = useMemo(() => OFFER_COLS.filter((c) => (mode === 'all' || c.key !== 'status')), [mode]);
  const table = useColumnTable(flat, columns, { sort: { key: 'sp', dir: 'asc' } });
  const shownCols = columns.filter((c) => !hidden.includes(c.key));
  const list = table.rows;

  const soldRows = list.filter((r) => r.status === 'Sold');
  const totals = {
    offered: offerCount(list), sold: offerCount(soldRows), lines: soldRows.length,
    mt: soldRows.reduce((s, r) => s + (r.qty || 0), 0), value: soldRows.reduce((s, r) => s + r.value, 0),
  };
  const days = Math.max(1, workingDays(span.from, span.to));
  const quiet = from === to ? team.filter((p) => !rows.some((r) => r.salesperson_id === p.id)) : [];

  // "By salesperson" is worked out from exactly the rows the offers table shows, so every filter applies to both.
  const narrowed = !!(custQ.trim() || products.length || table.active.length);
  const bpRows = team.filter((p) => !people.length || people.includes(p.name)).map((p) => {
    const mine = list.filter((r) => r.spId === p.id);
    const sold = mine.filter((r) => r.status === 'Sold');
    const o = offerCount(mine), sl = offerCount(sold);
    return { id: p.id, name: p.name, offered: o, sold: sl, pct: o ? Math.round((100 * sl) / o) : null,
      offered_per_day: Math.round((100 * o) / days) / 100, sold_per_day: Math.round((100 * sl) / days) / 100,
      mt: sold.reduce((s, r) => s + (r.qty || 0), 0), value: sold.reduce((s, r) => s + r.value, 0) };
  }).filter((p) => !narrowed || p.offered > 0);

  const bpAll = [
    { key: 'name', label: 'Salesperson', type: 'text', value: (r) => r.name },
    { key: 'offered', label: 'Offered', type: 'number', value: (r) => r.offered },
    { key: 'sold', label: 'Sold', type: 'number', value: (r) => r.sold },
    { key: 'pct', label: 'Sold %', type: 'number', value: (r) => r.pct, show: (r) => (r.pct == null ? '–' : `${r.pct}%`) },
    { key: 'opd', label: 'Offers a day', type: 'number', value: (r) => r.offered_per_day },
    { key: 'spd', label: 'Sold a day', type: 'number', value: (r) => r.sold_per_day },
    { key: 'mt', label: 'Volume (MT)', type: 'number', value: (r) => r.mt, show: (r) => n2(r.mt, 1) },
    { key: 'value', get label() { return `Value (${saleUnit()})`; }, type: 'number', value: (r) => fromCrore(r.value), show: (r) => saleNumber(r.value) },
  ];
  // "Sold only" drops the offers that were not sold, so the offered figures would only repeat the sold ones.
  const bpCols = mode === 'all' ? bpAll : bpAll.filter((c) => !['offered', 'pct', 'opd'].includes(c.key));
  const bpTable = useColumnTable(bpRows, bpCols, { sort: { key: 'name', dir: 'asc' } });

  const sumCells = (rs, label, cls) => {
    const sold = rs.filter((r) => r.status === 'Sold');
    const first = shownCols.findIndex((c) => c.key === 'qty' || c.key === 'value');
    const width = first < 0 ? shownCols.length : Math.max(1, first);
    return (
      <tr className={`${cls} text-center font-semibold text-white`}>
        <td colSpan={width} className="px-3 py-1.5">{label}: {mode === 'all' ? `${offerCount(rs)} offered, ` : ''}{offerCount(sold)} sold</td>
        {shownCols.slice(width).map((c) => <td key={c.key} className="px-3 py-1.5">{c.key === 'qty' ? `${n2(sold.reduce((s, r) => s + (r.qty || 0), 0), 1)} MT` : c.key === 'value' ? saleValue(sold.reduce((s, r) => s + r.value, 0)) : ''}</td>)}
      </tr>
    );
  };

  const cell = (r, k) => {
    const dim = r.status === 'Offered' ? 'text-[#9aa5b5]' : '';
    const blank = r.status === 'Sold' && ['product', 'qty', 'rate', 'deliver', 'pay', 'freight'].includes(k) && (r[k] === null || r[k] === '');
    if (blank) return <td key={k} className="px-3 py-2 font-semibold text-[#c0392b]">blank</td>;
    switch (k) {
      case 'date': return <td key={k} className="px-3 py-2">{shortDate(r.date)}</td>;
      case 'customer': return <td key={k} className="px-3 py-2 font-medium">{r.customer}</td>;
      case 'status': return <td key={k} className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${r.status === 'Sold' ? 'bg-[#e8f6ee] text-[#1f8a5b]' : 'bg-[#f0f2f6] text-[#77839a]'}`}>{r.status}</span></td>;
      case 'qty': return <td key={k} className={`px-3 py-2 text-right tabular-nums ${dim}`}>{r.qty == null ? '–' : n2(r.qty, 1)}</td>;
      case 'rate': return <td key={k} className={`px-3 py-2 text-right tabular-nums ${dim}`}>{r.rate == null ? '–' : n2(r.rate)}</td>;
      case 'value': return <td key={k} className="px-3 py-2 text-right tabular-nums">{r.status === 'Sold' && r.qty && r.rate ? saleNumber(r.value) : '–'}</td>;
      case 'freight': return <td key={k} className="px-3 py-2">{FREIGHT(r.freight)}</td>;
      case 'notes': return <td key={k} className="max-w-[240px] px-3 py-2 text-[13px]">{r.notes || <span className="text-[#9aa5b5]">–</span>}</td>;
      default: return <td key={k} className={`px-3 py-2 ${dim}`}>{r[k]}</td>;
    }
  };

  function copyTable() {
    const head = shownCols.map((c) => c.label);
    const body = list.map((r) => shownCols.map((c) => { const v = c.value(r); return v == null ? '' : v; }));
    navigator.clipboard?.writeText([head, ...body].map((x) => x.join('\t')).join('\n'));
  }
  const monthStart = `${today.slice(0, 7)}-01`;
  const month = Number(today.slice(5, 7)), year = Number(today.slice(0, 4));
  const quarterStart = `${year}-${String(month - ((month - 1) % 3)).padStart(2, '0')}-01`;
  const fyStart = `${month >= 4 ? year : year - 1}-04-01`;
  const weekStart = addDays(today, -((new Date(`${today}T00:00:00`).getDay() + 6) % 7));
  const yesterday = addDays(today, -1);
  const presets = [['Today', today, today], ['Yesterday', yesterday, yesterday], ['This week', weekStart, today], ['Last 7 days', addDays(today, -6), today],
    ['This month', monthStart, today], ['This quarter', quarterStart, today], ['This year', fyStart, today],
    ...(data.rules?.history_start ? [['Since start', data.rules.history_start, today]] : [])];
  const range = from === to ? shortDate(from) + (from === today ? ' (today)' : '') : `${shortDate(from)} – ${shortDate(to)}`;
  const filtered = from !== today || to !== today || mode !== 'all' || narrowed || people.length > 0;
  const clearAll = () => { setFrom(today); setTo(today); setMode('all'); setCustQ(''); setPeople([]); setProducts([]); table.clear(); bpTable.clear(); };
  const chip = (on) => `rounded-full border px-3 py-1 text-xs font-semibold ${on ? 'border-[#1b2943] bg-[#1b2943] text-white' : 'border-[#e4e9f1] bg-white text-[#4c5a71] hover:bg-[#f8f9fb]'}`;
  const head = 'bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] text-[#77839a]';

  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-xl font-extrabold text-[#1b2943]">{mode === 'all' ? 'Offers' : 'Sold offers'} · {range}</h2>
        <span className="text-xs text-[#77839a]">Updates by itself when a salesperson saves</span>
      </div>

      <div className="flex flex-wrap gap-3">
        <Stat label="Offered" value={totals.offered} /><Stat label="Products sold" value={totals.lines} />
        <Stat label="Volume sold" value={`${n2(totals.mt, 1)} MT`} /><Stat label="Value sold" value={saleValue(totals.value)} />
        {mode === 'all' && <Stat label="Sold %" value={totals.offered ? `${Math.round((100 * totals.sold) / totals.offered)}%` : '–'} />}
        {days > 1 && mode === 'all' && <><Stat label="Offers a day" value={n2(totals.offered / days, 1)} /><Stat label="Sold a day" value={n2(totals.sold / days, 1)} /></>}
        {from === to && <Stat label="No offers yet" value={quiet.length ? quiet.map((p) => p.name).join(', ') : 'Everyone has'} small />}
      </div>

      <div className="rounded-[14px] border border-[#e4e9f1] bg-white p-4" role="group" aria-label="Filters for both tables">
        <div className="flex flex-wrap items-end gap-3">
          <div className={labelCls}>Show
            <span className="mt-1 flex overflow-hidden rounded-[10px] border border-[#e4e9f1]">
              {[['all', 'All offers'], ['sold', 'Sold only']].map(([k, l]) => (
                <button key={k} type="button" aria-pressed={mode === k} onClick={() => { setMode(k); if (k === 'sold') table.setFilter('status', null); }}
                  className={`px-3 py-2 text-xs font-semibold ${mode === k ? 'bg-[#1b2943] text-white' : 'bg-white text-[#4c5a71]'}`}>{l}</button>
              ))}
            </span>
          </div>
          <label className={labelCls}>From<input type="date" className={inputCls} value={from} max={today} onChange={(e) => { if (!e.target.value) return; setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value); }} /></label>
          <label className={labelCls}>To<input type="date" className={inputCls} value={to} max={today} onChange={(e) => { if (!e.target.value) return; setTo(e.target.value); if (from > e.target.value) setFrom(e.target.value); }} /></label>
          <MultiPick label="Salesperson" all="All salespeople" options={spOptions} picked={people} onChange={setPeople} />
          <MultiPick label="Product" all="All products" options={productOptions} picked={products} onChange={setProducts} />
          <label className={labelCls}>Customer<input className={inputCls} list="admin-offer-customers" value={custQ} onChange={(e) => setCustQ(e.target.value)} placeholder="Type to filter" />
            <datalist id="admin-offer-customers">{custOptions.map((c) => <option key={c} value={c} />)}</datalist></label>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {presets.map(([l, a, b]) => <button key={l} type="button" aria-pressed={from === a && to === b} className={chip(from === a && to === b)} onClick={() => { setFrom(a); setTo(b); }}>{l}</button>)}
          <span className="flex-1" />
          <button type="button" className={btnGhost} disabled={!filtered} onClick={clearAll}>Clear all filters</button>
        </div>
      </div>

      <div className="rounded-[14px] border border-[#e4e9f1] bg-white">
        <div className="flex flex-wrap items-center gap-2 px-4 py-2">
          <ActiveFilters table={table} />
          <span className="flex-1" />
          <button className={btnGhost} onClick={() => setShowCols((v) => !v)}>Choose columns</button>
          <button className={btnGhost} onClick={copyTable}>Copy table</button>
        </div>
        {showCols && (
          <div className="flex flex-wrap gap-3 border-t border-[#f0f2f6] px-4 py-2 text-sm">
            {columns.map((c) => (
              <label key={c.key} className="flex items-center gap-1.5"><input type="checkbox" checked={!hidden.includes(c.key)}
                onChange={(e) => setHidden((h) => (e.target.checked ? h.filter((x) => x !== c.key) : (shownCols.length > 1 ? [...h, c.key] : h)))} />{c.label}</label>
            ))}
            <button className="text-xs font-semibold text-[#2448b6]" onClick={() => setHidden([])}>Show all</button>
          </div>
        )}
        {/* Fixed height: extra rows scroll in here instead of pushing "By salesperson" down the page. */}
        <div className="h-[420px] overflow-auto border-y border-[#e4e9f1]" data-testid="offers-scroll">
          <table className="w-full min-w-[900px] text-left text-sm">
            <thead className={`sticky top-0 z-10 ${head}`}>
              <tr>{shownCols.map((c) => <ColumnHeader key={c.key} table={table} column={c.key} />)}</tr>
              {list.length > 0 && sumCells(list, 'Total', 'bg-[#1e3a8a] text-sm normal-case tracking-normal')}
            </thead>
            <tbody>
              {list.slice(0, limit).map((r) => (
                <tr key={r.key} className="border-t border-[#f0f2f6]">{shownCols.map((c) => cell(r, c.key))}</tr>
              ))}
              {list.length > limit && <tr className="border-t border-[#f0f2f6]"><td colSpan={shownCols.length} className="px-4 py-3 text-center">
                <button type="button" className={btnGhost} onClick={() => setLimit((n) => n + PAGE)}>Show more ({(list.length - limit).toLocaleString('en-IN')} rows left)</button></td></tr>}
              {!list.length && <tr><td colSpan={shownCols.length} className="px-4 py-8 text-center text-[#77839a]">No {mode === 'all' ? 'offers' : 'sales'} for these filters.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="px-4 py-2 text-xs text-[#77839a]">Click a column name to sort or filter it. Sold offers show one row per product. Grey figures on an offer that was not sold are what was quoted; totals count sold only.</p>
      </div>

      <div className="rounded-[14px] border border-[#e4e9f1] bg-white p-4">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-semibold text-[#1b2943]">By salesperson · {range}</h3>
          <span className="text-xs text-[#77839a]">Follows the filters above · {days} working {days === 1 ? 'day' : 'days'}</span>
        </div>
        <ActiveFilters table={bpTable} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead className={head}><tr>{bpCols.map((c) => <ColumnHeader key={c.key} table={bpTable} column={c.key} className="!text-center" />)}</tr></thead>
            <tbody className="divide-y divide-[#f0f2f6]">
              {bpTable.rows.map((r) => (
                <tr key={r.id}>{bpCols.map((c) => <td key={c.key} className={c.key === 'name' ? 'py-1.5 font-medium' : 'text-center tabular-nums'}>{c.show ? c.show(r) : c.value(r) ?? '–'}</td>)}</tr>
              ))}
              {!bpTable.rows.length && <tr><td colSpan={bpCols.length} className="px-4 py-6 text-center text-[#77839a]">No salesperson matches these filters.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ---------- Targets (the super admin picks quantity or value per salesperson) ---------- */
function AdminTargets({ data, tick, onError, notify }) {
  const [info, setInfo] = useState(null);
  const [edit, setEdit] = useState({});            // salesperson_id -> metric + daily offer/sold goals
  const [busy, setBusy] = useState('');
  useEffect(() => { salesApi('/targets').then(setInfo).catch((e) => onError(e.message)); }, [tick, onError]);
  const tgCols = useMemo(() => [
    { key: 'name', label: 'Salesperson', type: 'text', value: (r) => r.name },
    { key: 'daily_offer_target', label: 'Daily orders target', type: 'number', value: r => r.daily_offer_target },
    { key: 'daily_sold_target', label: 'Daily sold target', type: 'number', value: r => r.daily_sold_target },
    { key: 'metric', label: 'Measured on', type: 'text', value: (r) => (r.target ? r.target.metric_label : 'Automatic') },
    { key: 'period', label: 'Period', type: 'text', value: (r) => (r.target ? r.target.period_label : '') },
    { key: 'amount', label: 'Target', type: 'number', value: (r) => (r.target ? r.target.amount : null) },
    { key: 'pct', label: 'Progress %', type: 'number', value: (r) => (r.target ? r.target.pct : null) },
  ], []);
  const tgTable = useColumnTable(info?.rows || [], tgCols, { sort: { key: 'name', dir: 'asc' } });
  if (!info) return <div className="text-sm text-[#77839a]">Loading targets…</div>;
  const canEdit = info.can_edit;
  const draft = (r) => edit[r.salesperson_id] || { metric: r.target?.metric || 'qty', period: r.target?.period || 'month', amount: r.target ? String(r.target.amount) : '', dailyOfferTarget: String(r.daily_offer_target ?? 20), dailySoldTarget: String(r.daily_sold_target ?? 5) };
  const set = (r, patch) => setEdit((e) => ({ ...e, [r.salesperson_id]: { ...draft(r), ...patch } }));
  async function save(r) {
    const d = draft(r); setBusy(r.salesperson_id);
    try {
      const body = { dailyOfferTarget: Number(d.dailyOfferTarget), dailySoldTarget: Number(d.dailySoldTarget) };
      if (!r.target_auto && d.amount !== '') Object.assign(body, { metric: d.metric, period: d.period, amount: Number(d.amount) });
      await salesApi(`/targets/${r.salesperson_id}`, { method: 'PUT', body });
      setEdit((e) => { const { [r.salesperson_id]: _x, ...rest } = e; return rest; });
      notify(`Target saved for ${r.name}`); setInfo(await salesApi('/targets'));
    } catch (e) { onError(e.message); } finally { setBusy(''); }
  }
  async function clear(r) {
    setBusy(r.salesperson_id);
    try {
      await salesApi(`/targets/${r.salesperson_id}`, { method: 'PUT', body: { clear: true, dailyOfferTarget: 20, dailySoldTarget: 5 } });
      setEdit((e) => { const { [r.salesperson_id]: _x, ...rest } = e; return rest; });
      notify(`${r.name} is back on the automatic targets`); setInfo(await salesApi('/targets'));
    } catch (e) { onError(e.message); } finally { setBusy(''); }
  }
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-extrabold text-[#1b2943]">Targets</h2>
        <p className="mt-1 text-sm text-[#77839a]">
          {canEdit ? 'Set each salesperson’s daily order target and sold target, plus optional quantity/value goals over a day, week or month. Defaults are 20 orders and 5 sold. Where customers have a quarterly MT target in Master Data, the salesperson’s target is their total for the quarter. ' : 'Only the super admin can change targets. '}
          Daily targets drive the Offers scorecard; quantity/value goals remain an additional performance measure.
        </p>
      </div>
      <div className="overflow-x-auto rounded-[14px] border border-[#e4e9f1] bg-white">
        <table className="w-full min-w-[820px] text-left text-sm">
          <thead className="bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] text-[#77839a]">
            <tr><ColumnHeader table={tgTable} column="name"/><th className="px-3 py-2">Daily orders</th><th className="px-3 py-2">Daily sold</th>{tgCols.filter(c => !['name','daily_offer_target','daily_sold_target'].includes(c.key)).map((c) => <ColumnHeader key={c.key} table={tgTable} column={c.key} />)}{canEdit && <th className="px-3 py-2" />}</tr>
          </thead>
          <tbody>
            {tgTable.rows.map((r) => {
              const d = draft(r), t = r.target, unit = d.metric === 'qty' ? 'MT' : '₹ Cr', pct = t ? Math.min(100, t.pct) : 0;
              return (
                <tr key={r.salesperson_id} className="border-t border-[#f0f2f6] align-middle">
                  <td className="px-3 py-2 font-medium">{r.name}</td>
                  <td className="px-3 py-2">{canEdit ? <input className={`${inputCls} w-20`} type="number" min="0" value={d.dailyOfferTarget} onChange={e=>set(r,{dailyOfferTarget:e.target.value})} aria-label={`Daily order target for ${r.name}`}/> : r.daily_offer_target}</td>
                  <td className="px-3 py-2">{canEdit ? <input className={`${inputCls} w-20`} type="number" min="0" value={d.dailySoldTarget} onChange={e=>set(r,{dailySoldTarget:e.target.value})} aria-label={`Daily sold target for ${r.name}`}/> : r.daily_sold_target}</td>
                  <td className="px-3 py-2">{canEdit && !r.target_auto
                    ? <select className={inputCls} value={d.metric} onChange={(e) => set(r, { metric: e.target.value })} aria-label={`Measure for ${r.name}`}>{Object.entries(info.metrics).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                    : (t ? t.metric_label : <span className="text-[#9aa5b5]">Automatic</span>)}</td>
                  <td className="px-3 py-2">{canEdit && !r.target_auto
                    ? <select className={inputCls} value={d.period} onChange={(e) => set(r, { period: e.target.value })} aria-label={`Period for ${r.name}`}>{Object.entries(info.periods).map(([k, l]) => <option key={k} value={k}>{k === 'day' ? 'Per day' : k === 'week' ? 'Per week' : k === 'month' ? 'Per month' : 'Per quarter'}</option>)}</select>
                    : (t ? t.period_label : '')}</td>
                  <td className="px-3 py-2">{canEdit && !r.target_auto
                    ? <span className="flex items-center gap-1"><input className={`${inputCls} w-28`} inputMode="decimal" value={d.amount} placeholder="e.g. 500" aria-label={`Target for ${r.name}`}
                      onChange={(e) => set(r, { amount: e.target.value.replace(/[^0-9.]/g, '') })} /><span className="text-xs text-[#77839a]">{unit}</span></span>
                    : (t ? `${t.amount} ${t.metric === 'qty' ? 'MT' : '₹ Cr'}` : '')}</td>
                  <td className="px-3 py-2">{t ? (
                    <div className="min-w-[180px]"><div className="text-xs"><b>{t.done}</b> of {t.amount} {t.metric === 'qty' ? 'MT' : '₹ Cr'} · {t.pct}%</div>
                      <div className="mt-1 h-2 overflow-hidden rounded bg-[#eef1f6]"><div className={`h-full ${t.pct >= 100 ? 'bg-[#1f8a5b]' : 'bg-[#315bd6]'}`} style={{ width: `${pct}%` }} /></div></div>
                  ) : <span className="text-[#9aa5b5]">Daily goals: {r.daily_offer_target} orders / {r.daily_sold_target} sold</span>}</td>
                  {canEdit && <td className="whitespace-nowrap px-3 py-2 text-right">
                    <button className={btnPrimary} disabled={busy === r.salesperson_id || d.dailyOfferTarget === '' || d.dailySoldTarget === '' || Number(d.dailyOfferTarget) < 0 || Number(d.dailySoldTarget) < 0 || (d.amount !== '' && !(Number(d.amount) > 0))} onClick={() => save(r)}>Save</button>
                    <button className={`${btnGhost} ml-2`} disabled={busy === r.salesperson_id} onClick={() => clear(r)}>Reset defaults</button>
                  </td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Stat({ label, value, small }) {
  return (
    <div className="min-w-[140px] rounded-[14px] border border-[#e4e9f1] bg-white p-4">
      <div className="text-[11px] font-semibold text-[#77839a]">{label}</div>
      <div className={`mt-1 font-extrabold text-[#1b2943] ${small ? 'text-sm' : 'text-2xl'}`}>{value}</div>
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

  const lastKey = `last_${mode === 'meet' ? 'meeting' : mode === 'sale' ? 'sale' : 'offer'}`;
  const odCols = useMemo(() => [
    { key: 'name', label: 'Customer', type: 'text', value: (c) => c.name },
    { key: 'owner', label: 'Owner', type: 'text', value: (c) => c.owner },
    { key: 'last', label: `Last ${mode === 'meet' ? 'meeting' : mode === 'sale' ? 'sale' : 'offer'}`, type: 'date', value: (c) => c[lastKey] || '' },
    { key: 'days', label: 'Days ago', type: 'number', value: (c) => c[daysKey] },
    { key: 'limit', label: 'Limit (days)', type: 'number', value: (c) => c[dueKey] },
    { key: 'star', label: 'Priority', type: 'text', value: (c) => FLAGS[c.priority || 1].name },
  ], [mode, lastKey, daysKey, dueKey]);
  const odTable = useColumnTable(rows, odCols, { sort: { key: 'days', dir: 'desc' } });

  const summary = useMemo(() => {
    const m = new Map();
    for (const c of data.customers.filter((x) => !x.is_ignored && x[overKey])) m.set(c.owner, (m.get(c.owner) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [data.customers, overKey]);

  async function toggleStar(c) {
    const level = nextLevel(c.priority);
    try { await salesApi(`/customers/${c.id}/star`, { method: 'POST', body: { level } }); notify(`${c.name}: ${FLAGS[level].name} flag`); reload(); } catch (e) { onError(e.message); }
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
      <ActiveFilters table={odTable} />
      <div className="overflow-x-auto rounded-[14px] border border-[#e4e9f1] bg-white">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] text-[#77839a]"><tr>{odCols.map((c) => <ColumnHeader key={c.key} table={odTable} column={c.key} />)}</tr></thead>
          <tbody className="divide-y divide-[#f0f2f6]">
            {odTable.rows.map((c) => (
              <tr key={c.id} className={c[overKey] ? 'bg-[#fdf1f1]' : ''}>
                <td className="px-3 py-2">{c.name}</td>
                <td className="px-3 py-2">{c.owner}</td>
                <td className="px-3 py-2">{c[`last_${mode === 'meet' ? 'meeting' : mode === 'sale' ? 'sale' : 'offer'}`] ? shortDate(c[`last_${mode === 'meet' ? 'meeting' : mode === 'sale' ? 'sale' : 'offer'}`]) : 'Never'}</td>
                <td className="px-3 py-2 text-right tabular-nums">{daysAgoText(c[daysKey])}</td>
                <td className="px-3 py-2 text-right">{c[dueKey]} days</td>
                <td className="px-3 py-2 text-center"><FlagButton level={c.priority || 1} name={c.name} onClick={() => toggleStar(c)} /></td>
              </tr>
            ))}
            {!odTable.rows.length && <tr><td colSpan={6} className="px-4 py-8 text-center text-[#77839a]">Nobody in this list.</td></tr>}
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

function AdminPeople({ data, tick, onError, notify }) {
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

  useEffect(() => { salesApi(`/series?period=${period}`).then(setSeries).catch((e) => onError(e.message)); }, [period, tick, onError]);
  useEffect(() => { salesApi(`/admin/team-table?bucket=${bucket}`).then(setTable).catch((e) => onError(e.message)); }, [bucket, tick, onError]);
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

  const cuCols = useMemo(() => [
    { key: 'name', label: 'Customer', type: 'text', value: (c) => c.name },
    { key: 'owner', label: 'Salesperson', type: 'text', value: (c) => c.owner },
    { key: 'star', label: 'Priority', type: 'text', value: (c) => FLAGS[c.priority || 1].name },
    { key: 'ignore', label: 'Ignore', type: 'text', value: (c) => (c.is_ignored ? 'Ignored' : 'Not ignored') },
    { key: 'email', label: 'Emails', type: 'text', value: (c) => c.email_to || '' },
  ], []);
  const cuTable = useColumnTable(rows, cuCols, { sort: { key: 'name', dir: 'asc' } });

  async function patch(c, body, ok) {
    try { await salesApi(`/customers/${c.id}`, { method: 'PATCH', body }); notify(ok); reload(); } catch (e) { onError(e.message); }
  }

  function downloadList() {
    const head = ['Customer', 'Salesperson', 'Email', 'CC', 'Dear', 'Payment', 'Deliver from', 'Star', 'Ignore'];   // Star = Red flag; same columns the import reads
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
          <button className={btnGhost} onClick={() => setUploading('master')} title="Give every active customer of the Customer Master to the salesman named there (you preview first)">Assign from Customer Master</button>
          <button className={btnGhost} onClick={() => setUploading(true)}>Upload or paste a list</button>
          <button className={btnPrimary} onClick={() => setAdding(true)}>Add customer</button>
        </div>
      </div>
      <ActiveFilters table={cuTable} />
      <div className="overflow-x-auto rounded-[14px] border border-[#e4e9f1] bg-white">
        <table className="w-full min-w-[860px] text-left text-sm">
          <thead className="bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] text-[#77839a]"><tr>{cuCols.map((c) => <ColumnHeader key={c.key} table={cuTable} column={c.key} />)}<th className="px-3 py-2" /></tr></thead>
          <tbody className="divide-y divide-[#f0f2f6]">
            {cuTable.rows.map((c) => (
              <tr key={c.id}>
                <td className="px-3 py-2">{c.name}</td>
                <td className="px-3 py-2">
                  <select aria-label={`Salesperson for ${c.name}`} className="rounded-[9px] border px-2 py-1 text-xs border-[#e2e8f0]" value={c.salesperson_id || ''}
                    onChange={(e) => patch(c, { salesperson_id: e.target.value || null }, 'Owner changed')}>
                    <option value="">Unassigned</option>
                    {data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </td>
                <td className="px-3 py-2 text-center"><FlagButton level={c.priority || 1} name={c.name} onClick={async () => { try { const level = nextLevel(c.priority); await salesApi(`/customers/${c.id}/star`, { method: 'POST', body: { level } }); notify(`${c.name}: ${FLAGS[level].name} flag`); reload(); } catch (e) { onError(e.message); } }} /></td>
                <td className="px-3 py-2 text-center"><input type="checkbox" aria-label={`Ignore ${c.name}`} checked={!!c.is_ignored} onChange={(e) => patch(c, { is_ignored: e.target.checked }, e.target.checked ? 'Added to ignore list' : 'Removed from ignore list')} /></td>
                <td className="max-w-[260px] truncate px-3 py-2 text-xs text-[#77839a]">{c.email_to || '—'}</td>
                <td className="px-3 py-2"><button className="text-sm text-[#315bd6]" onClick={() => setEditing(c)}>Edit</button></td>
              </tr>
            ))}
            {!cuTable.rows.length && <tr><td colSpan={6} className="px-4 py-8 text-center text-[#77839a]">No customers.</td></tr>}
          </tbody>
        </table>
      </div>
      {editing && <DetailsDialog customer={editing} onClose={() => setEditing(null)} onError={onError}
        onSaved={() => { setEditing(null); notify('Customer saved.'); reload(); }} />}
      {adding && <AddCustomer people={data.people} onClose={() => setAdding(false)} onError={onError} onAdded={() => { setAdding(false); notify('Customer added.'); reload(); }} />}
      {uploading && <UploadList autoMaster={uploading === 'master'} onClose={() => setUploading(false)} onError={onError} onApplied={(msg) => { setUploading(false); notify(msg); reload(); }} />}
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
          <label className="flex items-center gap-1"><input type="checkbox" checked={f.is_star} onChange={(e) => setF({ ...f, is_star: e.target.checked })} /> Red flag (high priority)</label>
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

function UploadList({ onClose, onApplied, onError, autoMaster = false }) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [fromMaster, setFromMaster] = useState(null);     // rows taken from the Customer Master, in place of a pasted list
  async function useMaster() {
    setBusy(true);
    try {
      const got = await salesApi('/customers/from-master');
      if (!got.rows.length) { onError('The Customer Master has no customers yet'); return; }
      setFromMaster(got);
      setPreview(await salesApi('/customers/import', { method: 'POST', body: { rows: got.rows, apply: false } }));
    } catch (e) { onError(e.message); } finally { setBusy(false); }
  }
  useEffect(() => { if (autoMaster) useMaster(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  async function run(apply) {
    const rows = fromMaster ? fromMaster.rows : parseCsv(text);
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
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button className={btnGhost} disabled={busy} onClick={useMaster}>Assign from Customer Master</button>
        <span className="text-xs text-[#77839a]">Every customer, active or not, goes to the salesman named in Master Data &gt; Customer Master. Brokers' customers and unassigned ones are filed as such. You see the changes before anything is saved.</span>
      </div>
      {fromMaster?.groups && <p className="mb-2 text-xs text-[#4c5a71]">From the Customer Master: <b>{fromMaster.groups.salespeople}</b> to a salesperson, <b>{fromMaster.groups.brokers}</b> filed under a broker (seen by whoever has that entry in Map OS), <b>{fromMaster.groups.unassigned}</b> unassigned (seen by every salesperson). Active and not-active customers are both included.</p>}
      {fromMaster && fromMaster.skippedTotal > 0 && <p className="mb-2 text-xs text-[#9a6b1f]">Left out ({fromMaster.skippedTotal}): {fromMaster.skipped.slice(0, 6).map((k) => `${k.reason} ×${k.count}`).join('; ')}</p>}
      <input type="file" accept=".csv,text/csv" className="mb-2 text-sm" onChange={(e) => { setFromMaster(null); onFile(e.target.files?.[0]); }} />
      <textarea rows={6} className={inputCls} value={text} onChange={(e) => { setText(e.target.value); setPreview(null); setFromMaster(null); }} placeholder="Paste from Excel here (with the header row)" />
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