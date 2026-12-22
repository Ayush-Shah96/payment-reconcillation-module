'use client';
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
// Counts the time a person is actually working in Collections: the tab must be on screen AND its window must have
// keyboard focus. Only one tab can have focus, so several tabs or windows never count the same time twice.
// Switching to Outlook, Excel or another program, or minimising Chrome, stops the count; coming back resumes it.
const TICK_MS = 1_000;
const FLUSH_MS = 60_000;
// A longer silence than this between two checks means the computer slept or the browser froze the page.
const MAX_GAP_MS = 10_000;

const firstSegment = (path) => '/' + (String(path || '').split('/')[1] || '');
const isInUse = () => document.visibilityState === 'visible' && document.hasFocus();

export function UsageTracker() {
    const routeLocation = useLocation();
    // The timer must survive page changes, so the page is read from a ref.
    const pathRef = useRef(routeLocation.pathname);
    pathRef.current = routeLocation.pathname;
    useEffect(() => {
        let pendingMs = 0;
        let last = Date.now();
        let counting = isInUse();
        let page = firstSegment(pathRef.current);

        const flush = () => {
            const seconds = Math.floor(pendingMs / 1000);
            if (seconds <= 0)
                return;
            pendingMs -= seconds * 1000;
            // Heartbeat requires the same bearer session as every protected API.
            // Avoid noisy 401s while logged out or before sign-in completes.
            let token = null;
            try {
                token = window.localStorage.getItem('collections_access_token');
            } catch {
                token = null;
            }
            if (!token)
                return;
            fetch('/api/usage/heartbeat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ seconds, app: page, v: 2 }),
                keepalive: true, // lets the request finish if the page is closing
            }).catch(() => { });
        };
        // Adds the time since the last check if the tab was in use then, and notes whether it still is.
        const update = (inUse = isInUse()) => {
            const now = Date.now();
            const gap = now - last;
            if (counting && gap > 0 && gap <= MAX_GAP_MS)
                pendingMs += gap;
            last = now;
            const stopped = counting && !inUse;
            counting = inUse;
            const nowOn = firstSegment(pathRef.current);
            if (stopped || nowOn !== page || pendingMs >= FLUSH_MS)
                flush();
            page = nowOn;
        };
        const onChange = () => update();
        const onLeave = () => update(false);

        const interval = setInterval(onChange, TICK_MS);
        document.addEventListener('visibilitychange', onChange);
        window.addEventListener('focus', onChange);
        window.addEventListener('blur', onChange);
        window.addEventListener('pageshow', onChange);
        window.addEventListener('pagehide', onLeave);
        return () => {
            clearInterval(interval);
            document.removeEventListener('visibilitychange', onChange);
            window.removeEventListener('focus', onChange);
            window.removeEventListener('blur', onChange);
            window.removeEventListener('pageshow', onChange);
            window.removeEventListener('pagehide', onLeave);
            update(false);
            flush();
        };
    }, []);
    return null;
}
