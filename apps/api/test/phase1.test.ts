import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decide, type Facts, type Rule } from '../dist/approvals/engine.js';
import { addUser, asApi, client, newCompany, signIn, start, type Call } from './client.js';

let app: NestExpressApplication;
let root: Call;
let a: Awaited<ReturnType<typeof newCompany>>;
let b: typeof a;
let sales: Awaited<ReturnType<typeof addUser>>;

beforeAll(async () => {
  app = await start();
  root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Alpha');
  b = await newCompany(root, 'Beta', { currency: 'KWD', sector: 'plastic' });
  sales = await addUser(a.owner, 'Salesman', 'sales@alpha.test');
});
afterAll(() => app.close());

const sidebar = (me: any) => me.body.sidebar.flatMap((g: any) => g.items.map((i: any) => i.key));

describe('company separation', () => {
  it('shows each company only its own users, branches and audit log', async () => {
    const users = await b.owner('GET', '/users');
    expect(users.body.rows.map((u: any) => u.email)).toEqual([b.email]);
    const log = JSON.stringify((await b.owner('GET', '/company/audit-log?size=100')).body);
    expect(log).not.toContain('Salesman');
  });

  it('refuses another company\'s ids on every kind of write', async () => {
    const rolesB = (await b.owner('GET', '/roles')).body.roles;
    const branchB = (await b.owner('GET', '/company')).body.branches[0];
    expect((await a.owner('PATCH', `/users/${(await b.owner('GET', '/users')).body.rows[0].id}`, { name: 'Hacked' })).status).toBe(404);
    expect((await a.owner('DELETE', `/roles/${rolesB[3].id}`)).status).toBe(404);
    expect((await a.owner('PATCH', `/company/branches/${branchB.id}`, { name: 'Hacked' })).status).toBe(404);
    expect((await a.owner('POST', '/users', { name: 'X', email: 'x@alpha.test', role_ids: [rolesB[2].id] })).status).toBe(400);
  });

  it('is enforced by PostgreSQL itself, for every table with company_id', async () => {
    await asApi(a.id, async (db) => {
      const { rows } = await db.query("SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='company_id'");
      expect(rows.length).toBeGreaterThan(110);
      for (const { table_name } of rows) {
        const r = await db.query(`SELECT count(*)::int n FROM "${table_name}" WHERE company_id IS DISTINCT FROM $1`, [a.id]);
        expect(r.rows[0].n, table_name).toBe(0);
      }
      expect((await db.query('SELECT id FROM companies')).rows).toEqual([{ id: a.id }]);
      await expect(db.query("INSERT INTO brands (company_id, name) VALUES ($1, 'x')", [b.id])).rejects.toThrow(/row-level security/);
    });
  });

  it('returns nothing without a company', async () => {
    await asApi(null, async (db) => {
      for (const t of ['companies', 'users', 'sessions', 'roles', 'accounts']) expect((await db.query(`SELECT 1 FROM ${t}`)).rowCount, t).toBe(0);
    });
  });

  it('blocks foreign keys that point into another company', async () => {
    let other = '';
    await asApi(b.id, async (db) => { other = (await db.query('SELECT id FROM branches LIMIT 1')).rows[0].id; });
    await asApi(a.id, async (db) => {
      await expect(db.query("INSERT INTO warehouses (company_id, name, code, branch_id) VALUES ($1,'W','W',$2)", [a.id, other])).rejects.toThrow(/foreign key/);
    });
  });
});

describe('modules', () => {
  it('removes purchase orders everywhere when disabled, and brings them back', async () => {
    const before = await a.owner('GET', '/auth/me');
    expect(sidebar(before)).toContain('purchase_orders');
    expect(before.body.links.quotations.map((l: any) => l.key)).toContain('create_po');

    expect((await a.owner('PUT', '/modules/purchase_orders', { state: 'disabled' })).status).toBe(200);
    const off = await a.owner('GET', '/auth/me');
    expect(sidebar(off)).not.toContain('purchase_orders');
    expect(off.body.pages.map((p: any) => p.key)).not.toContain('purchase_orders');
    expect(JSON.stringify(off.body.links)).not.toContain('purchase_orders');
    expect(off.body.permissions.filter((p: string) => p.startsWith('purchase_orders:'))).toEqual([]);

    await a.owner('PUT', '/modules/purchase_orders', { state: 'enabled' });
    const on = await a.owner('GET', '/auth/me');
    expect(on.body.links).toEqual(before.body.links);
    expect(sidebar(on)).toEqual(sidebar(before));
  });

  it('only hides the sidebar entry when hidden', async () => {
    await a.owner('PUT', '/modules/purchase_orders', { state: 'hidden' });
    const me = await a.owner('GET', '/auth/me');
    expect(sidebar(me)).not.toContain('purchase_orders');
    expect(me.body.pages.map((p: any) => p.key)).toContain('purchase_orders');
    expect(me.body.links.quotations.map((l: any) => l.key)).toContain('create_po');
    await a.owner('PUT', '/modules/purchase_orders', { state: 'enabled' });
  });

  it('asks before a disable that takes other modules with it', async () => {
    const r = await a.owner('PUT', '/modules/vehicles', { state: 'disabled' });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('CONFIRM_DISABLE');
    expect(r.body.also).toContain('Van Sales');
    await a.owner('PUT', '/modules/vehicles', { state: 'disabled', confirm: true });
    const keys = sidebar(await a.owner('GET', '/auth/me'));
    expect(keys).not.toContain('van_sales');
    expect(keys).toContain('delivery_notes');
    await a.owner('PUT', '/modules/vehicles', { state: 'enabled' });
  });

  it('keeps core modules on', async () => {
    expect((await a.owner('PUT', '/modules/customers', { state: 'disabled', confirm: true })).status).toBe(409);
    expect((await a.owner('PUT', '/modules/modules', { state: 'hidden' })).status).toBe(409);
  });

  it('applies the sector and the plan', async () => {
    expect(sidebar(await b.owner('GET', '/auth/me'))).not.toContain('batches');
    const p = await root('POST', '/platform/plans', { name: 'Small', module_keys: ['quotations', 'invoices'], max_users: 1, max_whatsapp_numbers: 0, monthly_ai_budget: 0, is_active: true });
    const c = await newCompany(root, 'Gamma', { plan_id: p.body.id });
    const keys = sidebar(await c.owner('GET', '/auth/me'));
    expect(keys).toContain('quotations');
    expect(keys).not.toContain('purchase_orders');
    const { roles } = (await c.owner('GET', '/roles')).body;
    expect((await c.owner('POST', '/users', { name: 'X', email: 'x@gamma.test', role_ids: [roles[1].id] })).status).toBe(409);
  });
});

describe('roles', () => {
  it('blocks a salesman from everything outside the role, in the API too', async () => {
    const s = sales.call;
    for (const [m, p, body] of [
      ['GET', '/users'], ['GET', '/roles'], ['GET', '/modules'], ['GET', '/company'], ['GET', '/company/audit-log'], ['GET', '/approval-rules'],
      ['PUT', '/modules/purchase_orders', { state: 'disabled' }], ['PATCH', '/company', { name: 'X' }], ['POST', '/company/currency', { currency: 'SAR' }],
    ] as [string, string, unknown?][]) expect((await s(m, p, body)).status, `${m} ${p}`).toBe(403);
    expect((await s('GET', '/platform/companies')).status).toBe(404);
    const me = await s('GET', '/auth/me');
    expect(me.body.can_see_cost).toBe(false);
    expect(sidebar(me)).not.toContain('chart_of_accounts');
  });

  it('never lets anyone hand out more rights than they have', async () => {
    const base = { description: null, own_records_only: true, can_see_cost: false, approve_limit: '0', branch_ids: [] };
    const hr = await a.owner('POST', '/roles', { ...base, name: 'HR', permissions: ['users:view', 'users:create', 'users:edit'] });
    expect(hr.status).toBe(201);
    const t = await addUser(a.owner, 'HR', 'hr@alpha.test');
    const { roles } = (await a.owner('GET', '/roles')).body;
    const adminRole = roles.find((r: any) => r.system_key === 'admin').id;
    expect((await t.call('POST', '/users', { name: 'X', email: 'x1@alpha.test', role_ids: [adminRole] })).status).toBe(403);
    expect((await t.call('POST', '/roles', { ...base, name: 'Big', permissions: ['journals:view'] })).status).toBe(403);
    expect((await t.call('PATCH', `/users/${t.id}`, { role_ids: [adminRole] })).status).toBe(403);
    expect((await t.call('PATCH', `/roles/${hr.body.id}`, { ...base, name: 'HR', permissions: ['users:view'] })).status).toBe(403);
    expect((await t.call('POST', `/users/${sales.id}/reset-password`)).status).toBe(403);
    const owner = (await a.owner('GET', '/users')).body.rows.find((u: any) => u.is_owner);
    expect((await t.call('POST', `/users/${owner.id}/reset-password`)).status).toBe(403);
  });

  it('ends sessions at once when a user is blocked', async () => {
    const u = await addUser(a.owner, 'Viewer / Auditor', 'viewer@alpha.test');
    expect((await u.call('GET', '/auth/me')).status).toBe(200);
    await a.owner('PATCH', `/users/${u.id}`, { status: 'blocked' });
    expect((await u.call('GET', '/auth/me')).status).toBe(401);
  });
});

describe('sign in', () => {
  it('requires a session, and a first password change', async () => {
    expect((await client()('GET', '/users')).status).toBe(401);
    const { roles } = (await a.owner('GET', '/roles')).body;
    const r = await a.owner('POST', '/users', { name: 'New', email: 'new@alpha.test', role_ids: [roles[0].id] });
    const call = await signIn('new@alpha.test', r.body.temporary_password);
    expect((await call('GET', '/users')).body.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it('locks after five wrong passwords and gives the same answer as for an unknown email', async () => {
    await addUser(a.owner, 'Driver', 'driver@alpha.test');
    const c = client();
    const unknown = await c('POST', '/auth/login', { email: 'nobody@alpha.test', password: 'x' });
    for (let i = 0; i < 5; i++) expect((await c('POST', '/auth/login', { email: 'driver@alpha.test', password: 'wrong' })).body).toEqual(unknown.body);
    const right = await c('POST', '/auth/login', { email: 'driver@alpha.test', password: 'Own-Secret-2041' });
    expect(right.status).toBe(401);
    expect(right.body).toEqual(unknown.body);
  });

  it('sets a protected cookie and blocks writes from other sites', async () => {
    const r = await client()('POST', '/auth/login', { email: a.email, password: 'Own-Secret-2041' }, { origin: 'http://web.test' });
    const cookie = r.headers.get('set-cookie')!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const jar = { cookie: cookie.split(';')[0]! };
    expect((await client()('PATCH', '/company', { phone: '1' }, { ...jar, origin: 'http://evil.test' })).status).toBe(403);
    expect((await client()('PATCH', '/company', { phone: '1' }, { ...jar, 'x-requested-with': '' })).status).toBe(403);
    expect((await client()('PATCH', '/company', { phone: '1' }, { ...jar, origin: 'http://web.test' })).status).toBe(200);
  });

  it('limits sign-in attempts and requests', async () => {
    const c = client();
    let last = 0;
    for (let i = 0; i < 101; i++) last = (await c('POST', '/auth/login', { email: `n${i}@x.test`, password: 'x' })).status;
    expect(last).toBe(429);
    const u = await addUser(a.owner, 'Storekeeper', 'store@alpha.test');
    const codes = await Promise.all(Array.from({ length: 70 }, () => u.call('PATCH', '/auth/profile', { language: 'en' })));
    expect(codes.filter((x) => x.status === 429).length).toBeGreaterThan(5);
  });
});

describe('input', () => {
  it('rejects unknown fields and hides internal errors', async () => {
    const r = await a.owner('PATCH', '/company', { status: 'suspended' });
    expect(r.status).toBe(400);
    expect((await a.owner('GET', '/users/not-a-uuid/logins')).status).toBe(400);
    expect((await a.owner('GET', '/users?size=100000')).status).toBe(400);
    expect((await a.owner('PATCH', '/company', { address: 'x'.repeat(300_000) })).status).toBe(413);
  });
  it('never returns password hashes', async () => {
    for (const p of ['/users', '/auth/me', '/company', '/company/audit-log?size=100', '/auth/sessions']) expect(JSON.stringify((await a.owner('GET', p)).body), p).not.toMatch(/argon2|password_hash|token_hash/);
    expect(JSON.stringify((await root('GET', '/platform/companies')).body)).not.toMatch(/argon2|password_hash/);
  });
  it('has an access rule on every route', async () => {
    const { AppModule } = await import('../dist/app.js');
    const missing: string[] = [];
    let routes = 0;
    for (const c of Reflect.getMetadata('controllers', AppModule) as { name: string; prototype: any }[]) {
      for (const n of Object.getOwnPropertyNames(c.prototype)) {
        const h = c.prototype[n];
        if (typeof h !== 'function' || Reflect.getMetadata('path', h) === undefined || n === 'constructor') continue;
        routes++;
        if (!Reflect.getMetadata('access', h) && !Reflect.getMetadata('access', c)) missing.push(`${c.name}.${n}`);
      }
    }
    expect(routes).toBeGreaterThan(40);
    expect(missing).toEqual([]);
  });
});

describe('company settings', () => {
  it('changes currency for the whole company and nobody else, owner only', async () => {
    expect((await a.owner('POST', '/company/currency', { currency: 'OMR' })).status).toBe(201);
    expect((await sales.call('GET', '/auth/me')).body.company.currency).toMatchObject({ code: 'OMR', decimals: 3 });
    expect((await b.owner('GET', '/auth/me')).body.company.currency.code).toBe('KWD');
    expect((await a.owner('POST', '/company/currency', { currency: 'USD' })).status).toBe(400);
    await a.owner('POST', '/company/currency', { currency: 'QAR' });
  });

  it('gives support a look only while the owner allows it, read-only, and logs it', async () => {
    const as = { 'x-support-company': a.id };
    expect((await root('GET', '/users', undefined, as)).status).toBe(403);
    await a.owner('POST', '/company/support-access', { reason: 'Check setup', hours: 1 });
    expect((await root('GET', '/users', undefined, as)).status).toBe(200);
    expect((await root('PATCH', '/company', { phone: '9' }, as)).status).toBe(403);
    expect((await root('GET', '/users', undefined, { 'x-support-company': b.id })).status).toBe(403);
    await a.owner('DELETE', '/company/support-access');
    expect((await root('GET', '/users', undefined, as)).status).toBe(403);
    expect((await a.owner('GET', '/company/audit-log?q=Platform%20support')).body.rows.map((r: any) => r.action)).toContain('support_view');
  });

  it('stops a suspended company', async () => {
    const c = await newCompany(root, 'Delta');
    await root('PATCH', `/platform/companies/${c.id}`, { status: 'suspended' });
    expect((await c.owner('GET', '/users')).body.code).toBe('COMPANY_SUSPENDED');
    await root('PATCH', `/platform/companies/${c.id}`, { status: 'active' });
    expect((await c.owner('GET', '/users')).status).toBe(200);
  });
});

describe('approval rules', () => {
  const facts: Facts = { amount: '60', marginPercent: '20', discountPercent: '0', partyId: 'p', partyGroup: null, createdByKind: 'user', createdBy: null, creatorRoles: [], overCreditLimit: false, belowCost: false, aiUnsure: false };
  const above50: Rule = { id: '1', name: 'Above 50', outcome: 'auto_approve', approverId: null, conditions: [{ field: 'amount', operator: 'above', value: '50' }] };
  const small: Rule = { id: '2', name: 'Small', outcome: 'require_user', approverId: 'u', conditions: [{ field: 'amount', operator: 'below', value: '100' }] };

  it('follows the first matching rule', () => {
    expect(decide(true, [above50, small], facts)).toMatchObject({ approve: true, ruleId: '1' });
    expect(decide(true, [small, above50], facts)).toMatchObject({ approve: false, approverId: 'u' });
    expect(decide(true, [above50], { ...facts, amount: '50' })).toMatchObject({ approve: false, ruleId: null });
    expect(decide(false, [above50], facts).approve).toBe(false);
  });
  it('always stops for credit limit, below cost and AI doubt, and never on an unreadable or empty rule', () => {
    for (const k of ['overCreditLimit', 'belowCost', 'aiUnsure'] as const) expect(decide(true, [above50], { ...facts, [k]: true }).approve).toBe(false);
    expect(decide(true, [{ ...above50, conditions: [] }], facts).approve).toBe(false);
    expect(decide(true, [{ ...above50, conditions: [{ field: 'x', operator: 'y', value: 1 }] }], facts).approve).toBe(false);
  });
  it('is off by default and can be managed and previewed', async () => {
    expect((await a.owner('GET', '/approval-rules')).body.switches).toEqual({ quotation: false, field_order: true, sales_order: false, purchase_order: false });
    const input = { name: 'Above 50', document_type: 'quotation', outcome: 'auto_approve', conditions: [{ field: 'amount', operator: 'above', value: '50' }] };
    const r = await a.owner('POST', '/approval-rules', input);
    expect(r.status).toBe(201);
    expect((await a.owner('POST', '/approval-rules', { ...input, outcome: 'require_user' })).status).toBe(400);
    for (const document_type of ['quotation', 'sales_order', 'purchase_order']) expect((await a.owner('POST', '/approval-rules/preview', { ...input, document_type })).body).toMatchObject({ checked: 0, matched: 0 });
    expect((await a.owner('PATCH', `/approval-rules/${r.body.id}`, { ...input, name: 'Renamed' })).status).toBe(200);
    expect((await a.owner('DELETE', `/approval-rules/${r.body.id}`)).status).toBe(200);
  });
});

describe('ledger and stock rules in the database', () => {
  const account = async (db: any, key: string) => (await db.query('SELECT id FROM accounts WHERE system_key=$1', [key])).rows[0].id;
  const journal = async (db: any, lines: [string, number, number][]) => {
    const { rows } = await db.query("INSERT INTO journals (company_id, number, journal_date, memo) VALUES ($1, gen_random_uuid()::text, '2026-01-15', 't') RETURNING id", [a.id]);
    for (const [k, d, c] of lines) await db.query('INSERT INTO journal_lines (company_id, journal_id, account_id, debit, credit) VALUES ($1,$2,$3,$4,$5)', [a.id, rows[0].id, await account(db, k), d, c]);
    await db.query('SET CONSTRAINTS ALL IMMEDIATE');
    return rows[0].id;
  };
  it('refuses unbalanced, changed and locked-period journals', async () => {
    await asApi(a.id, async (db) => { await expect(journal(db, [['cash', 10, 0], ['sales', 0, 9]])).rejects.toThrow(/not balanced/); });
    await asApi(a.id, async (db) => {
      const id = await journal(db, [['cash', 10, 0], ['sales', 0, 10]]);
      await expect(db.query('UPDATE journal_lines SET debit = 20 WHERE journal_id=$1 AND debit > 0', [id])).rejects.toThrow(/cannot be changed/);
    });
    await asApi(a.id, async (db) => {
      await db.query("INSERT INTO accounting_periods (company_id, starts_on, ends_on, status) VALUES ($1,'2026-01-01','2026-01-31','locked')", [a.id]);
      await expect(journal(db, [['cash', 10, 0], ['sales', 0, 10]])).rejects.toThrow(/is locked/);
    });
  });
  it('keeps the audit log and stock movements append-only', async () => {
    for (const sql of ['DELETE FROM audit_logs', "UPDATE audit_logs SET summary=''", 'DELETE FROM stock_movements', 'UPDATE stock_balances SET quantity = 5', 'DELETE FROM users']) {
      await asApi(a.id, async (db) => { await expect(db.query(sql), sql).rejects.toThrow(/permission denied/); });
    }
  });
});
