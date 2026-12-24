'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { salesApi } from './api';
import SalespersonView from './SalespersonView';
import AdminView from './AdminView';

export default function SalesPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tick, setTick] = useState(0);             // bumped when something changes, so the admin tables fetch again
  const [liveAt, setLiveAt] = useState('');
  // A Super Admin can also work the day's offers on any customer.
  const [entryMode, setEntryMode] = useState(() => { try { return localStorage.getItem('sales-entry-mode') === '1'; } catch { return false; } });
  const switchMode = () => setEntryMode((v) => { const n = !v; try { localStorage.setItem('sales-entry-mode', n ? '1' : '0'); } catch { /* ignore */ } return n; });
  const seen = useRef(null);

  const load = useCallback(async () => {
    try {
      setData(await salesApi('/boot'));
      setError('');
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Admin screens follow the salespeople live: a cheap fingerprint is asked for every 5 seconds (only while the tab is in view) and
  // the tables reload only when it changes. A salesperson ticking or unticking Offered shows up here within seconds.
  const isAdmin = !!data?.is_admin;
  useEffect(() => {
    if (!isAdmin) return undefined;
    let alive = true;
    const check = async () => {
      if (document.hidden) return;
      try {
        const p = await salesApi('/admin/pulse');
        if (!alive) return;
        setLiveAt(p.now);
        if (seen.current !== null && p.version !== seen.current) { setTick((n) => n + 1); load(); }
        seen.current = p.version;
      } catch { /* the next check tries again */ }
    };
    check();
    const id = setInterval(check, 5000);
    document.addEventListener('visibilitychange', check);
    return () => { alive = false; clearInterval(id); document.removeEventListener('visibilitychange', check); };
  }, [isAdmin, load]);

  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(''), 3500);
    return () => clearTimeout(t);
  }, [notice]);

  if (loading) return <div className="p-6 text-sm text-[#77839a]">Loading Sales Tab…</div>;
  if (error && !data) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <div className="rounded-[14px] border border-[#f0c9c9] bg-[#fdf1f1] p-4 text-sm text-[#a23f3f]">{error}</div>
        <button className="mt-3 rounded-[10px] border px-4 py-2 border-[#e2e8f0]" onClick={() => { setLoading(true); load(); }}>Try again</button>
      </div>
    );
  }

  const canEnter = data.me.role === 'super_admin' || data.me.sells;
  const roleLabel = data.me.role === 'super_admin' ? 'Super admin' : data.me.role === 'admin' ? 'Admin' : 'Salesperson';
  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-end gap-2">
          {data.is_admin && <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[#1f8a5b]" title="Checked every 5 seconds"><i className="inline-block h-2 w-2 rounded-full bg-[#1f8a5b]" />Live{liveAt ? ` · ${liveAt}` : ''}</span>}
          {canEnter && <button onClick={switchMode} className="rounded-[9px] border border-[#315bd6] bg-[#f4f7ff] px-3.5 py-2 text-[11.5px] font-semibold text-[#315bd6] hover:bg-[#e8eefc]">{entryMode ? 'Admin view' : 'Offer entry (all customers)'}</button>}
      </div>

      {error && <div role="alert" className="rounded-[10px] border border-[#f0c9c9] bg-[#fdf1f1] p-3 text-[12px] text-[#a23f3f]">{error}</div>}
      {notice && <div role="status" className="fixed bottom-4 right-4 z-50 rounded-[10px] bg-[#1b2943] px-4 py-2 text-[12px] text-white shadow-lg">{notice}</div>}

      {data.is_admin && !(entryMode && canEnter) ? (
        <AdminView data={data} reload={load} onError={setError} notify={setNotice} tick={tick} />
      ) : (
        <SalespersonView data={data} reload={load} onError={setError} notify={setNotice} />
      )}
    </div>
  );
}
