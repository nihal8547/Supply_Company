import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { addUser, client, newCompany, signIn, start } from './client.js';

type Call = Awaited<ReturnType<typeof signIn>>;
const RED = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
let app: NestExpressApplication;
let a: { id: string; owner: Call };
let b: { id: string; owner: Call };
let sales: { id: string; call: Call };
let base: Record<string, unknown>;
const items: any[] = [];
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); return r.body; };
const get = async (path: string, who: Call = a.owner) => ok(await who('GET', path));

beforeAll(async () => {
  app = await start();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Parts Co'); b = await newCompany(root, 'Other Parts Co');
  sales = await addUser(a.owner, 'Salesman', 'sales@partsco.test');
  const o = await get('/items/options');
  base = { category_id: o.categories[0].id, base_unit_id: o.units[0].id, selling_price: '20', purchase_price: '10', track_expiry: false };
  for (const [i, name] of ['Contactor A', 'Contactor B', 'Relay'].entries()) items.push(await ok(a.owner('POST', '/items', { ...base, name, part_number: `LC-${i}`, warranty_months: 12 })));
});
afterAll(async () => { await app?.close(); });
const rested = async () => { const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); };
beforeEach(rested);

describe('items', () => {
  it('finds an item by its part number and keeps size, weight and warranty', async () => {
    const r = await get('/items?q=lc-1');
    expect(r.rows).toMatchObject([{ name: 'Contactor B', part_number: 'LC-1', warranty_months: 12 }]);
    await ok(a.owner('PATCH', `/items/${items[2].id}`, { ...base, name: 'Relay', length_cm: '10', width_cm: '5.5', height_cm: '2', weight_kg: '0.4' }));
    expect(await get(`/items/${items[2].id}`)).toMatchObject({ length_cm: '10', width_cm: '5.5', weight_kg: '0.4', part_number: null });
    await fail(a.owner('POST', '/items', { ...base, name: 'X', warranty_months: 0 }), 400);
  });
  it('knows what can be given instead, both ways, and leaves it alone when an import or an agent does not name it', async () => {
    const [x, y, z] = items;
    await ok(a.owner('PATCH', `/items/${x.id}`, { ...base, name: 'Contactor A', part_number: 'LC-0', warranty_months: 12, alternatives: [y.id, z.id, y.id] }));
    expect((await get(`/items/${y.id}`)).alternatives).toMatchObject([{ id: x.id }]);
    await ok(a.owner('PATCH', `/items/${y.id}`, { ...base, name: 'Contactor B', part_number: 'LC-1', warranty_months: 12 }));
    expect((await get(`/items/${x.id}`)).alternatives.map((i: any) => i.name)).toEqual(['Contactor B', 'Relay']);
    await ok(a.owner('PATCH', `/items/${z.id}`, { ...base, name: 'Relay', alternatives: [] }));
    expect((await get(`/items/${x.id}`)).alternatives.map((i: any) => i.name)).toEqual(['Contactor B']);
    await fail(a.owner('PATCH', `/items/${x.id}`, { ...base, name: 'Contactor A', alternatives: [x.id] }), 400, /its own/);
    const foreign = await ok(b.owner('POST', '/items', { ...base, ...(await (async () => { const o = await get('/items/options', b.owner); return { category_id: o.categories[0].id, base_unit_id: o.units[0].id }; })()), name: 'Foreign' }));
    await fail(a.owner('PATCH', `/items/${x.id}`, { ...base, name: 'Contactor A', alternatives: [foreign.id] }), 400);
  });
  it('offers it on an order that stock does not cover', async () => {
    const [x, y] = items;
    await ok(a.owner('PATCH', `/items/${x.id}`, { ...base, name: 'Contactor A', part_number: 'LC-0', warranty_months: 12 }));
    const count = await ok(a.owner('POST', '/stock-counts', { kind: 'opening', lines: [{ item_id: y.id, counted_quantity: '30', unit_cost: '10' }] }));
    await ok(a.owner('POST', `/stock-counts/${count.id}/post`));
    const c = await ok(a.owner('POST', '/customers', { name: 'Garage', credit_limit: '100000' }));
    const order = await ok(a.owner('POST', '/sales-orders', { customer_id: c.id, lines: [{ item_id: x.id, unit_id: base.base_unit_id, quantity: '5', unit_price: '20' }] }));
    const r = await ok(a.owner('POST', `/sales-orders/${order.id}/submit`));
    if (r.status === 'pending_approval') await ok(a.owner('POST', `/approvals/${(await get('/approvals')).find((x: any) => x.document_id === order.id).id}`, { approve: true }));
    const [line] = (await get(`/sales-orders/${order.id}`)).lines;
    expect(line).toMatchObject({ part_number: 'LC-0', warranty_months: 12, missing: '5', instead: [{ name: 'Contactor B', free: '30' }] });
    const pdf = await a.owner('GET', `/sales-orders/${order.id}/pdf`); expect(pdf.status).toBe(200);
  });
  it('keeps a photo of the item, only for this company, and prints it on quotations when asked', async () => {
    const [x, y] = items;
    await fail(a.owner('PUT', `/items/${x.id}/photo`, { photo: 'data:image/svg+xml;base64,PHN2Zz4=' }), 400);
    const { photo_url } = await ok(a.owner('PUT', `/items/${x.id}/photo`, { photo: RED }));
    const path = photo_url.replace('/api/v1', '');
    expect((await a.owner('GET', path)).status).toBe(200);
    expect((await b.owner('GET', path)).status).toBe(404); expect((await client()('GET', path)).status).toBe(401);
    await fail(sales.call('PUT', `/items/${x.id}/photo`, { photo: RED }), 403);
    // Saving the form again leaves it; a variant gets a copy of its own.
    await ok(a.owner('PATCH', `/items/${x.id}`, { ...base, name: 'Contactor A' }));
    expect((await get(`/items/${x.id}`)).photo_url).toBe(photo_url);
    const v = await ok(a.owner('POST', `/items/${x.id}/variants`, { own: { Size: 'S' }, variants: [{ options: { Size: 'L' } }] }));
    const copy = (await get(`/items/${v.made[0].id}`)).photo_url;
    expect(copy).toContain(v.made[0].id);
    const c = (await get('/customers')).rows[0];
    const q = await ok(a.owner('POST', '/quotations', { customer_id: c.id, lines: [x, y].map((i) => ({ item_id: i.id, unit_id: base.base_unit_id, quantity: '1', unit_price: '20' })) }));
    const size = async (lang: string) => { const r = await a.owner('GET', `/quotations/${q.id}/pdf?lang=${lang}`); expect(r.status).toBe(200); return r.size ?? String(r.body).length; };
    const before = await size('en'); await ok(a.owner('PATCH', '/company/templates', { quotation_photos: true }));
    expect(await size('en')).not.toBe(before); await size('ar');
    await ok(a.owner('DELETE', `/items/${x.id}/photo`));
    expect((await a.owner('GET', path)).status).toBe(404); expect((await a.owner('GET', copy.replace('/api/v1', ''))).status).toBe(200);
  });
});

describe('enquiries and lists', () => {
  it('shows enquiries as a board with the same filters and rights as the list', async () => {
    for (const [subject, call] of [['Cups', a.owner], ['Relays', sales.call]] as const) await ok(call('POST', '/enquiries', { contact_name: 'Omar', subject }));
    const board = await get('/enquiries/board');
    expect(board.columns.map((c: any) => [c.status, c.total])).toEqual([['new', 2], ['in_progress', 0], ['quoted', 0], ['won', 0], ['lost', 0]]);
    expect((await get('/enquiries/board?q=cup')).columns[0].rows).toMatchObject([{ subject: 'Cups', contact_name: 'Omar' }]);
    await ok(a.owner('POST', `/enquiries/${board.columns[0].rows[0].id}/status`, { status: 'in_progress' }));
    expect((await get('/enquiries/board')).columns.slice(0, 2).map((c: any) => c.total)).toEqual([1, 1]);
    expect((await get('/enquiries/board', sales.call)).columns.reduce((n: number, c: any) => n + c.total, 0)).toBe((await get('/enquiries', sales.call)).total);
    expect((await get('/enquiries/board', b.owner)).columns.every((c: any) => c.total === 0)).toBe(true);
  });
  it('keeps lists under a name, for oneself or for everyone', async () => {
    const save = (who: Call, x: object) => who('POST', '/views', { module: 'items', name: 'Active', query: 'active=true&sort=-name', ...x });
    const one = await ok(save(a.owner, {})); const all = await ok(save(a.owner, { name: 'For all', is_shared: true })); const own = await ok(save(sales.call, { name: 'Mine' }));
    expect((await ok(save(a.owner, { query: 'active=false' }))).id).toBe(one.id);
    expect((await get('/views?module=items')).map((v: any) => [v.name, v.mine])).toEqual([['Active', true], ['For all', true]]);
    expect((await get('/views?module=items', sales.call)).map((v: any) => [v.name, v.mine, v.can_delete])).toEqual([['For all', false, false], ['Mine', true, true]]);
    expect(await get('/views?module=items', b.owner)).toEqual([]);
    await fail(sales.call('DELETE', `/views/${all.id}`), 404); await fail(a.owner('DELETE', `/views/${own.id}`), 404); await fail(b.owner('DELETE', `/views/${all.id}`), 404);
    await fail(save(sales.call, { module: 'journals' }), 403); await fail(save(a.owner, { query: 'javascript:alert("x")' }), 400);
    await ok(a.owner('DELETE', `/views/${all.id}`));
  });
  it('tells the story of a customer, newest first, in pages that lose nothing', async () => {
    const c = await ok(a.owner('POST', '/customers', { name: 'Story Cafe', credit_limit: '100000' }));
    for (let i = 0; i < 35; i++) { if (i % 15 === 0) await rested(); await ok(a.owner('POST', '/quotations', { customer_id: c.id, lines: [{ item_id: items[1].id, unit_id: base.base_unit_id, quantity: '1', unit_price: '20' }] })); }
    await rested();
    await ok(a.owner('POST', '/enquiries', { customer_id: c.id, subject: 'Need more' }));
    await ok(a.owner('POST', '/payments-received', { party_id: c.id, method: 'cash', amount: '7' }));
    const first = await get(`/customers/${c.id}/timeline`);
    expect(first.rows.slice(0, 2)).toMatchObject([{ kind: 'payment', amount: '7' }, { kind: 'enquiry', title: expect.stringMatching(/Need more/) }]);
    const second = await get(`/customers/${c.id}/timeline?before=${first.next}`);
    const ids = [...first.rows, ...second.rows].map((r: any) => r.id);
    expect(new Set(ids).size).toBe(37); expect(ids).toHaveLength(37); expect(second.next).toBeNull();
    expect((await get(`/customers/${c.id}/timeline?what=messages`)).rows).toEqual([]);
    await fail(b.owner('GET', `/customers/${c.id}/timeline`), 404);
  });
});
