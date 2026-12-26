import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkBooks, checkReports } from './books.js';
import { addUser, client, newCompany, signIn, start, type Call } from './client.js';

let app: NestExpressApplication;
let a: Awaited<ReturnType<typeof newCompany>>;
let b: typeof a;
let sales: Call;
let units: Record<string, string>;
let cats: Record<string, string>;
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); };
const get = (path: string) => ok(a.owner('GET', path));
const day = (n = 0) => new Date(Date.now() + 3 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const newItem = (name: string, over: object = {}) => ok(a.owner('POST', '/items', { name, category_id: cats.General, base_unit_id: units.Piece, selling_price: '10', purchase_price: '4', track_expiry: false, track_stock: true, ...over }));

const receive = async (supplier: string, item: string, quantity: string) => { const r = await ok(a.owner('POST', '/goods-receipts', { supplier_id: supplier, lines: [{ item_id: item, unit_id: units.Piece, quantity, unit_cost: '4' }] })); await ok(a.owner('POST', `/goods-receipts/${r.id}/post`)); };

beforeAll(async () => {
  app = await start();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Sizes Co'); b = await newCompany(root, 'Sizes Rival');
  sales = (await addUser(a.owner, 'Salesman', 'sales@sizesco.test')).call;
  const o = await get('/items/options');
  units = Object.fromEntries(o.units.map((u: any) => [u.name, u.id])); cats = Object.fromEntries(o.categories.map((c: any) => [c.name, c.id]));
});
beforeEach(async () => { const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); });
afterEach(async () => { await checkBooks(a.id); await checkReports(get); });
afterAll(() => app?.close());

describe('variants', () => {
  it('makes an item for each size and colour, with its own price and stock', async () => {
    const cup = await newItem('Cup', { name_ar: 'كوب', packs: [{ unit_id: units.Carton, factor: '24', selling_price: '200' }] });
    const add = (body: object, who = a.owner, id = cup.id) => who('POST', `/items/${id}/variants`, body);
    await fail(add({ variants: [{ options: { Size: 'L' } }] }), 400, /which one this item is/);
    await fail(add({ own: { Size: 'S' }, variants: [{ options: { Size: 's' } }] }), 409, /already there/);
    await fail(add({ own: { Size: 'S' }, variants: [{ options: { Colour: 'Red' } }] }), 400, /Every variant needs/);
    await ok(add({ own: { Colour: 'Red', Size: 'S' }, variants: [{ options: { Colour: 'Red', Size: 'L' }, selling_price: '14', sku: 'CUP-RL' }, { options: { Colour: 'White', Size: 'S' } }] }));
    let i = await get(`/items/${cup.id}`);
    expect(i).toMatchObject({ name: 'Cup S / Red', name_ar: 'كوب S / Red', variant_base: 'Cup', variant_options: { Size: 'S', Colour: 'Red' } });
    expect(i.variants.map((v: any) => [v.name, Number(v.selling_price)])).toEqual([['Cup S / Red', 10], ['Cup L / Red', 14], ['Cup S / White', 10]]);
    const large = await get(`/items/${i.variants[1].id}`); const white = await get(`/items/${i.variants[2].id}`);
    expect(large).toMatchObject({ sku: 'CUP-RL', base_unit_id: units.Piece, category_id: cats.General }); expect(large.variants).toHaveLength(3);
    // The carton price of the first belongs to its own unit price.
    expect(white.packs[0]).toMatchObject({ unit_id: units.Carton, factor: '24', selling_price: '200' }); expect(large.packs[0].selling_price).toBeNull();
    // Later, from another of them, and with the same names.
    await fail(add({ variants: [{ options: { Size: 'l', Colour: 'RED' } }] }), 409);
    await ok(add({ variants: [{ options: { Size: 'M', Colour: 'Blue' } }] }, a.owner, white.id));
    i = await get(`/items/${cup.id}`); expect(i.variants.map((v: any) => v.name)).toContain('Cup M / Blue'); expect(i.name).toBe('Cup S / Red');
    expect((await get(`/items/${i.variants[3].id}`)).name_ar).toBe('كوب M / Blue');
    // Stock belongs to one of them.
    const s = await ok(a.owner('POST', '/suppliers', { name: 'Paper Mill' }));
    await receive(s.id, large.id, '30');
    expect((await get(`/items/${cup.id}`)).variants.map((v: any) => Number(v.on_hand ?? 0))).toEqual([0, 30, 0, 0]);
    // Deleted, its place is free; brought back, it may not be there twice.
    await ok(a.owner('DELETE', `/items/${white.id}`)); expect((await get(`/items/${cup.id}`)).variants).toHaveLength(3);
    await ok(add({ variants: [{ options: { Size: 'S', Colour: 'White' } }] }));
    await fail(a.owner('POST', `/trash/item/${white.id}/restore`), 409);
  });
  it('is for those who may add and change items, and hides the cost', async () => {
    const i = (await get('/items?q=Cup')).rows[0];
    await fail(sales('POST', `/items/${i.id}/variants`, { variants: [{ options: { Size: 'XL', Colour: 'Red' } }] }), 403);
    await fail(b.owner('POST', `/items/${i.id}/variants`, { variants: [{ options: { Size: 'XL', Colour: 'Red' } }] }), 404);
    const seen = await sales('GET', `/items/${i.id}`); expect(seen.status).toBe(200); expect(seen.body.variants.length).toBeGreaterThan(2); expect(JSON.stringify(seen.body)).not.toContain('purchase_price');
  });
  it('comes in and goes out with the item file', async () => {
    const bring = (rows: object[]) => ok(a.owner('POST', '/imports/items', { file_name: 'items.xlsx', on_existing: 'skip', rows }));
    const row = (name: string, x: object) => ({ name, unit: 'Piece', selling_price: 3, purchase_price: 1, ...x });
    const bad = await bring([row('Bag 1', { variant_of: 'Bag', size: 'S' }), row('Bag 2', { variant_of: 'Bag', size: 's' }), row('Bag 3', { variant_of: 'Bag' })]);
    expect(JSON.stringify(bad)).toMatch(/already there|same/i);
    const good = await bring([row('Bag small', { variant_of: 'Bag', size: 'S', thickness: '40 micron' }), row('Bag large', { variant_of: 'Bag', size: 'L', thickness: '40 micron' })]);
    await ok(a.owner('POST', `/imports/${good.id}/confirm`, {}));
    const bag = await get(`/items/${(await get('/items?q=Bag small')).rows[0].id}`);
    expect(bag.variants.map((v: any) => v.name)).toEqual(['Bag small', 'Bag large']); expect(bag.variant_options).toEqual({ Size: 'S', Thickness: '40 micron' });
  });
});

describe('statements', () => {
  it('ends on the balance that is shown everywhere else, for a customer and for a supplier', async () => {
    const i = await newItem('Box');
    const c = await ok(a.owner('POST', '/customers', { name: 'Al Noor', credit_limit: '100000' })); const s = await ok(a.owner('POST', '/suppliers', { name: 'Box Mill' }));
    const line = (q: string, p: string) => [{ item_id: i.id, unit_id: units.Piece, quantity: q, unit_price: p }];
    const bill = async (q: string, p: string, no: string, date: string) => { const x = await ok(a.owner('POST', '/bills', { supplier_id: s.id, supplier_invoice_number: no, doc_date: date, lines: line(q, p) })); await ok(a.owner('POST', `/bills/${x.id}/post`, {})); return x; };
    await bill('100', '4.35', 'M-1', day(-20)); await bill('10', '3.10', 'M-2', day(-1));
    await ok(a.owner('POST', '/payments-made', { party_id: s.id, method: 'cash', amount: '135.50', allocations: 'oldest' }));
    await receive(s.id, i.id, '20');
    const inv = await ok(a.owner('POST', '/invoices', { customer_id: c.id, lines: line('7', '10.45') })); await ok(a.owner('POST', `/invoices/${inv.id}/submit`));
    await ok(a.owner('POST', '/payments-received', { party_id: c.id, method: 'cash', amount: '20', allocations: 'oldest' }));
    const mine = await get(`/customers/${c.id}/statement`); expect(Number(mine.closing)).toBe(53.15); expect(Number((await get(`/customers/${c.id}`)).credit.net)).toBe(53.15);
    const theirs = await get(`/suppliers/${s.id}/statement`);
    expect(theirs.lines.map((l: any) => [l.kind, Number(l.debit), Number(l.credit), Number(l.balance)])).toEqual([['bill', 435, 0, 435], ['bill', 31, 0, 466], ['payment', 0, 135.5, 330.5]]);
    expect(Number(theirs.closing)).toBe(330.5); expect(Number((await get(`/suppliers/${s.id}`)).balance)).toBe(330.5);
    const part = await get(`/suppliers/${s.id}/statement?from=${day(-5)}&to=${day(-1)}`); expect([part.opening, part.closing, part.lines.length].map(Number)).toEqual([435, 466, 1]);
    for (const p of [`/customers/${c.id}`, `/suppliers/${s.id}`]) for (const lang of ['en', 'ar']) { const r = await a.owner('GET', `${p}/statement/pdf?lang=${lang}&from=${day(-5)}`); expect(r.status).toBe(200); expect(r.headers.get('content-type')).toContain('pdf'); expect(r.body.slice(0, 5)).toBe('%PDF-'); await fail(b.owner('GET', `${p}/statement/pdf`), 404); await fail(b.owner('GET', `${p}/statement`), 404); }
    await fail(sales('GET', `/suppliers/${s.id}/statement`), 403);
  });
});

describe('the customer’s own order', () => {
  const pdf = Buffer.from('%PDF-1.4 the order'); const file = (over: object = {}) => ({ name: 'LPO 77.pdf', mime: 'application/pdf', data: pdf.toString('base64'), ...over });
  it('is kept with the sales order, checked and private', async () => {
    const i = await newItem('Tray'); const c = await ok(a.owner('POST', '/customers', { name: 'Hotel', credit_limit: '100000' }));
    const o = await ok(a.owner('POST', '/sales-orders', { customer_id: c.id, customer_reference: 'LPO 77', lines: [{ item_id: i.id, unit_id: units.Piece, quantity: '2', unit_price: '10' }] })); const at = `/sales-orders/${o.id}/files`;
    await fail(a.owner('POST', at, file({ mime: 'text/html' })), 400); await fail(a.owner('POST', at, file({ data: Buffer.from('<script>').toString('base64') })), 400, /not what its name says/);
    const f = await ok(a.owner('POST', at, file()));
    expect((await get(`/sales-orders/${o.id}`)).files).toMatchObject([{ id: f.id, file_name: 'LPO 77.pdf', size_bytes: pdf.length }]);
    const r = await a.owner('GET', `${at}/${f.id}`); expect(r).toMatchObject({ status: 200, body: pdf.toString() }); expect(r.headers.get('content-type')).toContain('application/pdf'); expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    await fail(b.owner('GET', `${at}/${f.id}`), 404); await fail(b.owner('POST', at, file()), 404); await fail(b.owner('DELETE', `${at}/${f.id}`), 404); await fail(client()('GET', `${at}/${f.id}`), 401);
    // A photo close to the limit goes through; without signing in, nothing large is read.
    const big = Buffer.alloc(4_900_000); pdf.copy(big); await ok(a.owner('POST', at, file({ name: 'big.pdf', data: big.toString('base64') })));
    await fail(a.owner('POST', at, file({ data: Buffer.concat([big, big.subarray(0, 400_000)]).toString('base64') })), 400);
    for (const n of [3, 4, 5]) await ok(a.owner('POST', at, file({ name: `${n}.pdf` }))); await fail(a.owner('POST', at, file()), 409, /At most 5/);
    await ok(a.owner('DELETE', `${at}/${f.id}`)); await fail(a.owner('GET', `${at}/${f.id}`), 404); expect((await get(`/sales-orders/${o.id}`)).files).toHaveLength(4);
    await ok(a.owner('POST', `/sales-orders/${o.id}/status`, { status: 'cancelled', reason: 'x' })); await fail(a.owner('POST', at, file()), 409, /cancelled/);
  });
});
