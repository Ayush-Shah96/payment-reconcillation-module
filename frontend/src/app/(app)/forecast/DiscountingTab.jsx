'use client';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, createContext, useContext } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { exportSheet8, parseDiscountList } from '@/lib/discountingExcel';

/*
 * Sheet 8 — "Bill discounting summary".
 * Figures are computed on the server (backend/apps/analytics/discounting.py). This page collects the inputs
 * (discount rate, delay days, bills to discount, due date per bill, loan rate, ROI, threshold,
 * filters) as UNSAVED changes; "Save" stores them all and recalculates.
 */

function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function rupees(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const n = Math.round(Number(value));
  return `${n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('en-IN')}`;
}
function days(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('en-IN', { maximumFractionDigits: 1 });
}
function percent(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return `${(Number(value) * 100).toFixed(digits)}%`;
}
function shortDate(iso) {
  if (!iso) return '—';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}
function tone(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '';
  return Number(value) < 0 ? 'sheet8-neg' : '';
}
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const EMPTY_DRAFT = { settings: {}, customers: {}, picked: {}, dueDates: {}, discDates: {}, replace: false };
const EMPTY_SHEET = { rows: [], settings: { loanRate: 10.8, roiRate: 7, profitThreshold: 1000 }, selectedCustomerIds: [], meta: {} };

/** A number/date input that edits a local draft and reports the value on blur or Enter. */
const EditContext = createContext(false);       // false = figures are read-only until the Edit button is pressed

function CellInput({ value, onCommit, label, type = 'text', suffix, placeholder, width, title, className = '', display, always = false }) {
  const editing = useContext(EditContext) || always;
  const dateRange = type === 'date' ? { min: '2000-01-01', max: '2100-12-31' } : {};
  const shown = value === null || value === undefined ? '' : String(value);
  const [draft, setDraft] = useState(shown);
  const focusedRef = useRef(false);
  useEffect(() => { if (!focusedRef.current) setDraft(shown); }, [shown]);
  function commit() {
    focusedRef.current = false;
    const next = draft.trim();
    if (next === shown.trim()) { setDraft(shown); return; }
    if (type === 'date' && next !== '' && (next < '2000-01-01' || next > '2100-12-31')) { setDraft(shown); return; }   // e.g. year typed as 26
    onCommit(next === '' ? null : next);
  }
  if (!editing) {
    const text = display !== undefined ? display : (shown === '' ? '—' : (type === 'date' ? shortDate(shown) : shown));
    return <span className={`sheet8-ro ${className}`} title={title}>{text}{shown !== '' && suffix && display === undefined ? suffix : ''}</span>;
  }
  return <span className="sheet8-input-wrap" title={title}>
    <input
      aria-label={label}
      type={type}
      inputMode={type === 'text' ? 'decimal' : undefined}
      value={draft}
      placeholder={placeholder}
      {...dateRange}
      style={width ? { width } : undefined}
      className={`sheet8-input ${className}`}
      onFocus={event => { focusedRef.current = true; if (type === 'text') event.target.select(); }}
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') { setDraft(shown); event.currentTarget.blur(); }
      }}
    />
    {suffix && <span className="sheet8-suffix">{suffix}</span>}
  </span>;
}

const COLUMNS = [
  ['Rate of Disc', ''], ['AMT', 'numeric-head'], ['Delay Days', ''], ['Avg. Early Days', 'numeric-head'],
  ['OD Cost', 'numeric-head'], ['Disc Cost', 'numeric-head'], ['Profit on OD', 'numeric-head'],
  ['INV Benefit', 'numeric-head'], ['Profit on INVT', 'numeric-head'], ['Pay out date', ''], ['Effective rate of int', 'numeric-head'],
];

export default function DiscountingTab() {
  const [sheet, setSheet] = useState(EMPTY_SHEET);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);                      // import report
  const [filters, setFilters] = useState({ asOn: localDate(), profit: 'all', group: 'all' });   // chosen, applied on Save
  const [applied, setApplied] = useState({ asOn: localDate(), profit: null, group: null });    // what the figures were computed with
  const [draft, setDraft] = useState(EMPTY_DRAFT);                 // unsaved edits
  const [selection, setSelection] = useState([]);                  // customers on the sheet (unsaved)
  const [serverSelection, setServerSelection] = useState([]);
  const [search, setSearch] = useState('');
  const [viewFilter, setViewFilter] = useState('selected');
  const [expanded, setExpanded] = useState(() => new Set());
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);                // Edit button: every cell becomes editable
  const [importing, setImporting] = useState(false);
  const [loadTick, setLoadTick] = useState(0);
  const appliedRef = useRef(applied);
  const expandedRef = useRef(expanded);
  const loadSeqRef = useRef(0);
  const resetOnLoadRef = useRef(true);                             // first load / after Save: take selection from the server
  const fileRef = useRef(null);

  useEffect(() => {
    const seq = ++loadSeqRef.current;
    (async () => {
      try {
        const query = new URLSearchParams({ asOn: appliedRef.current.asOn });
        if (appliedRef.current.profit) query.set('profit', appliedRef.current.profit);
        if (appliedRef.current.group) query.set('group', appliedRef.current.group);
        if (expandedRef.current.size) query.set('bills', [...expandedRef.current].slice(0, 60).join(','));
        const response = await apiFetch(`/api/analytics/discounting-option/sheet?${query}`, { cache: 'no-store' });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.detail || `Could not load the discounting sheet (${response.status})`);
        if (seq !== loadSeqRef.current) return;
        setSheet(result);
        const profit = result.meta?.profitFilter || 'all';
        const group = result.meta?.groupFilter || 'all';
        appliedRef.current = { ...appliedRef.current, profit, group };
        setApplied(appliedRef.current);
        if (resetOnLoadRef.current) {
          resetOnLoadRef.current = false;
          const ids = Array.isArray(result.selectedCustomerIds) ? result.selectedCustomerIds : [];
          setSelection(ids); setServerSelection(ids);
          setFilters(current => ({ ...current, profit, group }));
        }
        setError('');
      } catch (err) {
        if (seq === loadSeqRef.current) setError(err?.message || 'Unable to load the discounting sheet');
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    })();
  }, [loadTick]);

  // ---- lookups -----------------------------------------------------------------------------
  const serverBills = useMemo(() => {
    const map = new Map();
    for (const row of sheet.rows) for (const bill of row.bills) map.set(bill.id, bill);
    return map;
  }, [sheet.rows]);
  const selectedSet = useMemo(() => new Set(selection), [selection]);

  const customerDraftValue = (row, field) => (has(draft.customers[row.customerId] || {}, field) ? draft.customers[row.customerId][field] : undefined);
  const billIncluded = bill => (has(draft.picked, bill.id) ? draft.picked[bill.id] : bill.included);
  const billDue = bill => (has(draft.dueDates, bill.id) ? (draft.dueDates[bill.id] || bill.erpDueDate) : bill.dueDate);
  const billDueIsCustom = bill => (has(draft.dueDates, bill.id) ? Boolean(draft.dueDates[bill.id]) : bill.dueDateSource === 'custom');

  const dirty = useMemo(() => {
    if (loading) return false;
    const customerEdits = Object.values(draft.customers).some(fields => Object.keys(fields).length > 0);
    const selectionChanged = selection.length !== serverSelection.length || selection.some(id => !serverSelection.includes(id));
    return customerEdits || selectionChanged || Object.keys(draft.settings).length > 0 || Object.keys(draft.picked).length > 0
      || Object.keys(draft.dueDates).length > 0 || Object.keys(draft.discDates).length > 0 || draft.replace || filters.asOn !== applied.asOn || filters.profit !== applied.profit || filters.group !== applied.group;
  }, [loading, draft, selection, serverSelection, filters, applied]);

  // ---- edits (nothing is sent until Save) ----------------------------------------------------
  function setCustomerField(row, field, raw) {
    const isDate = field === 'discDate' || field === 'benefitFrom';
    const serverValue = field === 'rate' ? row.rate
      : field === 'delayDays' ? (row.delayDaysSource === 'custom' ? row.delayDays : null)
        : (row[`${field}Custom`] ? row[field] : null);
    const same = raw === null ? serverValue === null : (isDate ? raw === serverValue : Number(String(raw).replace('%', '')) === serverValue);
    setDraft(current => {
      const fields = { ...(current.customers[row.customerId] || {}) };
      if (same) delete fields[field]; else fields[field] = raw;
      const customers = { ...current.customers, [row.customerId]: fields };
      if (!Object.keys(fields).length) delete customers[row.customerId];
      return { ...current, customers };
    });
    if (field === 'rate' && raw !== null && !selectedSet.has(row.customerId)) setSelection(current => [...current, row.customerId]);
  }
  // a typed-in value for one output cell of a company row (null = back to the calculated value)
  function setOverride(row, field, raw) {
    const serverTyped = (row.overrides || []).includes(field);
    const serverValue = serverTyped ? (field === 'effectiveRate' ? row.effectiveRate * 100 : row[field]) : null;
    const same = raw === null ? !serverTyped : (serverTyped && Math.abs(Number(String(raw).replace(/[%,₹]/g, '')) - serverValue) < 0.005);
    setDraft(current => {
      const fields = { ...(current.customers[row.customerId] || {}) };
      const overrides = { ...(fields.overrides || {}) };
      if (same) delete overrides[field]; else overrides[field] = raw;
      if (Object.keys(overrides).length) fields.overrides = overrides; else delete fields.overrides;
      const customers = { ...current.customers, [row.customerId]: fields };
      if (!Object.keys(fields).length) delete customers[row.customerId];
      return { ...current, customers };
    });
    if (raw !== null && !selectedSet.has(row.customerId)) setSelection(current => [...current, row.customerId]);
  }
  function setSetting(key, raw) {
    const serverValue = Number(sheet.settings[key]);
    setDraft(current => {
      const settings = { ...current.settings };
      if (raw !== null && Number(String(raw).replace(/[%,]/g, '')) === serverValue) delete settings[key]; else settings[key] = raw;
      return { ...current, settings };
    });
  }
  function setPicked(bills, value) {
    setDraft(current => {
      const picked = { ...current.picked };
      for (const bill of bills) { if (value === bill.included) delete picked[bill.id]; else picked[bill.id] = value; }
      return { ...current, picked };
    });
  }
  function setBillDue(bill, raw) {
    setDraft(current => {
      const dueDates = { ...current.dueDates };
      const wantCustom = raw && raw !== bill.erpDueDate ? raw : null;               // back to the ERP date = no override
      const serverCustom = bill.dueDateSource === 'custom' ? bill.dueDate : null;
      if (wantCustom === serverCustom) delete dueDates[bill.id]; else dueDates[bill.id] = wantCustom;
      return { ...current, dueDates };
    });
  }
  function toggleCustomer(customerId) {
    setSelection(current => (current.includes(customerId) ? current.filter(id => id !== customerId) : [...current, customerId]));
  }
  function toggleExpanded(row) {
    const next = new Set(expandedRef.current);
    const opening = !next.has(row.customerId);
    if (opening) next.add(row.customerId); else next.delete(row.customerId);
    expandedRef.current = next;
    setExpanded(next);
    if (opening && row.bills.length === 0 && row.notDueCount > 0) setLoadTick(tick => tick + 1);   // fetch this company's bills
  }
  function discard() {
    setDraft(EMPTY_DRAFT); setSelection(serverSelection); setFilters(current => ({ ...current, ...applied })); setNotice(null); setEditing(false);
  }

  // ---- Save ----------------------------------------------------------------------------------
  async function save() {
    setSaving(true); setError('');
    try {
      const body = { view: { profit: filters.profit, group: filters.group } };
      if (Object.keys(draft.settings).length) body.settings = draft.settings;
      if (Object.keys(draft.customers).length) body.customers = draft.customers;
      const add = Object.keys(draft.picked).filter(id => draft.picked[id]);
      const remove = Object.keys(draft.picked).filter(id => !draft.picked[id]);
      if (add.length || remove.length) body.picked = { add, remove };
      if (Object.keys(draft.dueDates).length) body.billDueDates = draft.dueDates;
      if (Object.keys(draft.discDates).length) body.billDiscDates = draft.discDates;
      if (draft.replace) body.clearPicked = true;          // an upload replaces last week's ticked bills
      let response = await apiFetch('/api/analytics/discounting-option/sheet/config', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      let result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.detail || 'Could not save');
      const selectionChanged = selection.length !== serverSelection.length || selection.some(id => !serverSelection.includes(id));
      if (selectionChanged) {
        response = await apiFetch('/api/analytics/discounting-option/preferences', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selectedCustomerIds: selection }),
        });
        result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.detail || 'Could not save the customer selection');
      }
      appliedRef.current = { asOn: filters.asOn, profit: filters.profit, group: filters.group };
      setApplied(appliedRef.current);
      setDraft(EMPTY_DRAFT); setNotice(null); setEditing(false);
      resetOnLoadRef.current = true;
      setLoadTick(tick => tick + 1);
    } catch (err) {
      setError(err?.message || 'Could not save');           // the unsaved changes stay on screen
    } finally {
      setSaving(false);
    }
  }

  // ---- Import a list of bills ------------------------------------------------------------------
  async function importFile(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    setImporting(true); setError(''); setNotice(null);
    try {
      // One weekly run = all the files together (C2FO exports, LC register, the old "eligible" sheet ...).
      const lines = []; const sheetNames = [];
      for (const file of files) {
        const parsed = parseDiscountList(await file.arrayBuffer(), { roiRate: Number(settingValue('roiRate')) || 7 });
        parsed.rows.forEach(row => lines.push({ ...row, source: file.name }));
        sheetNames.push(parsed.sheetName);
      }
      if (!lines.length) throw new Error('The files have no bill lines (invoice number + amount).');
      const asOn = filters.asOn || applied.asOn;
      const response = await apiFetch('/api/analytics/discounting-option/sheet/match', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: lines.slice(0, 5000) }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.detail || 'Could not match the files');
      const picked = {}; const dueDates = {}; const discDates = {}; const customers = {}; const newSelection = new Set(selection);
      let matched = 0; let byAmount = 0; let duplicates = 0; let customLines = 0; let matchedAmount = 0;
      const unmatched = []; const dateVotes = {};
      result.results.forEach(match => {
        const line = lines[match.index];
        if (match.status !== 'matched') { unmatched.push({ line, reason: match.reason }); return; }
        if (picked[match.invoiceId]) { duplicates += 1; return; }
        picked[match.invoiceId] = true; matched += 1; matchedAmount += match.amount;
        if (match.matchedBy === 'amount') byAmount += 1;
        newSelection.add(match.customerId);
        if (line.dueDate && line.dueDate !== match.erpDueDate) { dueDates[match.invoiceId] = line.dueDate; customLines += 1; }
        if (line.discDate && line.discDate !== asOn) discDates[match.invoiceId] = line.discDate;   // C2FO: the day this bill was sent; no date = the sheet's pay-out date
        const fields = customers[match.customerId] || (customers[match.customerId] = {});
        if (line.rate !== null && fields.rate === undefined) fields.rate = String(line.rate);
        if (line.delayDays !== null && fields.delayDays === undefined) fields.delayDays = String(Math.round(line.delayDays));
        if (line.benefitFrom) {                                                // the old workbook's own benefit-from date, most common one wins
          const votes = (dateVotes[match.customerId] = dateVotes[match.customerId] || {});
          votes[line.benefitFrom] = (votes[line.benefitFrom] || 0) + 1;
        }
      });
      for (const [customerId, votes] of Object.entries(dateVotes)) {
        const best = Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0];
        if (best !== asOn) customers[customerId].benefitFrom = best;
      }
      setDraft(current => ({
        ...current, replace: true, picked, dueDates, discDates,
        customers: Object.fromEntries([...new Set([...Object.keys(current.customers), ...Object.keys(customers)])]
          .map(id => [id, { ...(current.customers[id] || {}), ...(customers[id] || {}) }])),
      }));
      setSelection([...newSelection]);
      setNotice({ fileName: files.map(f => f.name).join(', '), sheetName: sheetNames.join(', '), total: lines.length, matched, byAmount, duplicates, customLines, matchedAmount, unmatched });
    } catch (err) {
      setError(err?.message || 'Could not read the files');
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  // ---- derived view --------------------------------------------------------------------------
  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sheet.rows.filter(row => {
      const onSheet = selectedSet.has(row.customerId);
      if (viewFilter === 'selected' && !onSheet && !q) return false;
      if (viewFilter === 'unselected' && onSheet) return false;
      if (viewFilter === 'all' && !q && row.notDueCount === 0 && !onSheet) return false;
      return !q || String(row.customerName || '').toLowerCase().includes(q);
    });
  }, [sheet.rows, selectedSet, search, viewFilter]);

  // Live preview: when AMT / Avg. early days are typed for a company, every other column is recalculated from them
  // straight away (the server does the same on Save): Disc = AMT x rate x early / 365, OD / INV run for early + delay days.
  const shownRows = useMemo(() => visibleRows.map(row => {
    const customerDraft = draft.customers[row.customerId] || {};
    const typedDraft = customerDraft.overrides || {};
    const typedSaved = new Set(row.overrides || []);
    const toNumber = value => (value === null || value === undefined || value === '' ? null : Number(String(value).replace(/[%,₹]/g, '')));
    const resolve = field => (has(typedDraft, field) ? toNumber(typedDraft[field]) : (typedSaved.has(field) ? row[field] : null));
    const typedAmount = resolve('amount'); const typedEarly = resolve('avgEarlyDays');
    if (typedAmount === null && typedEarly === null) return row;
    const amount = typedAmount ?? row.auto?.amount ?? row.amount;
    const early = typedEarly ?? row.auto?.avgEarlyDays ?? row.avgEarlyDays;
    const rate = has(customerDraft, 'rate') ? toNumber(customerDraft.rate) : row.rate;
    const delay = has(customerDraft, 'delayDays') && customerDraft.delayDays !== null ? toNumber(customerDraft.delayDays) : row.delayDays;
    const loan = Number(has(draft.settings, 'loanRate') ? toNumber(draft.settings.loanRate) : sheet.settings.loanRate);
    const roi = Number(has(draft.settings, 'roiRate') ? toNumber(draft.settings.roiRate) : sheet.settings.roiRate);
    if ([amount, early, rate, delay, loan, roi].some(v => v === null || v === undefined || !Number.isFinite(Number(v)))) return { ...row, amount, avgEarlyDays: early };
    const hold = early + delay;
    const discCost = (amount * rate / 100 * early) / 365;
    const odCost = (amount * loan / 100 * hold) / 365;
    const invBenefit = (amount * roi / 100 * hold) / 365;
    return { ...row, amount, avgEarlyDays: early, discCost, odCost, invBenefit, profitOd: odCost - discCost, profitInv: invBenefit - discCost, effectiveRate: hold ? (rate / 100) * early / hold : 0 };
  }), [visibleRows, draft, sheet.settings]);
  const sheetRows = useMemo(() => shownRows.filter(row => selectedSet.has(row.customerId) && row.amount !== null), [shownRows, selectedSet]);
  const totals = useMemo(() => {
    const t = { amount: 0, odCost: 0, discCost: 0, profitOd: 0, invBenefit: 0, profitInv: 0, bills: 0 };
    for (const row of sheetRows) {
      t.amount += row.amount; t.odCost += row.odCost; t.discCost += row.discCost;
      t.profitOd += row.profitOd; t.invBenefit += row.invBenefit; t.profitInv += row.profitInv; t.bills += row.billCount;
    }
    return t;
  }, [sheetRows]);

  function download() {
    exportSheet8({ rows: sheetRows, settings: sheet.settings, asOn: applied.asOn, profitFilter: applied.profit, groupFilter: applied.group });
  }

  const settingValue = key => (has(draft.settings, key) ? draft.settings[key] : sheet.settings[key]);
  const colSpan = 3 + COLUMNS.length;

  return <EditContext.Provider value={editing}><div className="discounting-workspace discounting-grid-workspace sheet8">
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}

    <div className="sheet8-head">
      <div className="sheet8-title"><strong>CHEM9</strong><span>Bill discounting summary as on</span>
        <input type="date" aria-label="Discount date" value={filters.asOn} onChange={event => event.target.value && setFilters(current => ({ ...current, asOn: event.target.value }))} className="sheet8-date" />
      </div>
      <label className="sheet8-param">Loan rate<CellInput label="Loan rate" value={settingValue('loanRate')} suffix="%" width={54} onCommit={value => setSetting('loanRate', value)} title="WCDL / OD rate used for the OD Cost column" /></label>
      <label className="sheet8-param">ROI<CellInput label="Return on investment" value={settingValue('roiRate')} suffix="%" width={54} onCommit={value => setSetting('roiRate', value)} title="Return on surplus cash used for the INV Benefit column" /></label>
      <label className="sheet8-param">Profit above ₹<CellInput always label="Profit threshold per bill" value={settingValue('profitThreshold')} width={70} onCommit={value => setSetting('profitThreshold', value)} title="A bill is 'worth it' when its profit on OD reaches this amount" /></label>
    </div>

    <div className="discounting-grid-toolbar sheet8-toolbar">
      <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search company…" aria-label="Search companies" className="discounting-grid-search" />
      <select value={viewFilter} onChange={event => setViewFilter(event.target.value)} aria-label="Show companies" className="discounting-grid-filter">
        <option value="selected">On sheet</option>
        <option value="all">All with bills to discount</option>
        <option value="unselected">Not on sheet</option>
      </select>
      <select value={filters.group} onChange={event => setFilters(current => ({ ...current, group: event.target.value }))} aria-label="Days group" className="discounting-grid-filter">
        <option value="all">All early days</option>
        <option value="under30">Under 30 days</option>
        <option value="31-60">31–60 days</option>
        <option value="over60">Over 60 days</option>
      </select>
      <select value={filters.profit} onChange={event => setFilters(current => ({ ...current, profit: event.target.value }))} aria-label="Profit filter" className="discounting-grid-filter">
        <option value="all">All bills</option>
        <option value="yes">Only bills above the profit threshold</option>
      </select>
      <button type="button" onClick={() => fileRef.current?.click()} disabled={importing} className="discounting-grid-action secondary" title="Pick bills from your discounting list: the Dec 26 workbook, a C2FO export or an LC register (.xlsx / .csv)">{importing ? 'Reading…' : '⇪ Import bills'}</button>
      <input ref={fileRef} type="file" multiple accept=".xlsx,.xlsm,.xls,.csv" hidden onChange={event => importFile(event.target.files)} />
      <button type="button" onClick={download} disabled={dirty || sheetRows.length === 0} className="discounting-grid-action secondary" title={dirty ? 'Save first: the Excel has the saved figures' : 'Download Sheet 8 and its bills as Excel'}>⤓ Download Excel</button>
      <span className="sheet8-spacer" />
      <button type="button" onClick={() => setEditing(v => !v)} className={`discounting-grid-action secondary ${editing ? 'sheet8-editing' : ''}`} aria-pressed={editing} title="Edit Rate of Disc, AMT, Delay days, Avg. early days, Loan rate and ROI; the other columns are recalculated. Then press Save">{editing ? '✓ Done editing' : '✎ Edit'}</button>
      {dirty && !saving && <span className="sheet8-unsaved">Unsaved changes</span>}
      {dirty && <button type="button" onClick={discard} disabled={saving} className="discounting-grid-action secondary">Discard</button>}
      <button type="button" onClick={save} disabled={!dirty || saving} className="discounting-grid-action sheet8-save">{saving ? 'Saving…' : 'Save'}</button>
    </div>

    {notice && <div className="sheet8-notice" role="status">
      <button type="button" className="sheet8-notice-close" aria-label="Dismiss" onClick={() => setNotice(null)}>×</button>
      <strong>{notice.fileName}</strong> ({notice.sheetName}): {notice.total} lines read · <strong>{notice.matched} bills ticked</strong> (₹{rupees(notice.matchedAmount)})
      {notice.byAmount > 0 && ` · ${notice.byAmount} found by amount`}{notice.customLines > 0 && ` · ${notice.customLines} with the file’s own due date`}
      {notice.duplicates > 0 && ` · ${notice.duplicates} repeated`}. Press <strong>Save</strong> to apply.
      {notice.unmatched.length > 0 && <div className="sheet8-notice-warn">{notice.unmatched.length} not matched: {notice.unmatched.slice(0, 8).map(u => `${u.line.invoiceNumber.split('|').slice(-1)[0]} (${rupees(u.line.amount)}${u.reason && u.reason.includes('fit') ? ', several bills fit' : ''})`).join(', ')}{notice.unmatched.length > 8 ? ' …' : ''}</div>}
    </div>}

    <div className="discounting-grid-wrap">
      <table className="discounting-grid-table sheet8-table">
        <thead>
          <tr>
            <th className="discounting-check-head"><span className="sr-only">On sheet</span></th>
            <th className="discounting-company-head">Customer</th>
            {COLUMNS.map(([label, cls]) => <th key={label} className={cls}>{label}</th>)}
            <th className="sheet8-expand-head"><span className="sr-only">Bills</span></th>
          </tr>
        </thead>
        <tbody>
          {loading ? <tr><td colSpan={colSpan} className="discounting-grid-empty">Loading…</td></tr>
            : visibleRows.length === 0 ? <tr><td colSpan={colSpan} className="discounting-grid-empty">{viewFilter === 'selected' && !search ? 'No companies on the sheet yet. Choose “All with bills to discount”, tick a company, type its discount rate and tick the bills to discount (or use Import bills).' : 'No companies match.'}</td></tr>
              : shownRows.map(row => {
                const onSheet = selectedSet.has(row.customerId);
                const draftRate = customerDraftValue(row, 'rate');
                const draftDelay = customerDraftValue(row, 'delayDays');
                const hasRate = row.rate !== null;
                const open = expanded.has(row.customerId);
                const rowDirty = Object.keys(draft.customers[row.customerId] || {}).length > 0 || row.bills.some(b => has(draft.picked, b.id) || has(draft.dueDates, b.id));
                const ovCell = (field, shown, cls = 'numeric-cell', pct = false) => {
                  const typed = (row.overrides || []).includes(field);
                  const dv = (draft.customers[row.customerId]?.overrides || {})[field];
                  const value = dv !== undefined ? dv : (typed || shown !== null ? (pct && shown !== null ? Number((shown * 100).toFixed(4)) : (shown === null ? null : Number(shown.toFixed(2)))) : null);
                  return <td className={`${cls} sheet8-ov`}><CellInput label={`${row.customerName} ${field}`} value={value} width={96} suffix={pct ? '%' : undefined}
                    display={dv !== undefined ? (dv === null ? '—' : String(dv)) : (pct ? percent(shown) : field === 'avgEarlyDays' ? days(shown) : rupees(shown))}
                    className={typed || dv ? 'sheet8-custom' : ''} onCommit={v => setOverride(row, field, v)}
                    title={typed || dv ? 'Typed by you. Clear the cell to go back to the calculated value' : 'Calculated from the ticked bills. Type a number to replace it'} /></td>;
                };
                const delayShown = draftDelay !== undefined ? draftDelay : row.delayDays;
                return <Fragment key={row.customerId}>
                  <tr className={`${onSheet ? '' : 'sheet8-off'} ${rowDirty ? 'sheet8-dirty' : ''}`}>
                    <td className="discounting-check-cell"><input type="checkbox" checked={onSheet} onChange={() => toggleCustomer(row.customerId)} aria-label={`Put ${row.customerName} on the sheet`} /></td>
                    <td className="discounting-company-cell" title={row.customerName}>
                      {row.customerName}
                      {row.notDueCount > 0 && row.pickedCount === 0 && <small className="sheet8-sub">{row.notDueCount} bill{row.notDueCount === 1 ? '' : 's'} (₹{rupees(row.notDueAmount)}) not yet due — open the list and tick the bills to discount</small>}
                    </td>
                    <td><CellInput label={`${row.customerName} rate of discount`} value={draftRate !== undefined ? draftRate : row.rate} suffix="%" width={58} placeholder="rate" onCommit={value => setCustomerField(row, 'rate', value)} /></td>
                    {ovCell('amount', row.amount)}
                    <td><CellInput label={`${row.customerName} delay days`} value={delayShown} width={44} onCommit={value => setCustomerField(row, 'delayDays', value)}
                      title={row.delayDaysSource === 'custom' ? 'Your own value. Clear it to go back to the master' : row.delayDaysSource === 'master' ? 'From Master Data → Customer Average Payment Days' : 'No master entry: 15-day default'} />
                      {draftDelay === undefined && row.delayDaysSource !== 'custom' && <small className="sheet8-sub">{row.delayDaysSource === 'master' ? 'master' : 'default'}</small>}</td>
                    {ovCell('avgEarlyDays', row.avgEarlyDays)}
                    <td className="numeric-cell">{rupees(row.odCost)}</td>
                    <td className="numeric-cell">{rupees(row.discCost)}</td>
                    <td className={`numeric-cell ${tone(row.profitOd)}`}>{rupees(row.profitOd)}</td>
                    <td className="numeric-cell">{rupees(row.invBenefit)}</td>
                    <td className={`numeric-cell ${tone(row.profitInv)}`}>{rupees(row.profitInv)}</td>
                    <td className="sheet8-blank" />
                    <td className="numeric-cell" title="Highest per-bill effective rate (rate × early ÷ (early + delay) when AMT / early days are typed)">{percent(row.effectiveRate)}</td>
                    <td className="sheet8-expand-cell">{row.notDueCount > 0 && <button type="button" className="sheet8-expand" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} bills of ${row.customerName}`} onClick={() => toggleExpanded(row)}>{open ? '▾' : '▸'} {row.pickedCount}/{row.notDueCount}</button>}</td>
                  </tr>
                  {open && <tr className="sheet8-detail-row"><td colSpan={colSpan}>
                    {row.bills.length === 0 ? <div className="sheet8-detail-empty">Loading bills…</div> : <>
                      <div className="sheet8-pick-bar">
                        <span>Bills to discount:</span>
                        <button type="button" onClick={() => setPicked(row.bills, true)}>All</button>
                        <button type="button" onClick={() => setPicked(row.bills, false)}>None</button>
                        <button type="button" onClick={() => { setPicked(row.bills.filter(b => b.daysGroup === 'Under 30 Days'), true); }}>+ Under 30 days</button>
                        <button type="button" onClick={() => { setPicked(row.bills.filter(b => b.daysGroup === '31-60 Days'), true); }}>+ 31–60 days</button>
                        <button type="button" onClick={() => { setPicked(row.bills.filter(b => b.daysGroup === 'Over 60 Days'), true); }}>+ Over 60 days</button>
                        <span className="sheet8-dates">Discount date
                          <CellInput always label={`${row.customerName} discount date`} type="date" value={customerDraftValue(row, 'discDate') !== undefined ? customerDraftValue(row, 'discDate') : (row.discDateCustom ? row.discDate : '')} onCommit={value => setCustomerField(row, 'discDate', value)} className={row.discDateCustom ? 'sheet8-custom' : ''} title="Early days and Disc cost run from this date. Empty = the date at the top (workbook cell K4)" /></span>
                        <span className="sheet8-dates">Benefit from
                          <CellInput always label={`${row.customerName} benefit from`} type="date" value={customerDraftValue(row, 'benefitFrom') !== undefined ? customerDraftValue(row, 'benefitFrom') : (row.benefitFromCustom ? row.benefitFrom : '')} onCommit={value => setCustomerField(row, 'benefitFrom', value)} className={row.benefitFromCustom ? 'sheet8-custom' : ''} title="OD cost and INV benefit run from this date to the payment date. Empty = the discount date (workbook cell M4)" /></span>
                        <small>Due date can be changed per bill (e.g. the portal’s date); clear it to use the ERP date.</small>
                      </div>
                      <table className="sheet8-detail">
                        <thead><tr><th /><th>Invoice</th><th>Due date used</th><th className="numeric-head">Amount</th><th className="numeric-head">Early days</th><th>Pays on</th><th className="numeric-head">Disc cost</th><th className="numeric-head">OD cost</th><th className="numeric-head">Profit on OD</th><th className="numeric-head">INV benefit</th><th className="numeric-head">Profit on INVT</th><th className="numeric-head">Eff. rate</th><th>Group</th><th>Worth it</th></tr></thead>
                        <tbody>{row.bills.map(bill => {
                          const included = billIncluded(bill);
                          return <tr key={bill.id} className={included ? '' : 'sheet8-unpicked'}>
                            <td><input type="checkbox" checked={included} onChange={event => setPicked([bill], event.target.checked)} aria-label={`Discount invoice ${bill.invoiceNumber}`} /></td>
                            <td>{bill.invoiceNumber || '—'}</td>
                            <td><CellInput always label={`Due date of invoice ${bill.invoiceNumber}`} type="date" value={billDue(bill)} onCommit={value => setBillDue(bill, value)} className={billDueIsCustom(bill) ? 'sheet8-custom' : ''}
                              title={billDueIsCustom(bill) ? `Your date. The ERP due date is ${shortDate(bill.erpDueDate)}` : 'ERP due date'} /></td>
                            <td className="numeric-cell">{rupees(bill.amount)}</td><td className="numeric-cell">{bill.earlyDays}</td><td>{shortDate(bill.payDate)}</td>
                            <td className="numeric-cell">{bill.calculated ? rupees(bill.discCost) : '—'}</td><td className="numeric-cell">{bill.calculated ? rupees(bill.odCost) : '—'}</td>
                            <td className={`numeric-cell ${bill.calculated ? tone(bill.profitOd) : ''}`}>{bill.calculated ? rupees(bill.profitOd) : '—'}</td>
                            <td className="numeric-cell">{bill.calculated ? rupees(bill.invBenefit) : '—'}</td>
                            <td className={`numeric-cell ${bill.calculated ? tone(bill.profitInv) : ''}`}>{bill.calculated ? rupees(bill.profitInv) : '—'}</td>
                            <td className="numeric-cell">{bill.calculated ? percent(bill.effectiveRate) : '—'}</td>
                            <td>{bill.daysGroup}</td>
                            <td>{bill.calculated ? <span className={bill.worthIt ? 'sheet8-yes' : 'sheet8-no'}>{bill.worthIt ? 'YES' : 'NO'}</span> : '—'}</td>
                          </tr>;
                        })}</tbody>
                      </table>
                      {row.bills.some(b => has(draft.picked, b.id) || has(draft.dueDates, b.id)) && <div className="sheet8-detail-empty">Figures on this list update when you press Save.</div>}
                    </>}
                  </td></tr>}
                </Fragment>;
              })}
        </tbody>
        {!loading && visibleRows.length > 0 && <tfoot><tr>
          <td /><td>Grand Total <small className="sheet8-sub">{sheetRows.length} companies · {totals.bills} bills</small></td>
          <td /><td className="numeric-cell">{rupees(totals.amount)}</td><td /><td />
          <td className="numeric-cell">{rupees(totals.odCost)}</td>
          <td className="numeric-cell">{rupees(totals.discCost)}</td>
          <td className={`numeric-cell ${tone(totals.profitOd)}`}>{rupees(totals.profitOd)}</td>
          <td className="numeric-cell">{rupees(totals.invBenefit)}</td>
          <td className={`numeric-cell ${tone(totals.profitInv)}`}>{rupees(totals.profitInv)}</td>
          <td /><td /><td />
        </tr></tfoot>}
      </table>
    </div>
    <div className="discounting-grid-note">
      Only the bills you tick are costed (the workbook lists its invoices by hand); the amount of every bill is its pending balance in the outstanding upload.
      Per bill: Early days = due date − the date at the top (the due date is the ERP due date unless you changed it for the bill); Disc Cost = amount × rate × early days ÷ 365;
      OD Cost = amount × {Number(sheet.settings.loanRate)}% × (early + delay days) ÷ 365 (what the same money would cost on the loan); INV Benefit uses {Number(sheet.settings.roiRate)}%.
      Profit on OD = OD Cost − Disc Cost; Profit on INVT = INV Benefit − Disc Cost. Avg. early days is a simple average; the effective rate shown is the highest of the bills.
      Delay days default to the Customer Average Payment Days master (15 if missing). Press Edit to change a company's Rate of Disc, AMT, Delay days or Avg. early days (and the Loan rate / ROI at the top); every other column is then recalculated from them. Clear a typed AMT or early-days cell to return to the bills' own figure. Nothing is calculated or saved until you press Save.
    </div>
  </div></EditContext.Provider>;
}
