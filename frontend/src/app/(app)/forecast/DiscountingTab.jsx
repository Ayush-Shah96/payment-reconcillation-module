'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

function money(value) {
  const crores = (Number(value) || 0) / 10000000;
  return `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0, minimumFractionDigits: 0 }).format(Math.round(crores))} Cr`;
}

function growthLabel(value) {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  return `${n > 0 ? '+' : ''}${Math.round(n)}%`;
}

export default function DiscountingTab() {
  const [payload, setPayload] = useState({ months: [], rows: [], totals: {} });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedCustomerIds, setSelectedCustomerIds] = useState([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/analytics/discounting-option', { cache: 'no-store' });
      if (!response.ok) throw new Error(`Could not load discounting data (${response.status})`);
      const result = await response.json();
      setPayload({
        months: Array.isArray(result.months) ? result.months : [],
        rows: Array.isArray(result.rows) ? result.rows : [],
        totals: result.totals || {},
        definitions: result.definitions || {},
      });
    } catch (err) {
      setError(err?.message || 'Unable to load discounting data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const customerOptions = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    return payload.rows.filter(row => !q || String(row.customerName || '').toLowerCase().includes(q));
  }, [payload.rows, customerSearch]);

  const visibleRows = useMemo(() => {
    const selected = new Set(selectedCustomerIds);
    return payload.rows.filter(row => selected.has(row.customerId));
  }, [payload.rows, selectedCustomerIds]);

  const toggleCustomer = (customerId) => {
    setSelectedCustomerIds(current => current.includes(customerId)
      ? current.filter(id => id !== customerId)
      : [...current, customerId]);
  };

  return (
    <div className="flex flex-col gap-3 min-h-0">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold text-gray-900">Discounting Option</h3>
          <p className="text-[11px] text-gray-500 mt-0.5">
            Choose specific customers and view their outstanding by due month and Excel-based payment days.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <button type="button" onClick={() => setPickerOpen(open => !open)}
              className="min-w-[230px] flex items-center justify-between gap-3 px-3 py-2 text-[12px] border border-[#e0ddd4] rounded-lg bg-white text-gray-700 hover:bg-gray-50">
              <span>{selectedCustomerIds.length ? `${selectedCustomerIds.length} customer${selectedCustomerIds.length === 1 ? '' : 's'} selected` : 'Select customers...'}</span>
              <span className="text-gray-400">▾</span>
            </button>
            {pickerOpen && (
              <div className="absolute right-0 top-full mt-1 z-30 w-[300px] max-h-[360px] overflow-hidden rounded-xl border border-[#e0ddd4] bg-white shadow-xl">
                <div className="p-2 border-b border-[#eeeae1]">
                  <input value={customerSearch} onChange={event => setCustomerSearch(event.target.value)}
                    placeholder="Search customers..." autoFocus
                    className="w-full px-3 py-2 text-[12px] border border-[#e0ddd4] rounded-lg outline-none focus:border-blue-400" />
                  <div className="flex items-center justify-between mt-2 px-1 text-[11px]">
                    <button type="button" onClick={() => setSelectedCustomerIds(current => [...new Set([...current, ...customerOptions.map(row => row.customerId)])])} className="text-blue-700 font-semibold">Select shown</button>
                    <button type="button" onClick={() => setSelectedCustomerIds([])} className="text-gray-500 hover:text-red-600">Clear selection</button>
                  </div>
                </div>
                <div className="overflow-y-auto max-h-[250px] p-1">
                  {customerOptions.map(row => (
                    <label key={row.customerId} className="flex items-center gap-2 px-2 py-2 rounded-md hover:bg-[#f7f6f2] cursor-pointer text-[12px]">
                      <input type="checkbox" checked={selectedCustomerIds.includes(row.customerId)} onChange={() => toggleCustomer(row.customerId)} className="accent-blue-600" />
                      <span className="truncate text-gray-700">{row.customerName}</span>
                    </label>
                  ))}
                  {!customerOptions.length && <div className="px-3 py-5 text-center text-[11px] text-gray-400">No matching customers</div>}
                </div>
                <div className="p-2 border-t border-[#eeeae1] flex justify-end">
                  <button type="button" onClick={() => setPickerOpen(false)} className="px-3 py-1.5 rounded-md bg-gray-900 text-white text-[11px]">Done</button>
                </div>
              </div>
            )}
          </div>
          <button onClick={load} className="shrink-0 px-3 py-2 text-[12px] font-medium rounded-lg border border-[#e0ddd4] bg-white text-gray-700 hover:bg-gray-50">Refresh</button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
          <span>{error}</span>
          <button onClick={load} className="font-semibold underline">Retry</button>
        </div>
      )}

      <div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[940px] border-collapse text-left">
            <thead>
              <tr className="bg-[#f7f6f2] border-b border-[#e8e5dc]">
                <th className="sticky left-0 z-10 bg-[#f7f6f2] px-4 py-3 text-[11px] font-semibold text-gray-600 min-w-[210px]">Customer Name</th>
                {payload.months.map(month => (
                  <th key={month.key} className="px-4 py-3 text-right text-[11px] font-semibold text-gray-600 min-w-[145px]">{month.label} Outstanding</th>
                ))}
                <th className="px-4 py-3 text-right text-[11px] font-semibold text-gray-600 min-w-[145px]">3-Month Total</th>
                <th className="px-4 py-3 text-right text-[11px] font-semibold text-gray-600 min-w-[125px]">MoM Growth</th>
                <th className="px-4 py-3 text-right text-[11px] font-semibold text-gray-600 min-w-[135px]">Average Pay Days</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={payload.months.length + 4} className="px-4 py-10 text-center text-[12px] text-gray-400">Loading discounting data...</td></tr>
              ) : visibleRows.length === 0 ? (
                <tr><td colSpan={payload.months.length + 4} className="px-4 py-10 text-center text-[12px] text-gray-400">Select one or more customers from the dropdown to view their data.</td></tr>
              ) : visibleRows.map(row => (
                <tr key={row.customerId} className="border-b border-[#f0efe9] last:border-0 hover:bg-[#fbfaf7]">
                  <td className="sticky left-0 z-[1] bg-white px-4 py-3 text-[12px] font-medium text-gray-800">{row.customerName}</td>
                  {payload.months.map(month => (
                    <td key={month.key} className="px-4 py-3 text-right text-[12px] tabular-nums text-gray-700">{money(row.outstandingByMonth?.[month.key])}</td>
                  ))}
                  <td className="px-4 py-3 text-right text-[12px] font-semibold tabular-nums text-gray-900">{money(row.last3MonthsTotal)}</td>
                  <td className={`px-4 py-3 text-right text-[12px] font-semibold tabular-nums ${row.momGrowthPct === null ? 'text-gray-400' : Number(row.momGrowthPct) > 0 ? 'text-red-600' : Number(row.momGrowthPct) < 0 ? 'text-green-700' : 'text-gray-600'}`}>
                    {growthLabel(row.momGrowthPct)}
                  </td>
                  <td className="px-4 py-3 text-right text-[12px] tabular-nums text-gray-700">
                    {row.averagePayDays === null || row.averagePayDays === undefined ? 'Not in Excel' : `${Number(row.averagePayDays).toLocaleString('en-IN', { maximumFractionDigits: 1 })} days`}
                  </td>
                </tr>
              ))}
            </tbody>
            {!loading && visibleRows.length > 0 && (
              <tfoot>
                <tr className="bg-[#f7f6f2] border-t border-[#e8e5dc]">
                  <td className="sticky left-0 bg-[#f7f6f2] px-4 py-3 text-[11px] font-bold text-gray-700">Total</td>
                  {payload.months.map(month => (
                    <td key={month.key} className="px-4 py-3 text-right text-[12px] font-bold tabular-nums text-gray-800">{money(visibleRows.reduce((sum, row) => sum + (Number(row.outstandingByMonth?.[month.key]) || 0), 0))}</td>
                  ))}
                  <td className="px-4 py-3 text-right text-[12px] font-bold tabular-nums text-gray-900">{money(visibleRows.reduce((sum, row) => sum + (Number(row.last3MonthsTotal) || 0), 0))}</td>
                  <td className="px-4 py-3" />
                  <td className="px-4 py-3" />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      <p className="text-[10px] leading-relaxed text-gray-400">
        Select customers using the searchable dropdown. Average Pay Days is read directly from the uploaded workbook in Master Data → Customer Avg Payment Date; customers without a matching Excel row show “Not in Excel”. Month-wise outstanding is based on current unpaid invoice balances grouped by invoice due month.
      </p>
    </div>
  );
}
