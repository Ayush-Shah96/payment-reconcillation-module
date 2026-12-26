import { apiFetch } from '@/lib/shared/apiFetch';

/* Every Sales Tracker call goes through the Corporate API with the person's own login token. */
export async function salesApi(path, { method = 'GET', body } = {}) {
  const res = await apiFetch(`/api/sales${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data.detail;
    const message = typeof detail === 'string'
      ? detail
      : Array.isArray(detail) ? detail.map((d) => d.msg).join('; ') : `Request failed (${res.status})`;
    throw new Error(message);
  }
  return data;
}
