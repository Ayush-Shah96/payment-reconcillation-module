'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import { cn } from '@/lib/utils';
import { useState, useEffect } from 'react';
import { ImpersonationOverlay } from '@/components/ImpersonationOverlay';
import { useEffectiveSession } from '@/lib/effective-session';
import { fetchJson } from '@/lib/http';
const primaryNav = [
    { href: '/dashboard', accessKey: 'dashboard', label: 'Dashboard', d: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a2 2 0 002-2v-4a2 2 0 012-2h2a2 2 0 012 2v4a2 2 0 002 2' },
    { href: '/follow-up', accessKey: 'follow-up', label: 'Follow-ups', d: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4' },
    { href: '/forecast', accessKey: 'forecast', label: 'Forecast', d: 'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14' },
    { href: '/reconciliation', accessKey: 'reconciliation', label: 'Reconcillation', d: 'M3 10l9-6 9 6M5 10v8m4-8v8m6-8v8m4-8v8M3 20h18' },
    { href: '/discounting-option', accessKey: 'discounting-option', label: 'Discounting Option', d: 'M3 5h18M6 5v14m12-14v14M4 9h4m8 0h4M4 15h4m8 0h4M9 19h6' },
    { href: '/payments', accessKey: 'payments', label: 'Payments', d: 'M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6zm7-5a2 2 0 11-4 0 2 2 0 014 0z' },
    { href: '/invoices', accessKey: 'invoices', label: 'Invoices', d: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z' },
    { href: '/credit-limit', accessKey: 'credit-limit', label: 'Credit Limit', d: 'M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z' },
    { href: '/upload', accessKey: 'upload', label: 'Master Data', d: 'M4 7v10c0 2 1 3 3 3h10c2 0 3-1 3-3V7M4 7c0-2 1-3 3-3h10c2 0 3 1 3 3M4 7h16M10 11h4m-4 4h4' },
    { href: '/settings', accessKey: 'settings', label: 'Settings', d: 'M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4' },
];
const utilityNav = [];
const ROUTE_TAB_MAP = [
    ['/dashboard', 'dashboard'], ['/monitoring', 'dashboard'],
    ['/follow-up', 'follow-up'], ['/commitments', 'follow-up'], ['/reminders', 'follow-up'],
    ['/forecast', 'forecast'], ['/reports', 'forecast'], ['/analytics', 'forecast'], ['/reconciliation', 'reconciliation'],
    ['/discounting-option', 'discounting-option'], ['/payments', 'payments'],
    ['/invoices', 'invoices'], ['/customers', 'invoices'],
    ['/credit-limit', 'credit-limit'], ['/upload', 'upload'],
    ['/settings', 'settings'], ['/automation', 'settings'],
];
function Icon({ d }) {
    return (<svg className="w-[16px] h-[16px] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d={d}/>
    </svg>);
}
export function AppShell({ children }) {
    const pathname = usePathname();
    const { data: session } = useSession();
    const { effectiveUser, isImpersonating } = useEffectiveSession();
    const [collapsed, setCollapsed] = useState(false);
    const [mobileOpen, setMobileOpen] = useState(false);
    const [companyName, setCompanyName] = useState('');
    const [logoUrl, setLogoUrl] = useState('');
    const [sidebarVisibility, setSidebarVisibility] = useState({});
    const [tabAccess, setTabAccess] = useState(null);
    const [tabAccessLoaded, setTabAccessLoaded] = useState(false);
    const [unresolvedReminders, setUnresolvedReminders] = useState(0);
    useEffect(() => {
        const saved = localStorage.getItem('sidebar-collapsed');
        if (saved === 'true')
            setCollapsed(true);
        fetchJson('/api/settings', undefined, {}).then(d => {
            setCompanyName(d.company_name || '');
            setLogoUrl(d.logo_url || '');
            try { setSidebarVisibility(JSON.parse(d.sidebar_visibility || '{}')); } catch { }
        });
        fetch('/api/users/me/tab-access')
            .then(r => { if (!r.ok) throw new Error('Unable to load tab permissions'); return r.json(); })
            .then(d => setTabAccess({ tabs: d.tabs || {}, isSuperAdmin: d.isSuperAdmin === true }))
            .catch(() => setTabAccess({ tabs: {}, isSuperAdmin: false }))
            .finally(() => setTabAccessLoaded(true));
        const refreshReminderBadge = () => {
            fetch('/api/reminders/unresolved-count')
                .then(r => r.ok ? r.json() : { count: 0 })
                .then(d => setUnresolvedReminders(typeof d.count === 'number' ? d.count : 0))
                .catch(() => { });
        };
        refreshReminderBadge();
        const t = setInterval(refreshReminderBadge, 60_000);
        return () => clearInterval(t);
    }, []);
    useEffect(() => {
        setMobileOpen(false);
    }, [pathname]);
    function toggleCollapse() {
        const next = !collapsed;
        setCollapsed(next);
        localStorage.setItem('sidebar-collapsed', String(next));
    }
    const realSessionUser = session?.user;
    const sessionUser = isImpersonating
        ? { name: effectiveUser?.name, email: effectiveUser?.email, role: effectiveUser?.role, username: effectiveUser?.name, image: undefined }
        : realSessionUser;
    const userDisplay = sessionUser?.username || sessionUser?.name || 'User';
    const initials = userDisplay.split(' ').map((n) => n[0]).join('').slice(0, 2).toUpperCase();
    const w = collapsed ? 'w-[52px]' : 'w-[220px]';
    const ml = collapsed ? 'lg:ml-[52px]' : 'lg:ml-[220px]';
    const isSuperAdmin = tabAccessLoaded ? tabAccess?.isSuperAdmin === true : (!isImpersonating && ['SUPER_ADMIN', 'SUPERADMIN'].includes(sessionUser?.role));
    const canAccessTab = (key) => isSuperAdmin || (tabAccessLoaded && tabAccess?.tabs?.[key] === true);
    const filterNav = (items) => !tabAccessLoaded ? [] : items.filter(i => isSuperAdmin || (canAccessTab(i.accessKey) && sidebarVisibility[i.href.replace('/', '')] !== false));
    const filteredPrimary = filterNav(primaryNav);
    const filteredUtility = filterNav(utilityNav);
    const activeRouteTab = ROUTE_TAB_MAP.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))?.[1];
    const routeAccessDenied = !!activeRouteTab && !canAccessTab(activeRouteTab);
    const fallbackItem = filteredPrimary[0];
    function NavItem({ href, label, d, badge }) {
        const active = pathname === href || pathname.startsWith(`${href}/`);
        const showBadge = !!badge && badge > 0;
        return (<Link href={href} title={collapsed ? label : undefined} className={cn('flex items-center gap-2.5 px-2.5 rounded-md text-[12.5px] font-medium transition-all min-w-0 flex-1 relative', 'py-0', // vertical padding from flex-1 growth
            active ? 'bg-white/15 text-white' : 'text-white/50 hover:text-white hover:bg-white/8')} style={{ minHeight: '2rem' }}>
        <Icon d={d}/>
        {!collapsed && <span className="truncate">{label}</span>}
        {showBadge && !collapsed && (<span className="ml-auto shrink-0 flex items-center justify-center rounded-full bg-red-400/25 text-red-200 font-semibold border border-red-400/40 min-w-[18px] h-[18px] px-1 text-[9.5px]" title={`${badge} unresolved reminder${badge === 1 ? '' : 's'}`}>
            {badge > 99 ? '99+' : badge}
          </span>)}
        {!collapsed && active && !showBadge && <span className="ml-auto w-1.5 h-1.5 rounded-full bg-white/70 shrink-0"/>}
        {showBadge && collapsed && (<span className="absolute top-[2px] right-[6px] w-[7px] h-[7px] rounded-full bg-red-400/80" title={`${badge} unresolved reminder${badge === 1 ? '' : 's'}`}/>)}
      </Link>);
    }
    return (<div className="flex h-screen bg-[#f4f3ef] overflow-hidden">
      {mobileOpen && <div className="fixed inset-0 bg-black/40 z-30 lg:hidden" onClick={() => setMobileOpen(false)}/>}

      {/* ── Sidebar ── */}
      <aside className={cn('mobile-app-sidebar fixed inset-y-0 left-0 z-40 bg-[#18181b] flex flex-col transition-all duration-200 overflow-hidden', w, mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0')} data-no-invert>
        {/* Brand + collapse toggle */}
        <button onClick={toggleCollapse} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} className={cn('h-12 w-full flex items-center border-b border-white/10 shrink-0 hover:bg-white/5 transition-colors cursor-pointer', collapsed ? 'justify-center px-0' : 'gap-2.5 px-3')}>
          {!collapsed && (<>
              <div className="w-7 h-7 rounded-md bg-[#1b4f99] grid place-items-center shrink-0 overflow-hidden">
                {logoUrl
                ? <img src={logoUrl} alt="logo" className="w-full h-full object-cover"/>
                : <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>}
              </div>
              <div className="flex-1 min-w-0 text-left">
                <div className="text-white text-[13px] font-semibold leading-tight tracking-tight">Collections</div>
                <div className="text-white/35 text-[9.5px] leading-tight tracking-wide truncate">{companyName || 'ENTERPRISE ERP'}</div>
              </div>
            </>)}
          {collapsed && (<div className="w-7 h-7 rounded-md bg-[#1b4f99] grid place-items-center overflow-hidden">
              {logoUrl
                ? <img src={logoUrl} alt="logo" className="w-full h-full object-cover"/>
                : <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>}
            </div>)}
        </button>

        {/* Nav — fills available space, items stretch evenly */}
        <nav className="flex-1 px-2 flex flex-col overflow-hidden min-h-0">
          {filteredPrimary.length > 0 && <>{(collapsed || filteredPrimary.length > 0) && <>{!collapsed && <p className="px-2.5 pt-2 pb-0.5 text-[9px] font-semibold uppercase tracking-[0.1em] text-white/30 shrink-0">Operations</p>}</>}{filteredPrimary.map((item) => <NavItem key={item.href} {...item} badge={item.href === '/follow-up' ? unresolvedReminders : undefined}/>)}</>}
          {filteredPrimary.length > 0 && filteredUtility.length > 0 && <div className="border-t border-white/10 my-1 shrink-0"/>}
          {filteredUtility.length > 0 && <>{!collapsed && <p className="px-2.5 pb-0.5 text-[9px] font-semibold uppercase tracking-[0.1em] text-white/30 shrink-0">Platform</p>}{filteredUtility.map((item) => <NavItem key={item.href} {...item}/>)}</>}
          <div className="flex-1"/>
        </nav>

        {/* User */}
        <div className="border-t border-white/10 shrink-0">
          {!collapsed && (<div className="flex items-center gap-2.5 px-3 py-2">
              <div className="w-7 h-7 rounded-full bg-[#1b4f99]/70 grid place-items-center shrink-0 overflow-hidden">
                {sessionUser?.image ? (<img src={sessionUser.image} alt="profile" className="w-full h-full object-cover"/>) : (<span className="text-white text-[10px] font-bold">{initials}</span>)}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-white text-[12px] font-medium truncate leading-tight">{userDisplay}</div>
              </div>
              <button onClick={() => signOut({ callbackUrl: '/login' })} title="Sign out" className="text-white/35 hover:text-white/75 transition-colors p-1 rounded shrink-0">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/>
                </svg>
              </button>
            </div>)}
          {collapsed && (<div className="flex justify-center py-2">
              <button onClick={() => signOut({ callbackUrl: '/login' })} title="Sign out" className="text-white/35 hover:text-white/75 transition-colors p-1.5 rounded">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/>
                </svg>
              </button>
            </div>)}
        </div>
      </aside>

      {/* ── Main content ── */}
      <div className={cn('flex-1 flex flex-col min-w-0 transition-all duration-200', ml)}>
        {/* Mobile menu button */}
        <div className="lg:hidden h-12 bg-white border-b border-[#e0ddd4] flex items-center px-4">
          <button onClick={() => { setCollapsed(false); setMobileOpen(true); }} aria-label="Open navigation menu" className="p-1.5 rounded text-gray-500 hover:bg-gray-100">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16"/>
            </svg>
          </button>
          <span className="ml-3 text-[13px] font-semibold text-gray-800">Collections ERP</span>
        </div>
        <main className="app-main flex-1 overflow-hidden flex flex-col">
          {!tabAccessLoaded ? (
            <div className="flex-1 grid place-items-center text-[13px] text-gray-500">Checking your section access…</div>
          ) : routeAccessDenied ? (
            <div className="flex-1 grid place-items-center p-6 text-center">
              <div className="max-w-md">
                <div className="text-[14px] font-semibold text-gray-800">Access not assigned</div>
                <p className="mt-2 text-[12.5px] text-gray-500">Your account does not have permission to open this section. Contact your administrator to request access.</p>
                {fallbackItem && <Link href={fallbackItem.href} className="inline-flex mt-4 px-3 py-2 rounded-lg bg-[#1b4f99] text-white text-[12px] font-medium">Open {fallbackItem.label}</Link>}
              </div>
            </div>
          ) : children}
        </main>
      </div>
      <ImpersonationOverlay />
    </div>);
}
