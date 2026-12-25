'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';

/* Settings > Usage Logs. Time in the app per person per day, grouped by department.
   Time counts only while a Collections tab is on screen and its window has focus. */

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
const DAYS = 6;
const sel = 'rounded-lg border border-[#c5c2ae] bg-white px-2.5 py-1.5 text-[12px]';

export default function UsageLogs() {
  const [data, setData] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [dept, setDept] = useState('');
  const [hideIdle, setHideIdle] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch(`/api/actions/summary?days=${DAYS}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`Unable to load usage logs (${res.status})`);
      setData(await res.json());
    } catch (e) { setData({}); setError(e.message); } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const dates = useMemo(() => Array.from({ length: DAYS }, (_, i) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (DAYS - 1 - i)); return dayKey(d); }), []);
  const people = useMemo(() => Object.entries(data).map(([uid, u]) => {
    const secs = dates.map((d) => u.days?.[d]?.TIME_USED_SECONDS || 0);
    const total = secs.reduce((a, b) => a + b, 0);
    const active = secs.filter(Boolean).length;
    const top = Object.entries(u._apps || {}).sort((a, b) => b[1] - a[1])[0];
    return { uid, name: u._name || u._email || 'Unknown user', email: u._email || '', role: String(u._role || '').replace(/_/g, ' '),
      dept: u._department || 'General', deptSet: !!u._departmentSet, merged: u._mergedFrom || [], secs, total, active, avg: active ? total / active : 0,
      top: top ? top[0] : '', topSecs: top ? top[1] : 0, last: u._lastLogin || '' };
  }), [data, dates]);
  const departments = useMemo(() => [...new Set(people.map((p) => p.dept))].sort(), [people]);

  const shown = people.filter((p) => (!dept || p.dept === dept) && (!hideIdle || p.total > 0));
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

  const noActivity = people.filter((p) => !p.total).length;
  const th = 'px-2 py-3 text-center whitespace-nowrap';

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-[12px] text-slate-600 shadow-sm">
      <span>Last {DAYS} days</span>
      <span className="text-gray-300">|</span>
      <span className="rounded-lg bg-emerald-50 px-2.5 py-1 text-emerald-700"><b>{people.length - noActivity}</b> / {people.length} active</span>
      <span className="text-gray-300">|</span>
      <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-slate-600"><b>{noActivity}</b> no activity</span>
      <span className="text-gray-300">|</span>
      <span className="rounded-lg bg-blue-50 px-2.5 py-1 text-blue-700"><b>{departments.length}</b> departments</span>
    </div>
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <select className={sel} value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department"><option value="">All departments</option>{departments.map((d) => <option key={d}>{d}</option>)}</select>
      <label className="flex items-center gap-1.5 text-[12px] text-gray-600"><input type="checkbox" checked={hideIdle} onChange={(e) => setHideIdle(e.target.checked)} />Hide people with no activity</label>

    </div>
    {error && <p role="alert" className="rounded bg-red-50 p-2 text-[12px] text-red-700">{error}</p>}
    <p className="text-[11px] text-gray-500">Each day shows time spent in the app as hours and minutes (<b>1h 22m</b>, <b>45m</b>). Avg per day covers only the days with activity. Time counts only while the person is in a Collections tab: it stops when they switch to another program or minimise Chrome, and several tabs never count twice. Two logins mapped as one person in Settings → Mapping are shown together.</p>
    <div className="max-h-[65vh] overflow-auto rounded-xl border border-slate-200 bg-white shadow-sm">
      <table className="w-full min-w-[900px] text-[11px]">
        <thead className="sticky top-0 z-10 bg-slate-50 text-slate-600"><tr>
          <th className="min-w-[200px] px-3 py-3 text-left">User</th><th className="px-2 py-3 text-left">Department</th>
          {dates.map((d) => <th key={d} className={th}>{new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</th>)}
          <th className={th}>Avg per day</th><th className="px-3 py-3 text-left">Most used app</th>
        </tr></thead>
        <tbody>
          {loading ? <tr><td colSpan={DAYS + 4} className="py-8 text-center text-gray-400">Loading usage logs…</td></tr> : groups.map(([name, list]) => {
            const t = list.reduce((a, p) => a + p.total, 0); const act = list.filter((p) => p.total > 0).length;
            const activeDays = list.reduce((a, p) => a + p.active, 0);
            return [
              <tr key={`h-${name}`} className="bg-slate-50 font-semibold text-slate-800">
                <td className="px-3 py-2" colSpan={2}>{name} <span className="font-normal text-gray-500">· {list.length} {list.length === 1 ? 'person' : 'people'}, {act} active</span></td>
                {dates.map((d, i) => <td key={d} className="px-2 py-2 text-center tabular-nums">{fmtTime(list.reduce((a, p) => a + p.secs[i], 0))}</td>)}
                <td className="px-2 py-2 text-center tabular-nums">{activeDays ? fmtTime(t / activeDays) : '—'}</td><td /></tr>,
              ...list.map((p) => <tr key={p.uid} className={`border-t border-slate-100 transition-colors hover:bg-blue-50/40 ${!p.total ? 'text-slate-400' : ''}`}>
                <td className="px-3 py-2"><div className="font-medium text-gray-800">{p.name}</div><div className="text-[10px] text-gray-400">{p.email || p.role}{p.merged.length ? ` · includes ${p.merged.join(', ')}` : ''}</div></td>
                <td className="px-2 py-2"><select className="max-w-[130px] rounded border border-transparent bg-transparent py-0.5 text-[11px] hover:border-[#c5c2ae]" value={p.dept} onChange={(e) => setDepartment(p.uid, e.target.value)} aria-label={`Department of ${p.name}`}>
                  {[...new Set([...departments, p.dept])].sort().map((d) => <option key={d}>{d}</option>)}<option value="__new">+ New department…</option></select></td>
                {p.secs.map((s, i) => <td key={dates[i]} className="px-2 py-2 text-center tabular-nums">{fmtTime(s)}</td>)}
                <td className="px-2 py-2 text-center tabular-nums">{p.active ? fmtTime(p.avg) : '—'}</td>
                <td className="px-3 py-2">{p.top ? `${pageName(p.top)}${p.topSecs >= 60 ? ` · ${fmtTime(p.topSecs)}` : ''}` : '—'}</td></tr>)];
          })}
          {!loading && !groups.length && <tr><td colSpan={DAYS + 4} className="py-8 text-center text-gray-400">No users match.</td></tr>}
        </tbody>
      </table>
    </div>
    <p className="text-[10px] text-gray-400">Department comes from the user’s role until you pick one here. “Most used app” starts counting from the day this update is deployed.</p>
  </div>;
}
