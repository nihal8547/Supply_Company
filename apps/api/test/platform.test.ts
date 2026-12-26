import type { NestExpressApplication } from '@nestjs/platform-express';
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { client, firstSignIn, newCompany, signIn, start, type Call } from './client.js';

/** What runs the platform (Superadmin), and the pages before signing in. */
let app: NestExpressApplication; let gateway: Server; let root: Call;
let a: Awaited<ReturnType<typeof newCompany>>; let b: typeof a;
const sent: any[] = [];
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); };
const get = (path: string) => ok(root('GET', path));
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const until = async <T>(f: () => T | undefined) => { for (let i = 0; i < 100; i++) { const r = f(); if (r) return r; await new Promise((x) => setTimeout(x, 30)); } throw new Error('nothing came'); };

beforeAll(async () => {
  gateway = createServer((req, res) => { let raw = ''; req.on('data', (d) => (raw += d)).on('end', () => { sent.push(JSON.parse(raw)); res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 200, body: { key: { id: 'M1' } } })); }); });
  await new Promise<void>((r) => gateway.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { MESSAGE_GATEWAY_URL: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/`, MESSAGE_GATEWAY_KEY: 'g'.repeat(40), MESSAGE_HOOK_KEY: 'h'.repeat(40) });
  app = await start();
  root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Renter One', { ends_on: day(5) }); b = await newCompany(root, 'Renter Two');
});
beforeEach(async () => { const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); });
afterAll(async () => { await app?.close(); gateway?.close(); });

describe('superadmin', () => {
  it('finds companies by owner, plan, state and end of the plan, in any order', async () => {
    const names = async (q: string) => (await get(`/platform/companies?size=100&${q}`)).rows.map((c: any) => c.name).filter((n: string) => n.startsWith('Renter'));
    expect(await names('q=owner@renterone')).toEqual(['Renter One']);
    expect(await names('q=Renter&sort=name')).toEqual(['Renter One', 'Renter Two']); expect(await names('q=Renter&sort=-name')).toEqual(['Renter Two', 'Renter One']);
    for (const s of ['plan', 'ends_on', '-users', 'status', 'created_at']) expect(await names(`q=Renter&sort=${s}`)).toHaveLength(2);
    expect(await names('ends=soon')).toEqual(['Renter One']); expect(await names('ends=over')).toEqual([]);
    expect(await names('status=suspended&q=Renter')).toEqual([]);
    const { plan } = (await get('/platform/companies?q=Renter')).rows[0]; expect(await names(`q=Renter&plan_id=${plan.id}`)).toHaveLength(2);
  });
  it('shows one company: people, limits and use, and nothing of its business', async () => {
    const c = await get(`/platform/companies/${a.id}`);
    expect(c).toMatchObject({ name: 'Renter One', currency: 'QAR', used: { users: 1, whatsapp_numbers: 0 }, users: [{ email: a.email, is_owner: true, locked: false }] });
    expect(JSON.stringify(c)).not.toMatch(/password_hash|locked_until/);
    await fail(root('GET', `/platform/companies/${crypto.randomUUID()}`), 404);
  });
  it('keeps the paid-until day, and tells only the owner when it is near', async () => {
    const me = async () => (await ok(a.owner('GET', '/auth/me'))).company.plan_ends_on;
    expect((await me()).slice(0, 10)).toBe(day(5));
    await ok(root('PATCH', `/platform/companies/${a.id}`, { ends_on: day(60) })); expect(await me()).toBeNull();
    await ok(root('PATCH', `/platform/companies/${a.id}`, { ends_on: day(-1) })); expect((await me()).slice(0, 10)).toBe(day(-1)); // over, and still working
    expect((await get('/platform/dashboard')).paid.map((x: any) => x.name)).toContain('Renter One');
    await ok(root('PATCH', `/platform/companies/${a.id}`, { ends_on: null })); expect(await me()).toBeNull();
    expect((await ok(a.owner('GET', '/company/audit-log?q=paid%20until'))).rows[0]).toMatchObject({ summary: expect.stringContaining('Renter One: paid until') });
    await fail(root('PATCH', `/platform/companies/${a.id}`, { ends_on: 'soon' }), 400);
  });
  it('suspends and activates a company', async () => {
    await ok(root('PATCH', `/platform/companies/${b.id}`, { status: 'suspended' }));
    expect((await ok(b.owner('GET', '/auth/me'))).company).toBeNull(); expect((await b.owner('GET', '/customers')).status).toBeGreaterThanOrEqual(401); await fail(client()('POST', '/auth/login', { email: b.email, password: 'Own-Secret-2041' }), 403, /suspended/);
    await ok(root('PATCH', `/platform/companies/${b.id}`, { status: 'active' }));
    await signIn(b.email, 'Own-Secret-2041');
  });
  it('gives the owner a new password, or another owner', async () => {
    const old = await signIn(b.email, 'Own-Secret-2041');
    const r = await ok(root('POST', `/platform/companies/${b.id}/reset-owner`));
    expect(r.email).toBe(b.email); await fail(old('GET', '/auth/me'), 401); await fail(client()('POST', '/auth/login', { email: b.email, password: 'Own-Secret-2041' }), 401);
    const owner = await firstSignIn(b.email, r.temporary_password, 'Next-Secret-2042');
    await fail(root('PATCH', `/platform/companies/${b.id}/owner`, { name: 'X', email: a.email }), 409);
    await ok(root('PATCH', `/platform/companies/${b.id}/owner`, { name: 'New Boss', email: 'Boss@RenterTwo.test' }));
    await fail(owner('GET', '/auth/me'), 401); b.owner = await signIn('boss@rentertwo.test', 'Next-Secret-2042');
    expect((await ok(b.owner('GET', '/company/audit-log?q=owner'))).rows.map((x: any) => x.summary).join()).toMatch(/New Boss/);
  });
  it('has several admins, who cannot lock everyone out', async () => {
    const add = await ok(root('POST', '/platform/admins', { name: 'Second Admin', email: 'second@test.local' }));
    await fail(root('POST', '/platform/admins', { name: 'Again', email: a.email }), 409);
    const second = await firstSignIn('second@test.local', add.temporary_password);
    const me = (await ok(second('GET', '/platform/admins'))).find((x: any) => x.you); expect(me.email).toBe('second@test.local');
    await fail(second('PATCH', `/platform/admins/${me.id}`, { status: 'blocked' }), 400, /yourself/); await fail(second('POST', `/platform/admins/${me.id}/reset-password`), 400);
    await ok(root('PATCH', `/platform/admins/${me.id}`, { status: 'blocked' }));
    await fail(second('GET', '/platform/admins'), 401); await fail(client()('POST', '/auth/login', { email: 'second@test.local', password: 'Own-Secret-2041' }), 401);
    await ok(root('PATCH', `/platform/admins/${me.id}`, { status: 'active' }));
    const r = await ok(root('POST', `/platform/admins/${me.id}/reset-password`)); await firstSignIn('second@test.local', r.temporary_password);
    // A company's owner is no platform admin, and cannot be reached as one.
    const owner = (await get(`/platform/companies/${a.id}`)).users[0].id; await fail(root('PATCH', `/platform/admins/${owner}`, { status: 'blocked' }), 404); await fail(a.owner('GET', '/platform/admins'), 404);
  });
  it('deletes a plan nobody has', async () => {
    const plan = { name: 'Trial plan', module_keys: [], max_users: 1, max_whatsapp_numbers: 0, monthly_ai_budget: 0, is_active: true };
    const p = await ok(root('POST', '/platform/plans', plan));
    await ok(root('PATCH', `/platform/companies/${b.id}`, { plan_id: p.id }));
    await fail(root('DELETE', `/platform/plans/${p.id}`), 409, /Companies use/);
    expect((await get('/platform/dashboard')).full.map((x: any) => x.name)).toContain('Renter Two');
    const roles = (await ok(b.owner('GET', '/roles'))).roles; expect((await b.owner('POST', '/users', { name: 'More', email: 'more@rentertwo.test', role_ids: [roles.find((x: any) => x.name === 'Salesman').id] })).status).toBeGreaterThanOrEqual(400);
    const first = (await get('/platform/plans')).find((x: any) => x.id !== p.id && x.is_active); await ok(root('PATCH', `/platform/companies/${b.id}`, { plan_id: first.id }));
    await ok(root('DELETE', `/platform/plans/${p.id}`)); await fail(root('DELETE', `/platform/plans/${p.id}`), 404);
  });
  it('sums up the platform and writes down what admins do', async () => {
    const d = await get('/platform/dashboard');
    expect(d.companies.active).toBeGreaterThanOrEqual(2); expect(d.companies.new).toBeGreaterThanOrEqual(2); expect(d.companies.in_use).toBeGreaterThanOrEqual(2); expect(d.months).toHaveLength(6); expect(d.months[5].added).toBeGreaterThanOrEqual(2); expect(d.services.messages).toBe(true);
    const log = await get('/platform/activity?size=100'); const all = log.rows.map((x: any) => x.summary).join('\n');
    for (const x of ['Created Renter One for', 'suspended', 'activated', 'new temporary password for the owner', 'New Boss', 'Added Second Admin', 'Blocked the platform admin', 'Deleted the plan Trial plan', 'signed in']) expect(all).toContain(x);
    expect((await get('/platform/activity?q=Trial&sort=user_name')).total).toBe(4); expect((await get(`/platform/activity?from=${day(2)}`)).total).toBe(0);
    await fail(a.owner('GET', '/platform/activity'), 404); await fail(a.owner('GET', '/platform/dashboard'), 404);
  });
  it('opens a company only while it allows support, and only to look', async () => {
    const support = { cookie: `support=${a.id}` };
    const me = async () => ok(root('GET', '/auth/me', undefined, support));
    expect(await me()).toMatchObject({ support: false, company: null }); await fail(root('GET', '/customers', undefined, support), 403);
    await ok(a.owner('POST', '/company/support-access', { reason: 'Help with items', hours: 1 }));
    const seen = await me(); expect(seen).toMatchObject({ support: true, company: { name: 'Renter One' } }); expect(seen.sidebar.length).toBeGreaterThan(3);
    await ok(root('GET', '/customers', undefined, support)); await ok(root('GET', '/dashboard', undefined, support));
    await fail(root('POST', '/customers', { name: 'No' }, support), 403, /only look/); await fail(root('PATCH', '/company', { name: 'No' }, support), 403);
    await ok(root('GET', '/platform/dashboard', undefined, support)); // the platform's own pages go on working
    // The cookie does nothing for anyone else.
    expect((await ok(b.owner('GET', '/auth/me', undefined, support))).company.name).toBe('Renter Two');
    await ok(a.owner('DELETE', '/company/support-access')); expect((await me()).support).toBe(false);
  });
});

describe('forgotten password', () => {
  const token = (m: any) => /reset-password#([\w-]{43})/.exec(m.text)![1]!;
  const mail = async (to: string, n = 1) => until(() => { const l = sent.filter((m) => m.action === 'send_email' && m.to === to); return l.length >= n ? l[n - 1] : undefined; });
  const ask = (email: string) => client()('POST', '/auth/forgot', { email });
  it('shows the product before signing in, and nothing else', async () => {
    const r = await ok(client()('GET', '/auth/branding'));
    expect(Object.keys(r).sort()).toEqual(['can_reset', 'logo_url', 'primary_color', 'product_name', 'support_email']); expect(r.can_reset).toBe(true);
  });
  it('sends a link that works once, and signs out every device', async () => {
    const before = await signIn(a.email, 'Own-Secret-2041');
    expect((await ask(a.email.toUpperCase())).body).toEqual((await ask('nobody@nowhere.test')).body);
    const first = token(await mail(a.email)); await ask(a.email); const second = token(await mail(a.email, 2));
    const use = (t: string, password = 'Brand-New-2043') => client()('POST', '/auth/reset', { token: t, password });
    await fail(use(first), 422, /too old/); // only the newest
    await fail(use(second, 'short'), 400); await fail(use('x'.repeat(43)), 422);
    const both = await Promise.all([use(second), use(second)]); expect(both.map((r) => r.status).sort()).toEqual([200, 422]);
    await fail(before('GET', '/auth/me'), 401); a.owner = await signIn(a.email, 'Brand-New-2043'); await fail(use(second), 422);
    expect((await ok(a.owner('GET', '/company/audit-log?q=email%20link'))).total).toBe(1);
    expect(sent.some((m) => m.to === 'nobody@nowhere.test')).toBe(false);
  });
  it('unlocks an account locked by wrong passwords', async () => {
    for (let i = 0; i < 5; i++) await fail(client()('POST', '/auth/login', { email: 'boss@rentertwo.test', password: 'wrong-guess-1' }), 401);
    await fail(client()('POST', '/auth/login', { email: 'boss@rentertwo.test', password: 'Next-Secret-2042' }), 401); expect((await get(`/platform/companies/${b.id}`)).users[0].locked).toBe(true);
    await ask('boss@rentertwo.test'); await ok(client()('POST', '/auth/reset', { token: token(await mail('boss@rentertwo.test')), password: 'Third-Secret-2044' })); await signIn('boss@rentertwo.test', 'Third-Secret-2044');
  });
  it('sends nothing to people of a suspended company, and not more than three an hour', async () => {
    await ok(root('PATCH', `/platform/companies/${b.id}`, { status: 'suspended' })); const n = sent.length;
    for (let i = 0; i < 3; i++) expect((await ask('boss@rentertwo.test')).status).toBe(200);
    expect((await ask('boss@rentertwo.test')).status).toBe(429); await new Promise((r) => setTimeout(r, 200)); expect(sent.length).toBe(n);
    await ok(root('PATCH', `/platform/companies/${b.id}`, { status: 'active' }));
  });
  it('brings a platform admin back from the server itself', async () => {
    const run = (...args: string[]) => execFileSync('node', ['dist/reset-admin.js', ...args], { env: process.env, encoding: 'utf8', stdio: 'pipe' });
    expect(() => run('nobody@nowhere.test')).toThrow();
    const password = /password: (\S+)/.exec(run('second@test.local'))![1]!;
    await firstSignIn('second@test.local', password, 'Fourth-Secret-2045');
  });
});
