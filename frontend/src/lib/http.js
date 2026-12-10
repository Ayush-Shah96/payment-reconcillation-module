const GET_CACHE_TTL_MS = 30_000;
const getCache = new Map();
const inFlightGets = new Map();

function cloneValue(value) {
    if (value == null || typeof value !== 'object') return value;
    return JSON.parse(JSON.stringify(value));
}

let epoch = 0;
export function clearApiGetCache() {
    epoch += 1;
    getCache.clear();
    inFlightGets.clear();
}
// Saves made with plain fetch() elsewhere in the app must empty this cache too.
if (typeof window !== 'undefined') window.addEventListener('collections-api-cache-cleared', clearApiGetCache);

export async function safeJson(res, fallback) {
    const text = await res.text();
    if (!text) return fallback;
    try {
        const parsed = JSON.parse(text);
        if (Array.isArray(fallback) && !Array.isArray(parsed)) return fallback;
        return parsed;
    } catch {
        return fallback;
    }
}

/**
 * JSON API helper with a short in-memory GET cache and request deduplication.
 * Mutations clear the cache so returning to a tab reuses recent data without
 * keeping stale values after a save/update. `cache: 'no-store'` bypasses cache.
 */
export async function fetchJson(url, init, fallback) {
    const method = String(init?.method || 'GET').toUpperCase();
    const cacheable = method === 'GET' && init?.cache !== 'no-store';
    const key = String(url);

    if (!cacheable) {
        if (method !== 'GET') clearApiGetCache();
        try {
            const res = await fetch(url, init);
            return safeJson(res, fallback);
        } catch {
            return fallback;
        }
    }

    const cached = getCache.get(key);
    if (cached && Date.now() - cached.savedAt < GET_CACHE_TTL_MS)
        return cloneValue(cached.value);
    if (inFlightGets.has(key))
        return cloneValue(await inFlightGets.get(key));

    const startedAt = epoch;
    const request = (async () => {
        const res = await fetch(url, init);
        const value = await safeJson(res, fallback);
        if (res.ok && startedAt === epoch) getCache.set(key, { value: cloneValue(value), savedAt: Date.now() });
        return value;
    })();
    inFlightGets.set(key, request);
    try {
        return cloneValue(await request);
    } catch {
        return fallback;
    } finally {
        inFlightGets.delete(key);
    }
}
