import { apiFetch } from '@/lib/apiFetch';

/** Download a file from an authenticated API endpoint (the bearer token cannot ride on a plain <a href>). */
export async function downloadFile(url, fallbackName, init = {}) {
    const response = await apiFetch(url, { cache: 'no-store', ...init });
    if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.detail || payload.message || `Download failed (${response.status})`);
    }
    const blob = await response.blob();
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = (response.headers.get('Content-Disposition') || '').match(/filename="?([^";]+)"?/)?.[1] || fallbackName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** ?a=1&b=2 from an object, leaving out empty values. */
export function queryString(params) {
    const q = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => { if (value !== '' && value !== null && value !== undefined) q.set(key, String(value)); });
    const text = q.toString();
    return text ? `?${text}` : '';
}
