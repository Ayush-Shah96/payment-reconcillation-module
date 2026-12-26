'use client';
/* Small shared pieces for the Master data screens: icon buttons (the name shows on hover), the search box and the toolbar row. */
const PATHS = {
  upload: 'M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12',
  download: 'M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4',
  plus: 'M12 4v16m8-8H4',
  trash: 'M19 7l-1 12a2 2 0 01-2 2H8a2 2 0 01-2-2L5 7m5 4v6m4-6v6M9 7V4h6v3M4 7h16',
  save: 'M5 13l4 4L19 7',
  close: 'M6 18L18 6M6 6l12 12',
  refresh: 'M4 4v5h5M20 20v-5h-5M5.6 15A8 8 0 0018 12M18.4 9A8 8 0 006 12',
};

export function Icon({ name, className = 'h-4 w-4' }) {
  return <svg className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>;
}

const TONES = {
  plain: 'border-[#d5d9e2] bg-white text-gray-600 hover:bg-[#f4f6fa]',
  primary: 'border-[#1b4f99] bg-[#1b4f99] text-white hover:bg-[#163d80]',
  danger: 'border-transparent bg-transparent text-red-500 hover:bg-red-50',
  ghost: 'border-transparent bg-transparent text-gray-500 hover:bg-[#eef1f6]',
};
export function IconButton({ icon, label, onClick, disabled, tone = 'plain', size = 'md', type = 'button', badge }) {
  return <button type={type} onClick={onClick} disabled={disabled} title={label} aria-label={label}
    className={`relative inline-flex items-center justify-center rounded-lg border transition-colors disabled:opacity-40 ${size === 'sm' ? 'h-7 w-7' : 'h-9 w-9'} ${TONES[tone]}`}>
    <Icon name={icon} className={size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
    {badge ? <span className="absolute -right-1 -top-1 rounded-full bg-amber-500 px-1 text-[9px] font-bold leading-4 text-white">{badge}</span> : null}
  </button>;
}

export function SearchBox({ value, onChange, placeholder = 'Search' }) {
  return <label className="relative block">
    <svg className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" fill="none" stroke="currentColor" strokeWidth={2.2} viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.8-4.8" /></svg>
    <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
      className="h-9 w-64 rounded-lg border border-[#d5d9e2] bg-white pl-8 pr-3 text-[12.5px] focus:border-[#1b4f99] focus:outline-none" />
  </label>;
}

/** Search on the left, the count, then the action icons on the right. */
export function Toolbar({ search, onSearch, placeholder, count, children }) {
  return <div className="flex flex-wrap items-center gap-2 border-b border-[#e0ddd4] bg-white px-3 py-2">
    <SearchBox value={search} onChange={onSearch} placeholder={placeholder} />
    {count != null && <span className="text-[11.5px] text-gray-400">{count}</span>}
    <div className="ml-auto flex items-center gap-1.5">{children}</div>
  </div>;
}

export const TH = 'px-3 py-2 text-left text-[10px] font-semibold uppercase tracking-[0.07em] text-gray-500';
