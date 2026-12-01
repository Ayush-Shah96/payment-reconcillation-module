export async function safeJson(res, fallback) {
    const text = await res.text();
    if (!text)
        return fallback;
    try {
        const parsed = JSON.parse(text);
        if (Array.isArray(fallback) && !Array.isArray(parsed))
            return fallback;
        return parsed;
    }
    catch {
        return fallback;
    }
}
export async function fetchJson(url, init, fallback) {
    try {
        const res = await fetch(url, init);
        return safeJson(res, fallback);
    }
    catch {
        return fallback;
    }
}
