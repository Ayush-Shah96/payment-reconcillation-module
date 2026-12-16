'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import { cn } from '@/lib/utils';
import { useEffect, useState } from 'react';
import { ImpersonationOverlay } from '@/components/ImpersonationOverlay';
import { useEffectiveSession } from '@/lib/effective-session';
import { fetchJson } from '@/lib/http';

const NAV = [
  { href: '/dashboard', accessKey: 'dashboard', label: 'Dashboard', d: 'M3 10.5 12 3l9 7.5M5 9v11h14V9M9 20v-6h6v6' },
  { href: '/follow-up', accessKey: 'follow-up', label: 'Follow-ups', d: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01' },
  { href: '/forecast', accessKey: 'forecast', label: 'Forecast', d: 'M4 19V5m0 14h17M7 15l4-4 3 2 6-7' },
  { href: '/reconciliation', accessKey: 'reconciliation', label: 'Reconciliation', d: 'M4 7h16M4 12h16M4 17h16M8 4v16m8-16v16' },
  { href: '/discounting-option', accessKey: 'discounting-option', label: 'Discounting', d: 'M4 5h16M7 5v14m10-14v14M4 10h4m8 0h4M4 15h4m8 0h4' },
  { href: '/payments', accessKey: 'payments', label: 'Payments', d: 'M3 7h18v11H3zM3 10h18M7 14h3' },
  { href: '/invoices', accessKey: 'invoices', label: 'Invoices', d: 'M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6' },
  { href: '/credit-limit', accessKey: 'credit-limit', label: 'Credit limits', d: 'M3 6h18v12H3zM3 10h18M7 14h3' },
  { href: '/upload', accessKey: 'upload', label: 'Master data', d: 'M4 6h16v13H4zM8 3h8M8 10h8M8 14h5' },
  { href: '/sales', accessKey: 'sales', label: 'Offers', d: 'M3 3v18h18M7 14l4-4 4 4 6-7' },
  { href: '/settings', accessKey: 'settings', label: 'Settings', d: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM4 12H2m20 0h-2M12 4V2m0 20v-2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19' },
];
const shellReadInflight = new Map();
function shellReadOnce(url) {
  if (!shellReadInflight.has(url)) {
    const request = fetch(url).then(async response => {
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      return response.json();
    }).finally(() => shellReadInflight.delete(url));
    shellReadInflight.set(url, request);
  }
  return shellReadInflight.get(url);
}

const ROUTE_TAB_MAP = [
  ['/dashboard', 'dashboard'], ['/monitoring', 'dashboard'],
  ['/follow-up', 'follow-up'], ['/commitments', 'follow-up'], ['/reminders', 'follow-up'],
  ['/forecast', 'forecast'], ['/reports', 'forecast'], ['/analytics', 'forecast'],
  ['/reconciliation', 'reconciliation'], ['/discounting-option', 'discounting-option'],
  ['/payments', 'payments'], ['/invoices', 'invoices'], ['/customers', 'invoices'],
  ['/credit-limit', 'credit-limit'], ['/upload', 'upload'], ['/sales', 'sales'], ['/settings', 'settings'], ['/automation', 'settings'],
];

function Icon({ d, size = 18 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d}/></svg>;
}

export function AppShell({ children }) {
  const pathname = usePathname();
  const { data: session } = useSession();
  const { effectiveUser, isImpersonating } = useEffectiveSession();
  const [collapsedPref, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isDrawerMode, setIsDrawerMode] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px), (orientation: landscape) and (max-height: 500px)');
    const sync = () => setIsDrawerMode(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    const openDrawer = () => setMobileOpen(true);
    window.addEventListener('open-app-sidebar', openDrawer);
    return () => { mq.removeEventListener?.('change', sync); window.removeEventListener('open-app-sidebar', openDrawer); };
  }, []);
  const [companyName, setCompanyName] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [sidebarVisibility, setSidebarVisibility] = useState({});
  const [tabAccess, setTabAccess] = useState(null);
  const [tabAccessLoaded, setTabAccessLoaded] = useState(false);
  const [unresolvedReminders, setUnresolvedReminders] = useState(0);

  useEffect(() => {
    try { setCollapsed(localStorage.getItem('sidebar-collapsed') === 'true'); } catch { }
    fetchJson('/api/settings', undefined, {}).then(d => {
      setCompanyName(d.company_name || ''); setLogoUrl(d.logo_url || '');
      try { setSidebarVisibility(JSON.parse(d.sidebar_visibility || '{}')); } catch { }
    });
    shellReadOnce('/api/users/me/tab-access')
      .then(d => setTabAccess({ tabs: d.tabs || {}, isSuperAdmin: d.isSuperAdmin === true }))
      .catch(() => setTabAccess({ tabs: {}, isSuperAdmin: false }))
      .finally(() => setTabAccessLoaded(true));
    const refresh = () => shellReadOnce('/api/reminders/unresolved-count').catch(() => ({ count: 0 }))
      .then(d => setUnresolvedReminders(typeof d.count === 'number' ? d.count : 0)).catch(() => { });
    refresh(); const timer = setInterval(refresh, 60_000); return () => clearInterval(timer);
  }, []);
  useEffect(() => { setMobileOpen(false); }, [pathname]);

  const realUser = session?.user;
  const user = isImpersonating
    ? { name: effectiveUser?.name, email: effectiveUser?.email, role: effectiveUser?.role, username: effectiveUser?.name }
    : realUser;
  const displayName = user?.username || user?.name || 'User';
  const initials = displayName.split(/\s+/).filter(Boolean).map(v => v[0]).join('').slice(0, 2).toUpperCase();
  const isSuperAdmin = tabAccessLoaded ? tabAccess?.isSuperAdmin === true : (!isImpersonating && ['SUPER_ADMIN', 'SUPERADMIN'].includes(user?.role));
  const canAccess = key => isSuperAdmin || (tabAccessLoaded && tabAccess?.tabs?.[key] === true);
  const visibleApps = NAV.filter(item => tabAccessLoaded &&
    (item.accessKey == null || isSuperAdmin || (canAccess(item.accessKey) && sidebarVisibility[item.href.replace('/', '')] !== false)));
  const activeSection = ROUTE_TAB_MAP.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))?.[1];
  const routeAccessDenied = !!activeSection && !canAccess(activeSection);
  const fallback = visibleApps[0];
  const collapsed = collapsedPref && !isDrawerMode;
  const sidebarWidth = collapsed ? 76 : 252;

  function toggleCollapse() {
    const next = !collapsedPref; setCollapsed(next);
    try { localStorage.setItem('sidebar-collapsed', String(next)); } catch { }
  }
  function NavItem({ item }) {
    const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
    const badge = item.href === '/follow-up' ? unresolvedReminders : 0;
    return <Link key={item.href} href={item.href} title={collapsed ? item.label : undefined}
      className={cn('enterprise-nav-link', active && 'is-active', collapsed && 'is-collapsed')}>
      <span className="enterprise-nav-icon"><Icon d={item.d}/></span>
      {!collapsed && <span className="enterprise-nav-label">{item.label}</span>}
      {!collapsed && badge > 0 && <span className="enterprise-nav-badge">{badge > 99 ? '99+' : badge}</span>}
      {!collapsed && active && <span className="enterprise-nav-active"/>}
      {collapsed && badge > 0 && <span className="enterprise-nav-dot"/>}
    </Link>;
  }

  return <div className="enterprise-shell" style={{ '--sidebar-width': `${sidebarWidth}px` }}>
    {mobileOpen && <button aria-label="Close navigation" className="enterprise-mobile-scrim" onClick={() => setMobileOpen(false)}/>}
    <aside className={cn('enterprise-sidebar mobile-app-sidebar', mobileOpen && 'mobile-open', collapsed && 'is-collapsed')} data-no-invert>
      <div className="enterprise-brand">
        <a className="enterprise-brand-home" href="https://9x9mm1k5-5173.inc1.devtunnels.ms" title="Open Collections" aria-label="Open Collections home">
          <span className="enterprise-brand-mark">
            {logoUrl ? <img src={logoUrl} alt="Company logo"/> : <svg viewBox="0 0 32 32" fill="none"><path d="M4 9 16 3l12 6-12 6L4 9Z" stroke="currentColor" strokeWidth="2"/><path d="m4 16 12 6 12-6M4 23l12 6 12-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>}
          </span>
          {!collapsed && <span className="enterprise-brand-copy"><strong>Collections</strong><span>{companyName || 'Finance workspace'}</span></span>}
        </a>
        <button onClick={toggleCollapse} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} className="enterprise-collapse"><Icon d="M15 18l-6-6 6-6" size={16}/></button>
      </div>
      <nav className="enterprise-navigation">
        {!tabAccessLoaded ? <div className="enterprise-nav-loading">Loading apps…</div> : visibleApps.map(item => <NavItem item={item} key={item.href}/>)}
      </nav>
      <div className="enterprise-sidebar-footer">
        <div className="enterprise-user-avatar">{user?.image ? <img src={user.image} alt=""/> : initials}</div>
        {!collapsed && <div className="enterprise-user-copy"><strong>{displayName}</strong><span>{String(user?.role || 'Team member').replaceAll('_', ' ')}</span></div>}
        <button className="enterprise-signout" onClick={() => signOut({ callbackUrl: '/login' })} title="Sign out" aria-label="Sign out"><Icon d="M10 17l5-5-5-5M15 12H3m9-8h7a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-7" size={17}/></button>
      </div>
    </aside>

    <div className="enterprise-main">
      <button className={`enterprise-mobile-toggle${pathname === '/forecast' ? ' forecast-mobile-menu' : ''}`} onClick={() => setMobileOpen(true)} aria-label="Open navigation"><Icon d="M4 6h16M4 12h16M4 18h16" size={20}/></button>
      <main className="app-main enterprise-content">
        {!tabAccessLoaded ? <div className="enterprise-state">Checking your section access…</div>
          : routeAccessDenied ? <div className="enterprise-access-card"><div className="enterprise-access-icon"><Icon d="M12 9v4m0 4h.01M5.5 20h13a2 2 0 0 0 1.7-3L13.7 5.8a2 2 0 0 0-3.4 0L3.8 17a2 2 0 0 0 1.7 3Z" size={24}/></div><h2>Access not assigned</h2><p>Your account does not have permission to open this section. Contact your administrator to request access.</p>{fallback && <Link href={fallback.href} className="enterprise-primary-link">Open {fallback.label}</Link>}</div>
            : children}
      </main>
    </div>
    <ImpersonationOverlay/>
  </div>;
}