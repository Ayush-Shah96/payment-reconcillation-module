'use client';

/* Sections and the views inside them. items come from the server (label, subtabs, hidden); value is { key: true | false }.
   A key that is not stored yet counts as allowed, the same way the server reads it. */
export const shownItems = (items) => (items || []).filter((i) => !i.hidden);
export const fullMap = (items, value = {}) => Object.fromEntries((items || []).flatMap((i) => [i, ...(i.subtabs || [])]).map((x) => [x.key, value[x.key] !== false]));

export default function AccessEditor({ items, value, onChange, disabled = false }) {
  const on = (key) => value[key] !== false;
  const setAll = (flag) => onChange({ ...value, ...Object.fromEntries(shownItems(items).flatMap((i) => [i, ...(i.subtabs || [])]).map((x) => [x.key, flag])) });
  // Ticking a section back opens its views again if all of them were off; ticking a view opens its section.
  const toggleSection = (item, flag) => {
    const next = { ...value, [item.key]: flag };
    const subs = item.subtabs || [];
    if (flag && subs.length && subs.every((s) => !on(s.key))) subs.forEach((s) => { next[s.key] = true; });
    onChange(next);
  };
  const toggleView = (item, key, flag) => {
    const next = { ...value, [key]: flag };
    if (flag) next[item.key] = true;
    else if ((item.subtabs || []).every((s) => next[s.key] === false)) next[item.key] = false;
    onChange(next);
  };
  return (
    <div>
      {!disabled && <div className="mb-2 flex justify-end gap-3">
        <button type="button" onClick={() => setAll(true)} className="text-[11px] font-medium text-blue-700 hover:underline">Select all</button>
        <button type="button" onClick={() => setAll(false)} className="text-[11px] font-medium text-gray-500 hover:underline">Clear all</button>
      </div>}
      <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {shownItems(items).map((item) => (
          <div key={item.key} className="group overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-blue-200 hover:shadow-sm">
            <label className={`flex cursor-pointer items-center gap-2.5 px-3.5 py-3 text-[12.5px] font-semibold text-slate-800 ${item.subtabs?.length ? 'border-b border-slate-100 bg-slate-50/70' : ''}`}>
              <input type="checkbox" className="h-4 w-4 accent-[#1b4f99]" disabled={disabled} checked={on(item.key)} onChange={(e) => toggleSection(item, e.target.checked)} />
              {item.label}
            </label>
            {item.subtabs?.length > 0 && <div className="space-y-0.5 px-3.5 py-2.5">
              {item.subtabs.map((s) => (
                <label key={s.key} className={`flex cursor-pointer items-center gap-2.5 rounded-md py-1.5 pl-3 text-[11.5px] hover:bg-slate-50 ${on(item.key) ? 'text-slate-600 hover:text-slate-900' : 'text-slate-400'}`}>
                  <input type="checkbox" className="h-3.5 w-3.5 accent-[#1b4f99]" disabled={disabled} checked={on(item.key) && on(s.key)} onChange={(e) => toggleView(item, s.key, e.target.checked)} />
                  <span className="flex-1">{s.label}</span>
                  {s.adminOnly && <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-slate-500" title="Only administrators ever see this view">Admin</span>}
                </label>
              ))}
            </div>}
          </div>
        ))}
      </div>
    </div>
  );
}
