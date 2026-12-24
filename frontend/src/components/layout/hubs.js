/* Navigation hubs.
   The sidebar shows five groups instead of ten tabs. A hub is only a tab bar placed above the EXISTING pages: every page keeps its URL, so
   bookmarks, e-mailed links and the access rules (tab keys) are unchanged. Dashboard, Forecast and Discounting are not part of a hub. */
export const HUBS = {
  followups: {
    href: '/follow-up', label: 'Follow-ups', blurb: 'Promises and next actions',
    tabs: [
      { href: '/follow-up', label: 'Follow-ups', key: 'follow-up', vis: 'follow-up' },
      { href: '/commitments', label: 'Commitments', key: 'follow-up', vis: 'follow-up' },
      { href: '/reminders', label: 'Reminders', key: 'follow-up', vis: 'follow-up' },
    ],
  },
  money: {
    href: '/money', label: 'Money', blurb: 'Invoices, receipts and reconciliation',
    tabs: [
      { href: '/invoices', label: 'Invoices', key: 'invoices', vis: 'invoices' },
      { href: '/payments', label: 'Receipts', key: 'payments', vis: 'payments' },
      { href: '/reconciliation', label: 'Reconciliation', key: 'reconciliation', vis: 'reconciliation' },
      { href: '/credit-limit', label: 'Credit limits', key: 'credit-limit', vis: 'credit-limit' },
    ],
  },
  data: {
    href: '/data', label: 'Data & Admin', blurb: 'Master data, customers, reports and settings',
    tabs: [
      { href: '/upload', label: 'Master data', key: 'upload', vis: 'upload' },
      { href: '/customers', label: 'Customers', key: 'invoices' },
      { href: '/reports', label: 'Reports', key: 'forecast' },
      { href: '/analytics', label: 'Analytics', key: 'forecast' },
      { href: '/automation', label: 'Automation', key: 'settings' },
      { href: '/settings', label: 'Settings', key: 'settings', vis: 'settings' },
    ],
  },
};

const matches = (pathname, tab) => tab.exact ? pathname === tab.href : (pathname === tab.href || pathname.startsWith(`${tab.href}/`));

/** Which hub (if any) a URL belongs to. Longest tab href wins. */
export function hubForPath(pathname) {
  let best = null;
  for (const [id, hub] of Object.entries(HUBS)) {
    for (const tab of hub.tabs) {
      if (matches(pathname, tab) && (!best || tab.href.length > best.len)) best = { id, len: tab.href.length };
    }
  }
  if (best) return best.id;
  return Object.values(HUBS).find(h => pathname === h.href) ? Object.keys(HUBS).find(id => HUBS[id].href === pathname) : null;
}

export const tabIsActive = matches;

/** Tabs of a hub the person may open (tab access + the admin's sidebar-visibility switches). */
export function visibleTabs(hub, { canAccess, isSuperAdmin, sidebarVisibility = {} }) {
  return hub.tabs.filter(tab => {
    if (!tab.key) return true;
    if (!canAccess(tab.key)) return false;
    return isSuperAdmin || !tab.vis || sidebarVisibility[tab.vis] !== false;
  });
}
