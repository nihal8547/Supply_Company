export class ApiError extends Error {
  constructor(public status: number, message: string, public body: Record<string, unknown> = {}) { super(message); }
  /** Messages by field name, for showing next to inputs. */
  get fields(): Record<string, string> {
    return Object.fromEntries(((this.body.fields as { field: string; message: string }[]) ?? []).map((f) => [f.field, f.message]));
  }
}
/** Set while a form holds something that is not saved (see components/unsaved.tsx). */
export const work = { unsaved: false };
/** When each record on the screen was last changed, so that saving can tell if someone else changed it since. */
const seen = new Map<string, string>();
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/;
function remember(path: string, data: unknown) {
  const base = path.split('?')[0]!;
  const one = data as { id?: string; updated_at?: string; rows?: unknown };
  if (seen.size > 2000) seen.clear();
  if (one?.id && one.updated_at && base.endsWith(`/${one.id}`)) seen.set(base, one.updated_at);
  const rows = Array.isArray(data) ? data : Array.isArray(one?.rows) ? one.rows : [];
  for (const r of rows as { id?: string; updated_at?: string }[]) if (r?.id && r.updated_at) seen.set(`${base}/${r.id}`, r.updated_at);
}
/** Pages for someone who is not signed in. */
const OPEN = /^\/(login|forgot-password|reset-password)$/;
/** New records whose answer never came. The same save again carries the same key, so the server does not make it twice. */
const unanswered = new Map<string, string>();
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export async function api<T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let r: Response;
  const json = body === undefined ? undefined : JSON.stringify(body);
  const parts = path.split('/');
  const record = method === 'PATCH' && UUID.test(parts[2] ?? '') ? parts.slice(0, 3).join('/') : '';
  const version = seen.get(record);
  const save = method === 'POST' ? `${path} ${json}` : '';
  const key = save && (unanswered.get(save) ?? newKey());
  if (save) unanswered.set(save, key);
  try {
    r = await fetch(`/api/v1${path}`, { method, headers: { 'x-requested-with': 'webbea', ...(json !== undefined && { 'content-type': 'application/json' }), ...(version && { 'x-seen': version }), ...(key && { 'idempotency-key': key }) }, body: json });
  } catch {
    throw new ApiError(0, 'No connection. Check your internet and try again.');
  }
  const text = await r.text();
  let data: Record<string, unknown> = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* not JSON: a proxy error page */ }
  if (save && (r.ok || (r.status < 500 && data.code !== 'SAVING'))) unanswered.delete(save);
  if (r.ok) {
    if (method === 'GET') remember(path, data);
    // Saved: what is on the screen is no longer at risk, and the old version is no longer the one to compare with.
    if (method === 'PATCH' || method === 'PUT') { work.unsaved = false; seen.delete(record); if (record) remember(record, data); }
    return data as T;
  }
  // Told once. Whoever saves again after reading it wants to keep their own.
  if (data.code === 'CHANGED') seen.delete(record);
  if (r.status === 401 && !OPEN.test(location.pathname)) {
    if (work.unsaved) throw new ApiError(401, 'You were signed out. What you typed is still here: sign in again in a new tab, then come back and save.', data);
    location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
  }
  throw new ApiError(r.status, (data.message as string) ?? 'The server did not answer properly. Try again.', data);
}
