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
    return fetch(input, {
        ...init,
        headers,
        credentials: 'same-origin',
    });
}
