'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { salesApi } from './api';
import EntryEditor, { emptyLine } from './EntryEditor';
import EmailOffer from './EmailOffer';
import MyBoard from './MyBoard';
import MyFormats from './MyFormats';
import { mergeFormats, COLUMN_LABELS } from './defaultFormats';
import ProductInput from './ProductInput';
import ReviewDay from './ReviewDay';
import Meetings from './Meetings';
import { Modal, DetailsDialog, InstructionsDialog, btnGhost } from './Dialogs';
import { shortName, daysAgoText, shortDate } from './util';

const FILTERS = [
  ['all', 'All'], ['stars', '★ Stars first'], ['overdue', 'Overdue'], ['no15', 'No offer 15+ days'], ['no30', 'No offer 30+ days'],
];

/* Oldest last offer first; never offered at the very top. Ignored customers are never flagged. */
function sortForVisit(list, starsFirst = false) {
  return [...list].sort((a, b) => {
    // Stars first when the filter is active
    if (starsFirst) {
      if (a.is_star && !b.is_star) return -1;
      if (!a.is_star && b.is_star) return 1;
    }
    // Ignored customers always go to the bottom (they are "Never Offer")
    if (a.is_ignored && !b.is_ignored) return 1;
    if (!a.is_ignored && b.is_ignored) return -1;
    // "Never offered" customers (days_prev == null) go to the bottom of the non-ignored group
    // so the most overdue and oldest-last-offer come first.
    const da = a.days_prev == null ? -1 : a.days_prev;
    const db = b.days_prev == null ? -1 : b.days_prev;
    if (da !== db) return db - da;
    return a.name.localeCompare(b.name);
  });
}

export default function SalespersonView({ data, reload, onError, notify }) {
  const rules = data.rules;
  const todayOffers = data.offers_today || [];
  const offerOf = useMemo(() => Object.fromEntries(todayOffers.map((o) => [o.customer_id, o])), [todayOffers]);

  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [productQ, setProductQ] = useState('');
  const [colSort, setColSort] = useState({ key: null, dir: 'asc' });
  const [colFilters, setColFilters] = useState({});
  const [editing, setEditing] = useState(null);           // customer id with the sold editor open
  const [drafts, setDrafts] = useState(() => data.draft || {});
  const [busyId, setBusyId] = useState('');
  const [mailFor, setMailFor] = useState(null);
  const [detailsFor, setDetailsFor] = useState(null);
  const [showMyFormats, setShowMyFormats] = useState(false);
  const [showReview, setShowReview] = useState(false);
  const [withdrawFor, setWithdrawFor] = useState(null);
  const [showMeeting, setShowMeeting] = useState(false);
  const formats = useMemo(() => mergeFormats(data.format_rows || []), [data.format_rows]);
  const [showTarget, setShowTarget] = useState(true); // initial target popup; Enter or Start work dismisses it
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const undoStack = useRef([]);
  const [showIntro, setShowIntro] = useState(false);
  const [yCrossed, setYCrossed] = useState({});
  const searchRef = useRef(null);
  const [focusedCust, setFocusedCust] = useState(null);  // keyboard: highlighted customer id
  const [customerLocked, setCustomerLocked] = useState(false); // Enter locks a company before its actions are navigated
  const tableRef = useRef(null);
  const sortedDisplayRef = useRef([]);  // kept in sync so the keydown handler can read it without being in its dep array
  const draftTimer = useRef(null);
  const undoRef = useRef(null);

  // Unsaved sold editors survive a reload: the server keeps them as a draft.
  useEffect(() => {
    clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => {
      salesApi('/draft', { method: 'PUT', body: { data: drafts } }).catch(() => {});
    }, 800);
    return () => clearTimeout(draftTimer.current);
  }, [drafts]);

  // A saved draft is kept, but the Sold box opens only when Sold is pressed.

  useEffect(() => {
    function onKey(e) {
      const tag = (e.target.tagName || '').toLowerCase();
      const typing = ['input', 'textarea', 'select'].includes(tag) || e.target.isContentEditable;
      if (!typing && e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      if (!typing && (e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); undoRef.current?.(); }
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S') && !mailFor && !detailsFor) {
        e.preventDefault(); setShowReview(true);
      }
      // After searching, Tab moves through matching customers before entering that customer's actions.
      if (e.target === searchRef.current && e.key === 'Tab' && !mailFor && !detailsFor && !editing) {
        const list = sortedDisplayRef.current;
        if (list.length) {
          e.preventDefault();
          const idx = list.findIndex((c) => c.id === focusedCust);
          const next = e.shiftKey ? (idx <= 0 ? list.length - 1 : idx - 1) : (idx < 0 || idx >= list.length - 1 ? 0 : idx + 1);
          const nextId = list[next]?.id;
          setFocusedCust(nextId);
          requestAnimationFrame(() => { const row = document.getElementById(`cust-${nextId}`); row?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); row?.focus(); });
        }
      }
      // ↑/↓ or Tab/Shift+Tab: navigate customer rows; when a customer is focused, Tab cycles Email→Sold→Edit
      if (!typing && !mailFor && !detailsFor && !editing) {
        const list = sortedDisplayRef.current;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (!list.length) return;
          e.preventDefault();
          const idx = list.findIndex((c) => c.id === focusedCust);
          const next = e.key === 'ArrowUp' ? Math.max(0, idx - 1) : Math.min(list.length - 1, idx < 0 ? 0 : idx + 1);
          const nextId = list[next]?.id;
          setFocusedCust(nextId);
          setCustomerLocked(false);
          const row = document.getElementById(`cust-${nextId}`);
          row?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          row?.focus();
        }
        // Tab when a customer is focused: cycle through Email → Sold → Edit and back; Tab with no focus moves rows
        if (e.key === 'Tab') {
          if (!focusedCust) {
            if (!list.length) return;
            e.preventDefault();
            const nextId = e.shiftKey ? list[list.length - 1]?.id : list[0]?.id;
            setFocusedCust(nextId);
            document.getElementById(`cust-${nextId}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          } else if (!customerLocked && document.activeElement?.id === `cust-${focusedCust}`) {
            // Before Enter locks a company, Tab continues through the matching customer rows.
            e.preventDefault();
            const idx = list.findIndex((c) => c.id === focusedCust);
            const next = e.shiftKey ? (idx <= 0 ? list.length - 1 : idx - 1) : (idx >= list.length - 1 ? 0 : idx + 1);
            const nextId = list[next]?.id;
            setFocusedCust(nextId);
            const row = document.getElementById(`cust-${nextId}`);
            row?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            row?.focus();
          } else {
            // After Enter locks the company, Tab cycles Email→Sold→Edit within that company.
            const sections = [`email-btn-${focusedCust}`, `sold-btn-${focusedCust}`, `edit-btn-${focusedCust}`];
            const active = document.activeElement?.id;
            const ci = sections.indexOf(active);
            if (ci >= 0 || sections.some((id) => document.getElementById(id))) {
              e.preventDefault();
              const next = e.shiftKey ? (ci <= 0 ? sections.length - 1 : ci - 1) : (ci >= sections.length - 1 ? 0 : ci + 1);
              document.getElementById(sections[next])?.focus();
            }
          }
        }
        // Enter: on focused customer open Email; on Email btn open email; on Sold btn open sold; on Edit btn open details
        if (e.key === 'Enter') {
          const active = document.activeElement?.id;
          if (active === `cust-${focusedCust}`) { e.preventDefault(); setCustomerLocked(true); document.getElementById(`email-btn-${focusedCust}`)?.focus(); }
          else if (active === `email-btn-${focusedCust}`) { e.preventDefault(); setMailFor(focusedCust); }
          else if (active === `sold-btn-${focusedCust}`) { e.preventDefault(); const c = list.find((x) => x.id === focusedCust); if (c) openSoldRef.current?.(c); }
          else if (active === `edit-btn-${focusedCust}`) { e.preventDefault(); setDetailsFor(focusedCust); }
          else if (focusedCust) { e.preventDefault(); setMailFor(focusedCust); }
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mailFor, detailsFor, editing, focusedCust]); // openSold read via inline call, stable because it only uses state setters

  const customers = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = data.customers.filter((c) => {
      if (!q) return true;
      if (c.name.toLowerCase().includes(q) || (c.owner || '').toLowerCase().includes(q)) return true;
      // Also match by product: check if query matches any product name/code, then filter by customers who buy it
      const matchedProductNames = (data.products || []).filter((x) => x.name.toLowerCase().includes(q) || (x.code || '').toLowerCase() === q).map((x) => x.name.toLowerCase());
      if (matchedProductNames.length) return [...(c.bought || []), ...(c.sold_products || [])].some((x) => matchedProductNames.includes(String(x).toLowerCase()));
      return false;
    });
    if (filter === 'overdue') list = list.filter((c) => c.overdue_offer && !c.offered_today);
    if (filter === 'no15') list = list.filter((c) => !c.is_ignored && (c.days_offer === null || c.days_offer >= 15));
    if (filter === 'no30') list = list.filter((c) => !c.is_ignored && (c.days_offer === null || c.days_offer >= 30));
    return sortForVisit(list, filter === 'stars');
  }, [data.customers, data.products, search, filter]);

  const offeredCount = data.customers.filter((c) => c.offered_today).length;
  const confirmed = !!data.day_confirmed;
  const soldCount = todayOffers.filter((o) => o.sold).length;
  const todayValue = todayOffers.reduce((t, o) => t + (o.value_crore || 0), 0);
  const overdueCount = data.customers.filter((c) => c.overdue_offer && !c.offered_today).length;

  async function saveEntry(c, lines, offered = true) {
    setBusyId(c.id);
    try {
      const before = offerOf[c.id];
      undoStack.current.push({ cid: c.id, name: c.name, was: !!before, lines: before?.lines || [] });
      await salesApi('/entries', { method: 'POST', body: {
        customer_id: c.id, offered, lines: lines.map(cleanLine), note: '',
      } });
      setDrafts((d) => { const { [c.id]: _gone, ...rest } = d; return rest; });
      setEditing(null);
      await reload();
    } catch (e) { onError(e.message); } finally { setBusyId(''); }
  }

  async function toggleOffered(c, on) {
    const entry = offerOf[c.id];
    if (!on && entry?.sold) {
      if (!window.confirm(`Remove the offer and the sold lines for ${shortName(c.name)} today?`)) return;
    }
    setBusyId(c.id);
    try {
      undoStack.current.push({ cid: c.id, name: c.name, was: !!entry, lines: entry?.lines || [] });
      await salesApi('/entries', { method: 'POST', body: { customer_id: c.id, offered: on, lines: on && entry?.sold ? entry.lines : [] } });
      await reload();
    } catch (e) { undoStack.current.pop(); onError(e.message); } finally { setBusyId(''); }
  }

  async function undo() {
    const last = undoStack.current.pop();
    if (!last) { notify('Nothing to undo.'); return; }
    setBusyId(last.cid);
    try {
      await salesApi('/entries', { method: 'POST', body: { customer_id: last.cid, offered: last.was, lines: last.lines.map(cleanLine) } });
      notify(`Undone: ${shortName(last.name)}`);
      await reload();
    } catch (e) { onError(e.message); } finally { setBusyId(''); }
  }
  undoRef.current = undo;

  async function setDeal(c, deal_type) {
    try { await salesApi(`/customers/${c.id}/deal-type`, { method: 'POST', body: { deal_type } }); await reload(); } catch (e) { onError(e.message); }
  }

  async function toggleStar(c) {
    const next = !c.is_star;
    try {
      await salesApi(`/customers/${c.id}/star`, { method: 'POST', body: { star: next } });
      notify(next ? `★ ${c.name.split(' ')[0]} marked as star` : `☆ Star removed from ${c.name.split(' ')[0]}`);
      await reload();
    } catch (e) { onError(e.message); }
  }

  const openSoldRef = useRef(null);
  function openSold(c) {
    const entry = offerOf[c.id];
    const lines = drafts[c.id]?.lines || (entry?.sold ? entry.lines.map(toEditable) : [emptyLine()]);
    setDrafts((d) => ({ ...d, [c.id]: { lines } }));
    setEditing(c.id);
  }
  openSoldRef.current = openSold;  // keep ref in sync

  function cancelEditor(c) {
    setDrafts((d) => { const { [c.id]: _gone, ...rest } = d; return rest; });
    setEditing(null);
  }

  const editCustomer = editing ? data.customers.find((c) => c.id === editing) : null;
  const yday = data.offered_yesterday || { date: null, rows: [] };
  const isCrossed = (r) => (r.customer_id in yCrossed ? yCrossed[r.customer_id] : r.crossed);
  async function toggleCross(r) {
    const next = !isCrossed(r);
    setYCrossed((m) => ({ ...m, [r.customer_id]: next }));
    try { await salesApi('/yesterday/dismiss', { method: 'POST', body: { customer_id: r.customer_id, entry_date: yday.date, dismissed: next } }); }
    catch (e) { setYCrossed((m) => ({ ...m, [r.customer_id]: !next })); onError(e.message); }
  }

  async function dismissIntro(permanent) {
    setShowIntro(false);
    if (permanent) { try { await salesApi('/prefs', { method: 'PUT', body: { hide_intro: true } }); } catch { /* keep going */ } }
  }

  function jumpTo(cid) {
    document.getElementById(`cust-${cid}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  const mailCustomer = mailFor ? data.customers.find((c) => c.id === mailFor) : null;
  const withdrawCustomer = withdrawFor ? data.customers.find((c) => c.id === withdrawFor.id) : null;
  const withdrawEvent = withdrawCustomer ? (offerOf[withdrawCustomer.id]?.events || []).find((e) => String(e.id) === String(withdrawFor.eventId)) || null : null;
  const detailsCustomer = detailsFor ? data.customers.find((c) => c.id === detailsFor) : null;

  const sortedDisplayCustomers = (() => {
    let displayList = [...customers];
    if (colFilters.customer) displayList = displayList.filter(c => c.name.toLowerCase().includes(colFilters.customer.toLowerCase()));
    if (colSort.key) {
      displayList.sort((a, b) => {
        let va = a[colSort.key], vb = b[colSort.key];
        if (colSort.key === 'status') { va = offerOf[a.id]?.sold ? 2 : offerOf[a.id] ? 1 : 0; vb = offerOf[b.id]?.sold ? 2 : offerOf[b.id] ? 1 : 0; }
        if (va == null) va = colSort.dir === 'asc' ? Infinity : -Infinity;
        if (vb == null) vb = colSort.dir === 'asc' ? Infinity : -Infinity;
        if (typeof va === 'string') return colSort.dir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
        return colSort.dir === 'asc' ? (va > vb ? 1 : va < vb ? -1 : 0) : (va < vb ? 1 : va > vb ? -1 : 0);
      });
    }
    return displayList;
  })();
  sortedDisplayRef.current = sortedDisplayCustomers;  // keep ref in sync for the keydown handler

  return (
    <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[#e4e9f1] bg-white p-4">
          <div>
            {confirmed && <div className="text-sm text-[#1f8a5b]">✓ Today's entry is saved</div>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="rounded-[10px] bg-[#315bd6] px-3 py-2 text-sm font-semibold text-white hover:bg-[#2748ad]" onClick={() => setShowTarget(true)}>Targets</button>
            <button className={btnGhost} onClick={() => setShowIntro(true)}>Instructions</button>
            <button className={btnGhost} onClick={() => setShowMyFormats(true)}>My formats</button>
            <button className="rounded-[10px] bg-[#1f8a5b] px-3 py-2 text-sm font-semibold text-white hover:bg-[#187049]" onClick={() => setShowReview(true)}>Review the Day</button>
            <button className={btnGhost} onClick={() => setShowMeeting(true)}>Meetings</button>
          </div>
        </div>

        <div className="relative flex gap-0 items-start">
        {/* Collapsible right sidebar toggle button */}
        {!rightPanelOpen && <button onClick={() => setRightPanelOpen(true)} title="Open offers panel" aria-label="Open offers panel"
          className="fixed right-0 top-1/3 z-30 flex h-16 w-5 items-center justify-center rounded-l-lg border border-r-0 border-[#c8d0e0] bg-white shadow-md text-[#4c5a71] hover:bg-[#f4f7ff] transition-colors" style={{top:'33vh'}}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M8 2L4 6l4 4"/></svg>
        </button>}
        <div className="flex min-w-0 flex-1 flex-col gap-4" style={{ marginRight: rightPanelOpen ? '260px' : '20px', transition: 'margin-right 0.2s' }}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9aa5b5] pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
            <input ref={searchRef} value={search} onChange={(e) => { setSearch(e.target.value); setFocusedCust(null); setCustomerLocked(false); }} placeholder="Search customers or products (press /)" aria-label="Search customers or products"
              className="w-full rounded-[10px] border border-[#e4e9f1] bg-white pl-9 pr-8 py-2 text-sm" />
            {search && <button onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#9aa5b5] hover:text-[#4c5a71]" aria-label="Clear search">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/></svg>
            </button>}
          </div>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter">
            {FILTERS.map(([k, l]) => (
              <button key={k} onClick={() => setFilter(k)} className={`rounded-full px-3 py-1.5 text-xs ${filter === k ? 'bg-[#315bd6] text-white' : 'border border-[#e4e9f1] text-[#4c5a71]'}`}>{l}</button>
            ))}
          </div>
        <div className="overflow-x-auto rounded-[14px] border border-[#e4e9f1] bg-white w-full">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] tracking-wide text-[#77839a]">
              <tr>
                <th className="px-3 py-2 !text-left cursor-pointer select-none" onClick={() => setColSort(cs => cs.key === 'name' ? { key: 'name', dir: cs.dir === 'asc' ? 'desc' : 'asc' } : { key: 'name', dir: 'asc' })}>
                  Customer {colSort.key === 'name' ? (colSort.dir === 'asc' ? '↑' : '↓') : <span className="text-[#c0c8d8]">↕</span>}
                  {colFilters.customer && <span className="ml-1 rounded bg-[#315bd6] px-1 text-white text-[8px]">filtered</span>}
                  <span className="ml-2 inline-flex items-center gap-1" onClick={e => e.stopPropagation()}>
                    <input className="w-24 rounded border border-[#c8d0e0] bg-white px-1.5 py-0.5 text-[10px] font-normal normal-case tracking-normal text-gray-700 placeholder:text-gray-400 focus:outline-none focus:border-[#315bd6]" placeholder="Filter…" aria-label="Filter companies by name" value={colFilters.customer || ''} onChange={e => setColFilters(f => ({...f, customer: e.target.value}))} />
                    {!!colFilters.customer && <button type="button" onClick={() => setColFilters(f => ({ ...f, customer: '' }))} className="inline-flex h-5 w-5 items-center justify-center rounded text-[13px] leading-none text-[#9aa5b5] hover:bg-[#eef2f8] hover:text-[#4c5a71]" aria-label="Clear company filter" title="Clear filter">×</button>}
                  </span>
                </th>
                <th className="px-3 py-2 text-right cursor-pointer select-none" onClick={() => setColSort(cs => cs.key === 'days_offer' ? { key: 'days_offer', dir: cs.dir === 'asc' ? 'desc' : 'asc' } : { key: 'days_offer', dir: 'asc' })}>
                  Last offer {colSort.key === 'days_offer' ? (colSort.dir === 'asc' ? '↑' : '↓') : <span className="text-[#c0c8d8]">↕</span>}
                </th>
                <th className="px-3 py-2 text-center">Email</th>
                <th className="px-3 py-2 text-center cursor-pointer select-none" onClick={() => setColSort(cs => cs.key === 'status' ? { key: 'status', dir: cs.dir === 'asc' ? 'desc' : 'asc' } : { key: 'status', dir: 'asc' })}>
                  Sold {colSort.key === 'status' ? (colSort.dir === 'asc' ? '↑' : '↓') : <span className="text-[#c0c8d8]">↕</span>}
                </th>
                <th className="px-3 py-2 text-center">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f0f2f6]">
              {sortedDisplayCustomers.map((c) => {
                const entry = offerOf[c.id];
                const isRed = c.overdue_offer && !c.offered_today;
                const busy = busyId === c.id;
                return (
                  <CustomerRow key={c.id} c={c} entry={entry} isRed={isRed} busy={busy}
                    focused={focusedCust === c.id}
                    onClick={() => setFocusedCust(c.id)}
                    editing={editing === c.id} draftLines={drafts[c.id]?.lines}
                    onOffered={(on) => toggleOffered(c, on)}
                    onSold={() => openSold(c)}
                    onEmail={() => { setFocusedCust(c.id); setMailFor(c.id); }}
                    onDetails={() => setDetailsFor(c.id)}
                    onWithdraw={(eventId) => setWithdrawFor({ id: c.id, eventId })}
                    onStar={() => toggleStar(c)}
                    onDeal={(k) => setDeal(c, k)} formats={formats}
                    onEditorChange={(lines) => setDrafts((d) => ({ ...d, [c.id]: { lines } }))}
                    onSave={(lines) => saveEntry(c, lines)}
                    onCancel={() => cancelEditor(c)}
                    products={data.products}
                    savingEditor={busyId === c.id} />
                );
              })}
              {!customers.length && <tr><td colSpan={5} className="px-4 py-10 text-center text-sm text-[#77839a]">No customers match.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-[#77839a]">Box before the name: empty = not offered, blue ✓ = offer sent (email copied or downloaded), green ✓ with a green row = sold. Red row = not offered within the limit, white = not active in the Customer Master. Offer limit: {rules.offer_days} days (stars {rules.offer_days_star}). Ctrl + Z undoes the last tick.</p>

        </div>
        {/* Collapsible right sidebar */}
        <div className="fixed right-0 z-20 flex flex-col border-l border-[#e4e9f1] bg-white shadow-lg transition-all duration-200"
          style={{ width: rightPanelOpen ? '256px' : '0', overflow: 'hidden', top: 0, bottom: 0 }}
          aria-label="Offers sidebar">
          <div className="flex h-full w-[256px] flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-between border-b border-[#e4e9f1] px-3 py-2.5">
              <span className="text-[11px] font-extrabold uppercase tracking-[.08em] text-[#5676cb]">Offers Panel</span>
              <button onClick={() => setRightPanelOpen(false)} className="rounded p-1 text-[#77839a] hover:bg-[#f4f7ff]" aria-label="Close panel">
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 1l12 12M13 1L1 13"/></svg>
              </button>
            </div>
            <aside className="shrink-0 border-b border-[#e4e9f1] p-3" aria-label="Offered today">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-[12px] font-semibold text-[#1b2943]">Offered today</h3>
                <span className="rounded-full bg-[#315bd6] px-2 py-0.5 text-xs font-bold text-white">{todayOffers.length}</span>
              </div>
              {todayOffers.length ? (
                <ol className="max-h-[36vh] list-inside list-decimal space-y-1 overflow-auto text-[12px] text-[#1b2943]">
                  {todayOffers.map((o) => (
                    <li key={o.id}><button className="text-left hover:underline" onClick={() => jumpTo(o.customer_id)}>{o.customer}</button>
                      {o.sold && <span className="ml-1 rounded bg-[#e3f5ec] px-1 text-[10px] font-semibold text-[#1f8a5b]">SOLD</span>}</li>
                  ))}
                </ol>
              ) : <p className="text-[12px] text-[#77839a]">No offers yet today.</p>}
            </aside>
            <aside className="flex-1 overflow-hidden p-3" aria-label="Offered yesterday, not accepted">
              <div className="mb-1 flex items-center justify-between gap-2">
                <h3 className="text-[12px] font-semibold text-[#1b2943]">Offered {yday.date ? `on ${shortDate(yday.date)}` : 'yesterday'}</h3>
                <span className="rounded-full bg-[#e8a33d] px-2 py-0.5 text-xs font-bold text-white">{yday.rows.filter((r) => !isCrossed(r) && !offerOf[r.customer_id]?.sold).length}</span>
              </div>
              <p className="mb-2 text-[10px] text-[#77839a]">No sale yet. Press ✕ to cross out.</p>
              {yday.rows.length ? (
                <ul className="max-h-[32vh] space-y-1 overflow-auto text-[12px]">
                  {yday.rows.filter((r) => !offerOf[r.customer_id]?.sold).map((r) => (
                    <li key={r.customer_id} className="flex items-center justify-between gap-2">
                      <button className={`min-w-0 truncate text-left hover:underline ${isCrossed(r) ? 'text-[#a0aabb] line-through' : 'text-[#1b2943]'}`} onClick={() => jumpTo(r.customer_id)}>{r.customer}</button>
                      <button onClick={() => toggleCross(r)} className="shrink-0 rounded px-1.5 text-xs text-[#77839a] hover:bg-[#f1f2f5]"
                        aria-label={`${isCrossed(r) ? 'Bring back' : 'Cross out'} ${r.customer}`} title={isCrossed(r) ? 'Bring back' : 'Cross out'}>{isCrossed(r) ? '↺' : '✕'}</button>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-[12px] text-[#77839a]">Nothing pending.</p>}
            </aside>
          </div>
        </div>
        </div>
      {showIntro && <InstructionsDialog onClose={() => dismissIntro(false)} onPermanent={() => dismissIntro(true)} />}
      {showMyFormats && <MyFormats formats={formats} onClose={() => setShowMyFormats(false)} onError={onError} notify={notify} reload={reload} />}
      {showReview && <ReviewDay offers={todayOffers} me={data.me} serverLead={data.report_lead} today={data.today} scorecard={data.scorecard} target={data.target} companyAverage={data.company_average}
        onClose={() => setShowReview(false)} onError={onError} onEdited={() => reload()} onOpenTargets={() => setShowTarget(true)}
        onConfirmed={() => { setShowReview(false); notify('Today is saved. Thank you.'); reload(); }} />}
      {editCustomer && (
        <Modal title={`Sold · ${shortName(editCustomer.name)}`} onClose={() => setEditing(null)} width="max-w-[760px]">
          <EntryEditor customerName={editCustomer.name} lines={drafts[editCustomer.id]?.lines || [emptyLine()]} note="" products={data.products} busy={busyId === editCustomer.id}
            onChange={({ lines }) => setDrafts((d) => ({ ...d, [editCustomer.id]: { lines } }))}
            onSave={() => saveEntry(editCustomer, drafts[editCustomer.id]?.lines || [emptyLine()])}
            onCancel={() => cancelEditor(editCustomer)} />
        </Modal>
      )}
      {mailCustomer && (
        <EmailOffer customer={mailCustomer} offer={offerOf[mailCustomer.id]} tpl={data.template} user={data.me} products={data.products} formats={formats} columns={COLUMN_LABELS}
          onClose={() => setMailFor(null)} onError={onError}
          onCustomerChanged={() => reload()}
          onMarked={() => { setMailFor(null); notify(`Offered: ${shortName(mailCustomer.name)}`); reload(); }} />
      )}
      {showTarget && <MyBoard data={data} offeredCount={offeredCount} soldCount={soldCount} todayValue={todayValue} onClose={() => { setShowTarget(false); setTimeout(() => searchRef.current?.focus(), 50); }} />}
      {withdrawCustomer && (
        <EmailOffer withdraw customer={withdrawCustomer} eventId={withdrawEvent?.id ?? null} eventItems={withdrawEvent?.items || null} offer={offerOf[withdrawCustomer.id]} tpl={data.template} user={data.me} products={data.products} formats={formats} columns={COLUMN_LABELS}
          onClose={() => setWithdrawFor(null)} onError={onError} onCustomerChanged={() => reload()}
          onMarked={() => { setWithdrawFor(null); notify(`Offer withdrawn: ${shortName(withdrawCustomer.name)}`); reload(); }} />
      )}
      {showMeeting && <Modal title="Meetings" onClose={() => setShowMeeting(false)} width="max-w-5xl"><Meetings data={data} onError={onError} notify={notify} reload={reload} /></Modal>}
      {detailsCustomer && (
        <DetailsDialog customer={detailsCustomer} onClose={() => setDetailsFor(null)} onError={onError}
          onSaved={() => { setDetailsFor(null); notify('Saved to customer.'); reload(); }} />
      )}
    </div>
    </div>
  );
}

function toEditable(l) {
  return { product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '', deliver: l.deliver || '', pay: l.pay || '', freight: l.freight || '', notes: l.notes || '' };
}

function cleanLine(l) {
  return { product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '', deliver: l.deliver || '', pay: l.pay || '', freight: l.freight || '', notes: l.notes || '' };
}

function CustomerRow({ c, entry, isRed, busy, editing, draftLines, onOffered, onSold, onEmail, onDetails, onWithdraw, onDeal, onStar, formats, onEditorChange, onSave, onCancel, products, savingEditor, focused, onClick }) {
  const sold = !!entry?.sold;
  return (
    <>
      <tr id={`cust-${c.id}`} tabIndex={-1} onClick={onClick} className={`align-middle cursor-pointer focus:outline-none ${focused ? 'ring-2 ring-inset ring-[#315bd6]' : ''} ${sold ? 'bg-[#dcf3e5]' : entry ? 'bg-[#e8f0ff]' : c.active === false ? 'bg-white' : 'bg-[#fdeaea]'}`}>
        <td className="px-3 py-2">
          <div className="flex items-start gap-2.5">
            <span role="img" aria-label={sold ? 'Sold today' : entry ? 'Offered today' : 'Not offered yet'} title={sold ? 'Sold today' : entry ? 'Offered today' : 'Not offered yet'}
              className={`mt-0.5 inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border-2 text-[12px] font-bold leading-none text-white ${sold ? 'border-[#1f8a5b] bg-[#1f8a5b]' : entry ? 'border-[#2563eb] bg-[#2563eb]' : 'border-[#b9c2d3] bg-white'}`}>{entry ? '✓' : ''}</span>
            <div className="min-w-0">
          <div className="font-medium text-[#1b2943] flex items-center gap-1.5">{c.name} {c.active === false && <span className="ml-1 rounded-full border border-[#d5d9e2] bg-[#f3f4f7] px-1.5 py-0.5 align-middle text-[10px] font-normal text-[#77839a]" title="Not active in the Customer Master">Not active</span>}
              <button onClick={(e) => { e.stopPropagation(); onStar(); }} aria-label={c.is_star ? 'Remove star' : 'Mark as star'} title={c.is_star ? 'Remove star' : 'Mark as priority star'}
                className={`text-[14px] leading-none transition-colors ${c.is_star ? 'text-amber-400 hover:text-amber-200' : 'text-[#c8d0de] hover:text-amber-400'}`}>{c.is_star ? '★' : '☆'}</button>
              {(entry?.events || []).length > 1 && <span className="rounded-full bg-[#dbe7ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#2563eb]" title="Offered more than once today">{entry.events.length} offers</span>}</div>
          {(c.bought || []).length > 0 && <div className="text-[9px] italic leading-3 text-[#8a96aa]">{c.bought.slice(0, 3).join(' · ')}</div>}
            </div>
          </div>
        </td>
        <td className="px-3 py-2 text-right tabular-nums">{daysAgoText(c.days_offer)}{c.last_offer && c.days_offer !== null && c.days_offer > 0 && <div className="text-xs text-[#9aa5b5]">{shortDate(c.last_offer)}</div>}</td>
        <td className="px-3 py-2 text-center">
          <button id={`email-btn-${c.id}`} className={`rounded-[9px] border px-2 py-1 text-sm ${!c.email_to ? 'opacity-60' : ''}`} onClick={onEmail} aria-label={`Email offer to ${c.name}`} title="Email offer (Enter)">✉</button>
          {entry && (
            <div className="mt-1 flex flex-col items-center gap-1">
              <select aria-label={`Type of deal for ${c.name}`} value={entry.quote?.deal_type || ''} onChange={(e) => e.target.value && onDeal(e.target.value)}
                className="rounded border border-[#e4e9f1] bg-white px-1 py-0.5 text-[11px] text-[#4c5a71]">
                <option value="">Deal type…</option>
                {formats.filter((f) => f.kind === 'offer').map((d) => <option key={d.key} value={d.key}>{d.name}</option>)}
              </select>
              {(entry.events || []).map((ev) => {
                const what = (ev.items || []).map((i) => i.product).filter(Boolean).slice(0, 2).join(', ');
                const fmt = formats.find((f) => f.key === ev.deal_type)?.name;
                return (
                  <div key={ev.id} className="flex max-w-[190px] items-center gap-1.5 text-[10.5px] leading-3 text-[#4c5a71]">
                    <span className="truncate" title={ev.subject || ''}>{ev.sent_at}{fmt ? ` · ${fmt}` : ''}{what ? ` · ${what}` : ''}</span>
                    <button disabled={busy} onClick={() => onWithdraw(ev.id)} className="shrink-0 text-[#c0392b] underline" aria-label={`Withdraw the ${ev.sent_at} offer to ${c.name}`}>Withdraw</button>
                  </div>
                );
              })}
              {!(entry.events || []).length && !entry.sold && <button disabled={busy} onClick={() => onWithdraw(null)} className="text-[11px] text-[#c0392b] underline">Withdraw offer</button>}
            </div>
          )}
        </td>
        <td className="px-3 py-2 text-center">
          <button disabled={busy} onClick={onSold} aria-label={`Sold ${c.name}`}
            id={`sold-btn-${c.id}`} className={`rounded-[9px] px-2.5 py-1 text-xs ${sold ? 'bg-[#1f8a5b] text-white' : 'border border-[#e4e9f1] text-[#4c5a71]'}`}>
            {sold ? '✓ Sold' : 'Sold'}
          </button>
        </td>
        <td className="px-3 py-2 text-center"><button id={`edit-btn-${c.id}`} onClick={onDetails} className="rounded-[9px] border px-2 py-1 text-xs border-[#315bd6] text-[#315bd6]">Edit</button></td>
      </tr>
    </>
  );
}

function Brief({ label, value, of, done }) {
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wide text-[#77839a]">{label}</div>
      <div className={`text-2xl font-bold ${done ? 'text-[#1f8a5b]' : 'text-[#1b2943]'}`}>{value}{of != null && <span className="text-sm font-medium text-[#77839a]"> / {of}</span>}</div>
    </div>
  );
}
