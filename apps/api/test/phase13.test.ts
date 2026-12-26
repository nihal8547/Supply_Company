import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkBooks } from './books.js';
import { addUser, asApi, client, newCompany, signIn, start } from './client.js';

type Call = Awaited<ReturnType<typeof signIn>>;
let app: NestExpressApplication;
let a: Awaited<ReturnType<typeof newCompany>>;
let b: Awaited<ReturnType<typeof newCompany>>;
let seller: Awaited<ReturnType<typeof addUser>>;
let units: Record<string, string>;
let cats: Record<string, string>;
let c: any, other: any, cup: any;
let key = '', otherKey = '';
const web = client();
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); return r.body; };
const get = (path: string, who: Call = a.owner) => ok(who('GET', path));
const seen = (path = '', k = key) => ok(web('GET', `/public/portal/${k}${path}`));
const say = (path: string, body: object, k = key) => web('POST', `/public/portal/${k}${path}`, body);
const day = (days = 0) => new Date(Date.now() + 3 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const keyOf = (link: string) => link.split('/').at(-1)!;
const line = (over: object = {}) => ({ item_id: cup.id, unit_id: units.Piece, quantity: '10', ...over });
const approve = async (id: string, r: { status: string }) => { if (r.status === 'pending_approval') await ok(a.owner('POST', `/approvals/${(await get('/approvals')).find((x: any) => x.document_id === id).id}`, { approve: true })); };
const quote = async (status: 'draft' | 'approved' | 'sent', who = c, over: object = {}) => {
  const q = await ok(a.owner('POST', '/quotations', { customer_id: who.id, lines: [line()], ...over }));
  if (status === 'draft') return q;
  await approve(q.id, await ok(a.owner('POST', `/quotations/${q.id}/submit`)));
  if (status === 'sent') await ok(a.owner('POST', `/quotations/${q.id}/status`, { status: 'sent' }));
  return q;
};
const invoice = async (who = c) => { const i = await ok(a.owner('POST', '/invoices', { customer_id: who.id, lines: [line()] })); await approve(i.id, await ok(a.owner('POST', `/invoices/${i.id}/submit`))); return i; };
const notes = async (who: Call = a.owner) => (await get('/notifications', who)).rows.map((x: any) => x.title as string);
/** Words that belong to the company only. */
const PRIVATE = /cost|margin|created_by|approval|salesman|company_id|credit_limit|ai_generated|token/;

beforeAll(async () => {
  app = await start();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Portal Co'); b = await newCompany(root, 'Portal Rival Co');
  const o = await get('/items/options');
  units = Object.fromEntries(o.units.map((u: any) => [u.name, u.id])); cats = Object.fromEntries(o.categories.map((x: any) => [x.name, x.id]));
  seller = await addUser(a.owner, 'Salesman', 'seller@portal.test');
  const list = await ok(a.owner('POST', '/price-lists', { name: 'Friends', items: [] }));
  cup = await ok(a.owner('POST', '/items', { name: 'Paper cup', category_id: cats.General, base_unit_id: units.Piece, selling_price: '10', purchase_price: '4', track_expiry: false, packs: [{ unit_id: units.Carton, factor: '24' }] }));
  await ok(a.owner('PATCH', `/price-lists/${list.id}`, { name: 'Friends', items: [{ item_id: cup.id, unit_id: units.Piece, min_quantity: '1', price: '7' }] }));
  await ok(a.owner('POST', '/items', { name: 'Old cup', category_id: cats.General, base_unit_id: units.Piece, selling_price: '10', purchase_price: '4', track_expiry: false, is_active: false }));
  c = await ok(a.owner('POST', '/customers', { name: 'Noor Grocery', credit_limit: '100000', price_list_id: list.id, salesman_id: seller.id, phone: '+97444123456' }));
  other = await ok(a.owner('POST', '/customers', { name: 'Star Hotel', credit_limit: '100000' }));
  const mill = await ok(a.owner('POST', '/suppliers', { name: 'Mill', payment_terms_days: 30, lead_time_days: 3 }));
  const r = await ok(a.owner('POST', '/goods-receipts', { supplier_id: mill.id, lines: [{ item_id: cup.id, unit_id: units.Piece, quantity: '500', unit_cost: '4' }] })); await ok(a.owner('POST', `/goods-receipts/${r.id}/post`));
  key = keyOf((await ok(a.owner('POST', `/customer-portal/${c.id}`))).link); otherKey = keyOf((await ok(a.owner('POST', `/customer-portal/${other.id}`))).link);
});
beforeEach(async () => { const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); });
afterAll(async () => { await checkBooks(a.id); await app?.close(); });

describe('the link', () => {
  it('opens one customer only, and tells when it was opened', async () => {
    expect((await get('/customer-portal?state=new')).total).toBe(2);
    const h = await seen();
    expect(h).toMatchObject({ company: { name: 'Portal Co' }, customer: { name: 'Noor Grocery' }, on: { quotations: true, orders: true, invoices: true, catalogue: true, prices: true, ordering: true } });
    expect((await get('/customer-portal?state=opened')).rows.map((r: any) => r.customer)).toEqual(['Noor Grocery']);
  });
  it('says nothing for a wrong, renewed or removed key', async () => {
    const wrong = [`${key.slice(0, -1)}${key.endsWith('0') ? '1' : '0'}`, b.id.replaceAll('-', '') + key.slice(32), key.slice(0, 32) + '0'.repeat(48)];
    for (const k of wrong) await fail(web('GET', `/public/portal/${k}`), 404, /not in use/);
    await fail(web('GET', '/public/portal/abc'), 400);
    const [x] = [await ok(a.owner('POST', '/customers', { name: 'Third' }))];
    const first = keyOf((await ok(a.owner('POST', `/customer-portal/${x.id}`))).link); const second = keyOf((await ok(a.owner('POST', `/customer-portal/${x.id}`))).link);
    await fail(web('GET', `/public/portal/${first}`), 404); await seen('', second);
    await ok(a.owner('DELETE', `/customer-portal/${x.id}`)); await fail(web('GET', `/public/portal/${second}`), 404);
    expect(await get(`/customer-portal/${x.id}`)).toEqual({ customer: 'Third', link: null });
  });
  it('stops for an inactive customer and while the module is off', async () => {
    const x = await ok(a.owner('POST', '/customers', { name: 'Closing Shop' })); const k = keyOf((await ok(a.owner('POST', `/customer-portal/${x.id}`))).link);
    await ok(a.owner('PATCH', `/customers/${x.id}`, { name: 'Closing Shop', is_active: false })); await fail(web('GET', `/public/portal/${k}`), 404);
    await fail(a.owner('POST', `/customer-portal/${x.id}`), 400, /inactive/);
    await ok(a.owner('PUT', '/modules/customer_portal', { state: 'disabled' }));
    await fail(web('GET', `/public/portal/${key}`), 404); await fail(a.owner('GET', '/customer-portal'), 404);
    await ok(a.owner('PUT', '/modules/customer_portal', { state: 'enabled' })); await seen();
  });
  it('is given by people for the customers they may see, and only a manager changes the settings', async () => {
    expect((await get('/customer-portal', seller.call)).rows.map((r: any) => r.customer)).toEqual(['Noor Grocery']);
    await fail(seller.call('POST', `/customer-portal/${other.id}`), 404); await fail(seller.call('GET', `/customer-portal/${other.id}`), 404);
    await fail(seller.call('PATCH', '/customer-portal/settings', { portal_catalogue: false, portal_prices: false, portal_orders: false }), 403);
    await fail(b.owner('GET', `/customer-portal/${c.id}`), 404);
  });
  it('is never part of the customer or of the audit log', async () => {
    const token = key.slice(32);
    for (const path of [`/customers/${c.id}`, '/customers', '/company/audit-log']) expect(JSON.stringify(await get(path))).not.toContain(token);
  });
});

describe('quotations', () => {
  it('are shown once they were sent, without costs', async () => {
    for (const s of ['draft', 'approved'] as const) { const q = await quote(s); await fail(web('GET', `/public/portal/${key}/quotations/${q.id}`), 404); await fail(web('GET', `/public/portal/${key}/quotations/${q.id}/pdf`), 404); }
    expect((await seen('/quotations')).total).toBe(0);
    const q = await quote('sent'); const d = await seen(`/quotations/${q.id}`);
    expect(d).toMatchObject({ number: q.number, status: 'sent' }); expect(Number(d.total)).toBe(70); expect(Number(d.lines[0].unit_price)).toBe(7);
    expect(JSON.stringify([d, await seen('/quotations'), await seen()])).not.toMatch(PRIVATE);
    expect((await seen()).waiting).toBe(1);
    expect((await web('GET', `/public/portal/${key}/quotations/${q.id}/pdf`)).status).toBe(200);
    for (const path of ['', '/pdf']) await fail(web('GET', `/public/portal/${otherKey}/quotations/${q.id}${path}`), 404);
    await fail(say(`/quotations/${q.id}/answer`, { answer: 'accept' }, otherKey), 404);
  });
  it('can be accepted once, and the salesperson is told', async () => {
    const q = await quote('sent');
    await ok(say(`/quotations/${q.id}/answer`, { answer: 'accept', note: 'LPO 77' }));
    const d = await get(`/quotations/${q.id}`); expect(d.status).toBe('accepted');
    expect(d.history[0]).toMatchObject({ user_name: 'Noor Grocery (customer portal)' }); expect(d.history[0].summary).toMatch(/LPO 77/);
    for (const who of [a.owner, seller.call]) expect(await notes(who)).toContain(`Noor Grocery accepted ${q.number}`);
    await fail(say(`/quotations/${q.id}/answer`, { answer: 'decline' }), 409, /already answered/);
  });
  it('can be declined, or sent back with a wish', async () => {
    const [x, y] = [await quote('sent'), await quote('sent')];
    await ok(say(`/quotations/${x.id}/answer`, { answer: 'decline' })); expect((await seen(`/quotations/${x.id}`)).status).toBe('rejected');
    await fail(say(`/quotations/${y.id}/answer`, { answer: 'change' }), 400, /what should change/);
    await ok(say(`/quotations/${y.id}/answer`, { answer: 'change', note: 'Please 5 cartons' })); expect((await get(`/quotations/${y.id}`)).status).toBe('sent');
    expect(await notes()).toContain(`Noor Grocery asks for a change in ${y.number}`);
  });
  it('cannot be accepted after their last day', async () => {
    const q = await quote('sent', c, { doc_date: day(-20), valid_until: day(-3) });
    expect((await seen(`/quotations/${q.id}`)).status).toBe('expired');
    expect((await seen('/quotations?waiting=true')).rows.map((r: any) => r.id)).not.toContain(q.id);
    await fail(say(`/quotations/${q.id}/answer`, { answer: 'accept' }), 409, /no longer valid/);
  });
  it('is accepted once when two answers come together', async () => {
    const q = await quote('sent');
    const r = await Promise.all([say(`/quotations/${q.id}/answer`, { answer: 'accept' }), say(`/quotations/${q.id}/answer`, { answer: 'decline' })]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
  });
});

describe('the catalogue and orders', () => {
  it('shows active items with the price of this customer', async () => {
    const [mine, theirs] = [await seen('/items'), await seen('/items', otherKey)];
    expect(mine.rows.map((r: any) => r.name)).toEqual(['Paper cup']);
    expect(mine.rows[0].units.map((u: any) => [u.name, Number(u.price)])).toEqual([['Piece', 7], ['Carton', 168]]);
    expect(theirs.rows[0].units.map((u: any) => Number(u.price))).toEqual([10, 240]);
    expect(JSON.stringify(mine)).not.toMatch(PRIVATE); expect((await seen('/items?q=nothing')).total).toBe(0);
  });
  it('makes a draft that people check, with prices from the server', async () => {
    const lines = [line(), line({ unit_id: units.Carton, quantity: '2' })];
    expect(Number((await ok(say('/orders/calculate', { lines }))).total)).toBe(406);
    await fail(say('/orders', { ref: randomUUID(), lines: [line({ unit_price: '1' })] }), 400);
    await fail(say('/orders', { ref: randomUUID(), lines, delivery_date: day(-1) }), 400, /has passed/);
    const ref = randomUUID();
    const two = await Promise.all([say('/orders', { ref, lines, reference: 'PO-9' }), say('/orders', { ref, lines, reference: 'PO-9' })]);
    expect(two[0].body.id).toBe(two[1].body.id);
    const o = await get(`/sales-orders/${two[0].body.id}`);
    expect(o).toMatchObject({ status: 'draft', customer_reference: 'PO-9', salesman_id: seller.id, created_by: null }); expect(Number(o.total)).toBe(406);
    expect(await notes(seller.call)).toContain(`Noor Grocery ordered online: ${o.number}`);
    const d = await seen(`/orders/${o.id}`); expect(d).toMatchObject({ status: 'received', customer_reference: 'PO-9' }); expect(d.lines.map((l: any) => l.again)).toEqual([true, true]); expect(JSON.stringify(d)).not.toMatch(PRIVATE);
    await fail(web('GET', `/public/portal/${otherKey}/orders/${o.id}`), 404);
    await approve(o.id, await ok(seller.call('POST', `/sales-orders/${o.id}/submit`))); expect((await seen(`/orders/${o.id}`)).status).toBe('confirmed');
  });
  it('hides an order that the company is still writing', async () => {
    const o = await ok(a.owner('POST', '/sales-orders', { customer_id: c.id, lines: [line()] }));
    await fail(web('GET', `/public/portal/${key}/orders/${o.id}`), 404);
  });
  it('can go without prices, orders or the catalogue', async () => {
    const set = (over: object) => ok(a.owner('PATCH', '/customer-portal/settings', { portal_catalogue: true, portal_prices: true, portal_orders: true, ...over }));
    await set({ portal_prices: false });
    expect((await seen('/items')).rows[0].units[0].price).toBeNull(); expect((await ok(say('/orders/calculate', { lines: [line()] }))).total).toBeNull();
    const o = await ok(say('/orders', { ref: randomUUID(), lines: [line()] })); const d = await seen(`/orders/${o.id}`); expect([d.total, d.lines[0].unit_price]).toEqual([null, null]);
    await set({ portal_orders: false }); await fail(say('/orders', { ref: randomUUID(), lines: [line()] }), 404); expect((await seen()).on.ordering).toBe(false);
    await set({ portal_catalogue: false }); await fail(web('GET', `/public/portal/${key}/items`), 404);
    await set({});
  });
  it('shows photos of the catalogue only', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
    await ok(a.owner('PUT', `/items/${cup.id}/photo`, { photo: png }));
    expect((await seen('/items')).rows[0].photo).toBe('own'); expect((await web('GET', `/public/portal/${key}/items/${cup.id}/photo`)).status).toBe(200);
    await fail(web('GET', `/public/portal/${key}/items/${randomUUID()}/photo`), 404);
  });
});

describe('invoices and the statement', () => {
  it('show what this customer owes, and nothing of others', async () => {
    const [i, x] = [await invoice(), await invoice(other)];
    const draft = await ok(a.owner('POST', '/invoices', { customer_id: c.id, lines: [line()] }));
    const list = await seen('/invoices'); expect(list.rows.map((r: any) => r.number)).toEqual([i.number]); expect(list.rows[0].status).toBe('unpaid');
    expect(Number((await seen()).balance)).toBe(70);
    const s = await seen('/statement'); expect(s.lines.map((l: any) => l.number)).toEqual([i.number]); expect(Number(s.closing)).toBe(70);
    expect((await web('GET', `/public/portal/${key}/invoices/${i.id}/pdf`)).status).toBe(200); expect((await web('GET', `/public/portal/${key}/statement/pdf?lang=ar`)).status).toBe(200);
    for (const id of [x.id, draft.id]) await fail(web('GET', `/public/portal/${key}/invoices/${id}/pdf`), 404);
    expect(JSON.stringify([list, s])).not.toMatch(PRIVATE);
  });
  it('disappear with their module', async () => {
    await ok(a.owner('PUT', '/modules/quotations', { state: 'disabled', confirm: true }));
    await fail(web('GET', `/public/portal/${key}/quotations`), 404); expect((await seen()).on.quotations).toBe(false);
    await ok(a.owner('PUT', '/modules/quotations', { state: 'enabled' }));
  });
});

it('puts the address of the page into messages to a customer who has one', async () => {
  const q = await quote('approved'); const z = await ok(a.owner('POST', '/customers', { name: 'No page', phone: '+97444123499' })); const y = await quote('approved', z);
  const text = async (id: string) => (await get(`/send/quotation/${id}`)).text as string;
  expect(await text(q.id)).toContain(`/portal/${key}`); expect(await text(y.id)).not.toContain('/portal/');
});
