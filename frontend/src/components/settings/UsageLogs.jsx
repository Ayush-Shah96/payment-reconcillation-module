'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';

/* Settings > Usage Logs. Time in the app per person per day, grouped by department.
   Time is the minutes a tab was open and in front of the person, counted in 30-second steps. */

const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function fmtTime(seconds) {
  const s = Number(seconds || 0);
  if (!s) return '—';
  const m = Math.round(s / 60);
  if (m < 1) return '<1m';
  const h = Math.floor(m / 60);
  return h ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}
const pageName = (k) => (k ? k.charAt(0).toUpperCase() + k.slice(1).replace(/[-_]/g, ' ') : '—');
const sel = 'rounded-lg border border-[#c5c2ae] bg-white px-2.5 py-1.5 text-[12px]';

export default function UsageLogs() {
  const [data, setData] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [days, setDays] = useState(7);
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [hideIdle, setHideIdle] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch(`/api/actions/summary?days=${days}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`Unable to load usage logs (${res.status})`);
      setData(await res.json());
    } catch (e) { setData({}); setError(e.message); } finally { setLoading(false); }
  }, [days]);
  useEffect(() => { load(); }, [load]);

  const dates = useMemo(() => Array.from({ length: days }, (_, i) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (days - 1 - i)); return dayKey(d); }), [days]);
  const people = useMemo(() => Object.entries(data).map(([uid, u]) => {
    const secs = dates.map((d) => u.days?.[d]?.TIME_USED_SECONDS || 0);
    const total = secs.reduce((a, b) => a + b, 0);
    const active = secs.filter(Boolean).length;
    const top = Object.entries(u._apps || {}).sort((a, b) => b[1] - a[1])[0];
    return { uid, name: u._name || u._email || 'Unknown user', email: u._email || '', role: String(u._role || '').replace(/_/g, ' '),
      dept: u._department || 'General', deptSet: !!u._departmentSet, merged: u._mergedFrom || [], secs, total, active, avg: active ? total / active : 0,
      emails: Number(u._emailsSent || 0), top: top ? top[0] : '', topSecs: top ? top[1] : 0, last: u._lastLogin || '' };
  }), [data, dates]);
  const departments = useMemo(() => [...new Set(people.map((p) => p.dept))].sort(), [people]);

  const shown = people.filter((p) => (!dept || p.dept === dept) && (!hideIdle || p.total > 0 || p.emails > 0)
    && (!q || `${p.name} ${p.email}`.toLowerCase().includes(q.toLowerCase())));
  const groups = useMemo(() => {
    const m = new Map();
    shown.sort((a, b) => a.name.localeCompare(b.name)).forEach((p) => { if (!m.has(p.dept)) m.set(p.dept, []); m.get(p.dept).push(p); });
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [shown]);

  async function setDepartment(uid, value) {
    let v = value;
    if (value === '__new') { v = window.prompt('Department name'); if (!v) return; }
    try {
      const res = await fetch('/api/settings/user-departments', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: uid, department: v }) });
      if (!res.ok) throw new Error('Could not save the department');
      load();
    } catch (e) { setError(e.message); }
  }
  async function download() {
    const { exportToExcel } = await import('@/lib/excel');
    exportToExcel(shown.map((p) => ({ Department: p.dept, User: p.name, Email: p.email, ...Object.fromEntries(dates.map((d, i) => [d, Math.round(p.secs[i] / 60)])),
      'Total minutes': Math.round(p.total / 60), 'Active days': p.active, 'Emails sent': p.emails, 'Most used page': pageName(p.top) })), 'Usage_Logs', 'Usage');
  }
  const noActivity = people.filter((p) => !p.total && !p.emails).length;
  const grand = people.reduce((a, p) => a + p.total, 0);
  const th = 'px-2 py-3 text-center whitespace-nowrap';

  return <div className="space-y-3">
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
      {[['Total time', fmtTime(grand), `last ${days} days`], ['People', people.length, `${people.length - noActivity} used the app`],
        ['No activity', noActivity, 'no time and no emails'], ['Departments', departments.length, departments.join(', ') || '—']].map(([l, v, s]) =>
        <div key={l} className="rounded-xl border border-[#e0ddd4] bg-white p-3"><div className="text-[10.5px] font-semibold uppercase tracking-wide text-gray-500">{l}</div>
          <div className="mt-1 text-xl font-semibold text-gray-900">{v}</div><div className="truncate text-[10.5px] text-gray-400">{s}</div></div>)}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <select className={sel} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period"><option value={7}>Last 7 days</option><option value={14}>Last 14 days</option><option value={30}>Last 30 days</option></select>
      <select className={sel} value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department"><option value="">All departments</option>{departments.map((d) => <option key={d}>{d}</option>)}</select>
      <label className="flex items-center gap-1.5 text-[12px] text-gray-600"><input type="checkbox" checked={hideIdle} onChange={(e) => setHideIdle(e.target.checked)} />Hide people with no activity</label>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search users…" className={`${sel} ml-auto w-48`} />
      <button onClick={download} disabled={!shown.length} className="rounded-lg border px-3 py-1.5 text-[11px] disabled:opacity-50">Download Excel</button>
      <button onClick={load} className="rounded-lg border px-3 py-1.5 text-[11px]">Refresh</button>
    </div>
    {error && <p role="alert" className="rounded bg-red-50 p-2 text-[12px] text-red-700">{error}</p>}
    <p className="text-[11px] text-gray-500">Each day shows time spent in the app as hours and minutes (<b>1h 22m</b>, <b>45m</b>). A day counts only while the app is open on screen. Two logins mapped as one person in Settings → Mapping are shown together.</p>
    <div className="max-h-[65vh] overflow-auto rounded-xl border border-[#e0ddd4]">
      <table className="w-full min-w-[1150px] text-[11px]">
        <thead className="sticky top-0 z-10 bg-[#f0efe9]"><tr>
          <th className="min-w-[200px] px-3 py-3 text-left">User</th><th className="px-2 py-3 text-left">Department</th>
          {dates.map((d) => <th key={d} className={th}>{new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</th>)}
          <th className={th}>Total</th><th className={th}>Avg per active day</th><th className={th}>Emails sent</th><th className="px-3 py-3 text-left">Most used page</th>
        </tr></thead>
        <tbody>
          {loading ? <tr><td colSpan={days + 6} className="py-8 text-center text-gray-400">Loading usage logs…</td></tr> : groups.map(([name, list]) => {
            const t = list.reduce((a, p) => a + p.total, 0); const act = list.filter((p) => p.total > 0).length;
            return [
              <tr key={`h-${name}`} className="bg-[#f7f6f2] font-semibold text-gray-800">
                <td className="px-3 py-2" colSpan={2}>{name} <span className="font-normal text-gray-500">· {list.length} {list.length === 1 ? 'person' : 'people'}, {act} active</span></td>
                {dates.map((d, i) => <td key={d} className="px-2 py-2 text-center tabular-nums">{fmtTime(list.reduce((a, p) => a + p.secs[i], 0))}</td>)}
                <td className="px-2 py-2 text-center tabular-nums">{fmtTime(t)}</td><td className="px-2 py-2 text-center tabular-nums">{act ? fmtTime(t / act) : '—'}<span className="block text-[9px] font-normal text-gray-400">per active person</span></td>
                <td className="px-2 py-2 text-center">{list.reduce((a, p) => a + p.emails, 0) || '—'}</td><td /></tr>,
              ...list.map((p) => <tr key={p.uid} className={`border-t border-gray-100 hover:bg-gray-50 ${!p.total && !p.emails ? 'text-gray-400' : ''}`}>
                <td className="px-3 py-2"><div className="font-medium text-gray-800">{p.name}</div><div className="text-[10px] text-gray-400">{p.email || p.role}{p.merged.length ? ` · includes ${p.merged.join(', ')}` : ''}</div></td>
                <td className="px-2 py-2"><select className="max-w-[130px] rounded border border-transparent bg-transparent py-0.5 text-[11px] hover:border-[#c5c2ae]" value={p.dept} onChange={(e) => setDepartment(p.uid, e.target.value)} aria-label={`Department of ${p.name}`}>
                  {[...new Set([...departments, p.dept])].sort().map((d) => <option key={d}>{d}</option>)}<option value="__new">+ New department…</option></select></td>
                {p.secs.map((s, i) => <td key={dates[i]} className="px-2 py-2 text-center tabular-nums">{fmtTime(s)}</td>)}
                <td className="px-2 py-2 text-center font-semibold tabular-nums">{fmtTime(p.total)}</td>
                <td className="px-2 py-2 text-center tabular-nums">{p.active ? fmtTime(p.avg) : '—'}</td>
                <td className="px-2 py-2 text-center font-semibold">{p.emails || '—'}</td>
                <td className="px-3 py-2">{p.top ? `${pageName(p.top)}${p.topSecs >= 60 ? ` · ${fmtTime(p.topSecs)}` : ''}` : '—'}</td></tr>)];
          })}
          {!loading && !groups.length && <tr><td colSpan={days + 6} className="py-8 text-center text-gray-400">No users match.</td></tr>}
        </tbody>
      </table>
    </div>
    <p className="text-[10px] text-gray-400">Department comes from the user’s role until you pick one here. “Most used page” starts counting from the day this update is deployed.</p>
  </div>;
}
