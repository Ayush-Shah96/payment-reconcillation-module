'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';

const FINANCE_COLUMNS = [
  'Rate of Disc', 'AMT', 'Delay Days', 'Avg. Early Days', 'OD Cost', 'Disc Cost',
  'Profit on OD', 'INV Benefit', 'Profit on INVT', 'Payment Date', 'Effective Rate of Int',
];

function rupees(value) {
  const n = Number(value || 0);
  return `₹${Math.round(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}
function days(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('en-IN', { maximumFractionDigits: 1 });
}

export default function DiscountingTab() {
  const [payload, setPayload] = useState({ months: [], rows: [], selectedCustomerIds: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [selectionFilter, setSelectionFilter] = useState('selected');
  const [editMode, setEditMode] = useState(false);
  const [cellOverrides, setCellOverrides] = useState({});
  const [savingCells, setSavingCells] = useState(false);
  const [selectedCustomerIds, setSelectedCustomerIds] = useState([]);
  const [savingSelection, setSavingSelection] = useState(false);
  const [savedSelection, setSavedSelection] = useState(true);
  const latestSelectionRef = useRef([]);
  const lastSavedSelectionRef = useRef([]);
  const saveQueueRef = useRef(Promise.resolve());
  const mutationVersionRef = useRef(0);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await apiFetch('/api/analytics/discounting-option', { cache: 'no-store' });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.detail || `Could not load discounting data (${response.status})`);
      const next = {
        months: Array.isArray(result.months) ? result.months : [],
        rows: Array.isArray(result.rows) ? result.rows : [],
        selectedCustomerIds: Array.isArray(result.selectedCustomerIds) ? result.selectedCustomerIds : [],
        definitions: result.definitions || {},
        meta: result.meta || {},
        cellOverrides: result.cellOverrides || {},
      };
      setPayload(next);
      setCellOverrides(next.cellOverrides);
      setSelectedCustomerIds(next.selectedCustomerIds);
      latestSelectionRef.current = [...next.selectedCustomerIds];
      lastSavedSelectionRef.current = [...next.selectedCustomerIds];
      setSavedSelection(true);
    } catch (err) { setError(err?.message || 'Unable to load discounting data'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const visibleRows = useMemo(() => {
    const selected = new Set(selectedCustomerIds);
    const q = search.trim().toLowerCase();
    return payload.rows.filter(row => {
      const isSelected = selected.has(String(row.customerId));
      if (selectionFilter === 'selected' && !isSelected && !q) return false;
      if (selectionFilter === 'unselected' && isSelected) return false;
      return !q || String(row.customerName || '').toLowerCase().includes(q);
    });
  }, [payload.rows, selectedCustomerIds, search, selectionFilter]);

  function persistSelection(nextIds) {
    const next = [...new Set(nextIds.map(String))];
    latestSelectionRef.current = next;
    const mutationVersion = ++mutationVersionRef.current;
    setSelectedCustomerIds(next);
    setSavingSelection(true);
    setSavedSelection(false);
    setError('');
    saveQueueRef.current = saveQueueRef.current.catch(() => {}).then(async () => {
      const snapshot = [...latestSelectionRef.current];
      const requestVersion = mutationVersionRef.current;
      const response = await apiFetch('/api/analytics/discounting-option/preferences', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selectedCustomerIds: snapshot }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.detail || 'Could not save customer selection');
      const saved = Array.isArray(result.selectedCustomerIds) ? result.selectedCustomerIds : snapshot;
      lastSavedSelectionRef.current = [...saved];
      if (requestVersion === mutationVersionRef.current) {
        latestSelectionRef.current = [...saved];
        setSelectedCustomerIds(saved);
        setPayload(current => ({ ...current, selectedCustomerIds: saved }));
        setSavedSelection(true);
        setSavingSelection(false);
      }
    }).catch(err => {
      if (mutationVersion === mutationVersionRef.current) {
        setError(err?.message || 'Could not save customer selection');
        setSelectedCustomerIds([...lastSavedSelectionRef.current]);
        latestSelectionRef.current = [...lastSavedSelectionRef.current];
        setSavedSelection(true);
        setSavingSelection(false);
      }
    });
    return saveQueueRef.current;
  }

  function toggleCustomer(customerId) {
    const current = latestSelectionRef.current;
    const id = String(customerId);
    persistSelection(current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
  }
  function selectVisible() {
    persistSelection([...new Set([...latestSelectionRef.current, ...visibleRows.map(row => String(row.customerId))])]);
  }
  function clearVisible() {
    const visible = new Set(visibleRows.map(row => String(row.customerId)));
    persistSelection(latestSelectionRef.current.filter(id => !visible.has(id)));
  }

  async function saveCellOverrides() {
    setSavingCells(true); setError('');
    try {
      const response = await apiFetch('/api/analytics/discounting-option/cell-overrides', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cellOverrides }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.detail || 'Could not save discounting values');
      setCellOverrides(result.cellOverrides || cellOverrides); setEditMode(false);
    } catch (err) { setError(err?.message || 'Could not save discounting values'); }
    finally { setSavingCells(false); }
  }
  function editCell(customerId, field, value) {
    setCellOverrides(current => ({ ...current, [String(customerId)]: { ...(current[String(customerId)] || {}), [field]: value } }));
  }
  const monthColumns = payload.months.slice(0, 3);
  const totalByMonth = key => visibleRows.reduce((sum, row) => sum + Number(row.outstandingByMonth?.[key] || 0), 0);
  const selectedCount = selectedCustomerIds.length;

  return <div className="discounting-workspace discounting-grid-workspace">
    {error && <div role="alert" className="forecast-inline-error">{error}</div>}

    <div className="discounting-grid-toolbar">
      <input
        value={search}
        onChange={event => setSearch(event.target.value)}
        placeholder="Search company…"
        aria-label="Search companies"
        className="discounting-grid-search"
        list="discounting-company-suggestions"
      />
      <datalist id="discounting-company-suggestions">{payload.rows.filter(row => !search || row.customerName.toLowerCase().includes(search.toLowerCase())).slice(0, 12).map(row => <option key={row.customerId} value={row.customerName}/>)}</datalist>
      <select value={selectionFilter} onChange={event => setSelectionFilter(event.target.value)} aria-label="Filter company selection" className="discounting-grid-filter">
        <option value="selected">Selected companies</option><option value="all">All companies</option>
        <option value="selected">Selected only</option>
        <option value="unselected">Not selected</option>
      </select>
      <button type="button" onClick={selectVisible} disabled={!visibleRows.length || savingSelection} className="discounting-grid-action">Select shown</button>
      <button type="button" onClick={clearVisible} disabled={!visibleRows.length || savingSelection} className="discounting-grid-action secondary">Clear shown</button>
      <button type="button" onClick={() => setEditMode(value => !value)} className="discounting-grid-action secondary">✏️ {editMode ? 'Stop editing' : 'Edit table'}</button>
      {editMode && <button type="button" onClick={saveCellOverrides} disabled={savingCells} className="discounting-grid-action">{savingCells ? 'Saving…' : 'Save edits'}</button>}
      <button type="button" onClick={load} disabled={loading} className="discounting-grid-action secondary">↻ Refresh</button>
      <span className="discounting-grid-save-state">{savingSelection ? 'Saving…' : savedSelection ? `✓ Saved · ${selectedCount} selected` : 'Unsaved'}</span>
    </div>

    <div className="discounting-grid-wrap">
      <table className="discounting-grid-table">
        <thead>
          <tr>
            <th className="discounting-check-head"><span className="sr-only">Select</span></th>
            <th className="discounting-company-head">Company</th>
            {monthColumns.map((month, index) => <th key={month.key} className="numeric-head">
              <span>{['This month', 'Next month', 'Next to next month'][index]}</span>
              <small>{month.label} outstanding</small>
            </th>)}
            <th className="numeric-head">Average Delay Days</th>
            {FINANCE_COLUMNS.map(column => <th key={column} className={['AMT','OD Cost','Disc Cost','Profit on OD','INV Benefit','Profit on INVT'].includes(column) ? 'numeric-head' : ''}>{column}</th>)}
          </tr>
        </thead>
        <tbody>
          {loading ? <tr><td colSpan={2 + monthColumns.length + 1 + FINANCE_COLUMNS.length} className="discounting-grid-empty">Loading company data…</td></tr>
            : visibleRows.length === 0 ? <tr><td colSpan={2 + monthColumns.length + 1 + FINANCE_COLUMNS.length} className="discounting-grid-empty">{payload.rows.length ? (selectionFilter === 'selected' && selectedCustomerIds.length === 0 ? 'No companies selected. Search for a company and tick its checkbox to add it here.' : 'No companies match this search or selection filter.') : 'No company records are available.'}</td></tr>
              : visibleRows.map(row => {
                const amount = monthColumns.reduce((sum, month) => sum + Number(row.outstandingByMonth?.[month.key] || 0), 0);
                const selected = selectedCustomerIds.includes(String(row.customerId));
                return <tr key={row.customerId}>
                  <td className="discounting-check-cell"><input type="checkbox" checked={selected} onChange={() => toggleCustomer(row.customerId)} aria-label={`Select ${row.customerName}`} /></td>
                  <td className="discounting-company-cell" title={row.customerName}>{row.customerName}</td>
                  {monthColumns.map(month => <td key={month.key} className="numeric-cell">{rupees(row.outstandingByMonth?.[month.key])}</td>)}
                  <td className="numeric-cell discounting-days-cell" title={row.averageDelayDaysSource === 'default_15_days' ? '15-day fallback' : 'Customer average from payment-days master'}>
                    {days(row.averageDelayDays ?? row.averagePayDays)}{row.averageDelayDaysSource === 'default_15_days' && <small>default</small>}
                  </td>
                  {FINANCE_COLUMNS.map((column, index) => {
                    const defaultValue = column === 'AMT' ? amount : '';
                    const value = cellOverrides[String(row.customerId)]?.[column] ?? defaultValue;
                    return <td key={column} className="numeric-cell">{editMode ? <input aria-label={`${row.customerName} ${column}`} value={value} onChange={event => editCell(row.customerId, column, event.target.value)} className="discounting-cell-editor" /> : (value === '' ? '—' : value)}</td>;
                  })}
                </tr>;
              })}
        </tbody>
        {!loading && visibleRows.length > 0 && <tfoot><tr>
          <td/><td>Total</td>
          {monthColumns.map(month => <td key={month.key} className="numeric-cell">{rupees(totalByMonth(month.key))}</td>)}
          <td className="numeric-cell">—</td>
          <td className="numeric-cell">—</td>
          <td className="numeric-cell">{rupees(visibleRows.reduce((sum, row) => sum + monthColumns.reduce((rowSum, month) => rowSum + Number(row.outstandingByMonth?.[month.key] || 0), 0), 0))}</td>
          {FINANCE_COLUMNS.slice(2).map(column => <td key={column}>—</td>)}
        </tr></tfoot>}
      </table>
    </div>
    <div className="discounting-grid-note">
      Outstanding values are current unpaid balances grouped by invoice due month. Average Delay Days comes from the customer payment-days master. The provided workbook does not contain discount rates, delay/early-day inputs, OD costs, discount costs, profit figures or payment dates; these fields are intentionally left blank rather than estimated without approved formulas.
    </div>
  </div>;
}
