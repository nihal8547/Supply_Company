import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkBooks } from './books.js';
import { addUser, newCompany, signIn, start } from './client.js';

type Call = Awaited<ReturnType<typeof signIn>>;
type User = Awaited<ReturnType<typeof addUser>>;
let app: NestExpressApplication;
let a: Awaited<ReturnType<typeof newCompany>>;
let b: Awaited<ReturnType<typeof newCompany>>;
let seller: User, seller2: User, van: User, keeper: User, keeper2: User;
let units: Record<string, string>, cats: Record<string, string>;
let shop: any, poor: any, others: any, rice: any, oil: any, soap: any;
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); return r.body; };
const get = (path: string, who: Call = a.owner) => ok(who('GET', path));
const post = (path: string, body: object = {}, who: Call = a.owner) => ok(who('POST', path, body));
const line = (item: any, quantity: string, over: object = {}) => ({ item_id: item.id, unit_id: units.Piece, quantity, ...over });
const order = (lines: object[], over: object = {}) => ({ client_ref: randomUUID(), customer_id: shop.id, lines, ...over });
const take = (lines: object[], over: object = {}, who: Call = seller.call) => post('/take-orders', order(lines, over), who);
const stage = async (id: string) => (await get(`/take-orders/${id}`)).stage;
const titles = async (who: Call) => (await get('/notifications', who)).rows.map((x: any) => x.title as string);
const free = async (item: any) => Number((await get('/take-orders/day', seller.call)).items.find((i: any) => i.id === item.id).free);
/** Prepares an order: what is not named is found in full. */
const prepare = async (id: string, found: Record<string, string> = {}, who: Call = keeper.call) => {
  await post(`/store-orders/${id}/start`, {}, who);
  for (const l of (await get(`/store-orders/${id}`, who)).lines) if (Number(l.rest)) await ok(who('PUT', `/store-orders/${id}/lines/${l.id}`, { quantity: found[l.item_id] ?? l.rest }));
  return post(`/store-orders/${id}/ready`, {}, who);
};
const PRICE = /price|_total|cost|margin|credit/i;
const SIGNATURE = `data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='}`;

beforeAll(async () => {
  app = await start();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Order Co'); b = await newCompany(root, 'Order Rival Co');
  const o = await get('/items/options');
  units = Object.fromEntries(o.units.map((u: any) => [u.name, u.id])); cats = Object.fromEntries(o.categories.map((x: any) => [x.name, x.id]));
  seller = await addUser(a.owner, 'Salesman', 's1@order.test'); seller2 = await addUser(a.owner, 'Salesman', 's2@order.test'); van = await addUser(a.owner, 'Van Salesman', 'v@order.test');
  keeper = await addUser(a.owner, 'Storekeeper', 'k1@order.test'); keeper2 = await addUser(a.owner, 'Storekeeper', 'k2@order.test');
  const item = (name: string, price: string, over: object = {}) => post('/items', { name, category_id: cats.General, base_unit_id: units.Piece, selling_price: price, purchase_price: '4', track_expiry: false, packs: [{ unit_id: units.Carton, factor: '12' }], ...over });
  rice = await item('Rice', '10', { reorder_level: '20' }); oil = await item('Oil', '20'); soap = await item('Soap', '5');
  shop = await post('/customers', { name: 'Corner Shop', credit_limit: '100000', salesman_id: seller.id });
  poor = await post('/customers', { name: 'No Credit Shop', credit_limit: '50', salesman_id: seller.id });
  others = await post('/customers', { name: 'Other Shop', credit_limit: '100000', salesman_id: van.id });
  const mill = await post('/suppliers', { name: 'Mill', payment_terms_days: 30, lead_time_days: 3 });
  const r = await post('/goods-receipts', { supplier_id: mill.id, lines: [{ ...line(rice, '100'), unit_cost: '4' }, { ...line(oil, '10'), unit_cost: '4' }] }); await post(`/goods-receipts/${r.id}/post`);
});
beforeEach(async () => { const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); });
afterAll(async () => { await checkBooks(a.id); await app?.close(); });

describe('taking an order', () => {
  it('goes to the store at once at the normal price, and once only', async () => {
    const body = order([line(rice, '10')], { notes: 'Before noon' });
    const [x, y] = await Promise.all([post('/take-orders', body, seller.call), post('/take-orders', body, seller.call)]);
    expect(x.id).toBe(y.id);
    expect([x.repeated, y.repeated].filter(Boolean)).toHaveLength(1);
    expect(x.status).toBe('approved');
    expect((await get('/take-orders', seller.call)).total).toBe(1);
    expect((await titles(keeper.call)).filter((t: string) => t.includes(`${x.number} for Corner Shop is ready to prepare`))).toHaveLength(1);
    expect((await get('/store-orders', keeper.call)).rows[0]).toMatchObject({ number: x.number, stage: 'new', items: 1, short: 0, notes: 'Before noon' });
    expect(await free(rice)).toBe(90);
    await post(`/take-orders/${x.id}/cancel`, { reason: 'Test' }, seller.call);
    expect(await free(rice)).toBe(100);
  });
  it('asks a manager for a lower price or missing credit, and the store does not see it before', async () => {
    const cheap = await take([line(rice, '1', { unit_price: '9' })]);
    expect(cheap).toMatchObject({ status: 'pending_approval', reason: expect.stringMatching(/lower/) });
    const credit = await take([line(rice, '6')], { customer_id: poor.id });
    expect(credit.status).toBe('pending_approval');
    expect((await get('/store-orders?stage=all', keeper.call)).rows.map((r: any) => r.id)).not.toContain(cheap.id);
    await fail(keeper.call('GET', `/store-orders/${cheap.id}`), 404);
    await fail(keeper.call('POST', `/store-orders/${cheap.id}/start`), 404);
    const waiting = await get('/approvals');
    await post(`/approvals/${waiting.find((w: any) => w.document_id === cheap.id).id}`, { approve: true });
    await post(`/approvals/${waiting.find((w: any) => w.document_id === credit.id).id}`, { approve: false, note: 'Pay first' });
    expect(await stage(cheap.id)).toBe('new');
    expect(await get(`/take-orders/${credit.id}`, seller.call)).toMatchObject({ stage: 'sent_back', approval: { note: 'Pay first' } });
    for (const x of [cheap, credit]) await post(`/take-orders/${x.id}/cancel`, { reason: null }, seller.call);
  });
  it('a higher price is fine, and the switch sends everything to a manager', async () => {
    const up = await take([line(rice, '1', { unit_price: '11' })]);
    expect(up).toMatchObject({ status: 'approved', total: '11' });
    await post(`/take-orders/${up.id}/cancel`, { reason: null }, seller.call);
    const { switches } = await get('/approval-rules');
    expect(switches.field_order).toBe(true);
    await ok(a.owner('PUT', '/approval-rules/switches', { field_order: false, sales_order: false }));
    const x = await take([line(rice, '1')]);
    expect(x.status).toBe('pending_approval');
    await post(`/take-orders/${x.id}/cancel`, { reason: null }, seller.call);
    await ok(a.owner('PUT', '/approval-rules/switches', { field_order: true, sales_order: switches.sales_order }));
  });
  it('shows the stock and warns, but never stops an order', async () => {
    const check = await post('/take-orders/check', { customer_id: shop.id, lines: [line(soap, '5'), { item_id: oil.id, unit_id: units.Carton, quantity: '1' }] }, seller.call);
    expect(check.lines.map((l: any) => Number(l.free))).toEqual([0, 10]);
    const x = await take([line(soap, '5'), line(oil, '6'), line(oil, '6')]);
    expect(x.status).toBe('approved');
    expect(x.short).toEqual([{ item_id: soap.id, name: 'Soap', free: '0', ordered: '5' }, { item_id: oil.id, name: 'Oil', free: '10', ordered: '12' }]);
    expect(await free(oil)).toBe(-2);
    expect((await get('/store-orders', keeper.call)).rows.find((r: any) => r.id === x.id).short).toBe(2);
    await post(`/take-orders/${x.id}/cancel`, { reason: null }, seller.call);
  });
  it('checks the phone, the customer and the lines', async () => {
    const at = (days: number) => ({ taken_at: new Date(Date.now() + days * 86_400_000).toISOString() });
    await fail(seller.call('POST', '/take-orders', order([line(rice, '1')], at(1))), 400, /clock/);
    await fail(seller.call('POST', '/take-orders', order([line(rice, '1')], at(-15))), 400, /14 days/);
    await fail(seller.call('POST', '/take-orders', order([])), 400);
    await fail(seller.call('POST', '/take-orders', order([line(rice, '0')])), 400);
    await fail(seller.call('POST', '/take-orders', order([line(rice, '1')], { customer_id: others.id })), 400);
    const old = await take([line(rice, '1')], at(-3));
    expect((await get(`/take-orders/${old.id}`)).doc_date.slice(0, 10)).toBe(new Date(Date.now() + 3 * 3_600_000 - 3 * 86_400_000).toISOString().slice(0, 10));
    await post(`/take-orders/${old.id}/cancel`, { reason: null }, seller.call);
  });
});

describe('who may do what', () => {
  it('a salesperson sees own orders, a van salesman can order too, another company sees nothing', async () => {
    const x = await take([line(rice, '1')]);
    const y = await take([line(rice, '1')], { customer_id: others.id }, van.call);
    expect(y.status).toBe('approved');
    expect((await get('/take-orders', seller.call)).rows.map((r: any) => r.id)).not.toContain(y.id);
    await fail(seller2.call('GET', `/take-orders/${x.id}`), 404);
    await fail(seller2.call('POST', `/take-orders/${x.id}/cancel`, { reason: null }), 404);
    await fail(b.owner('GET', `/take-orders/${x.id}`), 404);
    await fail(b.owner('GET', `/store-orders/${x.id}`), 404);
    await fail(b.owner('POST', `/store-orders/${x.id}/start`), 404);
    await fail(seller.call('GET', '/store-orders'), 403);
    await fail(seller.call('POST', `/store-orders/${x.id}/start`), 403);
    await fail(keeper.call('GET', '/take-orders/day'), 403);
    await fail(keeper.call('POST', '/take-orders', order([line(rice, '1')])), 403);
    for (const [o, who] of [[x, seller], [y, van]] as const) await post(`/take-orders/${o.id}/cancel`, { reason: null }, who.call);
  });
  it('the store sees no prices and the phone sees no costs', async () => {
    const x = await take([line(rice, '1')]);
    for (const path of ['/store-orders', `/store-orders/${x.id}`]) expect(JSON.stringify(await get(path, keeper.call))).not.toMatch(PRICE);
    expect(JSON.stringify(await get('/take-orders/day', seller.call))).not.toMatch(/purchase_price|average_cost|unit_cost|margin/);
    expect(JSON.stringify(await get(`/take-orders/${x.id}`, seller.call))).not.toMatch(/purchase_price|average_cost|unit_cost|margin/);
    const pdf = await keeper.call('GET', `/store-orders/${x.id}/pdf`);
    expect([pdf.status, pdf.headers.get('content-type')]).toEqual([200, 'application/pdf']);
    await post(`/take-orders/${x.id}/cancel`, { reason: null }, seller.call);
  });
  it('filters and sorts both lists', async () => {
    const x = await take([line(rice, '1')], { delivery_date: '2030-01-02' }); const y = await take([line(rice, '1')], { delivery_date: '2030-01-01' });
    expect((await get('/store-orders', keeper.call)).rows.map((r: any) => r.id)).toEqual([y.id, x.id]);
    expect((await get('/store-orders?sort=-delivery_date&from=2030-01-02', keeper.call)).rows.map((r: any) => r.id)).toEqual([x.id]);
    expect((await get('/take-orders?stage=new&sort=delivery_date', seller.call)).rows.map((r: any) => r.id)).toEqual([y.id, x.id]);
    expect((await get(`/take-orders?q=${x.number}`, seller.call)).total).toBe(1);
    expect((await get("/store-orders?q=100%25'", keeper.call)).total).toBe(0);
    await fail(keeper.call('GET', '/store-orders?stage=approval'), 400);
    for (const o of [x, y]) await post(`/take-orders/${o.id}/cancel`, { reason: null }, seller.call);
  });
});

describe('the store', () => {
  it('prepares, delivers and invoices exactly what was found; the rest stays on the order', async () => {
    const x = await take([line(rice, '10'), line(oil, '12')]);
    const r = await prepare(x.id, { [oil.id]: '10' });
    expect(r.short).toEqual([expect.stringMatching(/^2 .*Oil$/)]);
    expect(await stage(x.id)).toBe('ready');
    expect((await titles(seller.call))[0]).toMatch(/is ready, but not complete/);
    expect(await free(rice)).toBe(90);
    await fail(seller.call('POST', `/take-orders/${x.id}/cancel`, { reason: null }), 409, /already works/);
    await post(`/delivery-notes/${r.delivery_note.id}/dispatch`, {}, keeper.call);
    expect(await stage(x.id)).toBe('rest');
    expect(await free(rice)).toBe(90);
    await post(`/delivery-notes/${r.delivery_note.id}/sign`, { received_by: 'Ali', signature: SIGNATURE });
    const [inv] = (await get(`/invoices?customer_id=${shop.id}`)).rows;
    expect(Number(inv.total)).toBe(10 * 10 + 10 * 20);
    const mill = (await get('/suppliers')).rows[0];
    const g = await post('/goods-receipts', { supplier_id: mill.id, lines: [{ ...line(oil, '30'), unit_cost: '4' }] }); await post(`/goods-receipts/${g.id}/post`);
    const second = await prepare(x.id);
    expect(second.short).toEqual([]);
    await post(`/delivery-notes/${second.delivery_note.id}/dispatch`, {}, keeper.call);
    expect(await stage(x.id)).toBe('on_the_way');
    await post(`/delivery-notes/${second.delivery_note.id}/sign`, { received_by: 'Ali', signature: SIGNATURE });
    expect(await stage(x.id)).toBe('delivered');
    await fail(keeper.call('POST', `/store-orders/${x.id}/start`), 409);
    expect((await get(`/invoices?customer_id=${shop.id}`)).rows.reduce((n: number, i: any) => n + Number(i.total), 0)).toBe(10 * 10 + 12 * 20);
  });
  it('lets one person prepare an order, checks amounts and can put it back', async () => {
    const x = await take([line(rice, '5')]);
    const both = await Promise.all([keeper.call('POST', `/store-orders/${x.id}/start`), keeper2.call('POST', `/store-orders/${x.id}/start`)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const [l] = (await get(`/store-orders/${x.id}`, keeper.call)).lines;
    await fail(keeper.call('POST', `/store-orders/${x.id}/ready`, {}), 400, /Not looked for yet: Rice/);
    await fail(keeper.call('PUT', `/store-orders/${x.id}/lines/${l.id}`, { quantity: '6' }), 400, /needs only 5/);
    await ok(keeper.call('PUT', `/store-orders/${x.id}/lines/${l.id}`, { quantity: '0' }));
    await fail(keeper.call('POST', `/store-orders/${x.id}/ready`, {}), 409, /Nothing was found/);
    await post(`/store-orders/${x.id}/put-back`, {}, keeper.call);
    expect(await stage(x.id)).toBe('new');
    await post(`/take-orders/${x.id}/cancel`, { reason: null }, seller.call);
  });
  it('never sets the same goods aside for two orders', async () => {
    const have = (await free(rice));
    const x = await take([line(rice, String(have))]), y = await take([line(rice, String(have))]);
    for (const o of [x, y]) { await post(`/store-orders/${o.id}/start`, {}, keeper.call); const [l] = (await get(`/store-orders/${o.id}`, keeper.call)).lines; await ok(keeper.call('PUT', `/store-orders/${o.id}/lines/${l.id}`, { quantity: l.rest })); }
    const r = await Promise.all([x, y].map((o) => keeper.call('POST', `/store-orders/${o.id}/ready`, {})));
    expect(r.map((z) => z.status).sort()).toEqual([200, 409]);
    expect(JSON.stringify(r.find((z) => z.status === 409)!.body)).toMatch(/only 0/);
    const [won, lost] = r[0]!.status === 200 ? [x, y] : [y, x];
    // The office cancels one that is being prepared: the store is told and stops.
    await post(`/sales-orders/${lost.id}/status`, { status: 'cancelled', reason: 'Too late' });
    expect((await titles(keeper.call))[0]).toMatch(/^Stop: /);
    await fail(keeper.call('POST', `/store-orders/${lost.id}/ready`, {}), 409, /cancelled/);
    const note = (await get(`/store-orders/${won.id}`, keeper.call)).deliveries[0];
    await ok(a.owner('DELETE', `/delivery-notes/${note.id}`));
    expect(await stage(won.id)).toBe('new');
    expect(await free(rice)).toBe(0);
    await post(`/take-orders/${won.id}/cancel`, { reason: null }, seller.call);
    expect(await free(rice)).toBe(have);
  });
});
