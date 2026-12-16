const TOKEN_KEY = 'collections_access_token';

/**
 * Authenticated API fetch for Vite/React pages.
 * Explicitly attaches the current bearer token rather than relying only on
 * the global fetch compatibility shim.
 */
export function apiFetch(input, init = {}) {
    const headers = new Headers(
        init.headers || (input instanceof Request ? input.headers : undefined)
    );
    let token = null;
    try {
        token = window.localStorage.getItem(TOKEN_KEY);
    } catch {
        token = null;
    }
    if (token && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${token}`);
    }
    const method = String(init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const request = fetch(input, {
        ...init,
        headers,
        credentials: 'same-origin',
    });
    // Anything saved invalidates the read cache below, so a screen never shows data older than the person's own change.
    if (method !== 'GET' && method !== 'HEAD') request.then(response => { if (response.ok) clearApiCache(); }, () => {});
    return request;
}

/* ---- Short in-memory cache for the Reconciliation screens -------------------------------------------------------------
   Switching tabs re-uses the last answer for up to a minute (sales and accounts act on the same receipts, so it is kept short).
   Any save anywhere in the app empties it. Refresh buttons call cachedGet(url, { force: true }). */
const CACHE_MS = 60 * 1000;
const answers = new Map();
const inflight = new Map();

function tokenTag() {
    try { return (window.localStorage.getItem(TOKEN_KEY) || '').slice(-16); } catch { return ''; }
}
// The last good answer of each URL, kept for half an hour and NOT emptied by saves. A screen paints it at once on the next visit
// and then refreshes quietly (the same way the dashboard does), so the person never waits on a blank screen.
const LAST_MS = 30 * 60 * 1000;
const lastGood = new Map();
export function peekLast(url) {
    const hit = lastGood.get(`${tokenTag()}|${url}`);
    return hit && Date.now() - hit.at < LAST_MS ? hit.data : null;
}
let epoch = 0;
export function clearApiCache() {
    epoch += 1;
    answers.clear();
    inflight.clear();
}
export async function cachedGet(url, { force = false } = {}) {
    const key = `${tokenTag()}|${url}`;
    if (!force) {
        const hit = answers.get(key);
        if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
        if (inflight.has(key)) return inflight.get(key);
    }
    const target = force ? `${url}${url.includes('?') ? '&' : '?'}refresh=true` : url;
    const startedAt = epoch;
    const call = (async () => {
        const response = await apiFetch(target, { cache: 'no-store' });
        if (!response.ok) {
            const payload = await response.json().catch(() => ({}));
            const error = new Error(payload.detail || payload.message || `Request failed (${response.status})`);
            error.status = response.status;
            throw error;
        }
        const data = await response.json();
        lastGood.set(key, { at: Date.now(), data });
        if (startedAt === epoch) answers.set(key, { at: Date.now(), data });
        return data;
    })().finally(() => { if (inflight.get(key) === call) inflight.delete(key); });
    inflight.set(key, call);
    return call;
}

// Saves made with plain fetch() (uploads, invoice updates) must empty this cache too.
if (typeof window !== 'undefined') window.addEventListener('collections-api-cache-cleared', clearApiCache);
