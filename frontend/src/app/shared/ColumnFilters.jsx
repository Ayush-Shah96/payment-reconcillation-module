'use client';
/* Sort and filter from the column headers, the way a spreadsheet does it. All of it runs on the rows already loaded.

   const table = useColumnTable(rows, columns, { filters, sort });      columns: [{ key, label, type, value, search }]
   <ColumnHeader table={table} column="key" />                          table.rows is what to render and to export

   type   'text' (contains + tick values), 'number' (from / to) or 'date' (from / to)
   value  row => the cell's value; for 'text' it may be an array (a row with several invoices)
   search row => extra text the "contains" box also looks in (narration behind a UTR, invoice numbers behind a count)
   modes  optional [{ key, label, value, search }] for a header that can be sorted and searched by either of two things
          (Company or UTR); the choice travels with the filter / sort as `by`                                              */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { dateLabel } from '@/lib/shared/format';

const BLANK = '(blank)';
const MAX_VALUES = 300;
const asList = value => (Array.isArray(value) ? value : [value]).map(v => (v === null || v === undefined || v === '' ? BLANK : String(v)));
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const isEmpty = v => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

function isSet(filter) {
  return !!filter && Object.entries(filter).some(([name, v]) => name !== 'by' && (Array.isArray(v) ? true : v !== '' && v !== null && v !== undefined));
}

/** The column as searched / sorted by the chosen mode; a column without modes is returned as it is. */
function inMode(column, by) {
  if (!column.modes) return column;
  return { ...column, ...(column.modes.find(m => m.key === by) || column.modes[0]), key: column.key };
}

function passes(row, column, filter) {
  column = inMode(column, filter.by);
  const value = column.value(row);
  if (column.type === 'number') {
    if (isEmpty(value)) return false;
    return (filter.min === undefined || filter.min === '' || Number(value) >= Number(filter.min))
      && (filter.max === undefined || filter.max === '' || Number(value) <= Number(filter.max));
  }
  if (column.type === 'date') {
    const day = String(value || '').slice(0, 10);
    return !!day && (!filter.from || day >= filter.from) && (!filter.to || day <= filter.to);
  }
  const values = asList(value);
  if (filter.picked) return values.some(v => filter.picked.includes(v));
  const q = String(filter.q || '').trim().toLowerCase();
  return !q || values.some(v => v.toLowerCase().includes(q)) || (!!column.search && String(column.search(row) || '').toLowerCase().includes(q));
}

export function filterRows(rows, columns, filters, skip) {
  const active = columns.filter(c => c.key !== skip && isSet(filters[c.key]));
  return active.length ? rows.filter(row => active.every(c => passes(row, c, filters[c.key]))) : rows;
}

export function sortRows(rows, columns, sort) {
  const found = sort && columns.find(c => c.key === sort.key);
  if (!found) return rows;
  const column = inMode(found, sort.by);
  const dir = sort.dir === 'asc' ? 1 : -1;
  const pick = row => { const v = (column.sortValue || column.value)(row); return Array.isArray(v) ? v[0] : v; };
  return [...rows].sort((a, b) => {
    const x = pick(a), y = pick(b);
    if (isEmpty(x) || isEmpty(y)) return isEmpty(x) - isEmpty(y);          // blanks stay at the bottom either way
    return dir * (column.type === 'number' || column.sortValue ? Number(x) - Number(y) : collator.compare(String(x), String(y)));
  });
}

export function useColumnTable(rows, columns, initial = {}) {
  const [filters, setFilters] = useState(initial.filters || {});
  const [sort, setSort] = useState(initial.sort || null);
  const setFilter = useCallback((key, value) => setFilters(current => {
    const next = { ...current };
    if (isSet(value)) next[key] = value; else delete next[key];
    return next;
  }), []);
  const clear = useCallback(() => setFilters({}), []);
  const shown = useMemo(() => sortRows(filterRows(rows, columns, filters), columns, sort), [rows, columns, filters, sort]);
  const active = columns.filter(c => isSet(filters[c.key]));
  return { all: rows, rows: shown, columns, filters, sort, setSort, setFilter, clear, active };
}

function summary(column, filter) {
  const day = v => dateLabel(v);
  if (column.type === 'number') return [filter.min && `from ${filter.min}`, filter.max && `up to ${filter.max}`].filter(Boolean).join(' ');
  if (column.type === 'date') return filter.from && filter.to ? `${day(filter.from)} – ${day(filter.to)}` : filter.from ? `from ${day(filter.from)}` : `up to ${day(filter.to)}`;
  if (filter.picked) return filter.picked.length > 2 ? `${filter.picked.length} values` : filter.picked.join(', ') || 'nothing';
  return `contains “${filter.q}”`;
}

/** Says which columns are filtered, so a filter that is already on when the page opens is never a surprise. */
export function ActiveFilters({ table }) {
  if (!table.active.length) return null;
  return <div className="col-active" role="status">
    <span>Filtered by</span>
    {table.active.map(c => <button key={c.key} type="button" title="Remove this filter" onClick={() => table.setFilter(c.key, null)}>
      <strong>{inMode(c, table.filters[c.key].by).label}:</strong> {summary(c, table.filters[c.key])} <span aria-hidden="true">×</span></button>)}
    <button type="button" className="col-active-clear" onClick={table.clear}>Clear all</button>
    <span>{table.rows.length.toLocaleString('en-IN')} of {table.all.length.toLocaleString('en-IN')} rows</span>
  </div>;
}

function ValueList({ table, column, filter }) {
  // Like a spreadsheet: the values offered are those left by the OTHER columns' filters.
  const values = useMemo(() => {
    const found = new Set();
    filterRows(table.all, table.columns, table.filters, column.key).forEach(row => asList(column.value(row)).forEach(v => found.add(v)));
    return [...found].sort(collator.compare);
  }, [table.all, table.columns, table.filters, column]);
  const q = String(filter.q || '');
  const needle = q.trim().toLowerCase();
  const listed = needle ? values.filter(v => v.toLowerCase().includes(needle)) : values;
  const picked = filter.picked;
  function toggle(value) {
    const base = picked || (needle ? [] : values);
    const next = base.includes(value) ? base.filter(v => v !== value) : [...base, value];
    table.setFilter(column.key, { by: filter.by, q, picked: !needle && next.length === values.length ? undefined : next });
  }
  return <>
    <input autoFocus type="search" value={q} placeholder="Contains…" aria-label={`${column.label} contains`}
      onChange={e => table.setFilter(column.key, { by: filter.by, q: e.target.value })} />
    <div className="col-values">
      {!needle && <label><input type="checkbox" checked={!picked} onChange={() => table.setFilter(column.key, picked ? null : { by: filter.by, picked: [] })} />(Select all)</label>}
      {listed.slice(0, MAX_VALUES).map(v => <label key={v}><input type="checkbox" checked={picked ? picked.includes(v) : !needle} onChange={() => toggle(v)} />
        <span title={v}>{column.format ? column.format(v) : v}</span></label>)}
      {listed.length > MAX_VALUES && <em>{listed.length - MAX_VALUES} more — type to narrow the list.</em>}
      {!listed.length && <em>No matching value.</em>}
    </div>
  </>;
}

function Popover({ table, column, anchor, onClose }) {
  const box = useRef(null);
  const [at, setAt] = useState({ top: -9999, left: -9999 });
  const [by, setBy] = useState(() => table.filters[column.key]?.by || (table.sort?.key === column.key ? table.sort.by : undefined) || column.modes?.[0].key);
  const view = useMemo(() => inMode(column, by), [column, by]);
  const filter = { ...table.filters[column.key], by };
  useLayoutEffect(() => {
    const a = anchor.getBoundingClientRect(), b = box.current.getBoundingClientRect();
    const left = Math.max(8, Math.min(a.left, window.innerWidth - b.width - 8));
    const below = a.bottom + 4;
    setAt({ left, top: below + b.height > window.innerHeight - 8 ? Math.max(8, window.innerHeight - b.height - 8) : below });
  }, [anchor]);
  useEffect(() => {
    const outside = e => { if (!box.current?.contains(e.target) && !anchor.contains(e.target)) onClose(); };
    const key = e => { if (e.key === 'Escape') onClose(); };
    const moved = e => { if (!box.current?.contains(e.target)) onClose(); };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', onClose);
    document.addEventListener('scroll', moved, true);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', onClose);
      document.removeEventListener('scroll', moved, true);
    };
  }, [anchor, onClose]);

  const names = column.type === 'number' ? ['Smallest first', 'Largest first'] : column.type === 'date' ? ['Oldest first', 'Newest first'] : ['A to Z', 'Z to A'];
  const sorted = table.sort?.key === column.key && (!column.modes || (table.sort.by || column.modes[0].key) === by) ? table.sort.dir : null;
  const range = (name, type, label) => <label className="col-range">{label}
    <input type={type} value={filter[name] || ''} aria-label={`${column.label} ${label.toLowerCase()}`} onChange={e => table.setFilter(column.key, { ...filter, [name]: e.target.value })} /></label>;

  return createPortal(<div ref={box} className="col-popover" style={at} role="dialog" aria-label={`Sort and filter ${column.label}`}>
    {column.modes && <div className="col-modes" role="group" aria-label="Sort and search by">
      {column.modes.map(m => <button key={m.key} type="button" aria-pressed={by === m.key} className={by === m.key ? 'is-on' : ''}
        onClick={() => { if (by !== m.key) { table.setFilter(column.key, null); setBy(m.key); } }}>By {m.label}</button>)}
    </div>}
    {[['asc', '↑', names[0]], ['desc', '↓', names[1]]].map(([dir, arrow, label]) => <button key={dir} type="button" className={`col-sort ${sorted === dir ? 'is-on' : ''}`}
      onClick={() => { table.setSort(sorted === dir ? null : { key: column.key, dir, by }); onClose(); }}>{arrow} Sort {label}</button>)}
    <div className="col-filter">
      {column.type === 'number' ? <>{range('min', 'number', 'From')}{range('max', 'number', 'To')}</>
        : column.type === 'date' ? <>{range('from', 'date', 'From')}{range('to', 'date', 'To')}</>
          : <ValueList key={by || ''} table={table} column={view} filter={filter} />}
    </div>
    <div className="col-foot">
      <button type="button" disabled={!isSet(filter)} onClick={() => table.setFilter(column.key, null)}>Clear filter</button>
      <button type="button" className="col-done" onClick={onClose}>Done</button>
    </div>
  </div>, document.body);
}

export function ColumnHeader({ table, column: key, className = '' }) {
  const column = table.columns.find(c => c.key === key);
  const [anchor, setAnchor] = useState(null);
  const close = useCallback(() => setAnchor(null), []);
  const sorted = table.sort?.key === key ? table.sort.dir : null;
  const filtered = isSet(table.filters[key]);
  return <th className={`${column.type === 'number' ? 'is-num ' : ''}${className}`} aria-sort={sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : 'none'}>
    <button type="button" className={`col-head ${filtered ? 'is-filtered' : ''}`} aria-haspopup="dialog" aria-expanded={!!anchor}
      title={`Sort or filter ${column.label}`} onClick={e => { const el = e.currentTarget; setAnchor(a => (a ? null : el)); }}>
      <span>{column.label}</span>
      {sorted && <span className="col-arrow" aria-hidden="true">{sorted === 'asc' ? '↑' : '↓'}</span>}
      <svg className="col-funnel" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12L9.5 8.4V13l-3-1.4V8.4z" /></svg>
    </button>
    {anchor && <Popover table={table} column={column} anchor={anchor} onClose={close} />}
  </th>;
}
