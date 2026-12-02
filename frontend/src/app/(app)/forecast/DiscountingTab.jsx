'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatCurrency } from '@/lib/utils';

const PREF_KEY = 'collections_discounting_preferences_v1';
function money(value) { return `₹${formatCurrency(Number(value) || 0)}`; }

export default function DiscountingTab() {
  const [payload, setPayload] = useState({ months: [], rows: [], totals: {} });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState([]);
  const [discounts, setDiscounts] = useState({});
  const [pickerOpen, setPickerOpen] = useState(false);

  const persist = async (nextSelected, nextDiscounts) => {
    const preferences = { selectedCustomerIds: nextSelected, discounts: nextDiscounts };
    localStorage.setItem(PREF_KEY, JSON.stringify({ selected: nextSelected, discounts: nextDiscounts }));
    try {
      await fetch('/api/analytics/discounting-option/preferences', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(preferences),
      });
    } catch {}
  };

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await fetch('/api/analytics/discounting-option', { cache: 'no-store' });
      if (!response.ok) throw new Error(`Could not load customer data (${response.status})`);
      const result = await response.json();
      setPayload({ months: result.months || [], rows: result.rows || [], totals: result.totals || {} });
      const prefResponse = await fetch('/api/analytics/discounting-option/preferences', { cache: 'no-store' });
      if (prefResponse.ok) {
        const prefs = await prefResponse.json();
        setSelected(Array.isArray(prefs.selectedCustomerIds) ? prefs.selectedCustomerIds : []);
        setDiscounts(prefs.discounts && typeof prefs.discounts === 'object' ? prefs.discounts : {});
      } else {
        const saved = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
        setSelected(Array.isArray(saved.selected) ? saved.selected : []);
        setDiscounts(saved.discounts && typeof saved.discounts === 'object' ? saved.discounts : {});
      }
    } catch (err) { setError(err?.message || 'Unable to load customer data'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return payload.rows.filter(row => !q || String(row.customerName || '').toLowerCase().includes(q));
  }, [payload.rows, search]);
  const selectedRows = useMemo(() => {
    const ids = new Set(selected);
    return payload.rows.filter(row => ids.has(row.customerId));
  }, [payload.rows, selected]);

  function toggle(id) {
    const next = selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id];
    setSelected(next); persist(next, discounts);
  }
  function setDiscount(id, value) {
    const next = { ...discounts, [id]: value };
    setDiscounts(next);
  }

  return <div className="flex flex-col gap-3 min-h-0">
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
      <div>
        <h3 className="text-[14px] font-semibold text-gray-900">Discount Option</h3>
        <p className="text-[11px] text-gray-500 mt-0.5">Choose companies to track. Outstanding is grouped by invoice due month.</p>
      </div>
      <div className="flex items-center gap-2">
        <button onClick={() => setPickerOpen(v => !v)} className="px-3 py-2 text-[12px] font-medium rounded-lg bg-[#1b4f99] text-white">{pickerOpen ? 'Close company search' : '＋ Select companies'}</button>
        <button onClick={load} className="px-3 py-2 text-[12px] font-medium rounded-lg border border-[#e0ddd4] bg-white text-gray-700">Refresh</button>
      </div>
    </div>

    {pickerOpen && <section className="bg-white border border-[#e0ddd4] rounded-xl p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-[12px] font-semibold text-gray-800">Search and select companies</h4>
        <span className="text-[11px] text-gray-500">{selected.length} selected</span>
      </div>
      <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search company name..." className="w-full sm:max-w-md px-3 py-2 text-[12px] border border-[#e0ddd4] rounded-lg outline-none focus:border-blue-400"/>
      <div className="max-h-56 overflow-y-auto divide-y divide-gray-100">
        {loading ? <p className="py-5 text-center text-[12px] text-gray-400">Loading companies...</p> :
          matches.map(row => <label key={row.customerId} className="flex items-center gap-3 px-2 py-2 hover:bg-gray-50 text-[12px] cursor-pointer">
            <input type="checkbox" checked={selected.includes(row.customerId)} onChange={() => toggle(row.customerId)} />
            <span className="flex-1 text-gray-800">{row.customerName}</span>
            <span className="text-gray-400">{money(row.last3MonthsTotal)}</span>
          </label>)}
        {!loading && matches.length === 0 && <p className="py-5 text-center text-[12px] text-gray-400">No matching companies found.</p>}
      </div>
    </section>}

    {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{error}</div>}
    <div className="text-[11px] text-gray-500">{selectedRows.length} selected companies shown below</div>
    <div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1120px] border-collapse text-left">
          <thead><tr className="bg-[#f7f6f2] border-b border-[#e8e5dc]">
            <th className="sticky left-0 z-10 bg-[#f7f6f2] px-4 py-3 text-[11px] font-semibold text-gray-600 min-w-[220px]">Company Name</th>
            {payload.months.map(m => <th key={m.key} className="px-4 py-3 text-right text-[11px] font-semibold text-gray-600 min-w-[150px]">{m.label} Outstanding</th>)}
            <th className="px-4 py-3 text-right text-[11px] font-semibold text-gray-600 min-w-[140px]">Average Delay Days</th>
            <th className="px-4 py-3 text-left text-[11px] font-semibold text-gray-600 min-w-[210px]">Discount Options</th>
            <th className="px-3 py-3 text-center text-[11px] font-semibold text-gray-600">Remove</th>
          </tr></thead>
          <tbody>
            {loading ? <tr><td colSpan={payload.months.length + 4} className="px-4 py-10 text-center text-[12px] text-gray-400">Loading...</td></tr> :
              selectedRows.length === 0 ? <tr><td colSpan={payload.months.length + 4} className="px-4 py-10 text-center text-[12px] text-gray-400">No companies selected. Use “Select companies” to add companies to this table.</td></tr> :
              selectedRows.map(row => <tr key={row.customerId} className="border-b border-[#f0efe9] last:border-0 hover:bg-[#fbfaf7]">
                <td className="sticky left-0 z-[1] bg-white px-4 py-3 text-[12px] font-medium text-gray-800">{row.customerName}</td>
                {payload.months.map(m => <td key={m.key} className="px-4 py-3 text-right text-[12px] tabular-nums text-gray-700">{money(row.outstandingByMonth?.[m.key])}</td>)}
                <td className="px-4 py-3 text-right text-[12px] tabular-nums text-gray-700">{row.averagePayDays == null ? '—' : `${row.averagePayDays} days`}</td>
                <td className="px-3 py-2"><input value={discounts[row.customerId] || ''} onChange={e => setDiscount(row.customerId, e.target.value)} placeholder="Enter discount terms / value" onBlur={() => persist(selected, discounts)} className="w-full min-w-[180px] px-2.5 py-2 border border-[#e0ddd4] rounded-md text-[12px] outline-none focus:border-blue-400"/></td>
                <td className="px-3 py-2 text-center"><button onClick={() => toggle(row.customerId)} className="text-[11px] text-red-600 hover:underline">Remove</button></td>
              </tr>)}
          </tbody>
        </table>
      </div>
    </div>
  </div>;
}
