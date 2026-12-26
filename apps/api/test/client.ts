import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';

let base = '';
let ipCounter = 0;
export async function start() {
  const { createApp } = await import('../dist/app.js');
  const app: NestExpressApplication = await createApp({ quiet: true });
  await app.listen(0, '127.0.0.1');
  base = `${await app.getUrl()}/api/v1`;
  return app;
}
export interface Reply { status: number; body: any; headers: Headers }
export type Call = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<Reply>;

export function client(token?: string): Call {
  // Each client has its own address, so the per-address limits do not mix between tests.
  const ip = `10.0.${ipCounter >> 8}.${ipCounter++ & 255}`;
  return async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, 'x-requested-with': 'webbea', ...(token && { authorization: `Bearer ${token}` }), ...headers },
    });
    const text = await r.text();
    return { status: r.status, headers: r.headers, body: !text ? null : r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
}
export async function signIn(email: string, password: string): Promise<Call> {
  const r = await client()('POST', '/auth/login', { email, password, token: true });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.body)}`);
  return client(r.body.token);
}
/** Signs in with a temporary password and replaces it, as a new user does. */
export async function firstSignIn(email: string, temporary: string, password = 'Own-Secret-2041') {
  const call = await signIn(email, temporary);
  const r = await call('POST', '/auth/password', { current: temporary, password });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return call;
}
export async function newCompany(root: Call, name: string, extra: object = {}) {
  const plans = await root('GET', '/platform/plans');
  const email = `owner@${name.toLowerCase().replaceAll(' ', '')}.test`;
  const r = await root('POST', '/platform/companies', { name, plan_id: plans.body[0].id, owner_name: `${name} Owner`, owner_email: email, ...extra });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return { id: r.body.id as string, email, owner: await firstSignIn(email, r.body.temporary_password) };
}
export async function addUser(owner: Call, roleName: string, email: string) {
  const { roles } = (await owner('GET', '/roles')).body;
  const role = roles.find((r: { name: string }) => r.name === roleName);
  const r = await owner('POST', '/users', { name: roleName, email, role_ids: [role.id] });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return { id: r.body.id as string, roleId: role.id as string, call: await firstSignIn(email, r.body.temporary_password) };
}
/** Direct connection with the API's own database role. */
export async function asApi(companyId: string | null, fn: (db: pg.Client) => Promise<void>) {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    if (companyId) await db.query("SELECT set_config('app.company_id', $1, true)", [companyId]);
    await fn(db);
  } finally {
    await db.query('ROLLBACK').catch(() => {});
    await db.end();
  }
}
