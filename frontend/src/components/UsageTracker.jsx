'use client';
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
// Counts active time in the app: a tick every 30s while the tab is visible,
// flushed to the server about once a minute (and when the page is hidden/closed).
const TICK_MS = 30_000;
const FLUSH_MS = 60_000;
export function UsageTracker() {
    const routeLocation = useLocation();
    // The timer must survive page changes: restarting it on every route change meant that anyone moving between
    // screens more often than every 30 seconds never added a second of time. The page is read from a ref instead.
    const pathRef = useRef(routeLocation.pathname);
    pathRef.current = routeLocation.pathname;
    useEffect(() => {
        let pendingSeconds = 0;
        let lastFlush = Date.now();
        const flush = () => {
            if (pendingSeconds <= 0)
                return;
            // Heartbeat requires the same bearer session as every protected API.
            // Avoid noisy 401s while logged out or before sign-in completes.
            let token = null;
            try {
                token = window.localStorage.getItem('collections_access_token');
            } catch {
                token = null;
            }
            if (!token) {
                pendingSeconds = 0;
                lastFlush = Date.now();
                return;
            }
            const seconds = pendingSeconds;
            pendingSeconds = 0;
            fetch('/api/usage/heartbeat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ seconds, app: pathRef.current }),
                keepalive: true, // lets the request finish if the page is closing
            }).catch(() => { });
            lastFlush = Date.now();
        };
        const tick = () => {
            if (document.visibilityState === 'visible')
                pendingSeconds += TICK_MS / 1000;
            if (Date.now() - lastFlush >= FLUSH_MS)
                flush();
        };
        const onVisibility = () => {
            if (document.visibilityState === 'hidden')
                flush();
        };
        const interval = setInterval(tick, TICK_MS);
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('pagehide', flush);
        return () => {
            clearInterval(interval);
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('pagehide', flush);
            flush();
        };
    }, []);
    return null;
}
