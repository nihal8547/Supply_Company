export class ApiError extends Error {
  constructor(public status: number, message: string, public body: Record<string, unknown> = {}) { super(message); }
  /** Messages by field name, for showing next to inputs. */
  get fields(): Record<string, string> {
    return Object.fromEntries(((this.body.fields as { field: string; message: string }[]) ?? []).map((f) => [f.field, f.message]));
  }
}
export async function api<T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api/v1${path}`, { method, headers: { 'x-requested-with': 'webbea', ...(body !== undefined && { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'No connection. Check your internet and try again.');
  }
  const text = await r.text();
  let data: Record<string, unknown> = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* not JSON: a proxy error page */ }
  if (r.ok) return data as T;
  if (r.status === 401 && location.pathname !== '/login') location.assign('/login');
  throw new ApiError(r.status, (data.message as string) ?? 'The server did not answer properly. Try again.', data);
}
