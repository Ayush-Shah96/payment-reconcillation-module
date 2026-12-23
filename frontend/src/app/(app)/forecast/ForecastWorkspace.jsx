'use client';
import { useTabAccess, NO_VIEW } from '@/lib/useTabAccess';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';

function localMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function shiftMonth(value, amount) {
  const [year, month] = value.split('-').map(Number);
  const d = new Date(year, month - 1 + amount, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function fromISO(value) {
  const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}
function croreInteger(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const rounded = Math.round(Number(value) / 10000000);
  return rounded < 0 ? `−₹${Math.abs(rounded).toLocaleString('en-IN')}` : `₹${rounded.toLocaleString('en-IN')}`;
}
function exactRupees(value) {
  const rounded = Math.round(Number(value || 0));
  return rounded < 0 ? `−₹${Math.abs(rounded).toLocaleString('en-IN')}` : `₹${rounded.toLocaleString('en-IN')}`;
}
function monthLabel(value) {
  const [year, month] = value.split('-').map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}
function fullDate(value) {
  return fromISO(value).toLocaleDateString('en-IN', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
}
function errorPercent(row) {
  if (row?.collectedAmount === null || row?.collectedAmount === undefined || row?.forecastAmount === null || row?.forecastAmount === undefined) return null;
  const forecast = Number(row.forecastAmount || 0);
  if (forecast <= 0) return null;
  return (Number(row.collectedAmount || 0) - forecast) / forecast * 100;
}
function VarianceChip({ row }) {
  const pct = errorPercent(row);
  if (pct === null) return <span className="forecast-variance-pill is-empty" title="No comparable collection is recorded for this date">—</span>;
  const rounded = Math.round(pct);
  return <span className="forecast-variance-pill" title="(Collected − Forecast) ÷ Forecast">{rounded > 0 ? '+' : ''}{rounded}%</span>;
}

const CHART_SERIES = [
  { key: 'due', label: 'Due', color: '#DC3545' },
  { key: 'forecast', label: 'Forecast', color: '#2457C5' },
  { key: 'collected', label: 'Collected', color: '#198754' },
];
function ComparisonChart({ data, emptyLabel = 'No forecast data available for this period.' }) {
  const chartWidth = Math.max(620, data.length * (data.length > 14 ? 55 : 112) + 78);
  const chartHeight = 300;
  const margin = { top: 18, right: 18, bottom: 48, left: 58 };
  const plotWidth = chartWidth - margin.left - margin.right;
  const plotHeight = chartHeight - margin.top - margin.bottom;
  const maxValue = Math.max(1, ...data.flatMap(row => CHART_SERIES.map(series => Number(row[series.key]) || 0)));
  const groupWidth = data.length ? plotWidth / data.length : plotWidth;
  const barWidth = Math.max(5, Math.min(18, groupWidth * 0.17));
  const gap = Math.max(2, barWidth * 0.22);
  const totalBarsWidth = barWidth * 3 + gap * 2;
  const y = value => margin.top + plotHeight - (Number(value || 0) / maxValue) * plotHeight;
  const tickLabels = Array.from({ length: 5 }, (_, index) => maxValue * index / 4);

  if (!data.length) return <div className="forecast-chart-empty">{emptyLabel}</div>;
  return <div className="forecast-chart-card">
    <div className="forecast-chart-legend">
      {CHART_SERIES.map(series => <span key={series.key}><i style={{ background: series.color }}/>{series.label}</span>)}
    </div>
    <div className="forecast-chart-scroll">
      <svg className="forecast-comparison-chart" width={chartWidth} height={chartHeight} viewBox={`0 0 ${chartWidth} ${chartHeight}`} role="img" aria-label="Due, forecast and collected comparison chart">
        {tickLabels.map((tick, index) => {
          const yy = y(tick);
          return <g key={index}>
            <line x1={margin.left} x2={chartWidth - margin.right} y1={yy} y2={yy} stroke="#E6EAF0" strokeDasharray={index === 0 ? '0' : '3 4'}/>
            <text x={margin.left - 10} y={yy + 3} textAnchor="end" fill="#738096" fontSize="9">{Math.round(tick / 10000000).toLocaleString('en-IN')}</text>
          </g>;
        })}
        {data.map((row, index) => {
          const center = margin.left + groupWidth * (index + 0.5);
          const startX = center - totalBarsWidth / 2;
          return <g key={`${row.label}-${index}`}>
            {CHART_SERIES.map((series, seriesIndex) => {
              const value = Number(row[series.key]) || 0;
              const height = Math.max(0, (value / maxValue) * plotHeight);
              const x = startX + seriesIndex * (barWidth + gap);
              return <rect key={series.key} x={x} y={y(value)} width={barWidth} height={height} rx="2.5" fill={series.color}>
                <title>{`${series.label}: ${croreInteger(value)}`}</title>
              </rect>;
            })}
            <text x={center} y={chartHeight - 21} textAnchor="middle" fill="#5D687A" fontSize={data.length > 14 ? '8' : '10'} fontWeight="600">{row.label}</text>
          </g>;
        })}
      </svg>
    </div>
    <div className="forecast-chart-footnote">All amounts are shown as whole-number values.</div>
  </div>;
}

export default function ForecastWorkspace() {
  const [month, setMonth] = useState(localMonth);
  const [collectionSource, setCollectionSource] = useState('BANK_STATEMENTS');
  const { ready: accessReady, allowed } = useTabAccess();
  const [view, setView] = useState('calendar');
  // A view that is switched off for this person is never left open.
  useEffect(() => {
    if (!accessReady) return;
    const open = ['calendar', 'weekly', 'monthly'].filter((k) => allowed(`forecast.${k}`));
    if (!open.includes(view)) setView(open[0] || '');
  }, [accessReady, allowed, view]);
  const [days, setDays] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [detailDate, setDetailDate] = useState('');
  const [detailMetric, setDetailMetric] = useState('due');
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [monthlyRows, setMonthlyRows] = useState([]);
  const [monthlyLoading, setMonthlyLoading] = useState(false);
  const [monthlyError, setMonthlyError] = useState('');
  const calendarRef = useRef(null);
  const [calendarFullscreen, setCalendarFullscreen] = useState(false);
  const [autoLandscape, setAutoLandscape] = useState(false);
  const [autoLandscapeDismissed, setAutoLandscapeDismissed] = useState(false);
  const [landscapeFallback, setLandscapeFallback] = useState(false);
  const calendarExpanded = autoLandscape;

  const openLandscapeCalendar = useCallback(async () => {
    const element = calendarRef.current;
    if (!element) return;
    let enteredFullscreen = false;
    try {
      if (element.requestFullscreen) {
        await element.requestFullscreen();
        enteredFullscreen = true;
      }
    } catch (_) {
      // Use the fixed-position fallback below when browser fullscreen is blocked.
    }
    let orientationLocked = false;
    try {
      if (window.screen?.orientation?.lock) {
        await window.screen.orientation.lock('landscape');
        orientationLocked = true;
      }
    } catch (_) {
      // Orientation locking is not supported by every mobile browser.
    }
    setCalendarFullscreen(true);
    setLandscapeFallback(!enteredFullscreen || !orientationLocked);
  }, []);

  const closeLandscapeCalendar = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
    } catch (_) {}
    try { window.screen?.orientation?.unlock?.(); } catch (_) {}
    setCalendarFullscreen(false);
    setLandscapeFallback(false);
    setAutoLandscapeDismissed(true);
    setAutoLandscape(false);
  }, []);

  // Phones: portrait keeps the normal, readable portrait layout (no forced rotation). When the phone is turned
  // to landscape, switch to the calendar-first layout (menu button for the sidebar + month switcher).
  useEffect(() => {
    const landscapePhone = window.matchMedia('(orientation: landscape) and (max-height: 500px)');
    const syncMobileForecast = () => {
      setAutoLandscape(landscapePhone.matches && view === 'calendar');
      setLandscapeFallback(false);
    };
    syncMobileForecast();
    landscapePhone.addEventListener?.('change', syncMobileForecast);
    window.addEventListener('resize', syncMobileForecast, { passive: true });
    window.addEventListener('orientationchange', syncMobileForecast, { passive: true });
    return () => {
      landscapePhone.removeEventListener?.('change', syncMobileForecast);
      window.removeEventListener('resize', syncMobileForecast);
      window.removeEventListener('orientationchange', syncMobileForecast);
    };
  }, [view]);

  useEffect(() => {
    const onFullscreenChange = () => {
      const active = document.fullscreenElement === calendarRef.current;
      if (!active) {
        try { window.screen?.orientation?.unlock?.(); } catch (_) {}
        setCalendarFullscreen(false);
        setLandscapeFallback(false);
      } else {
        setCalendarFullscreen(true);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await apiFetch(`/api/forecast/daily?month=${month}&collectionSource=${collectionSource}`, { cache: 'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || payload.error || `Forecast could not be loaded (${response.status})`);
      if (!Array.isArray(payload.days)) throw new Error('The forecast API returned an invalid calendar response.');
      setDays(payload.days);
      setMeta(payload.meta || null);
    } catch (err) {
      setError(err?.message || 'Unable to load forecast.');
      setDays([]);
      setMeta(null);
    } finally {
      setLoading(false);
    }
  }, [month, refreshKey, collectionSource]);
  useEffect(() => { load(); }, [load]);

  const loadMonthly = useCallback(async () => {
    setMonthlyLoading(true);
    setMonthlyError('');
    try {
      const response = await apiFetch(`/api/analytics/forecast?collectionSource=${collectionSource}`, { cache: 'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || payload.error || `Monthly forecast could not be loaded (${response.status})`);
      if (!Array.isArray(payload.rows)) throw new Error('The monthly forecast API returned an invalid response.');
      setMonthlyRows(payload.rows.map(row => ({
        label: row.month,
        due: Number(row.outstanding || 0),
        collected: Number(row.collected || 0),
        forecast: Number(row.forecast || 0),
        comparisonCollected: Number(row.comparisonCollected || 0),
        comparisonForecast: Number(row.comparisonForecast || 0),
      })));
    } catch (err) {
      setMonthlyError(err?.message || 'Unable to load monthly forecast.');
      setMonthlyRows([]);
    } finally { setMonthlyLoading(false); }
  }, [refreshKey, collectionSource]);
  useEffect(() => { if (view === 'monthly') loadMonthly(); }, [view, loadMonthly]);

  const dayMap = useMemo(() => new Map(days.map(row => [row.date, row])), [days]);
  const calendarCells = useMemo(() => {
    const [year, monthNumber] = month.split('-').map(Number);
    const first = new Date(year, monthNumber - 1, 1);
    const count = new Date(year, monthNumber, 0).getDate();
    const cells = Array.from({ length: first.getDay() }, () => null);
    for (let day = 1; day <= count; day++) {
      const date = `${year}-${String(monthNumber).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      cells.push(dayMap.get(date) || { date, dueAmount: null, forecastAmount: null, collectedAmount: null, isPast: false, isToday: date === localDate() });
    }
    while (cells.length % 7) cells.push(null);
    return cells;
  }, [month, dayMap]);

  const weeklyRows = useMemo(() => {
    const rows = [];
    for (let start = 0; start < calendarCells.length; start += 7) {
      const weekDays = calendarCells.slice(start, start + 7).filter(Boolean);
      if (!weekDays.length) continue;
      const [year, monthNumber] = month.split('-').map(Number);
      const firstDay = Number(weekDays[0].date.slice(-2));
      const lastDay = Number(weekDays[weekDays.length - 1].date.slice(-2));
      rows.push({
        label: `${firstDay}–${lastDay}`,
        due: weekDays.reduce((sum, row) => sum + Number(row.dueAmount || 0), 0),
        collected: weekDays.reduce((sum, row) => sum + Number(row.collectedAmount || 0), 0),
        forecast: weekDays.reduce((sum, row) => sum + Number(row.forecastAmount || 0), 0),
        startDate: `${year}-${String(monthNumber).padStart(2, '0')}-${String(firstDay).padStart(2, '0')}`,
      });
    }
    return rows;
  }, [calendarCells, month]);

  const calendarWeeks = useMemo(() => {
    const weeks = [];
    for (let start = 0; start < calendarCells.length; start += 7) {
      const days = calendarCells.slice(start, start + 7);
      const actualDays = days.filter(Boolean);
      if (!actualDays.length) continue;
      const firstDay = Number(actualDays[0].date.slice(-2));
      const lastDay = Number(actualDays[actualDays.length - 1].date.slice(-2));
      weeks.push({
        days,
        label: `${firstDay}–${lastDay}`,
        due: actualDays.reduce((sum, row) => sum + Number(row.dueAmount || 0), 0),
        forecast: actualDays.reduce((sum, row) => sum + Number(row.forecastAmount || 0), 0),
        collected: actualDays.reduce((sum, row) => sum + Number(row.collectedAmount || 0), 0),
        variance: (() => {
          // Match the calendar's per-date variance rule: compare only elapsed dates
          // with a non-zero forecast, then calculate the aggregate weighted error.
          const comparable = actualDays.filter(row => row.date <= localDate() && errorPercent(row) !== null);
          const forecast = comparable.reduce((sum, row) => sum + Number(row.forecastAmount || 0), 0);
          const collected = comparable.reduce((sum, row) => sum + Number(row.collectedAmount || 0), 0);
          return forecast > 0 ? (collected - forecast) / forecast * 100 : null;
        })(),
      });
    }
    return weeks;
  }, [calendarCells]);

  const dayStats = useMemo(() => {
    const sum = key => days.reduce((total, row) => total + Number(row[key] || 0), 0);
    const comparable = days.filter(row => row.date <= localDate() && errorPercent(row) !== null);
    const forecast = comparable.reduce((total, row) => total + Number(row.forecastAmount || 0), 0);
    const collected = comparable.reduce((total, row) => total + Number(row.collectedAmount || 0), 0);
    return { due: sum('dueAmount'), collected: sum('collectedAmount'), forecast: sum('forecastAmount'), variance: forecast > 0 ? (collected - forecast) / forecast * 100 : null };
  }, [days]);
  const monthlyStats = useMemo(() => {
    const due = monthlyRows.reduce((sum, row) => sum + row.due, 0);
    const collected = monthlyRows.reduce((sum, row) => sum + row.collected, 0);
    const forecast = monthlyRows.reduce((sum, row) => sum + row.forecast, 0);
    const comparisonCollected = monthlyRows.reduce((sum, row) => sum + row.comparisonCollected, 0);
    const comparisonForecast = monthlyRows.reduce((sum, row) => sum + row.comparisonForecast, 0);
    return { due, collected, forecast, variance: comparisonForecast > 0 ? (comparisonCollected - comparisonForecast) / comparisonForecast * 100 : null };
  }, [monthlyRows]);
  const activeStats = view === 'monthly' ? monthlyStats : dayStats;

  async function openDay(date) {
    setDetailDate(date);
    setDetailMetric('due');
    setDetail(null);
    setDetailError('');
    setDetailLoading(true);
    try {
      const response = await apiFetch(`/api/forecast/day?date=${date}&collectionSource=${collectionSource}`, { cache: 'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || `Could not load invoice detail (${response.status})`);
      setDetail(payload);
    } catch (err) {
      setDetailError(err?.message || 'Could not load invoice detail.');
    } finally { setDetailLoading(false); }
  }

  const varianceClass = activeStats.variance === null ? 'is-empty' : 'is-variance';
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const modes = [{ key: 'calendar', label: 'Daily Calendar' }, { key: 'weekly', label: 'Weekly' }, { key: 'monthly', label: 'Monthly' }].filter((m) => allowed(`forecast.${m.key}`));
  const chartData = view === 'weekly' ? weeklyRows : monthlyRows;

  if (accessReady && !modes.length) return <div className="enterprise-state">{NO_VIEW}</div>;
  return <div ref={calendarRef} className={`forecast-calendar-workspace${calendarExpanded ? ' is-calendar-fullscreen' : ''}${autoLandscape ? ' is-auto-landscape' : ''}${landscapeFallback ? ' is-landscape-fallback' : ''}`}>
    <div className="forecast-workspace-toolbar">
      {autoLandscape && <button type="button" className="forecast-landscape-menu" aria-label="Open navigation" onClick={() => window.dispatchEvent(new Event('open-app-sidebar'))}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M4 6h16M4 12h16M4 18h16"/></svg></button>}
      <div className="forecast-view-tabs" role="tablist" aria-label="Forecast view">
        {modes.map(mode => <button type="button" role="tab" aria-selected={view === mode.key} className={view === mode.key ? 'is-active' : ''} key={mode.key} onClick={() => setView(mode.key)}>{mode.label}</button>)}
      </div>
      <div className="forecast-calendar-controls">
        <label className="flex items-center gap-2 text-[10px] font-semibold text-slate-600">
          <span>Collected from</span>
          <select aria-label="Collection source" value={collectionSource} onChange={event => setCollectionSource(event.target.value)} className="forecast-control bg-white">
            <option value="BANK_STATEMENTS">Bank Statements</option>
            <option value="OS">Outstanding (OS)</option>
          </select>
        </label>
        <button type="button" className="forecast-calendar-icon-button" onClick={() => setRefreshKey(value => value + 1)} disabled={loading || monthlyLoading} aria-label="Refresh forecast" title="Refresh">↻</button>
        {view !== 'monthly' ? <>
          <button type="button" className="forecast-calendar-today" onClick={() => setMonth(localMonth())}>Today</button>
          <div className="forecast-month-switcher">
            <button type="button" onClick={() => setMonth(value => shiftMonth(value, -1))} aria-label="Previous month">‹</button>
            <strong>{monthLabel(month)}</strong>
            <button type="button" onClick={() => setMonth(value => shiftMonth(value, 1))} aria-label="Next month">›</button>
          </div>
          
        </> : <span className="forecast-period-caption">Historical and projected months</span>}
      </div>
    </div>

    {error && view !== 'monthly' && <div role="alert" className="forecast-inline-error">{error}<button type="button" onClick={() => setRefreshKey(value => value + 1)}>Retry</button></div>}
    {monthlyError && view === 'monthly' && <div role="alert" className="forecast-inline-error">{monthlyError}<button type="button" onClick={loadMonthly}>Retry</button></div>}

    <div className="forecast-calendar-summary">
      <div className="forecast-summary-metric due"><span>Due</span><strong>{croreInteger(activeStats.due)}</strong></div>
      <div className="forecast-summary-metric forecast"><span>Forecast</span><strong>{croreInteger(activeStats.forecast)}</strong></div>
      <div className="forecast-summary-metric collected"><span>Collected</span><strong>{croreInteger(activeStats.collected)}</strong></div>
      <div className="forecast-summary-metric variance"><span>Collection variance</span><strong className={`forecast-summary-variance ${varianceClass}`}>{activeStats.variance === null ? '—' : `${activeStats.variance > 0 ? '+' : ''}${Math.round(activeStats.variance)}%`}</strong></div>
    </div>

    {view === 'calendar' && <>
      <div className="forecast-calendar-meta">
        <span><i className="meta-dot due-dot"/> Due</span>
        <span><i className="meta-dot forecast-dot"/> Forecast</span>
        <span><i className="meta-dot collected-dot"/> Collected</span>
        <span><i className="meta-dot variance-dot"/> Variance</span>
        <span className="meta-source">Collected: {collectionSource === 'OS' ? 'Outstanding (OS)' : 'Bank Statements'} · {meta?.latestRunDate ? `Latest OS upload: ${meta.latestRunDate}` : 'No outstanding upload recorded'}</span>
        {Number(meta?.customersUsingDefault || 0) > 0 && <span className="meta-default">15-day fallback: {meta.customersUsingDefault}</span>}
      </div>
      <section className="forecast-calendar-shell" aria-label="Monthly collections calendar">
        <div className="forecast-calendar-weekdays">
          {weekdays.map(day => <div key={day}>{day}</div>)}
          <div className="forecast-week-heading">Week total</div>
        </div>
        {loading ? <div className="forecast-calendar-loading"><span className="forecast-loading-orbit"/>Loading calendar…</div> : <div className="forecast-calendar-grid">
          {calendarWeeks.map((week, weekIndex) => <div className="forecast-calendar-week-row" key={`${week.label}-${weekIndex}`}>
            {week.days.map((row, index) => row ? <button type="button" key={row.date} onClick={() => openDay(row.date)} className={`forecast-calendar-day ${row.isToday ? 'is-today' : ''} ${row.isPast ? 'is-past' : ''}`} title={`Open details for ${fullDate(row.date)}`}>
              <div className="forecast-calendar-date-column">
                <span className="forecast-calendar-date">{Number(row.date.slice(-2))}{row.isToday && <em>Today</em>}</span>
                <VarianceChip row={row}/>
              </div>
              <div className="forecast-calendar-values" aria-label="Due, forecast and collected">
                <strong className="forecast-calendar-value due" title={`Due ${croreInteger(row.dueAmount)}`}>{croreInteger(row.dueAmount)}</strong>
                <strong className="forecast-calendar-value forecast" title={`Forecast ${croreInteger(row.forecastAmount)}`}>{croreInteger(row.forecastAmount)}</strong>
                <strong className="forecast-calendar-value collected" title={`Collected ${croreInteger(row.collectedAmount)}`}>{croreInteger(row.collectedAmount)}</strong>
              </div>
              {row.forecastEstimated && <span className="forecast-calendar-footnote">Est.</span>}
            </button> : <div key={`blank-${weekIndex}-${index}`} className="forecast-calendar-blank"/>)}
            <div className="forecast-calendar-week-total" aria-label={`Weekly totals ${week.label}`}>
              <div className="forecast-calendar-date-column">
                <span className="forecast-calendar-date forecast-week-range">{week.label}</span>
                <span className="forecast-variance-pill forecast-week-variance" title="(Collected − Forecast) ÷ Forecast for elapsed dates with a valid forecast">{week.variance === null ? '—' : `${week.variance > 0 ? '+' : ''}${Math.round(week.variance)}%`}</span>
              </div>
              <div className="forecast-calendar-values" aria-label="Week due, forecast and collected">
                <strong className="forecast-calendar-value due" title={`Due ${exactRupees(week.due)}`}>{croreInteger(week.due)}</strong>
                <strong className="forecast-calendar-value forecast" title={`Forecast ${exactRupees(week.forecast)}`}>{croreInteger(week.forecast)}</strong>
                <strong className="forecast-calendar-value collected" title={`Collected ${exactRupees(week.collected)}`}>{croreInteger(week.collected)}</strong>
              </div>
            </div>
          </div>)}
        </div>}
      </section>
    </>}

    {view === 'weekly' && <section className="forecast-graph-view">
      <div className="forecast-graph-heading"><div><h2>Weekly collections</h2><p>{monthLabel(month)} · grouped by calendar week</p></div><span>{weeklyRows.length} weeks</span></div>
      {loading ? <div className="forecast-chart-empty">Loading weekly forecast…</div> : <ComparisonChart data={weeklyRows} />}
    </section>}

    {view === 'monthly' && <section className="forecast-graph-view">
      <div className="forecast-graph-heading"><div><h2>Monthly collections</h2><p>Historical collections and expected future collections</p></div><span>{monthlyRows.length} months</span></div>
      {monthlyLoading ? <div className="forecast-chart-empty">Loading monthly forecast…</div> : <ComparisonChart data={monthlyRows} />}
    </section>}

    {detailDate && <div className="forecast-detail-modal" onClick={() => setDetailDate('')}>
      <div className="forecast-detail-card" role="dialog" aria-modal="true" onClick={event => event.stopPropagation()}>
        <div className="forecast-detail-head"><div><span>Daily breakdown</span><h2>{fullDate(detailDate)}</h2></div><button type="button" onClick={() => setDetailDate('')} aria-label="Close details">×</button></div>
        {detailLoading ? <div className="forecast-empty">Loading invoice detail…</div> : detailError ? <div className="forecast-inline-error">{detailError}</div> : <div className="forecast-detail-body">
          <div className="forecast-detail-kpis" role="tablist" aria-label="Filter invoice breakdown by metric">
            {[['Due', detail?.kpis?.due, 'due'], ['Forecast', detail?.kpis?.forecast, 'forecast'], ['Collected', detail?.kpis?.collected, 'collected']].map(([label, value, key]) => <button type="button" role="tab" aria-selected={detailMetric === key} onClick={() => setDetailMetric(key)} className={`forecast-detail-kpi ${key} ${detailMetric === key ? 'is-selected' : ''}`} key={key}>
              <span>{label}</span><strong>{exactRupees(value)}</strong><small>{detailMetric === key ? 'Showing this breakdown' : 'Click to view records'}</small>
            </button>)}
          </div>
          {(() => {
            const configs = {
              due: { label: 'Due', lines: detail?.dueLines || [], source: detail?.dueSource || 'No due source information', amountLabel: 'Due amount' },
              forecast: { label: 'Forecast', lines: detail?.forecastLines || detail?.lines || [], source: detail?.source || 'No forecast source information', amountLabel: 'Forecast amount' },
              collected: { label: 'Collected', lines: detail?.collectedLines || [], source: detail?.collectedSource || 'No collection source information', amountLabel: 'Collected amount' },
            };
            const selected = configs[detailMetric] || configs.due;
            const lines = selected.lines;
            const lineTotal = lines.reduce((sum, line) => sum + Number(line.outstanding || 0), 0);
            return <>
              <div className="forecast-detail-subhead"><div><strong>{selected.label} calculation records</strong><span>{selected.source}</span></div><span>{lines.length.toLocaleString('en-IN')} rows</span></div>
              <div className="forecast-detail-table-scroll"><table className="forecast-detail-table"><thead><tr><th>Customer / Invoice</th><th>Due date</th>{detailMetric === 'forecast' && <th>Expected date</th>}{detailMetric === 'forecast' && <th>Delay</th>}<th>Calculation basis</th><th className="text-right">{selected.amountLabel}</th></tr></thead><tbody>
                {lines.map((line, i) => <tr key={`${line.invoiceNumber || 'line'}-${i}`}><td><strong>{line.customerName || '—'}</strong><small>{line.invoiceNumber || '—'}</small></td><td>{line.dueDate || '—'}</td>{detailMetric === 'forecast' && <td>{line.predictedDate || detailDate}</td>}{detailMetric === 'forecast' && <td>{line.delayDays == null ? '—' : `${Math.round(Number(line.delayDays))} days`}</td>}<td>{line.basis || line.delaySource || (detailMetric === 'collected' ? 'Payment / receipt record' : 'Invoice outstanding')}</td><td className="text-right">{exactRupees(line.outstanding)}</td></tr>)}
                {!lines.length && <tr><td colSpan={detailMetric === 'forecast' ? 6 : 4} className="text-center">No {selected.label.toLowerCase()} records are available for this date.</td></tr>}
              </tbody>{lines.length > 0 && <tfoot><tr><td colSpan={detailMetric === 'forecast' ? 5 : 3}>Sum of displayed records</td><td className="text-right">{exactRupees(lineTotal)}</td></tr></tfoot>}</table></div>
            </>;
          })()}
        </div>}
      </div>
    </div>}
  </div>;
}