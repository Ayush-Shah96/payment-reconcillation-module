'use client';
import { useCallback, useEffect, useState } from 'react';

let inflight = null;
const read = () => {
  if (!inflight) {
    inflight = fetch('/api/users/me/tab-access', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}))
      .finally(() => { inflight = null; });
  }
  return inflight;
};

/* Which views inside a section the logged-in person may open (Settings -> App Access). allowed('payments.ledger'). */
export function useTabAccess() {
  const [access, setAccess] = useState(null);
  useEffect(() => { let alive = true; read().then((d) => { if (alive) setAccess(d || {}); }); return () => { alive = false; }; }, []);
  const allowed = useCallback((key) => !!access && (access.isSuperAdmin === true || access.tabs?.[key] !== false), [access]);
  return { ready: !!access, allowed };
}

export const NO_VIEW = 'No view of this page has been assigned to you. Ask your administrator.';
