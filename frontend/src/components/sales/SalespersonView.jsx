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
import { Modal, DetailsDialog, InstructionsDialog, btnGhost, btnPrimary, inputCls } from './Dialogs';
import { shortName, daysAgoText, shortDate } from './util';

const FILTERS = [
  ['all', 'All'], ['overdue', 'Overdue'], ['no15', 'No offer 15+ days'], ['no30', 'No offer 30+ days'],
];

const SORTS = [['time', 'Last offer'], ['stars', '★ Stars']];
const STAR_LEVELS = { 3: 'Very important', 2: 'Less important', 1: 'Not important' };
const UNASSIGNED_KEY = 'sales-show-unassigned';
const VIEW_KEY = 'sales-list-view';
const NO_COL_SORT = { key: null, dir: 'asc' };

// What the salesperson last chose for the customer list, kept on this device for each login until they change it.
function readView(key) {
  let v = {};
  try { v = JSON.parse(localStorage.getItem(key)) || {}; } catch { /* nothing saved, or storage is blocked */ }
  return {
    filter: FILTERS.some(([k]) => k === v.filter) ? v.filter : 'all',
    search: typeof v.search === 'string' ? v.search : '',
    sortBy: SORTS.some(([k]) => k === v.sortBy) ? v.sortBy : 'time',
    colSort: ['name', 'days_offer', 'status'].includes(v.colSort?.key) ? { key: v.colSort.key, dir: v.colSort.dir === 'desc' ? 'desc' : 'asc' } : NO_COL_SORT,
  };
}

/* One, two or three stars, three stacked as a pyramid; each level has its own shade. */
const STAR_PATH = 'M0,-6 L1.76,-2.43 L5.71,-1.85 L2.85,0.93 L3.53,4.85 L0,3 L-3.53,4.85 L-2.85,0.93 L-5.71,-1.85 L-1.76,-2.43 Z';
const STAR_ICONS = {
  1: { color: '#fcc419', at: [[14, 12]] },
  2: { color: '#fd8c00', at: [[7.5, 12], [20.5, 12]] },
  3: { color: '#e8590c', at: [[14, 6.5], [7.5, 17], [20.5, 17]] },
};

function StarCluster({ level }) {
  const { color, at } = STAR_ICONS[level];
  return (
    <svg width="32" height="27" viewBox="0 0 28 24" aria-hidden="true" fill={color} stroke={color} strokeWidth="1.2" strokeLinejoin="round">
      {at.map(([x, y]) => <path key={`${x}-${y}`} d={STAR_PATH} transform={`translate(${x} ${y})`} />)}
    </svg>
  );
}

/* Never offered first, then the oldest offer, with the most recently offered last. "Stars" groups 3, 2, 1 and keeps that time order
   inside each group. Ignored customers always go to the bottom. */
function sortForVisit(list, byStars = false) {
  const age = (c) => (c.days_offer == null ? Infinity : c.days_offer);
  return [...list].sort((a, b) => {
    if (a.is_ignored !== b.is_ignored) return a.is_ignored ? 1 : -1;
    if (byStars && a.priority !== b.priority) return b.priority - a.priority;
    if (age(a) !== age(b)) return age(a) > age(b) ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export default function SalespersonView({ data, reload, onError, notify }) {
  const rules = data.rules;
  const todayOffers = data.offers_today || [];
  const offerOf = useMemo(() => Object.fromEntries(todayOffers.map((o) => [o.customer_id, o])), [todayOffers]);

  const viewKey = `${VIEW_KEY}:${data.me.id}`;
  const [saved] = useState(() => readView(viewKey));
  const [filter, setFilter] = useState(saved.filter);
  const [search, setSearch] = useState(saved.search);
  const [productQ, setProductQ] = useState('');
  const [colSort, setColSort] = useState(saved.colSort);
  const [sortBy, setSortBy] = useState(saved.sortBy);
  useEffect(() => {
    try { localStorage.setItem(viewKey, JSON.stringify({ filter, search, sortBy, colSort })); } catch { /* the choice lasts for this visit */ }
  }, [viewKey, filter, search, sortBy, colSort]);
  const [showUnassigned, setShowUnassigned] = useState(() => { try { return localStorage.getItem(UNASSIGNED_KEY) !== '0'; } catch { return true; } });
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
  const [yEdit, setYEdit] = useState(null);             // { id, lines }: a previous-day entry being changed
  const [yBusy, setYBusy] = useState('');
  const [offerEdit, setOfferEdit] = useState(null);     // { id, name, date, items }: what was offered, being corrected
  const [offerBusy, setOfferBusy] = useState(false);
  const [openRow, setOpenRow] = useState('');           // the one customer expanded in the Offers Panel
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
      if (e.key === 'Enter' && e.target.closest?.('[data-stars]')) return;   // Enter on a star only sets the star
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
    // An unassigned customer already offered today stays listed, so the row does not vanish from under the salesperson.
    if (!showUnassigned) list = list.filter((c) => !c.unassigned || offerOf[c.id]);
    return sortForVisit(list, sortBy === 'stars');
  }, [data.customers, data.products, search, filter, sortBy, showUnassigned, offerOf]);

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

  /* Each click moves 1 -> 2 -> 3 -> 1. The icon changes at once; the save waits for the clicking to stop, so only the final
     level is sent and the row does not move between clicks. */
  const [picked, setPicked] = useState({});
  const starSaves = useRef({});
  function cycleStars(c) {
    const level = ((picked[c.id] ?? c.priority) % 3) + 1;
    setPicked((p) => ({ ...p, [c.id]: level }));
    clearTimeout(starSaves.current[c.id]?.timer);
    const save = async () => {
      delete starSaves.current[c.id];
      try {
        await salesApi(`/customers/${c.id}/star`, { method: 'POST', body: { level } });
        notify(`${shortName(c.name)}: ${STAR_LEVELS[level]}`);
        await reload();
      } catch (e) { onError(e.message); }
      if (!starSaves.current[c.id]) setPicked(({ [c.id]: _done, ...rest }) => rest);
    };
    starSaves.current[c.id] = { save, timer: setTimeout(save, 700) };
  }
  // Leaving the screen before the pause ends still saves.
  useEffect(() => () => Object.values(starSaves.current).forEach(({ timer, save }) => { clearTimeout(timer); save(); }), []);

  function toggleUnassigned() {
    const next = !showUnassigned;
    setShowUnassigned(next);
    try { localStorage.setItem(UNASSIGNED_KEY, next ? '1' : '0'); } catch { /* the choice lasts for this visit */ }
  }

  const openSoldRef = useRef(null);
  function openSold(c) {
    const entry = offerOf[c.id];
    const typed = drafts[c.id]?.lines?.some((l) => l.product || l.qty || l.rate);          // an untouched empty box does not count
    const lines = typed ? drafts[c.id].lines : entry?.sold ? entry.lines.map(toEditable) : soldFromOffer(entry);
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

  const yPending = yday.rows.filter((r) => !r.sold && !r.sold_later && !isCrossed(r) && !offerOf[r.customer_id]?.sold);
  const yRow = yEdit ? yday.rows.find((r) => r.customer_id === yEdit.id) : null;

  // Changes the entry on its own date, so yesterday's figures are corrected and today's stay as they are.
  async function savePrevious(row, lines, offered = true) {
    setYBusy(row.customer_id);
    try {
      await salesApi('/entries', { method: 'POST', body: { customer_id: row.customer_id, entry_date: yday.date, offered, lines: lines.map(cleanLine) } });
      setYEdit(null);
      notify(`Saved for ${shortDate(yday.date)}: ${shortName(row.customer)}`);
      await reload();
    } catch (e) { onError(e.message); } finally { setYBusy(''); }
  }

  function removePrevious(row) {
    const what = row.sold ? 'the offer and the sold lines' : 'the offer';
    if (window.confirm(`Remove ${what} for ${shortName(row.customer)} on ${shortDate(yday.date)}?`)) savePrevious(row, [], false);
  }

  function editOffer(customerId, name, entry, date = null) {
    const items = offeredItems(entry).map((x) => ({ ...x, product: x.product || '', qty: x.qty ?? '', rate: x.rate ?? '', freight: x.freight || '', from: x.from || '' }));
    setOfferEdit({ id: customerId, name, date, items: items.length ? items : [{ product: '', qty: '', rate: '', freight: '', from: '' }] });
  }

  async function saveOffer() {
    setOfferBusy(true);
    try {
      await salesApi('/offers/details', { method: 'POST', body: { customer_id: offerEdit.id, entry_date: offerEdit.date, items: offerEdit.items } });
      notify(`Offer updated: ${shortName(offerEdit.name)}`);
      setOfferEdit(null);
      await reload();
    } catch (e) { onError(e.message); } finally { setOfferBusy(false); }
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
  // The offer being withdrawn: today's, or the one of the last offer day.
  const withdrawEntry = !withdrawCustomer ? null : withdrawFor.date ? yday.rows.find((r) => r.customer_id === withdrawCustomer.id) : offerOf[withdrawCustomer.id];
  const withdrawEvent = (withdrawEntry?.events || []).find((e) => String(e.id) === String(withdrawFor?.eventId)) || null;
  const detailsCustomer = detailsFor ? data.customers.find((c) => c.id === detailsFor) : null;

  const sortedDisplayCustomers = (() => {
    const displayList = [...customers];
    if (colSort.key) {
      displayList.sort((a, b) => {
        let va = a[colSort.key], vb = b[colSort.key];
        if (colSort.key === 'status') { va = offerOf[a.id]?.sold ? 2 : offerOf[a.id] ? 1 : 0; vb = offerOf[b.id]?.sold ? 2 : offerOf[b.id] ? 1 : 0; }
        // Never offered counts as the oldest possible offer.
        if (va == null) va = colSort.key === 'days_offer' ? Infinity : colSort.dir === 'asc' ? Infinity : -Infinity;
        if (vb == null) vb = colSort.key === 'days_offer' ? Infinity : colSort.dir === 'asc' ? Infinity : -Infinity;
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
          <div className="relative basis-full">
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
          <div className="flex items-center gap-1" role="group" aria-label="Arrange by">
            <span className="text-xs text-[#77839a]">Arrange by</span>
            {SORTS.map(([k, l]) => {
              const on = sortBy === k && !colSort.key;
              return <button key={k} aria-pressed={on} onClick={() => { setSortBy(k); setColSort({ key: null, dir: 'asc' }); }} className={`rounded-full px-3 py-1.5 text-xs ${on ? 'bg-[#315bd6] text-white' : 'border border-[#e4e9f1] text-[#4c5a71]'}`}>{l}</button>;
            })}
          </div>
          <button type="button" role="switch" aria-checked={showUnassigned} onClick={toggleUnassigned} className="flex items-center gap-1.5 text-xs text-[#4c5a71]" title="Off: only your own customers">
            <span className={`relative inline-block h-4 w-7 rounded-full transition-colors ${showUnassigned ? 'bg-[#315bd6]' : 'bg-[#c8d0de]'}`}>
              <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${showUnassigned ? 'left-3.5' : 'left-0.5'}`} />
            </span>
            Show unassigned
          </button>
        <div className="overflow-x-auto rounded-[14px] border border-[#e4e9f1] bg-white w-full">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#ECEBE7] text-[9px] font-extrabold uppercase tracking-[.06em] tracking-wide text-[#77839a]">
              <tr>
                <th className="px-3 py-2 !text-left cursor-pointer select-none" onClick={() => setColSort(cs => cs.key === 'name' ? { key: 'name', dir: cs.dir === 'asc' ? 'desc' : 'asc' } : { key: 'name', dir: 'asc' })}>
                  Customer {colSort.key === 'name' ? (colSort.dir === 'asc' ? '↑' : '↓') : <span className="text-[#c0c8d8]">↕</span>}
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
                const busy = busyId === c.id;
                return (
                  <CustomerRow key={c.id} c={c} entry={entry} busy={busy}
                    focused={focusedCust === c.id}
                    onClick={() => setFocusedCust(c.id)}
                    editing={editing === c.id} draftLines={drafts[c.id]?.lines}
                    onOffered={(on) => toggleOffered(c, on)}
                    onSold={() => openSold(c)}
                    onEmail={() => { setFocusedCust(c.id); setMailFor(c.id); }}
                    onDetails={() => setDetailsFor(c.id)}
                    onWithdraw={(eventId) => setWithdrawFor({ id: c.id, eventId })}
                    level={picked[c.id] ?? c.priority} onStars={() => cycleStars(c)}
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
        <p className="text-xs text-[#77839a]">Row colour: blue = offered today, green = sold today, red = not active in the Customer Master, white = active. Stars (click to change): {[3, 2, 1].map((n) => <span key={n} className="mr-2 inline-flex items-center gap-0.5 align-middle"><StarCluster level={n} />{STAR_LEVELS[n].toLowerCase()}</span>)} Offer limit: {rules.offer_days} days (3-star {rules.offer_days_star}). Ctrl + Z undoes the last offer change.</p>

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
            <aside className="flex max-h-[45%] shrink-0 flex-col border-b border-[#e4e9f1]" aria-label="Offered today">
              <PanelHead title="Offered today" count={todayOffers.length} tone="bg-[#315bd6]" />
              {todayOffers.length ? (
                <ul className="min-h-0 flex-1 overflow-auto px-2 pb-2">
                  {todayOffers.map((o) => {
                    const c = data.customers.find((x) => x.id === o.customer_id);
                    const key = `today:${o.customer_id}`;
                    const busy = busyId === o.customer_id;
                    return (
                      <PanelRow key={o.id} name={o.customer} sold={o.sold} lines={o.sold ? o.lines : offeredItems(o)} open={openRow === key}
                        onToggle={() => { const open = openRow !== key; setOpenRow(open ? key : ''); if (open) jumpTo(o.customer_id); }}>
                        {c && <PanelButton primary disabled={busy} onClick={() => openSold(c)} label={`${o.sold ? 'Edit sale' : 'Mark sold'} for ${o.customer} today`}>{o.sold ? 'Edit sale' : 'Mark sold'}</PanelButton>}
                        {c && !o.sold && <PanelButton disabled={busy} onClick={() => editOffer(c.id, o.customer, o)} label={`Edit today's offer to ${o.customer}`}>Edit</PanelButton>}
                        {c && o.sold && <PanelButton disabled={busy} label={`Not sold ${o.customer} today`}
                          onClick={() => { if (window.confirm(`Mark ${shortName(o.customer)} as not sold today?`)) saveEntry(c, []); }}>Not sold</PanelButton>}
                        {c && <PanelButton danger disabled={busy} label={`Withdraw today's offer to ${o.customer}`}
                          onClick={() => (o.sold ? toggleOffered(c, false) : o.events?.length ? setWithdrawFor({ id: c.id, eventId: null })
                            : window.confirm(`Withdraw today's offer to ${shortName(o.customer)}?`) && toggleOffered(c, false))}>Withdraw</PanelButton>}
                      </PanelRow>
                    );
                  })}
                </ul>
              ) : <p className="px-3 pb-3 text-[12px] text-[#77839a]">No offers yet today.</p>}
            </aside>
            <aside className="flex min-h-0 flex-1 flex-col" aria-label="Offered yesterday">
              <PanelHead title={`Offered ${yday.date ? `on ${shortDate(yday.date)}` : 'yesterday'}`} count={yPending.length} tone="bg-[#e8a33d]" hint="Not sold yet" />
              {yday.rows.length ? (
                <ul className="min-h-0 flex-1 overflow-auto px-2 pb-20">
                  {yday.rows.map((r) => {
                    const key = `before:${r.customer_id}`;
                    const busy = yBusy === r.customer_id;
                    const crossed = !r.sold && isCrossed(r);
                    return (
                      <PanelRow key={r.customer_id} name={r.customer} sold={r.sold} lines={r.sold ? r.lines : offeredItems(r)} crossed={crossed} open={openRow === key}
                        soldSince={!r.sold && (r.sold_later || !!offerOf[r.customer_id]?.sold)}
                        onToggle={() => { const open = openRow !== key; setOpenRow(open ? key : ''); if (open) jumpTo(r.customer_id); }}>
                        <PanelButton primary disabled={busy} onClick={() => setYEdit({ id: r.customer_id, lines: r.sold ? r.lines.map(toEditable) : soldFromOffer(r) })}
                          label={`${r.sold ? 'Edit sale' : 'Mark sold'} for ${r.customer}`}>{r.sold ? 'Edit sale' : 'Mark sold'}</PanelButton>
                        {!r.sold && <PanelButton disabled={busy} onClick={() => editOffer(r.customer_id, r.customer, r, yday.date)} label={`Edit offer ${r.customer}`}>Edit</PanelButton>}
                        {r.sold && <PanelButton disabled={busy} label={`Not sold ${r.customer}`}
                          onClick={() => { if (window.confirm(`Mark ${shortName(r.customer)} as not sold on ${shortDate(yday.date)}?`)) savePrevious(r, []); }}>Not sold</PanelButton>}
                        {!r.sold && <PanelButton onClick={() => toggleCross(r)} label={`${crossed ? 'Bring back' : 'Cross out'} ${r.customer}`}>{crossed ? 'Bring back' : 'Cross out'}</PanelButton>}
                        <PanelButton danger disabled={busy} label={`Withdraw offer ${r.customer}`}
                          onClick={() => (r.sold || !r.events?.length || !data.customers.some((x) => x.id === r.customer_id) ? removePrevious(r) : setWithdrawFor({ id: r.customer_id, eventId: null, date: yday.date }))}>Withdraw</PanelButton>
                      </PanelRow>
                    );
                  })}
                </ul>
              ) : <p className="px-3 text-[12px] text-[#77839a]">No offers on an earlier day.</p>}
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
      {yRow && (
        <Modal title={`Sold on ${shortDate(yday.date)} · ${shortName(yRow.customer)}`} onClose={() => setYEdit(null)} width="max-w-[760px]">
          <EntryEditor customerName={yRow.customer} lines={yEdit.lines} note="" products={data.products} busy={yBusy === yRow.customer_id}
            onChange={({ lines }) => setYEdit({ id: yRow.customer_id, lines })}
            onSave={() => savePrevious(yRow, yEdit.lines)}
            onCancel={() => setYEdit(null)} />
        </Modal>
      )}
      {offerEdit && (
        <Modal title={`Edit offer${offerEdit.date ? ` of ${shortDate(offerEdit.date)}` : ''} · ${shortName(offerEdit.name)}`} onClose={() => setOfferEdit(null)} width="max-w-[760px]">
          <OfferEditor items={offerEdit.items} products={data.products} busy={offerBusy} onChange={(items) => setOfferEdit((o) => ({ ...o, items }))}
            onSave={saveOffer} onCancel={() => setOfferEdit(null)} />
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
        <EmailOffer withdraw customer={withdrawCustomer} eventId={withdrawEvent?.id ?? null} eventItems={withdrawEvent?.items || offeredItems(withdrawEntry)} offer={withdrawEntry} entryDate={withdrawFor.date || null} tpl={data.template} user={data.me} products={data.products} formats={formats} columns={COLUMN_LABELS}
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

function PanelHead({ title, count, tone, hint }) {
  return (
    <div className="flex shrink-0 items-center justify-between px-3 py-2.5">
      <h3 className="text-[12px] font-semibold text-[#1b2943]">{title}</h3>
      <span className={`rounded-full px-2 py-0.5 text-xs font-bold text-white ${tone}`} title={hint}>{count}</span>
    </div>
  );
}

/* A customer in the Offers Panel: just the name until it is expanded, then the sale and its actions. */
function PanelRow({ name, sold, soldSince, crossed, lines, open, onToggle, children }) {
  return (
    <li className={`rounded-lg ${open ? 'my-1 border border-[#d9e2f5] bg-[#f6f9ff]' : 'border border-transparent hover:bg-[#f4f6fa]'}`}>
      <button type="button" aria-expanded={open} onClick={onToggle} title={name} className="flex w-full items-center gap-1.5 px-1.5 py-1.5 text-left">
        <svg className={`h-3 w-3 shrink-0 text-[#9aa5b5] transition-transform ${open ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2l4 4-4 4" /></svg>
        <span className={`min-w-0 flex-1 text-[12px] leading-4 ${open ? 'font-semibold' : 'truncate'} ${crossed ? 'text-[#a0aabb] line-through' : 'text-[#1b2943]'}`}>{name}</span>
        {sold && <span className="shrink-0 rounded-full bg-[#e3f5ec] px-1.5 text-[10px] font-semibold leading-4 text-[#1f8a5b]">Sold</span>}
        {soldSince && <span className="shrink-0 text-[10px] text-[#1f8a5b]">sold since</span>}
      </button>
      {open && (
        <div className="px-2 pb-2 pl-6">
          {(lines || []).filter((l) => l.product || l.qty || l.rate).map((l, i) => (
            <div key={i} className="mb-1 text-[11px] leading-4 text-[#4c5a71]">{[l.product || 'Product not filled', l.qty ? `${l.qty} MT` : '', l.rate ? `₹${l.rate}/kg` : ''].filter(Boolean).join(' · ')}</div>
          ))}
          <div className="flex flex-wrap gap-1.5 pt-0.5">{children}</div>
        </div>
      )}
    </li>
  );
}

function PanelButton({ primary, danger, label, children, ...rest }) {
  const tone = primary ? 'bg-[#315bd6] text-white hover:bg-[#2748ad]' : danger ? 'ml-auto text-[#c0392b] hover:bg-[#fdecea]' : 'border border-[#d5d9e2] bg-white text-[#4c5a71] hover:bg-[#f1f2f5]';
  return <button type="button" aria-label={label} className={`rounded-md px-2 py-1 text-[11px] font-semibold disabled:opacity-50 ${tone}`} {...rest}>{children}</button>;
}

/* What was offered: the newest offer email still standing, else what is kept with the entry. */
function offeredItems(entry) {
  const events = entry?.events || [];
  const latest = events.length ? events[events.length - 1].items : null;
  return (latest?.length ? latest : entry?.quote?.items) || [];
}

/* Mark sold starts from what was offered. A range or other text in quantity or rate is left for the salesperson to fill. */
function soldFromOffer(entry) {
  const number = (v) => (String(v ?? '').trim() !== '' && Number.isFinite(Number(String(v).replace(/,/g, ''))) ? String(v) : '');
  const lines = offeredItems(entry).filter((x) => x.product || x.qty || x.rate)
    .map((x) => ({ ...emptyLine(), product: x.product || '', qty: number(x.qty), rate: number(x.rate), freight: x.freight || '', deliver: x.from || '' }));
  return lines.length ? lines : [emptyLine()];
}

function OfferEditor({ items, products, busy, onChange, onSave, onCancel }) {
  const set = (i, k, v) => onChange(items.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const label = 'block text-[10px] font-semibold uppercase tracking-wide text-gray-400';
  const input = `${inputCls} !min-h-[30px] !py-1 mt-1`;
  return (
    <div>
      {items.map((it, i) => (
        <div key={i} className="mb-2.5 grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg border border-[#d9e2f5] bg-[#f6f9ff] p-3 sm:grid-cols-6">
          <label className={`${label} col-span-2 sm:col-span-3`}>Product<div className="mt-1"><ProductInput value={it.product} products={products} onChange={(v) => set(i, 'product', v)} /></div></label>
          <label className={label}>Qty (MT)<input className={input} value={it.qty} onChange={(e) => set(i, 'qty', e.target.value)} /></label>
          <label className={label}>Rate (₹/kg)<input className={input} inputMode="decimal" value={it.rate} onChange={(e) => set(i, 'rate', e.target.value)} /></label>
          <label className={label}>Freight<input className={input} value={it.freight} onChange={(e) => set(i, 'freight', e.target.value)} /></label>
          <label className={`${label} col-span-2 sm:col-span-5`}>Dispatch from<input className={input} value={it.from} onChange={(e) => set(i, 'from', e.target.value)} /></label>
          {items.length > 1 && <div className="flex items-end justify-end"><button className={`${btnGhost} !min-h-[30px]`} onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label={`Remove product ${i + 1}`}>×</button></div>}
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button className="text-[12px] text-[#315bd6]" onClick={() => onChange([...items, { product: '', qty: '', rate: '', freight: '', from: '' }])}>+ Another product</button>
        <div className="flex gap-2">
          <button className={btnGhost} onClick={onCancel}>Cancel</button>
          <button className={btnPrimary} disabled={busy} onClick={onSave}>{busy ? 'Saving…' : 'Save offer'}</button>
        </div>
      </div>
      <p className="mt-2 text-[11px] text-[#77839a]">This corrects your record of the offer. It does not send a new email.</p>
    </div>
  );
}

function toEditable(l) {
  return { product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '', deliver: l.deliver || '', pay: l.pay || '', freight: l.freight || '', notes: l.notes || '' };
}

function cleanLine(l) {
  return { product: l.product || '', qty: l.qty ?? '', rate: l.rate ?? '', deliver: l.deliver || '', pay: l.pay || '', freight: l.freight || '', notes: l.notes || '' };
}

function CustomerRow({ c, entry, busy, editing, draftLines, onOffered, onSold, onEmail, onDetails, onWithdraw, onDeal, level, onStars, formats, onEditorChange, onSave, onCancel, products, savingEditor, focused, onClick }) {
  const sold = !!entry?.sold;
  return (
    <>
      <tr id={`cust-${c.id}`} tabIndex={-1} onClick={onClick} className={`align-middle cursor-pointer focus:outline-none ${focused ? 'ring-2 ring-inset ring-[#315bd6]' : ''} ${sold ? 'bg-[#dcf3e5]' : entry ? 'bg-[#dbe8ff]' : c.active === false ? 'bg-[#fdeaea]' : 'bg-white'}`}>
        <td className="px-3 py-2">
          <div className="flex items-start gap-2.5">
            <button type="button" data-stars onClick={(e) => { e.stopPropagation(); onStars(); }}
              aria-label={`Priority of ${c.name}: ${STAR_LEVELS[level]}. Click to change`} title={`${STAR_LEVELS[level]} (click to change)`}
              className="flex h-8 w-9 shrink-0 items-center justify-center rounded-md transition-transform hover:scale-110">
              <StarCluster level={level} />
            </button>
            <span className="sr-only">{sold ? 'Sold today' : entry ? 'Offered today' : 'Not offered today'}</span>
            <div className="min-w-0">
          <div className="font-medium text-[#1b2943] flex items-center gap-1.5">{c.name} {c.active === false && <span className="ml-1 rounded-full border border-[#d5d9e2] bg-[#f3f4f7] px-1.5 py-0.5 align-middle text-[10px] font-normal text-[#77839a]" title="Not active in the Customer Master">Not active</span>}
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