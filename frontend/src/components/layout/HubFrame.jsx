'use client';
import React from 'react';
import Link from 'next/link';
import { Navigate } from 'react-router-dom';
import { usePathname } from 'next/navigation';
import { HUBS, tabIsActive, visibleTabs } from './hubs';
import { useNavAccess } from './NavAccess';

/** Tab bar of a hub, placed above one of the existing pages. */
export function HubFrame({ hub: hubId, children }) {
  const pathname = usePathname();
  const access = useNavAccess();
  const hub = HUBS[hubId];
  const tabs = access.loaded ? visibleTabs(hub, access) : [];
  return <div className="hub-frame">
    <nav className="hub-bar" aria-label={hub.label}>
      <div className="hub-title"><strong>{hub.label}</strong><span>{hub.blurb}</span></div>
      <div className="hub-tabs">
        {tabs.map(tab => <Link key={tab.href} href={tab.href} className={`hub-tab${tabIsActive(pathname, tab) ? ' is-active' : ''}`}>{tab.label}</Link>)}
      </div>
    </nav>
    <div className="hub-body">{children}</div>
  </div>;
}

/** /money and /data: open the first tab the person is allowed to use. */
export function HubHome({ hub: hubId }) {
  const access = useNavAccess();
  if (!access.loaded) return <div className="enterprise-state">Loading…</div>;
  const first = visibleTabs(HUBS[hubId], access)[0];
  return first ? <Navigate to={first.href} replace /> : <div className="enterprise-state">Nothing in this section has been assigned to you.</div>;
}
