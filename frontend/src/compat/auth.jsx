import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';

const AuthContext = createContext({ data: null, status: 'unauthenticated', refresh: () => {} });
const API = import.meta.env.VITE_API_URL || '/api';
const TOKEN_KEY = 'collections_access_token';
const USER_KEY = 'collections_user';

// Safari can deny persistent storage in some privacy configurations. Use
// localStorage first, sessionStorage as a same-tab fallback, then memory.
let memoryToken = null;
let memoryUser = null;
function readStored(key) {
    try {
        const value = window.localStorage.getItem(key);
        if (value !== null) return value;
    } catch { /* fall through */ }
    try {
        const value = window.sessionStorage.getItem(key);
        if (value !== null) return value;
    } catch { /* fall through */ }
    return key === TOKEN_KEY ? memoryToken : memoryUser;
}
function writeStored(key, value) {
    let stored = false;
    try {
        window.localStorage.setItem(key, value);
        stored = true;
    } catch { /* try session storage */ }
    if (!stored) {
        try {
            window.sessionStorage.setItem(key, value);
            stored = true;
        } catch { /* use in-memory session */ }
    }
    if (key === TOKEN_KEY) memoryToken = value;
    if (key === USER_KEY) memoryUser = value;
    return stored;
}
function removeStored(key) {
    try { window.localStorage.removeItem(key); } catch { /* ignore */ }
    try { window.sessionStorage.removeItem(key); } catch { /* ignore */ }
    if (key === TOKEN_KEY) memoryToken = null;
    if (key === USER_KEY) memoryUser = null;
}
function readUser() {
    try { return JSON.parse(readStored(USER_KEY) || 'null'); }
    catch { return null; }
}

// API read cache lives in this user's browser (IndexedDB), never on the deployed
// application server. The in-memory Map is only a fast front layer over IndexedDB.
// Cache keys are partitioned by the signed-in token fingerprint and full URL.
const READ_CACHE_MS = 5 * 60 * 1000;
const SHARED_READ_TIMEOUT_MS = 90 * 1000;
const READ_CACHE_MAX = 120;
const READ_CACHE_MAX_BYTES = 30 * 1024 * 1024;
const READ_CACHE_MEMORY_MAX_BYTES = 12 * 1024 * 1024;
const READ_CACHE_MAX_ENTRY_BYTES = 1024 * 1024;
const NEVER_CACHE = ['/api/auth', '/api/health', '/api/usage', '/api/users/me', '/api/reminders/unresolved-count', '/api/cron', '/api/email', '/api/workflow', '/api/upload',
    // Screens where several people act on the same records: always read the current answer.
    '/api/reconciliation', '/api/payments', '/api/work', '/api/search'];
const NEVER_WORDS = ['export', 'download', 'pdf', 'excel', 'xlsx', 'csv', 'refresh=true'];
const readAnswers = new Map();
const readInflight = new Map();
let readEpoch = 0;
let cacheDbPromise;
let sessionRefreshPromise = null;

function tokenFingerprint(token) {
    // FNV-1a fingerprint: avoids putting the bearer token itself into IndexedDB keys.
    let hash = 2166136261;
    for (let i = 0; i < (token || '').length; i++) hash = Math.imul(hash ^ token.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(16);
}
function openClientCache() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (!cacheDbPromise) cacheDbPromise = new Promise(resolve => {
        const request = indexedDB.open('collections-browser-cache', 1);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('apiReads')) db.createObjectStore('apiReads', { keyPath: 'key' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
    });
    return cacheDbPromise;
}
async function readClientEntry(key) {
    const db = await openClientCache();
    if (!db) return null;
    return new Promise(resolve => {
        try {
            const request = db.transaction('apiReads', 'readonly').objectStore('apiReads').get(key);
            request.onsuccess = () => resolve(request.result || null);
            request.onerror = () => resolve(null);
        } catch { resolve(null); }
    });
}
async function writeClientEntry(entry) {
    const db = await openClientCache();
    if (!db) return;
    try {
        const tx = db.transaction('apiReads', 'readwrite');
        const store = tx.objectStore('apiReads');
        store.put(entry);
        // Keep the browser cache bounded. Oldest entries are removed first.
        const all = store.getAll();
        all.onsuccess = () => {
            const rows = (all.result || []).sort((a, b) => b.at - a.at);
            let kept = 0;
            let bytes = 0;
            for (const row of rows) {
                const rowBytes = String(row.body || '').length * 2;
                if (kept >= READ_CACHE_MAX || bytes + rowBytes > READ_CACHE_MAX_BYTES) store.delete(row.key);
                else { kept += 1; bytes += rowBytes; }
            }
        };
    } catch { /* Private browsing / quota restrictions: memory cache still works. */ }
}
async function clearClientEntries() {
    const db = await openClientCache();
    if (!db) return;
    try {
        db.transaction('apiReads', 'readwrite').objectStore('apiReads').clear();
    } catch { /* ignore */ }
}
// One save can change figures on many screens (marking an invoice paid also creates a payment and moves dashboard,
// report and forecast totals), so any save drops every cached read.
export function clearReadCache() {
    readEpoch += 1;
    readAnswers.clear();
    readInflight.clear();
    void clearClientEntries();
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('collections-api-cache-cleared'));
}
function cacheableRead(path, method, init) {
    if (method !== 'GET' || (init && (init.cache === 'no-store' || init.cache === 'reload'))) return false;
    const p = path.replace(/^https?:\/\/[^/]+/, '').toLowerCase();
    return !NEVER_CACHE.some(prefix => p.startsWith(prefix)) && !NEVER_WORDS.some(w => p.includes(w));
}
// A caller's abort signal stops that caller's wait only; a request shared with other callers carries on.
function abortable(promise, signal) {
    if (!signal) return promise;
    const reason = () => signal.reason || new DOMException('The request was aborted.', 'AbortError');
    if (signal.aborted) return Promise.reject(reason());
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(reason());
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
}
function impersonationTag() {
    return (typeof document !== 'undefined' && document.cookie.match(/(?:^|; )impersonate=([^;]*)/)?.[1]) || '';
}
function responseFromEntry(entry) {
    return new Response(entry.body, { status: entry.status, statusText: entry.statusText || '', headers: entry.headers || { 'Content-Type': entry.type || 'application/json' } });
}
if (typeof window !== 'undefined' && !window.__collectionsFetchPatched) {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const sameApi = url.startsWith('/api/') ||
            url.startsWith(`${window.location.origin}/api/`) ||
            (API.startsWith('http') && url.startsWith(`${API}/`));
        if (!sameApi) return nativeFetch(input, init);

        const inputHeaders = (typeof Request !== 'undefined' && input instanceof Request) ? input.headers : undefined;
        const headers = new Headers((init && init.headers) || inputHeaders || undefined);
        const token = readStored(TOKEN_KEY);
        if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
        const method = String(init.method || (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')).toUpperCase();
        const send = () => nativeFetch(input, { ...init, headers, credentials: 'same-origin' });

        if (method !== 'GET' && method !== 'HEAD') {
            // Usage heartbeat is telemetry only: it must never evict business data.
            if (/\/api\/usage\/heartbeat(?:[?#]|$)/i.test(url)) return send();
            // Cleared when the save starts and again when it ends, however it ends: a failed or timed-out save may still have applied.
            clearReadCache();
            const call = send();
            call.then(clearReadCache, clearReadCache);
            return call;
        }
        if (typeof input !== 'string' || !cacheableRead(url, method, init)) return send();

        const key = `${tokenFingerprint(token)}${impersonationTag()}|${url}`;
        const epoch = readEpoch;
        const refresh = () => {
            // A Response body can be read once, so every caller that shares a request gets its own copy.
            if (readInflight.has(key)) return readInflight.get(key).then(response => response.clone());
            const shared = nativeFetch(input, { ...init, headers, credentials: 'same-origin', signal: AbortSignal.timeout(SHARED_READ_TIMEOUT_MS) });
            const pending = shared.then(async response => {
                if (!response.ok || !(response.headers.get('content-type') || '').includes('application/json')) return response;
                const copy = response.clone();
                const body = await copy.text();
                const entry = {
                    key, at: Date.now(), body, status: response.status, statusText: response.statusText,
                    headers: [['Content-Type', copy.headers.get('content-type') || 'application/json']], type: copy.headers.get('content-type') || 'application/json'
                };
                if (epoch === readEpoch) {
                    // Do not persist very large ledger payloads: they create long
                    // IndexedDB transactions and can evict useful small summaries.
                    if (body.length * 2 <= READ_CACHE_MAX_ENTRY_BYTES) {
                        readAnswers.set(key, entry);
                        let memoryBytes = 0;
                        for (const cached of readAnswers.values()) memoryBytes += String(cached.body || '').length * 2;
                        while (readAnswers.size > READ_CACHE_MAX || memoryBytes > READ_CACHE_MEMORY_MAX_BYTES) {
                            const oldestKey = readAnswers.keys().next().value;
                            const oldest = readAnswers.get(oldestKey);
                            memoryBytes -= String(oldest?.body || '').length * 2;
                            readAnswers.delete(oldestKey);
                        }
                        void writeClientEntry(entry);
                    }
                }
                return response;
            }).finally(() => { if (readInflight.get(key) === pending) readInflight.delete(key); });
            readInflight.set(key, pending);
            return pending.then(response => response.clone());
        };

        // Only answers younger than five minutes are served. Showing older ones while refreshing behind the page's back left
        // screens on figures up to 30 minutes old, because nothing re-rendered when the new answer arrived.
        const hit = readAnswers.get(key) || await readClientEntry(key);
        if (hit && Date.now() - hit.at <= READ_CACHE_MS && !init.signal?.aborted) {
            readAnswers.set(key, hit);
            return responseFromEntry(hit);
        }
        return abortable(refresh(), init.signal);
    };
    window.__collectionsFetchPatched = true;
}

export function SessionProvider({ children }) {
    const [user, setUser] = useState(readUser);
    const [status, setStatus] = useState(readStored(TOKEN_KEY) ? 'loading' : 'unauthenticated');

    const refresh = async () => {
        const token = readStored(TOKEN_KEY);
        if (!token) {
            setUser(null);
            setStatus('unauthenticated');
            return false;
        }
        if (!sessionRefreshPromise) {
            sessionRefreshPromise = (async () => {
                const res = await fetch(`${API}/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
                if (!res.ok) {
                    const error = new Error(`Session validation failed (${res.status})`);
                    error.status = res.status;
                    throw error;
                }
                const me = await res.json();
                return { id: me.id, username: me.username || me.name, name: me.name || me.username, role: me.role, email: me.email };
            })().finally(() => { sessionRefreshPromise = null; });
        }
        try {
            const next = await sessionRefreshPromise;
            // A user may have signed out while the validation request was in flight.
            if (readStored(TOKEN_KEY) !== token) return false;
            writeStored(USER_KEY, JSON.stringify(next));
            setUser(next);
            setStatus('authenticated');
            return true;
        } catch (error) {
            // Only a definitive auth rejection should sign the user out.
            // Network failures and 5xx outages keep the saved session and show
            // the cached shell instead of unexpectedly returning to login.
            if ([401, 403].includes(error?.status) && readStored(TOKEN_KEY) === token) {
                removeStored(TOKEN_KEY);
                removeStored(USER_KEY);
                clearReadCache();
                setUser(null);
                setStatus('unauthenticated');
            } else if (readStored(TOKEN_KEY) === token && readUser()) {
                setUser(readUser());
                setStatus('authenticated');
            }
            return false;
        }
    };

    useEffect(() => {
        refresh();
        const listener = () => {
            const nextUser = readUser();
            const hasToken = !!readStored(TOKEN_KEY);
            setUser(nextUser);
            setStatus(hasToken ? 'authenticated' : 'unauthenticated');
            if (hasToken) refresh();
        };
        window.addEventListener('collections-auth-changed', listener);
        return () => window.removeEventListener('collections-auth-changed', listener);
    }, []);

    const value = useMemo(() => ({ data: user ? { user } : null, status, refresh }), [user, status]);
    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useSession() { return useContext(AuthContext); }

export async function signIn(_provider, options = {}) {
    try {
        const res = await fetch(`${API}/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: options.login || options.username || options.email,
                email: options.email,
                password: options.password,
            }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { error: data.detail || 'Invalid credentials', status: res.status };
        if (!data.access_token || !data.user) return { error: 'The server returned an incomplete login response.' };

        writeStored(TOKEN_KEY, data.access_token);
        writeStored(USER_KEY, JSON.stringify(data.user));
        window.dispatchEvent(new Event('collections-auth-changed'));
        return { error: null, ok: true };
    } catch (e) {
        return { error: e?.message || 'Unable to connect to server' };
    }
}

export async function signOut() {
    clearReadCache();
    try {
        if (document.cookie.includes('impersonate=')) {
            await fetch(`${API}/auth/impersonate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'exit' }),
            });
        }
    } catch { /* continue signing out locally */ }
    removeStored(TOKEN_KEY);
    removeStored(USER_KEY);
    window.dispatchEvent(new Event('collections-auth-changed'));
    window.location.replace(new URL('/login', window.location.origin).toString());
    return { ok: true };
}
