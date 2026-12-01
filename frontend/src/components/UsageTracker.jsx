'use client';
import { useEffect } from 'react';
// Counts active time in the app: a tick every 30s while the tab is visible,
// flushed to the server about once a minute (and when the page is hidden/closed).
const TICK_MS = 30_000;
const FLUSH_MS = 60_000;
export function UsageTracker() {
    useEffect(() => {
        let pendingSeconds = 0;
        let lastFlush = Date.now();
        const flush = () => {
            if (pendingSeconds <= 0)
                return;
            const seconds = pendingSeconds;
            pendingSeconds = 0;
            fetch('/api/usage/heartbeat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ seconds }),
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
