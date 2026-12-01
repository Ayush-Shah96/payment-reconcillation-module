'use client';
import { useState } from 'react';
import DailyTab from './DailyTab';
import MonthlyTab from './MonthlyTab';
export default function ForecastPage() {
    const [tab, setTab] = useState('daily');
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
        {tab === 'daily' ? <DailyTab /> : <MonthlyTab />}
      </div>
    </div>);
}
