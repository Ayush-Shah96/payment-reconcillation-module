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

// Preserve the old fetch call sites and attach the bearer token to API calls.
if (typeof window !== 'undefined' && !window.__collectionsFetchPatched) {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input, init = {}) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const sameApi = url.startsWith('/api/') ||
            url.startsWith(`${window.location.origin}/api/`) ||
            (API.startsWith('http') && url.startsWith(`${API}/`));
        if (!sameApi) return nativeFetch(input, init);

        const inputHeaders = (typeof Request !== 'undefined' && input instanceof Request) ? input.headers : undefined;
        const headers = new Headers((init && init.headers) || inputHeaders || undefined);
        const token = readStored(TOKEN_KEY);
        if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
        return nativeFetch(input, { ...init, headers, credentials: 'same-origin' });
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
        try {
            const res = await fetch(`${API}/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
            if (!res.ok) throw new Error(`Session validation failed (${res.status})`);
            const me = await res.json();
            const next = {
                id: me.id,
                username: me.username || me.name,
                name: me.name || me.username,
                role: me.role,
                email: me.email,
            };
            writeStored(USER_KEY, JSON.stringify(next));
            setUser(next);
            setStatus('authenticated');
            return true;
        } catch {
            removeStored(TOKEN_KEY);
            removeStored(USER_KEY);
            setUser(null);
            setStatus('unauthenticated');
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
