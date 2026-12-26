import type { NestExpressApplication } from '@nestjs/platform-express';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addUser, asApi, client, newCompany, signIn, start, type Call } from './client.js';

/** Goes through every address of the API, also those added later: nobody has to remember to test a new one. */
let app: NestExpressApplication;
let a: Awaited<ReturnType<typeof newCompany>>;
let b: Awaited<ReturnType<typeof newCompany>>;
let nobody: Call;
interface Route { method: string; path: string; access: { kind: string; module?: string; action?: string } }
let routes: Route[];
const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const reset = async () => { const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); };
/** Several at a time, with the counters cleared so that the limits do not hide an answer. */
async function each<T>(xs: T[], f: (x: T) => Promise<void>) { for (let i = 0; i < xs.length; i += 8) { await reset(); await Promise.all(xs.slice(i, i + 8).map(f)); } }
const NONE = '00000000-0000-4000-8000-000000000000';
const fill = (path: string, id = NONE) => path.replace(/:(\w+)/g, (_, k: string) => (/id$|^id|doc/i.test(k) ? id : 'x'));

beforeAll(async () => {
  app = await start();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Safe Co');
  b = await newCompany(root, 'Curious Co');
  const role = await ok(a.owner('POST', '/roles', { name: 'Nothing', permissions: [], own_records_only: false, can_see_cost: false, approve_limit: null, branch_ids: [] }));
  const u = await ok(a.owner('POST', '/users', { name: 'No Rights', email: 'none@safeco.test', role_ids: [role.id] }));
  const { firstSignIn } = await import('./client.js');
  nobody = await firstSignIn('none@safeco.test', u.temporary_password);
  // Every controller with its rule, read from the running application.
  const { ACCESS } = await import('../dist/auth/context.js');
  const { AppModule } = await import('../dist/app.js');
  const list = Reflect.getMetadata('controllers', AppModule) as (new () => object)[];
  const scan = new MetadataScanner(); const reflect = new Reflector();
  routes = list.flatMap((c) => scan.getAllMethodNames(c.prototype).flatMap((name) => {
    const h = (c.prototype as Record<string, () => void>)[name]!;
    const verb = Reflect.getMetadata('method', h) as number | undefined;
    if (verb === undefined) return [];
    const path = `/${[Reflect.getMetadata('path', c), Reflect.getMetadata('path', h)].map((p) => String(p ?? '').replace(/^\/|\/$/g, '')).filter(Boolean).join('/')}`;
    return [{ method: METHODS[verb]!, path, access: reflect.getAllAndOverride(ACCESS, [h, c]) }];
  }));
});
afterAll(() => app?.close());

describe('every address', () => {
  it('has a rule, and only sign-in, health, branding and the enquiry page are open', () => {
    expect(routes.length).toBeGreaterThan(400);
    expect(routes.filter((r) => !r.access)).toEqual([]);
    expect(routes.filter((r) => r.access.kind === 'public').map((r) => `${r.method} ${r.path}`).sort()).toMatchInlineSnapshot(`
      [
        "GET /auth/branding",
        "GET /health",
        "GET /public/enquiry/:key",
        "GET /public/enquiry/:key/logo",
        "GET /public/portal/:key",
        "GET /public/portal/:key/invoices",
        "GET /public/portal/:key/invoices/:id/pdf",
        "GET /public/portal/:key/items",
        "GET /public/portal/:key/items/:id/photo",
        "GET /public/portal/:key/logo",
        "GET /public/portal/:key/orders",
        "GET /public/portal/:key/orders/:id",
        "GET /public/portal/:key/quotations",
        "GET /public/portal/:key/quotations/:id",
        "GET /public/portal/:key/quotations/:id/pdf",
        "GET /public/portal/:key/statement",
        "GET /public/portal/:key/statement/pdf",
        "POST /auth/forgot",
        "POST /auth/login",
        "POST /auth/reset",
        "POST /public/enquiry/:key",
        "POST /public/portal/:key/orders",
        "POST /public/portal/:key/orders/calculate",
        "POST /public/portal/:key/quotations/:id/answer",
        "POST /trips/positions",
      ]
    `);
  });
  it('is closed to strangers', async () => {
    const wrong: string[] = [];
    await each(routes.filter((r) => r.access.kind !== 'public'), async (r) => {
      const x = await client()(r.method, fill(r.path), r.method === 'GET' ? undefined : {});
      if (x.status !== 401) wrong.push(`${r.method} ${r.path} ${x.status}`);
    });
    expect(wrong).toEqual([]);
  });
  it('is closed to someone without rights, and hides the platform', async () => {
    const wrong: string[] = [];
    await each(routes.filter((r) => ['perm', 'platform'].includes(r.access.kind)), async (r) => {
      const x = await nobody(r.method, fill(r.path), r.method === 'GET' ? undefined : {});
      if (x.status !== (r.access.kind === 'platform' ? 404 : 403)) wrong.push(`${r.method} ${r.path} ${x.status}`);
    });
    expect(wrong).toEqual([]);
  });
  it('is closed to the owner of a company when it belongs to the platform', async () => {
    const wrong: string[] = [];
    await each(routes.filter((r) => r.access.kind === 'platform'), async (r) => { const x = await a.owner(r.method, fill(r.path), r.method === 'GET' ? undefined : {}); if (x.status !== 404) wrong.push(`${r.method} ${r.path} ${x.status}`); });
    expect(wrong).toEqual([]);
  });
  it('never breaks on nonsense', async () => {
    const wrong: string[] = [];
    const junk: [string, unknown][] = [[NONE, {}], ["' OR 1=1 --", { q: "'; DROP TABLE users; --" }], ['..%2f..%2fetc', []], [NONE, { __proto__: { admin: true }, constructor: 1, lines: [{}], id: NONE }], [NONE, 'text'], [NONE, { lines: 'x', amount: -1, date: '9999-99-99' }]];
    await each(routes.filter((r) => !['machine'].includes(r.access.kind) && !/logout|\/auth\/sessions/.test(r.path)).flatMap((r) => junk.map((j) => [r, j] as const)), async ([r, [id, body]]) => {
      const q = r.method === 'GET' ? `?q=${encodeURIComponent("%'\"\\\\ \u0000")}&page=-1&sort=${encodeURIComponent('name;drop')}` : '';
      const path = r.path.replace(/:(\w+)/g, () => encodeURIComponent(id));
      const x = await a.owner(r.method, path + q, r.method === 'GET' ? undefined : body);
      if (x.status >= 500) wrong.push(`${r.method} ${path} ${JSON.stringify(body)} ${x.status} ${JSON.stringify(x.body).slice(0, 120)}`);
      if (/prisma|postgres|SELECT |node_modules|\bat \/|stack/i.test(JSON.stringify(x.body ?? ''))) wrong.push(`LEAK ${r.method} ${path} ${JSON.stringify(x.body).slice(0, 200)}`);
    });
    expect(wrong).toEqual([]);
  }, 240_000);
});

describe('two companies', () => {
  it('never see, change or use each other’s records', async () => {
    // One of every kind of record in the first company.
    const g = (p: string) => ok(a.owner('GET', p)); const made: Record<string, string> = {};
    const mk = async (path: string, body: object) => { await reset(); const r = await ok(a.owner('POST', path, body)); made[path] = r.id; return r; };
    const o = await g('/items/options'); const unit = o.units.find((u: any) => u.name === 'Piece').id; const SECRET = 'Secret words 4711';
    const item = await mk('/items', { name: SECRET, category_id: o.categories[0].id, base_unit_id: unit, selling_price: '5', purchase_price: '2', track_expiry: false });
    const cust = await mk('/customers', { name: SECRET, credit_limit: '999999' }); const sup = await mk('/suppliers', { name: SECRET });
    const line = { item_id: item.id, unit_id: unit, quantity: '1' };
    const gr = await mk('/goods-receipts', { supplier_id: sup.id, lines: [{ ...line, quantity: '50', unit_cost: '2' }] }); await ok(a.owner('POST', `/goods-receipts/${gr.id}/post`));
    for (const p of ['/quotations', '/sales-orders', '/invoices', '/delivery-notes']) await mk(p, { customer_id: cust.id, lines: [line], notes: SECRET });
    for (const p of ['/purchase-orders', '/bills']) await mk(p, { supplier_id: sup.id, lines: [line], notes: SECRET, ...(p === '/bills' && { supplier_invoice_number: '1' }) });
    const banks = await g('/banking'); const cash = banks.find((x: any) => x.kind === 'cash'); made['/banking'] = cash.id; const chart = await g('/chart-of-accounts'); const rent = chart.find((x: any) => x.code === '6100'); made['/chart-of-accounts'] = rent.id;
    await mk('/payments-received', { party_id: cust.id, method: 'cash', amount: '3' }); await mk('/payments-made', { party_id: sup.id, method: 'cash', amount: '3' });
    await mk('/credit-notes', { party_id: cust.id, reason: SECRET, lines: [line] }); await mk('/supplier-credits', { party_id: sup.id, reason: SECRET, lines: [line] });
    await mk('/expenses', { account_id: rent.id, bank_account_id: cash.id, amount: '3', description: SECRET }); await mk('/journals', { memo: SECRET, lines: [{ account_id: rent.id, debit: '1' }, { account_id: cash.account_id ?? chart.find((x: any) => x.type === 'asset').id, credit: '1' }] }).catch(() => {});
    await mk('/enquiries', { subject: SECRET, contact_name: SECRET, items: [] }); await mk('/tasks', { title: SECRET }).catch(() => {}); await mk('/price-lists', { name: SECRET, items: [] }); await mk('/routes', { name: SECRET }); await mk('/vehicles', { registration: 'S-1', name: SECRET }); await mk('/drivers', { name: SECRET });
    const first = async (p: string) => { const r = await g(p); return (r.rows ?? r.roles ?? r.users ?? r)[0].id as string; };
    for (const p of ['/warehouses', '/users', '/roles']) made[p] = await first(p);
    expect(Object.keys(made).length).toBeGreaterThan(24);

    const before = await snapshot(); const wrong: string[] = [];
    // Every address with an id in it, called by the other company with each of those ids.
    const bases = Object.keys(made);
    await each(routes.filter((r) => ['perm', 'member'].includes(r.access.kind) && /:/.test(r.path) && !/:key|:agent|:code/.test(r.path)), async (r) => {
      const own = bases.filter((p) => r.path.startsWith(`${p}/`)); const ids = own.length ? own.map((p) => made[p]!) : [made['/invoices']!, made['/customers']!];
      for (const id of ids) { const x = await b.owner(r.method, r.path.replace(/:\w+/g, id), r.method === 'GET' ? undefined : { reason: 'x', name: 'Taken', status: 'cancelled', approve: true });
        if (JSON.stringify(x.body ?? '').includes(SECRET) || (x.status < 300 && r.method !== 'GET')) wrong.push(`${r.method} ${r.path} ${x.status} ${JSON.stringify(x.body).slice(0, 160)}`); }
    });
    expect(wrong).toEqual([]);
    // Lists, reports, searches and exports of the other company.
    await each(routes.filter((r) => r.method === 'GET' && r.access.kind === 'perm' && !/:/.test(r.path)), async (r) => {
      for (const q of ['', `?q=${encodeURIComponent('Secret')}`, `?customer_id=${cust.id}`, `?item_id=${item.id}`]) { const x = await b.owner('GET', r.path + q); if (JSON.stringify(x.body ?? '').includes('Secret words')) wrong.push(`${r.path}${q}`); }
    });
    expect(wrong).toEqual([]);
    // Their own documents cannot point at records of the first company.
    const bo = await ok(b.owner('GET', '/items/options')); const bi = await ok(b.owner('POST', '/items', { name: 'Mine', category_id: bo.categories[0].id, base_unit_id: bo.units[0].id, selling_price: '5', purchase_price: '2', track_expiry: false })); const bc = await ok(b.owner('POST', '/customers', { name: 'Mine' })); const bs = await ok(b.owner('POST', '/suppliers', { name: 'Mine' }));
    const mine = { item_id: bi.id, unit_id: bo.units[0].id, quantity: '1' };
    for (const [path, body] of [
      ['/quotations', { customer_id: cust.id, lines: [mine] }], ['/quotations', { customer_id: bc.id, lines: [line] }], ['/quotations', { customer_id: bc.id, salesman_id: made['/users'], lines: [mine] }], ['/invoices', { customer_id: bc.id, warehouse_id: made['/warehouses'], lines: [mine] }],
      ['/purchase-orders', { supplier_id: sup.id, lines: [mine] }], ['/bills', { supplier_id: bs.id, supplier_invoice_number: '9', lines: [{ account_id: rent.id, description: 'x', quantity: '1', unit_price: '1' }] }], ['/payments-received', { party_id: cust.id, method: 'cash', amount: '1' }], ['/payments-received', { party_id: bc.id, method: 'cash', amount: '1', bank_account_id: cash.id }],
      ['/payments-received', { party_id: bc.id, method: 'cash', amount: '1', allocations: [{ id: made['/invoices'], amount: '1' }] }], ['/expenses', { account_id: rent.id, bank_account_id: cash.id, amount: '1', description: 'x' }], ['/journals', { memo: 'x', lines: [{ account_id: rent.id, debit: '1' }, { account_id: rent.id, credit: '1' }] }],
      ['/customers', { name: 'x', price_list_id: made['/price-lists'] }], ['/customers', { name: 'x', salesman_id: made['/users'] }], ['/price-lists', { name: 'x', items: [{ item_id: item.id, unit_id: unit, price: '1' }] }], ['/routes', { name: 'x', customers: [cust.id] }], ['/users', { name: 'x', email: 'x@curious.test', role_ids: [made['/roles']] }],
    ] as [string, object][]) { await reset(); const x = await b.owner('POST', path, body); if (x.status < 400 || x.status >= 500) wrong.push(`${path} ${JSON.stringify(body).slice(0, 120)} ${x.status}`); }
    expect(wrong).toEqual([]);
    expect(await snapshot()).toEqual(before);

    // Inside a company: roles that may not see costs find none, wherever they look.
    for (const [role, email] of [['Salesman', 's@safeco.test'], ['Van Salesman', 'v@safeco.test'], ['Storekeeper', 'k@safeco.test'], ['Driver', 'd@safeco.test']] as const) {
      await reset(); const u = await addUser(a.owner, role, email);
      await each(routes.filter((r) => r.method === 'GET' && ['perm', 'member'].includes(r.access.kind)).flatMap((r) => { const base = bases.find((p) => r.path.startsWith(`${p}/:`)); return /:/.test(r.path) ? (base ? [r.path.replace(/:\w+/g, made[base]!)] : []) : [r.path]; }), async (path) => {
        const m = /"(unit_cost|purchase_price|average_cost|total_cost|margin|margin_percent|landed_cost|stock_value|cost|profit)":(?!null|false)("[^"]*"|[^,}]*)/.exec(JSON.stringify((await u.call('GET', path)).body ?? ''));
        if (m) wrong.push(`${role} ${path} ${m[0]}`);
      });
    }
    expect(wrong).toEqual([]);
  }, 240_000);
  const snapshot = async () => { let all: unknown; await asApi(a.id, async (db) => { all = (await db.query(`SELECT (SELECT jsonb_agg(c ORDER BY id) FROM customers c) AS c, (SELECT jsonb_agg(i ORDER BY id) FROM invoices i) AS i, (SELECT jsonb_agg(i ORDER BY id) FROM items i) AS t, (SELECT jsonb_agg(i ORDER BY id) FROM quotations i) AS q, (SELECT count(*) FROM journals) AS j, (SELECT jsonb_agg(i ORDER BY id) FROM payments_received i) AS p`)).rows; }); return all; };
});

describe('answers and tables', () => {
  it('never carry passwords, tokens or keys', async () => {
    const wrong: string[] = [];
    await each(routes.filter((r) => r.method === 'GET' && !/:/.test(r.path) && r.access.kind !== 'platform'), async (r) => {
      const t = JSON.stringify((await a.owner('GET', r.path)).body ?? '');
      const m = /"[^"]*(password_hash|token_hash|secret|api_key|idempotency_key|failed_logins)[^"]*":/.exec(t) ?? /\$argon2/.exec(t);
      if (m) wrong.push(`${r.path} ${m[0]}`);
    });
    expect(wrong).toEqual([]);
  });
  it('keep every table with company data behind row-level security', async () => {
    await asApi(null, async (db) => {
      const open = (await db.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c.oid AND attname = 'company_id') AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`)).rows;
      expect(open).toEqual([]);
      const mine = (await db.query(`SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user`)).rows[0];
      expect(Object.values(mine)).toEqual([false, false, false, false]);
      // Without a company, nothing is visible at all.
      for (const { relname } of (await db.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'users' AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c.oid AND attname = 'company_id') AND has_table_privilege(c.oid, 'SELECT')`)).rows) expect((await db.query(`SELECT 1 FROM ${relname} LIMIT 1`)).rowCount, relname).toBe(0);
    });
  });
});
