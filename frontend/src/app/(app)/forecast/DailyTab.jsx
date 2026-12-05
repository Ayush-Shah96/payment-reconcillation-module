'use client';
import { apiFetch } from '@/lib/apiFetch';
import { useEffect, useState, useCallback, useRef } from 'react';
import { useToast } from '@/lib/toast';
function fmtNum(n, unit) {
    const divisor = unit === 'crore' ? 10000000 : unit === 'lakh' ? 100000 : 1;
    return Math.round(Number(n || 0) / divisor).toLocaleString('en-IN', { maximumFractionDigits: 0 });
}
function rawNum(n) {
    return n == null ? '' : n.toLocaleString('en-IN');
}
const DEFAULT_SETTINGS = { displayUnit: 'lakh', weekStartDay: 'sunday' };
const WEEKEND_STRIPE = {
    backgroundImage: 'repeating-linear-gradient(45deg, transparent, transparent 4px, rgba(0,0,0,0.025) 4px, rgba(0,0,0,0.025) 8px)',
};
export default function DailyTab() {
    const [data, setData] = useState([]);
    const [meta, setMeta] = useState(null);
    const [savedSettings, setSavedSettings] = useState(DEFAULT_SETTINGS);
    const [draftSettings, setDraftSettings] = useState(DEFAULT_SETTINGS);
    const [currentMonth, setCurrentMonth] = useState(() => new Date().getMonth());
    const [currentYear, setCurrentYear] = useState(() => new Date().getFullYear());
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [saving, setSaving] = useState(false);
    const [showSettings, setShowSettings] = useState(false);
    const [dayDetail, setDayDetail] = useState(null);
    const [dayMetric, setDayMetric] = useState('due');
    const [dayLoading, setDayLoading] = useState(false);
    const [dayError, setDayError] = useState('');
    const calendarRef = useRef(null);
    const [calendarFullscreen, setCalendarFullscreen] = useState(false);
    async function openLandscapeCalendar() {
        const el = calendarRef.current;
        if (!el) return;
        try {
            if (el.requestFullscreen) await el.requestFullscreen();
            try { await window.screen.orientation?.lock?.('landscape'); } catch (_) { /* orientation lock is browser/device dependent */ }
            setCalendarFullscreen(true);
        } catch (error) {
            toast('Full-screen is not available in this browser. Try rotating your device.', 'error');
        }
    }
    async function closeLandscapeCalendar() {
        try { if (document.fullscreenElement) await document.exitFullscreen(); } catch (_) {}
        try { window.screen.orientation?.unlock?.(); } catch (_) {}
        setCalendarFullscreen(false);
    }
    useEffect(() => {
        const onFullscreenChange = () => {
            const active = document.fullscreenElement === calendarRef.current;
            setCalendarFullscreen(active);
            if (!active) { try { window.screen.orientation?.unlock?.(); } catch (_) {} }
        };
        document.addEventListener('fullscreenchange', onFullscreenChange);
        return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
    }, []);
    const { toast } = useToast();
    const monthStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}`;
    const load = useCallback(async () => {
        setLoading(true);
        setLoadError('');
        try {
            const res = await apiFetch(`/api/forecast/daily?month=${monthStr}`, { cache: 'no-store' });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json.detail || json.error || `Forecast request failed (${res.status})`);
            if (!Array.isArray(json.days)) throw new Error('Daily forecast response was invalid.');
            setData(json.days);
            setMeta(json.meta || null);
            if (json.settings) {
                setSavedSettings({ ...DEFAULT_SETTINGS, ...json.settings });
                setDraftSettings({ ...DEFAULT_SETTINGS, ...json.settings });
            }
        } catch (error) {
            setLoadError(error?.message || 'Unable to load daily forecast.');
        } finally {
            setLoading(false);
        }
    }, [monthStr]);
    useEffect(() => { load(); }, [load]);
    useEffect(() => {
        const onFocus = () => load();
        window.addEventListener('focus', onFocus);
        return () => window.removeEventListener('focus', onFocus);
    }, [load]);
    async function openDay(isoDate) {
        setDayLoading(true);
        setDayError('');
        setDayMetric('due');
        setDayDetail({ date: isoDate, lines: [], loading: true });
        try {
            const res = await apiFetch(`/api/forecast/day?date=${isoDate}`, { cache: 'no-store' });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json.detail || `Could not load the day (${res.status})`);
            setDayDetail(json);
        } catch (err) {
            setDayError(err?.message || 'Could not load the day.');
            setDayDetail(null);
        } finally {
            setDayLoading(false);
        }
    }
    const settingsDirty = JSON.stringify(draftSettings) !== JSON.stringify(savedSettings);
    async function saveSettings() {
        setSaving(true);
        try {
            const entries = [
                { key: 'forecast_display_unit', value: draftSettings.displayUnit },
                { key: 'forecast_week_start_day', value: draftSettings.weekStartDay },
            ];
            const responses = await Promise.all(entries.map(e => apiFetch('/api/forecast/daily', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(e),
            })));
            const failed = responses.find(r => !r.ok);
            if (failed) {
                const payload = await failed.json().catch(() => ({}));
                throw new Error(payload.detail || payload.error || 'One or more settings could not be saved');
            }
            setSavedSettings({ ...draftSettings });
            toast('Settings saved');
            load();
        }
        catch (error) {
            toast(error?.message || 'Failed to save settings', 'error');
        }
        setSaving(false);
    }
    function prevMonth() {
        if (currentMonth === 0) {
            setCurrentMonth(11);
            setCurrentYear(y => y - 1);
        }
        else
            setCurrentMonth(m => m - 1);
    }
    function nextMonth() {
        if (currentMonth === 11) {
            setCurrentMonth(0);
            setCurrentYear(y => y + 1);
        }
        else
            setCurrentMonth(m => m + 1);
    }
    function goToday() {
        const now = new Date();
        setCurrentMonth(now.getMonth());
        setCurrentYear(now.getFullYear());
    }
    const { displayUnit, weekStartDay } = draftSettings;
    const DAY_HEADERS = weekStartDay === 'monday'
        ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
        : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const dayMap = new Map(data.map(d => [d.date, d]));
    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
    const firstDoW = new Date(currentYear, currentMonth, 1).getDay();
    const offset = weekStartDay === 'monday' ? ((firstDoW + 6) % 7) : firstDoW;
    const weeks = [];
    let week = [];
    for (let i = 0; i < offset; i++)
        week.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        week.push(dayMap.get(dateStr) || { date: dateStr, dueAmount: 0, collectedAmount: null, forecastAmount: null, isPast: false, isToday: false });
        if (week.length === 7) {
            weeks.push(week);
            week = [];
        }
    }
    if (week.length > 0) {
        while (week.length < 7)
            week.push(null);
        weeks.push(week);
    }
    const now = new Date();
    const isCurrentMonth = currentMonth === now.getMonth() && currentYear === now.getFullYear();
    return (<div className="flex flex-col h-full gap-2 min-w-0 forecast-daily">
      {dayDetail && <DayDetailModal detail={dayDetail} loading={dayLoading} error={dayError} activeMetric={dayMetric} onMetricChange={setDayMetric} onClose={() => { setDayDetail(null); setDayError(''); }} />}
      {loadError && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700 flex flex-wrap items-center justify-between gap-2"><span>{loadError}</span><button onClick={load} className="font-semibold underline">Retry</button></div>}
      {meta?.latestRunDate ? (<div className="text-[11px] text-gray-500 forecast-run-caption">Latest outstanding upload: {meta.latestRunDate} · customers matched to Excel: {meta.customersWithExcel ?? 0} · customers using {meta.defaultDelayDays ?? 15}-day fallback: {meta.customersUsingDefault ?? 0}{meta.customersStillUnmapped ? ` · legacy rows without a stored delay: ${meta.customersStillUnmapped}` : ''}{meta.customersWithUnverifiedDelay ? ` · ${meta.customersWithUnverifiedDelay} older customers have a stored delay whose original source was not recorded` : ''}</div>) : (<div role="status" className="text-[11px] text-amber-800 bg-amber-50 border border-amber-100 rounded-md px-2 py-1">No outstanding upload found. Upload the daily Outstanding file to see Due, and a second day's upload to see Collected.</div>)}
      {meta?.historicalFallback && (<div className="text-[10px] text-amber-700 bg-amber-50 border border-amber-100 rounded-md px-2 py-1">Due comes from outstanding uploads, with estimates for historical dates without uploads. Collected on upload dates is the fall in outstanding since the prior upload; recorded snapshot-inferred payments and approved receipts can fill historical gaps. Forecast uses each customer's Excel average days after due date; missing or ambiguous matches use the 15-day fallback. Earlier upload assumptions stay fixed.</div>)}
      {/* Header row: month nav (left) | legend + monthly totals (right) | gear (far right) */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0 forecast-daily-header">
        <div className="flex items-center gap-2">
          <button onClick={prevMonth} className="w-8 h-8 flex items-center justify-center rounded-lg border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-600 transition-colors">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7"/></svg>
          </button>
          <h2 className="text-[16px] font-semibold text-gray-900 min-w-[140px] sm:min-w-[180px] text-center">
            {new Date(currentYear, currentMonth).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}
          </h2>
          <button onClick={nextMonth} className="w-8 h-8 flex items-center justify-center rounded-lg border border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-600 transition-colors">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7"/></svg>
          </button>
          {!isCurrentMonth && (<button onClick={goToday} className="px-3 py-1 text-[11px] font-medium text-[#1b4f99] border border-[#1b4f99]/30 rounded-lg hover:bg-blue-50 transition-colors">
              Today
            </button>)}
        </div>
        <div className="flex items-center gap-3">
          {/* 2-row 3-column legend + totals table */}
          {data.length > 0 && (<div className="grid grid-cols-3 gap-x-3 gap-y-0.5 border border-[#e0ddd4]/50 rounded-lg px-3 py-1">
              <span className="flex items-center gap-1 text-[11px] font-medium text-gray-500 justify-self-center"><span className="w-2 h-2 rounded-sm bg-rose-500"/> Due</span>
              <span className="flex items-center gap-1 text-[11px] font-medium text-gray-500 justify-self-center"><span className="w-2 h-2 rounded-sm bg-blue-600"/> Forecast</span>
              <span className="flex items-center gap-1 text-[11px] font-medium text-gray-500 justify-self-center"><span className="w-2 h-2 rounded-sm bg-green-600"/> Collected</span>
              <span className="text-[12px] text-rose-600 font-semibold tabular-nums text-center">{fmtNum(data.reduce((s, d) => s + d.dueAmount, 0), displayUnit)}</span>
              <span className="text-[12px] text-blue-700 font-semibold tabular-nums text-center">{fmtNum(data.reduce((s, d) => s + (d.forecastAmount || 0), 0), displayUnit)}</span>
              <span className="text-[12px] text-green-700 font-semibold tabular-nums text-center">{fmtNum(data.reduce((s, d) => s + (d.collectedAmount || 0), 0), displayUnit)}</span>
            </div>)}
          {/* Square gear button */}
          <button onClick={openLandscapeCalendar} className="forecast-fullscreen-button flex items-center gap-1.5 px-2.5 h-8 rounded-lg border border-[#c5c2ae] text-gray-600 hover:bg-[#f4f3ef] text-[11px] font-medium" title="Open landscape full-screen calendar">
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3"/></svg>
            <span>Landscape / Enlarge</span>
          </button>
          <button onClick={() => setShowSettings(!showSettings)} className={`w-8 h-8 flex items-center justify-center rounded-lg border transition-colors ${showSettings ? 'bg-[#1b4f99] text-white border-[#1b4f99]' : 'border-[#c5c2ae] hover:bg-[#f4f3ef] text-gray-600'}`}>
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
          </button>
        </div>
      </div>

      {/* Settings panel */}
      {showSettings && (<div className="bg-white border border-[#e0ddd4] rounded-xl shadow-sm shrink-0 divide-y divide-[#f0efe9]">
          <div className="px-4 py-3 bg-blue-50/70 text-[11px] leading-5 text-blue-900">
            Due: outstanding invoices grouped by their contractual due date, using the matching daily upload (and the latest upload for future dates). Collected: on upload dates, the reduction in outstanding since the previous upload; invoices that disappear count in full. For historical dates without an upload, recorded snapshot-inferred payments and approved reconciliation receipts can fill the gap. Forecast: each open invoice is expected on its due date plus its customer's Excel average days after due date; a missing, conflicting or ambiguous match uses the 15-day default. If an expected date has already passed when an upload is received, the remaining balance is forecast once on the following day. Each upload stores the delay used, so later Excel changes do not rewrite earlier forecast assumptions.
          </div>

          {/* Display unit */}
          <div className="px-4 py-3 flex items-center justify-between">
            <div>
              <p className="text-[12.5px] font-medium text-gray-900">Display Amounts</p>
              <p className="text-[11px] text-gray-400">How amounts are shown in the calendar cells</p>
            </div>
            <div className="flex items-center gap-2 bg-[#f4f3ef] rounded-lg p-0.5">
              {['full', 'lakh', 'crore'].map(u => (<button key={u} onClick={() => setDraftSettings(s => ({ ...s, displayUnit: u }))} className={`px-3 py-1 text-[12px] font-medium rounded-md transition-all ${draftSettings.displayUnit === u ? 'bg-white text-gray-900 shadow-sm capitalize' : 'text-gray-500 hover:text-gray-700 capitalize'}`}>
                  {u === 'full' ? 'Full' : u === 'lakh' ? 'Lakhs' : 'Crores'}
                </button>))}
            </div>
          </div>

          {/* Week start day */}
          <div className="px-4 py-3 flex items-center justify-between">
            <div>
              <p className="text-[12.5px] font-medium text-gray-900">Week starts on</p>
              <p className="text-[11px] text-gray-400">First day of the calendar week</p>
            </div>
            <div className="flex items-center gap-2 bg-[#f4f3ef] rounded-lg p-0.5">
              <button onClick={() => setDraftSettings(s => ({ ...s, weekStartDay: 'sunday' }))} className={`px-3 py-1 text-[12px] font-medium rounded-md transition-all ${draftSettings.weekStartDay === 'sunday' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
                Sunday
              </button>
              <button onClick={() => setDraftSettings(s => ({ ...s, weekStartDay: 'monday' }))} className={`px-3 py-1 text-[12px] font-medium rounded-md transition-all ${draftSettings.weekStartDay === 'monday' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
                Monday
              </button>
            </div>
          </div>

          {/* Actions */}
          <div className="px-4 py-3 flex items-center justify-end gap-3">
            {settingsDirty && <span className="text-[11px] text-amber-600 font-medium">You have unsaved changes</span>}
            <button onClick={saveSettings} disabled={saving || !settingsDirty} className="flex items-center gap-1.5 px-4 py-1.5 bg-[#1b4f99] hover:bg-[#163d80] disabled:opacity-40 text-white text-[12px] font-medium rounded-lg transition-colors">
              {saving ? 'Saving…' : 'Save Settings'}
            </button>
          </div>
        </div>)}

      {/* Calendar: horizontally scrollable on phones; one tap opens landscape full-screen */}
      <div className="forecast-calendar-scroll">
      <div ref={calendarRef} className={`forecast-calendar flex-1 flex flex-col bg-white border border-[#e0ddd4] rounded-xl overflow-hidden shadow-sm min-h-0 ${calendarFullscreen ? 'forecast-calendar-fullscreen' : ''}`}>
        {calendarFullscreen && <button onClick={closeLandscapeCalendar} className="forecast-fullscreen-close">Exit full screen ✕</button>}
        {/* Day headers */}
        <div className="grid grid-cols-8 bg-[#f4f3ef] border-b border-[#e0ddd4] shrink-0 forecast-calendar-head">
          {DAY_HEADERS.map(d => (<div key={d} className="px-1 sm:px-2 py-2 text-[9px] sm:text-[11px] font-semibold uppercase tracking-wide text-gray-500 text-center">{d}</div>))}
          <div className="forecast-week-total px-1 sm:px-2 py-2 text-[9px] sm:text-[11px] font-semibold uppercase tracking-wide text-gray-600 text-center border-l-2 border-[#d4d1c5] bg-[#e8e5d9]">Total</div>
        </div>

        {/* Day cells */}
        <div className="flex-1 flex flex-col min-h-0">
          {loading ? (<div className="flex-1 flex items-center justify-center">
              <svg className="w-6 h-6 animate-spin text-gray-300" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
              </svg>
            </div>) : (weeks.map((week, wi) => {
            const weekDue = week.reduce((s, d) => s + (d ? d.dueAmount : 0), 0);
            const weekCollected = week.reduce((s, d) => {
                if (!d)
                    return s;
                const past = d.isPast && !d.isToday;
                if (past && d.collectedAmount !== null)
                    return s + d.collectedAmount;
                if (d.isToday && d.collectedAmount !== null)
                    return s + d.collectedAmount;
                return s;
            }, 0);
            const weekForecast = week.reduce((s, d) => {
                if (!d)
                    return s;
                const past = d.isPast && !d.isToday;
                if (d.forecastAmount !== null)
                    return s + d.forecastAmount;
                return s;
            }, 0);
            const hasCollected = weekCollected > 0;
            const hasForecast = weekForecast > 0;
            const threeRows = hasCollected && hasForecast;
            const amtSize = threeRows ? 'clamp(15px, 2vh, 22px)' : 'clamp(19px, 2.5vh, 31px)';
            return (<div key={wi} className="forecast-week-row grid grid-cols-8 flex-1 min-h-0 border-b border-[#f0efe9] last:border-b-0">
                {week.map((day, di) => {
                    if (!day)
                        return <div key={di} className="bg-[#fafaf7] border-r border-[#f0efe9] last:border-r-0"/>;
                    const isWeekend = weekStartDay === 'monday' ? di >= 5 : di === 0 || di === 6;
                    const dd = day;
                    const past = dd.isPast && !dd.isToday;
                    const today = dd.isToday;
                    const bgCls = today ? 'bg-blue-50' : past ? 'bg-green-50/60' : 'bg-white';
                    const ringCls = today ? 'ring-2 ring-[#1b4f99] ring-inset z-10' : '';
                    return (<div key={di} onClick={() => openDay(dd.date)} className={`forecast-day-cell cursor-pointer hover:brightness-95 flex flex-row items-stretch border-r border-[#f0efe9] last:border-r-0 ${bgCls} ${ringCls} min-h-0 ${isWeekend && !today ? 'bg-opacity-60' : ''}`} style={isWeekend && !today ? WEEKEND_STRIPE : undefined}>
                      {/* Date — left half */}
                      <div className={`forecast-day-number w-1/2 flex items-center justify-center font-extrabold leading-none
                        ${today ? 'text-[#1b4f99]' : past ? 'text-gray-500' : 'text-gray-800'}`} style={{ fontSize: 'clamp(28px, 4.4vh, 52px)' }}>
                        {parseInt(dd.date.slice(-2))}
                      </div>
                      {/* All three measures are shown for every date. */}
                      <div className="forecast-day-values w-1/2 flex flex-col py-0.5 pr-1 gap-0">
                        <div className="flex-1 flex items-center justify-center min-w-0"><span className={`forecast-value forecast-due ${dd.dueEstimated ? 'italic opacity-80' : ''}`} title={dd.dueAmount == null ? 'No outstanding upload for this date' : (dd.dueEstimated ? 'Estimated from invoice due dates (no upload for this day): ' : '') + rawNum(dd.dueAmount)}>{dd.dueAmount == null ? '—' : (dd.dueEstimated ? '~' : '') + fmtNum(dd.dueAmount, displayUnit)}</span></div>
                        <div className="flex-1 flex items-center justify-center min-w-0"><span className={`forecast-value forecast-plan ${dd.forecastEstimated ? 'italic opacity-80' : ''}`} title={dd.forecastAmount == null ? 'No forecast' : (dd.forecastEstimated ? 'Rebuilt from the database for a past day with no upload: ' : '') + rawNum(dd.forecastAmount)}>{dd.forecastAmount == null ? '—' : (dd.forecastEstimated ? '~' : '') + fmtNum(dd.forecastAmount, displayUnit)}</span></div>
                        <div className="flex-1 flex items-center justify-center min-w-0"><span className="forecast-value forecast-collected" title={dd.collectedAmount == null ? 'No collection' : (dd.collectedFrom === 'payments' ? 'Recorded payments for this day (invoices that dropped out of an upload): ' : 'Collected: ') + rawNum(dd.collectedAmount)}>{dd.collectedAmount == null ? '—' : fmtNum(dd.collectedAmount, displayUnit)}</span></div>
                      </div>
                    </div>);
                })}
                {/* Weekly total column */}
                <div className="forecast-week-total flex flex-col items-stretch justify-center gap-1 border-l-2 border-[#d4d1c5] bg-[#e8e5d9] min-h-0">
                  <div className="flex-none flex items-center justify-center min-w-0 px-1">
                    {weekDue > 0 ? (<span className="leading-tight truncate font-semibold text-red-600 text-center" style={{ fontSize: amtSize }} title={rawNum(weekDue)}>
                        {fmtNum(weekDue, displayUnit)}
                      </span>) : null}
                  </div>
                  {hasCollected ? (<div className="flex-none flex items-center justify-center min-w-0 px-1">
                    <span className="leading-tight truncate font-semibold text-green-700 text-center" style={{ fontSize: amtSize }} title={rawNum(weekCollected)}>
                      {fmtNum(weekCollected, displayUnit)}
                    </span>
                  </div>) : null}
                  {hasForecast ? (<div className="flex-none flex items-center justify-center min-w-0 px-1">
                    <span className="leading-tight truncate font-semibold text-blue-700 text-center" style={{ fontSize: amtSize }} title={rawNum(weekForecast)}>
                      {fmtNum(weekForecast, displayUnit)}
                    </span>
                  </div>) : null}
                </div>
              </div>);
        }))}
        </div>
      </div>
      </div>
    </div>);
}


function fullInr(value) {
    const n = Number(value || 0);
    return '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 0 });
}

function dayLabel(iso) {
    const [y, m, d] = String(iso).split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
}

function DayDetailModal({ detail, loading, error, activeMetric, onMetricChange, onClose }) {
    const kpis = detail?.kpis || { due: 0, collected: 0, forecast: 0 };
    const metricConfig = {
        due: { label: 'Due', amount: kpis.due, lines: detail?.dueLines || [], source: detail?.dueSource || 'No due detail available', color: 'text-red-700', active: 'border-red-300 bg-red-50' },
        collected: { label: 'Collected', amount: kpis.collected, lines: detail?.collectedLines || [], source: detail?.collectedSource || 'No collection detail available', color: 'text-green-700', active: 'border-green-300 bg-green-50' },
        forecast: { label: 'Forecast', amount: kpis.forecast, lines: detail?.forecastLines || detail?.lines || [], source: detail?.source || 'No forecast detail available', color: 'text-blue-700', active: 'border-blue-300 bg-blue-50' },
    };
    const selected = metricConfig[activeMetric] || metricConfig.due;
    const lines = selected.lines;
    return (<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-3 sm:p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}
        className="bg-white rounded-xl shadow-xl border border-[#e0ddd4] w-full max-w-[1050px] max-h-[90vh] flex flex-col">
        <div className="flex items-start justify-between gap-3 px-4 sm:px-5 py-4 border-b border-[#ece9de]">
          <div>
            <h3 className="text-[15px] font-semibold text-gray-900">Daily collection breakdown · {detail?.date ? dayLabel(detail.date) : ''}</h3>
            <p className="text-[11.5px] text-gray-500 mt-0.5">Select Due, Forecast or Collected to view its invoice-wise outstanding</p>
          </div>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-800 text-[20px] leading-none px-2" aria-label="Close">×</button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 px-4 sm:px-5 py-3 border-b border-[#f3f1ea]">
          {Object.entries(metricConfig).map(([key, item]) => (
            <button key={key} type="button" onClick={() => onMetricChange(key)}
              aria-pressed={activeMetric === key}
              className={`rounded-lg border px-3 py-3 text-left transition-colors ${activeMetric === key ? item.active : 'border-[#e0ddd4] bg-white hover:bg-[#fafaf7]'}`}>
              <span className={`block text-[11px] font-semibold uppercase tracking-wide ${item.color}`}>{item.label}</span>
              <span className={`block mt-1 text-[20px] font-bold tabular-nums ${item.color}`}>{loading ? '…' : fullInr(item.amount)}</span>
              <span className="block mt-0.5 text-[10px] text-gray-400">{loading ? 'Loading…' : `${item.lines.length} invoice / receipt rows`}</span>
            </button>
          ))}
        </div>
        <div className="px-4 sm:px-5 pt-3 pb-1 flex items-center justify-between gap-2">
          <div>
            <h4 className={`text-[13px] font-semibold ${selected.color}`}>{selected.label} details</h4>
            <p className="text-[10.5px] text-gray-500 mt-0.5">{selected.source}{activeMetric === 'forecast' && detail?.estimated ? ' · estimate' : ''}</p>
          </div>
          <span className="text-[11px] text-gray-500 tabular-nums">{loading ? '…' : `${lines.length} rows`}</span>
        </div>
        <div className="overflow-auto px-4 sm:px-5 py-2 min-h-0">
          {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">{error}</div>}
          {!error && loading && <p className="text-[12px] text-gray-500 py-6 text-center">Loading invoice details…</p>}
          {!error && !loading && lines.length === 0 && <p className="text-[12px] text-gray-500 py-8 text-center">No {selected.label.toLowerCase()} invoice details are available for this date.</p>}
          {!error && !loading && lines.length > 0 && (<table className="min-w-full text-[11.5px] sm:text-[12px]">
            <thead className="text-gray-500 text-left sticky top-0 bg-white">
              <tr>
                <th className="py-2 pr-3 font-medium">Customer</th>
                <th className="py-2 pr-3 font-medium">Invoice / Receipt</th>
                <th className="py-2 pr-3 font-medium">Due date</th>
                {activeMetric === 'forecast' && <th className="py-2 pr-3 font-medium text-right">Delay (days)</th>}
                <th className="py-2 pr-3 font-medium">Basis</th>
                <th className="py-2 font-medium text-right">{activeMetric === 'collected' ? 'Collected' : 'Outstanding'}</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, i) => (<tr key={`${line.invoiceNumber || 'row'}-${i}`} className="border-t border-[#f0efe9]">
                <td className="py-2 pr-3 text-gray-900">{line.customerName || '—'}</td>
                <td className="py-2 pr-3 tabular-nums text-gray-700">{line.invoiceNumber || '—'}</td>
                <td className="py-2 pr-3 tabular-nums text-gray-600">{line.dueDate || '—'}</td>
                {activeMetric === 'forecast' && <td className="py-2 pr-3 text-right tabular-nums text-gray-600">{line.delayDays ?? '—'}</td>}
                <td className="py-2 pr-3 text-gray-500">{line.basis || '—'}</td>
                <td className="py-2 text-right tabular-nums font-semibold text-gray-900">{fullInr(line.outstanding)}</td>
              </tr>))}
            </tbody>
          </table>)}
        </div>
      </div>
    </div>);
}
