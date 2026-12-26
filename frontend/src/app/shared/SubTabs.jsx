'use client';
import React from 'react';

/** The one sub-tab bar of the application (the Master Data design): a navy band with the active tab in white.
 *  tabs = [[key, label]]. className is used to stretch the band to the edges of a padded page; right is an optional control at its end. */
export default function SubTabs({ tabs, active, onChange, label, className = '', right = null }) {
  if (!tabs.length && !right) return null;
  return <div className={`shrink-0 bg-[#00072D] px-4 pt-2 md:px-5 ${className}`} role="tablist" aria-label={label}>
    <div className="flex min-h-[40px] items-end gap-3">
    <div className={tabs.length ? 'flex flex-1 gap-1 overflow-x-auto' : 'hidden'}>
      {tabs.map(([key, text]) => <button key={key} type="button" role="tab" aria-selected={active === key} onClick={() => onChange(key)}
        className={`inline-flex items-center gap-2 whitespace-nowrap rounded-t-lg px-4 py-2.5 text-[12.5px] font-semibold transition-colors ${active === key ? 'bg-white text-[#00072D]' : 'text-white/70 hover:bg-white/10 hover:text-white'}`}>{text}</button>)}
    </div>
    {right && <div className="shrink-0 pb-1.5">{right}</div>}
    </div>
  </div>;
}
