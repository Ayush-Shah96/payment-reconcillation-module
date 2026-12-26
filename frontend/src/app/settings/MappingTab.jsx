'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';

/* Settings > Mapping. Two lists the admin keeps:
   1. Users: two logins that are really one person are counted as one (Usage Logs today).
   2. Companies: names that appear in Excel files and mean an existing customer. Outstanding uploads and the
      payment-days list read those names as that customer. */

const box = 'rounded-xl border border-[#e0ddd4] bg-white p-4';
const inp = 'w-full rounded-lg border border-[#c5c2ae] bg-white px-3 py-2 text-[12.5px] focus:border-[#1b4f99] focus:outline-none';
const btn = 'rounded-lg border border-[#c5c2ae] px-3 py-1.5 text-[12px] hover:bg-[#f4f3ef] disabled:opacity-50';
const btnP = 'rounded-lg bg-[#00072D] px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50';

async function api(url, method = 'GET', body) {
  const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
  return data;
}

function CustomerPicker({ value, onPick }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return undefined; }
    const t = setTimeout(() => api(`/api/settings/mapping/customers?q=${encodeURIComponent(q.trim())}`).then((d) => setFound(d.customers || [])).catch(() => setFound([])), 250);
    return () => clearTimeout(t);
  }, [q]);
  return <div className="relative">
    <input className={inp} value={value ? value.name : q} onChange={(e) => { onPick(null); setQ(e.target.value); }} placeholder="Type 2 letters of the customer name…" />
    {!value && found.length > 0 && <ul className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-[#c5c2ae] bg-white shadow-lg">
      {found.map((c) => <li key={c.id}><button type="button" className="w-full px-3 py-1.5 text-left text-[12px] hover:bg-[#f4f3ef]" onClick={() => { onPick(c); setQ(''); setFound([]); }}>{c.name}</button></li>)}
    </ul>}
  </div>;
}

const th = 'px-3 py-2 text-left text-[10px] font-semibold uppercase tracking-[0.06em] text-gray-500 bg-[#f0efe9]';
const td = 'px-3 py-2 align-top text-[12px]';

export default function MappingTab() {
  const [info, setInfo] = useState(null);
  const [unmatched, setUnmatched] = useState({ names: [], total: 0 });
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  const [sub, setSub] = useState('users');
  const load = useCallback(async () => {
    try { setInfo(await api('/api/settings/mapping')); setUnmatched(await api('/api/settings/mapping/unmatched')); setErr(''); } catch (e) { setErr(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  async function run(fn, done) {
    setBusy(true); setErr(''); setOk('');
    try { await fn(); setOk(done); await load(); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  if (!info) return <p className="text-[12px] text-gray-500">{err || 'Loading…'}</p>;
  const tabBtn = (k, label) => <button key={k} onClick={() => setSub(k)} className={`px-3 py-1.5 rounded-lg text-[12px] font-medium transition-colors ${sub === k ? 'bg-[#1b4f99] text-white' : 'bg-white text-gray-500 border border-[#c5c2ae] hover:border-[#1b4f99]'}`}>{label}</button>;
  return <div className="space-y-4">
    <div className="flex items-center gap-2">{tabBtn('users', 'Users')}{tabBtn('companies', 'Companies')}</div>
    {err && <p role="alert" className="rounded bg-red-50 p-2 text-[12px] text-red-700">{err}</p>}
    {ok && <p role="status" className="rounded bg-green-50 p-2 text-[12px] text-green-800">{ok}</p>}
    {sub === 'users' ? <UserMapping info={info} busy={busy} run={run} /> : <CompanyMapping info={info} unmatched={unmatched} busy={busy} run={run} />}
  </div>;
}

function Chip({ children, onRemove, disabled }) {
  return <span className="inline-flex items-center gap-1 rounded-full bg-[#eef1f6] px-2 py-0.5 text-[11.5px]">{children}
    {onRemove && <button type="button" aria-label="Remove" className="text-gray-500 hover:text-red-600" disabled={disabled} onClick={onRemove}>×</button>}</span>;
}

function UserMapping({ info, busy, run }) {
  const [main, setMain] = useState('');
  const [dups, setDups] = useState([]);
  const mapped = new Set(info.users.flatMap((g) => [g.primaryId, ...g.duplicates.map((d) => d.id)]));
  const choices = info.userChoices.filter((u) => !mapped.has(u.id));
  const nameOf = (id) => info.userChoices.find((u) => u.id === id)?.name || id;
  const save = (primaryId, duplicateIds, msg) => run(() => api('/api/settings/mapping/users', 'PUT', { primaryId, duplicateIds }), msg);
  return <section className={box}>
    <p className="text-[12px] text-gray-500">Two logins that are really one person: pick the login to keep (left) and the duplicates (right). Usage Logs then add them together. Nobody is deleted and each login still signs in as before.</p>
    <div className="mt-3 overflow-x-auto rounded-lg border border-[#e0ddd4]">
      <table className="w-full min-w-[640px]">
        <thead><tr><th className={`${th} w-[40%]`}>Main login (kept)</th><th className={th}>Same person as (duplicates)</th><th className={`${th} w-24 text-right`}>&nbsp;</th></tr></thead>
        <tbody>
          <tr className="border-t border-[#e0ddd4] bg-[#fafaf7]">
            <td className={td}><select className={inp} value={main} onChange={(e) => { setMain(e.target.value); setDups((d) => d.filter((x) => x !== e.target.value)); }}>
              <option value="">Choose main login…</option>{choices.map((u) => <option key={u.id} value={u.id}>{u.name}{u.email ? ` — ${u.email}` : ''}{u.active ? '' : ' (inactive)'}</option>)}</select></td>
            <td className={td}><div className="mb-1 flex flex-wrap gap-1">{dups.map((id) => <Chip key={id} onRemove={() => setDups((d) => d.filter((x) => x !== id))}>{nameOf(id)}</Chip>)}</div>
              <select className={inp} value="" onChange={(e) => e.target.value && setDups((d) => [...d, e.target.value])}>
                <option value="">Add a duplicate login…</option>{choices.filter((u) => u.id !== main && !dups.includes(u.id)).map((u) => <option key={u.id} value={u.id}>{u.name}{u.email ? ` — ${u.email}` : ''}</option>)}</select></td>
            <td className={`${td} text-right`}><button className={btnP} disabled={busy || !main || !dups.length} onClick={() => save(main, dups, 'Users mapped.').then(() => { setMain(''); setDups([]); })}>Map</button></td>
          </tr>
          {info.suggestions.users.map((g, i) => { const keep = g.find((u) => u.active) || g[0]; const rest = g.filter((u) => u.id !== keep.id);
            return <tr key={`s${i}`} className="border-t border-[#e0ddd4] bg-[#fff8ea]">
              <td className={td}><span className="mr-1 rounded bg-[#f5deb3] px-1.5 py-0.5 text-[10px] font-semibold text-[#8a5a10]">SUGGESTED</span>{keep.name}<div className="text-[11px] text-gray-400">{keep.email}</div></td>
              <td className={td}><div className="flex flex-wrap gap-1">{rest.map((u) => <Chip key={u.id}>{u.name}</Chip>)}</div></td>
              <td className={`${td} text-right`}><button className={btn} disabled={busy} onClick={() => save(keep.id, rest.map((u) => u.id), 'Users mapped.')}>Accept</button></td></tr>; })}
          {info.users.map((g) => <tr key={g.primaryId} className="border-t border-[#e0ddd4]">
            <td className={`${td} font-semibold text-gray-900`}>{g.primaryName}<div className="text-[11px] font-normal text-gray-400">{g.primaryEmail}</div></td>
            <td className={td}><div className="flex flex-wrap gap-1">{g.duplicates.map((d) => <Chip key={d.id} disabled={busy} onRemove={() => save(g.primaryId, g.duplicates.filter((x) => x.id !== d.id).map((x) => x.id), 'Mapping removed.')}>{d.name}</Chip>)}</div></td>
            <td className={`${td} text-right`}><button className="text-[11px] text-red-600" disabled={busy} onClick={() => window.confirm(`Stop treating these logins as ${g.primaryName}?`) && save(g.primaryId, [], 'Mapping removed.')}>Remove</button></td></tr>)}
        </tbody>
      </table>
    </div>
  </section>;
}

function CompanyMapping({ info, unmatched, busy, run }) {
  const [cust, setCust] = useState(null);
  const [text, setText] = useState('');
  const aliases = useMemo(() => text.split(/[\n;]/).map((x) => x.trim()).filter(Boolean), [text]);
  const save = (customerId, list, msg) => run(() => api('/api/settings/mapping/companies', 'PUT', { customerId, aliases: list }), msg);
  const existingFor = (id) => info.companies.find((c) => c.customerId === id)?.aliases || [];
  return <section className={box}>
    <p className="text-[12px] text-gray-500">Excel files sometimes spell a company differently. Put the correct customer on the left and the other spellings on the right; uploads and the payment-days list then treat them as that customer. “Ltd / Limited” and “Pvt / Private” are already treated as the same.</p>
    <div className="mt-3 rounded-lg border border-[#e0ddd4]">
      <table className="w-full min-w-[640px]">
        <thead><tr><th className={`${th} w-[40%]`}>Customer (correct name)</th><th className={th}>Other names in Excel files</th><th className={`${th} w-24 text-right`}>&nbsp;</th></tr></thead>
        <tbody>
          <tr className="bg-[#fafaf7]">
            <td className={td}><CustomerPicker value={cust} onPick={setCust} /></td>
            <td className={td}><textarea rows={2} className={inp} value={text} onChange={(e) => setText(e.target.value)} placeholder="One name per line" /></td>
            <td className={`${td} text-right`}><button className={btnP} disabled={busy || !cust || !aliases.length} onClick={() => save(cust.id, [...existingFor(cust.id), ...aliases], 'Names mapped.').then(() => { setText(''); setCust(null); })}>Map</button></td>
          </tr>
          {info.suggestions.companies.map((g, i) => <tr key={`s${i}`} className="border-t border-[#e0ddd4] bg-[#fff8ea]">
            <td className={td}><span className="mr-1 rounded bg-[#f5deb3] px-1.5 py-0.5 text-[10px] font-semibold text-[#8a5a10]">SUGGESTED</span>{g[0].name}</td>
            <td className={td}><div className="flex flex-wrap gap-1">{g.slice(1).map((c) => <Chip key={c.id || c.name}>{c.name}</Chip>)}</div></td>
            <td className={`${td} text-right`}><button className={btn} disabled={busy || !g[0].id} onClick={() => save(g[0].id, [...existingFor(g[0].id), ...g.slice(1).map((c) => c.name)], 'Names mapped.')}>Accept</button></td></tr>)}
          {info.companies.map((c) => <tr key={c.customerId} className="border-t border-[#e0ddd4]">
            <td className={`${td} font-semibold text-gray-900`}>{c.customerName}</td>
            <td className={td}><div className="flex flex-wrap gap-1">{c.aliases.map((a) => <Chip key={a} disabled={busy} onRemove={() => save(c.customerId, c.aliases.filter((x) => x !== a), 'Name removed.')}>{a}</Chip>)}</div></td>
            <td className={td} />
          </tr>)}
        </tbody>
      </table>
    </div>

    {unmatched.total > 0 && <div className="mt-5">
      <h4 className="text-[12.5px] font-semibold text-gray-900">{unmatched.total} name(s) in the Average Payment Days list match no customer</h4>
      <p className="text-[11px] text-gray-500">Choose the customer each name belongs to, then press Map.</p>
      <div className="mt-2 rounded-lg border border-[#e0ddd4]">
        <table className="w-full min-w-[640px]"><thead><tr><th className={`${th} w-[40%]`}>Name in Excel</th><th className={th}>Is really customer</th><th className={`${th} w-24`} /></tr></thead>
          <tbody>{unmatched.names.slice(0, 30).map((n) => <UnmatchedRow key={n} name={n} busy={busy} existingFor={existingFor} save={save} />)}</tbody></table>
      </div>
      {unmatched.names.length > 30 && <p className="mt-1 text-[11px] text-gray-400">Showing 30 of {unmatched.names.length}. Map these and the next ones appear.</p>}
    </div>}
  </section>;
}

function UnmatchedRow({ name, busy, existingFor, save }) {
  const [c, setC] = useState(null);
  return <tr className="border-t border-[#e0ddd4]"><td className={td}>{name}</td><td className={td}><CustomerPicker value={c} onPick={setC} /></td>
    <td className={`${td} text-right`}><button className={btnP} disabled={busy || !c} onClick={() => save(c.id, [...existingFor(c.id), name], 'Name mapped.')}>Map</button></td></tr>;
}
