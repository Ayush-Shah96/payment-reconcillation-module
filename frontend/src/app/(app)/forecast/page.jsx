'use client';
import { useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import DailyTab from './DailyTab';
import MonthlyTab from './MonthlyTab';
export default function ForecastPage() {
    const [tab, setTab] = useState('daily');
    const [refreshKey, setRefreshKey] = useState(0);
    const [recalculating, setRecalculating] = useState(false);
    const [recalcMessage, setRecalcMessage] = useState('');
    const [recalcError, setRecalcError] = useState('');
    async function recalculateForecast() {
      setRecalculating(true); setRecalcMessage(''); setRecalcError('');
      try {
        const response = await apiFetch('/api/forecast/recalculate', { method: 'POST' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.detail || payload.message || `Recalculation failed (${response.status})`);
        setRecalcMessage(payload.message || 'Forecast recalculated successfully.');
        setRefreshKey(value => value + 1);
      } catch (error) { setRecalcError(error?.message || 'Could not recalculate forecast.'); }
      finally { setRecalculating(false); }
    }
    return (<div className="forecast-page p-4 md:p-5 flex flex-col gap-4 h-full overflow-hidden bg-[#f4f3ef]">
      <div className="shrink-0">
        <h2 className="text-[15px] font-semibold text-gray-900">Forecast</h2>
      </div>

      <div className="flex gap-1 p-1 bg-white border border-[#e0ddd4] rounded-lg w-fit shadow-sm shrink-0">
        {[['daily', 'Daily Calendar'], ['monthly', 'Monthly Forecast']].map(([k, l]) => (<button key={k} onClick={() => setTab(k)} className={`px-4 py-1.5 rounded-md text-[12.5px] font-medium transition-all ${tab === k ? 'bg-[#18181b] text-white shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
            {l}
          </button>))}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {tab === 'daily' ? <DailyTab key={`daily-${refreshKey}`} /> : <MonthlyTab key={`monthly-${refreshKey}`} />}
      </div>
      <div className="shrink-0 border-t border-[#e0ddd4] pt-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div className="text-[11px] leading-5">
          {recalcMessage && <p className="text-green-700">{recalcMessage}</p>}
          {recalcError && <p className="text-red-700">{recalcError}</p>}
          {!recalcMessage && !recalcError && <p className="text-gray-500">Recalculate using the latest Customer Avg Payment Date Excel and current outstanding data. Historical collected receipts are retained.</p>}
        </div>
        <button type="button" onClick={recalculateForecast} disabled={recalculating}
          className="shrink-0 px-5 py-2.5 rounded-lg bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-60 text-white text-[12px] font-semibold shadow-sm">
          {recalculating ? 'Calculating forecast…' : 'Calculate Forecast'}
        </button>
      </div>
    </div>);
}
