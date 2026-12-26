import { crc32, deflateSync } from 'node:zlib';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkBooks, checkReports } from './books.js';
import { addUser, client, newCompany, signIn, start, type Call } from './client.js';

let app: NestExpressApplication;
let a: Awaited<ReturnType<typeof newCompany>>;
let sales: Call;
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); };
const get = (path: string) => ok(a.owner('GET', path));
const day = (n = 0) => new Date(Date.now() + 3 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const bring = async (entity: string, rows: object[], over: object = {}) => ok(a.owner('POST', `/imports/${entity}`, { file_name: `${entity}.xlsx`, on_existing: 'skip', rows, ...over }));
const confirm = (job: { id: string }) => ok(a.owner('POST', `/imports/${job.id}/confirm`, {}));
const undo = (job: { id: string }) => a.owner('POST', `/imports/${job.id}/undo`, {});
const balance = async (code: string) => { const r = (await get('/financial-reports/trial-balance?to=2999-12-31')).rows.find((x: any) => x.code === code); return r ? Number(r.debit) - Number(r.credit) : 0; };

beforeAll(async () => {
  app = await start();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Moving Co');
  sales = (await addUser(a.owner, 'Salesman', 'sales@movingco.test')).call;
  await confirm(await bring('items', [{ name: 'Cup', sku: 'CUP', unit: 'Piece', selling_price: 5, purchase_price: 2, pack_unit: 'Carton', pack_quantity: 24, opening_stock: 100 }, { name: 'Plate', sku: 'PLT', unit: 'Piece', selling_price: 8, purchase_price: 3 }, { name: 'plate', sku: 'PLT2', unit: 'Piece', selling_price: 9, purchase_price: 3 }]));
  await confirm(await bring('customers', [{ name: 'Noor', code: 'N1', payment_terms_days: 30 }, { name: 'Twin', code: 'T1' }, { name: 'Twin', code: 'T2' }]));
});
beforeEach(async () => { const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); });
afterEach(async () => { await checkBooks(a.id); await checkReports(get); });
afterAll(() => app?.close());

describe('saving', () => {
  const key = 'a1b2c3d4e5f6a7b8c9d0';
  const make = (name: string, k = key) => a.owner('POST', '/customers', { name }, { 'idempotency-key': k });
  it('makes a record once when the same save comes twice', async () => {
    const [x, y] = await Promise.all([make('Once'), make('Once')]);
    const done = [x, y].filter((r) => r.status === 201);
    expect(done.length).toBeGreaterThan(0);
    for (const r of [x, y].filter((q) => q.status !== 201)) expect(r).toMatchObject({ status: 409, body: { code: 'SAVING' } });
    const again = await make('Once');
    expect(again).toMatchObject({ status: 201, body: { id: done[0]!.body.id } });
    expect((await get('/customers?q=Once')).total).toBe(1);
    // The key belongs to one person and one address.
    await fail(a.owner('POST', '/suppliers', { name: 'Once' }, { 'idempotency-key': key }), 409);
    // A save that failed can be tried again with the same key.
    await fail(make('', 'b1b2c3d4e5f6a7b8c9d0'), 400);
    await ok(make('Second try', 'b1b2c3d4e5f6a7b8c9d0'));
  });
  it('does not overwrite what someone else saved in the meantime', async () => {
    const c = (await get('/customers?q=Second try')).rows[0];
    const seen = (await get(`/customers/${c.id}`)).updated_at;
    await ok(a.owner('PATCH', `/customers/${c.id}`, { name: 'Second try', phone: '+974 4444 0000' }, { 'x-seen': seen }));
    await fail(a.owner('PATCH', `/customers/${c.id}`, { name: 'Second try', notes: 'x' }, { 'x-seen': seen }), 409, /changed after you opened/);
    expect((await get(`/customers/${c.id}`)).phone).toBeTruthy();
    await ok(a.owner('PATCH', `/customers/${c.id}`, { name: 'Second try', notes: 'x' }, { 'x-seen': (await get(`/customers/${c.id}`)).updated_at }));
    await fail(a.owner('PATCH', `/customers/${c.id}`, { name: 'Second try' }, { 'x-seen': "1'; DROP" }), 409);
  });
});

describe('moving here from another program', () => {
  it('has a template for each kind of file, for those who may use it', async () => {
    for (const e of ['suppliers', 'price_lists', 'unpaid_invoices', 'unpaid_bills']) { expect((await get(`/imports/${e}/columns`)).length).toBeGreaterThan(4); expect((await a.owner('GET', `/imports/${e}/template`)).status).toBe(200); await fail(sales('GET', `/imports/${e}/columns`), 404); }
    await fail(sales('POST', '/imports/unpaid_invoices', { file_name: 'x', on_existing: 'skip', rows: [{ customer: 'Noor' }] }), 403);
    await fail(sales('POST', '/imports/unpaid_bills', { file_name: 'x', on_existing: 'skip', rows: [{ supplier: 'x' }] }), 403);
  });
  it('brings suppliers, and an update keeps their people and prices', async () => {
    const job = await bring('suppliers', [{ name: 'Factory', code: 'S1', payment_terms_days: 15, phone: '+974 4444 1234' }, { name: 'Bad', email: 'no' }, { name: 'Twice', code: 's1' }]);
    expect(job.counts).toEqual({ ok: 1, error: 2 });
    await confirm(job);
    const s = (await get('/suppliers')).rows[0];
    const cup = (await get('/items?q=CUP')).rows[0];
    await ok(a.owner('PATCH', `/suppliers/${s.id}`, { name: 'Factory', items: [{ item_id: cup.id, price: '1.9' }], contacts: [{ name: 'Ali' }] }));
    await confirm(await bring('suppliers', [{ name: 'Factory LLC', code: 'S1', payment_terms_days: 20 }], { on_existing: 'update' }));
    expect(await get(`/suppliers/${s.id}`)).toMatchObject({ name: 'Factory LLC', payment_terms_days: 20, contacts: [expect.objectContaining({ name: 'Ali' })], items: [expect.objectContaining({ price: '1.9' })] });
  });
  it('brings price lists by SKU or name', async () => {
    const job = await bring('price_lists', [{ price_list: 'Hotels', sku: 'cup', price: '4.5' }, { price_list: 'hotels', sku: 'CUP', unit: 'Carton', price: '100', min_quantity: 5 }, { price_list: 'Hotels', sku: 'Plate', price: 1 }, { price_list: 'Hotels', sku: 'PLT', unit: 'Carton', price: 1 }, { price_list: 'Hotels', sku: 'Cup', price: 0 }]);
    expect(job.problems.map((p: any) => p.errors.join())).toEqual([expect.stringMatching(/Two items are called/), expect.stringMatching(/not sold in/), expect.stringMatching(/more than 0/)]);
    await confirm(job);
    const l = (await get('/price-lists')).rows;
    expect(l).toHaveLength(1);
    expect((await get(`/price-lists/${l[0].id}`)).items.map((i: any) => [i.unit, i.min_quantity, i.price])).toEqual(expect.arrayContaining([[expect.any(String), '1', '4.5'], [expect.any(String), '5', '100']]));
    await confirm(await bring('price_lists', [{ price_list: 'Hotels', sku: 'cup', price: '4.25' }], { on_existing: 'update' }));
    expect((await get(`/price-lists/${l[0].id}`)).items.some((i: any) => i.price === '4.25')).toBe(true);
  });
  let job: any;
  it('brings unpaid invoices as money to collect, never as sales', async () => {
    const before = { sales: await balance('4000'), equity: await balance('3200') };
    const rows = [
      { customer: 'Noor', number: '1045', date: day(-40), amount_due: '750', full_amount: '1,000.00' }, { customer: 'T2', number: '1046', date: day(-3), due_date: day(10), amount_due: '99.95' },
      { customer: 'Twin', number: '1', date: day(), amount_due: 1 }, { customer: 'Nobody', number: '2', date: day(), amount_due: 1 }, { customer: 'Noor', number: '1045', date: day(), amount_due: 1 }, { customer: 'Noor', number: '3', date: day(2), amount_due: 1 },
      { customer: 'Noor', number: '4', date: day(), amount_due: '1.234' }, { customer: 'Noor', number: '5', date: day(), due_date: day(-1), amount_due: 5, full_amount: 4 }, { customer: 'Noor', number: '6', date: '31-02-2026', amount_due: -4 },
    ];
    job = await bring('unpaid_invoices', rows);
    expect(job.counts).toEqual({ ok: 2, error: 7 });
    expect(job.problems.map((p: any) => p.errors.join(' '))).toEqual([/Two customers/, /not in your customers/, /Repeated/, /future/, /2 decimals/, /Is before the date.*less than/, /year-month-day.*more than 0/].map((x) => expect.stringMatching(x)));
    // The same file checked twice cannot be added twice.
    const again = await bring('unpaid_invoices', rows.slice(0, 1));
    await confirm(job);
    await fail(a.owner('POST', `/imports/${again.id}/confirm`, {}), 409, /already brought over/);
    expect((await bring('unpaid_invoices', rows.slice(0, 1))).problems[0].errors).toEqual(['number: Was already entered']);
    const i = (await get('/invoices?q=OLD-1045')).rows[0];
    expect(await get(`/invoices/${i.id}`)).toMatchObject({ number: 'OLD-1045', status: 'posted', total: '750', is_opening: true, lines: [expect.objectContaining({ description: 'Open amount of 1045 (was 1000.00)' })] });
    expect(i.due_date.slice(0, 10)).toBe(day(-10));
    expect(await balance('4000')).toBe(before.sales);
    expect(await balance('3200')).toBeCloseTo(before.equity - 849.95, 4);
    expect((await get('/ageing-reports/receivables')).totals).toMatchObject({ d30: '750', current: '99.95' });
    const h = await get('/dashboard');
    expect(h.receivable).toMatchObject({ count: 2, open: '849.95' });
    expect(h.sales_month).toMatchObject({ count: 0, total: '0' });
    expect((await get(`/sales-performance?month=${day(-3).slice(0, 7)}`)).rows.every((r: any) => Number(r.sales) === 0)).toBe(true);
    // Nothing goes out for them.
    expect((await get('/message-log')).total).toBe(0);
  });
  it('takes a payment on them, and then keeps them', async () => {
    const i = (await get('/invoices?q=OLD-1045')).rows[0];
    const account = (await get('/banking')).find((x: any) => x.kind === 'cash');
    const p = await ok(a.owner('POST', '/payments-received', { party_id: i.customer_id, method: 'cash', amount: '200', bank_account_id: account.id, allocations: [{ id: i.id, amount: '200' }] }));
    expect((await get(`/invoices/${i.id}`)).amount_paid).toBe('200');
    await fail(undo(job), 409, /already paid on OLD-1045/);
    await ok(a.owner('POST', `/payments-received/${p.id}/void`, { reason: 'Wrong' }));
    await ok(undo(job));
    expect(await balance('1200')).toBe(0);
    // Taken back, they can come again.
    await confirm(await bring('unpaid_invoices', [{ customer: 'Noor', number: '1045', date: day(-40), amount_due: '700' }]));
    expect((await get('/invoices?q=OLD-1045&sort=-number')).rows.map((r: any) => [r.number, r.status])).toEqual([['OLD-1045/2', 'posted'], ['OLD-1045', 'void']]);
  });
  it('brings unpaid bills as money to pay', async () => {
    const was = await balance('3200');
    const j = await bring('unpaid_bills', [{ supplier: 'Factory LLC', number: 'F-9', date: day(-5), amount_due: '1200.5' }, { supplier: 'S1', number: 'f-9', date: day(), amount_due: 1 }]);
    expect(j.counts).toEqual({ ok: 1, error: 1 });
    await confirm(j);
    const b = (await get('/bills')).rows[0];
    expect(b).toMatchObject({ supplier_invoice_number: 'F-9', status: 'posted', total: '1200.5' });
    expect(b.due_date.slice(0, 10)).toBe(day(15));
    expect(await balance('2000')).toBe(-1200.5);
    expect(await balance('3200')).toBeCloseTo(was + 1200.5, 4);
    await ok(a.owner('POST', `/bills/${b.id}/void`, { reason: 'Was paid' }));
    expect(await balance('2000')).toBe(0);
  });
  it('closes the round with the bank and the cash', async () => {
    const o = await get('/journals/options');
    const equity = o.find((x: any) => x.opening);
    const bank = o.find((x: any) => x.code === '1100' || /bank/i.test(x.name));
    await ok(a.owner('POST', '/journals', { memo: 'Opening balances', draft: false, lines: [{ account_id: bank.id, debit: '5000' }, { account_id: equity.id, credit: '5000' }] }));
    // Stock 100 x 2, customers 700, bank 5000
    expect(await balance('3200')).toBe(-5900);
  });
  it('takes nothing for a closed month', async () => {
    const at = new Date(); at.setUTCDate(0); const last = at.toISOString().slice(0, 10);
    const j = await bring('unpaid_invoices', [{ customer: 'T1', number: '77', date: last, amount_due: 5 }]);
    expect(j.counts).toEqual({ ok: 1 });
    await ok(a.owner('POST', '/period-closing/lock', { month: last.slice(0, 7) }));
    await fail(a.owner('POST', `/imports/${j.id}/confirm`, {}), 409);
    expect((await bring('unpaid_invoices', [{ customer: 'T1', number: '77', date: last, amount_due: 5 }])).problems[0].errors).toEqual(['date: The books of this day are closed']);
    expect((await get('/invoices?q=OLD-77')).total).toBe(0);
  });
});

describe('company logo', () => {
  it('is printed on documents, and a picture that would stop them is refused', async () => {
    const chunk = (type: string, data: Buffer) => { const size = Buffer.alloc(4); size.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(body)); return Buffer.concat([size, body, sum]); };
    const png = (w: number, h: number, data = deflateSync(Buffer.alloc((w * 4 + 1) * h, 0))) => { const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6; return `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', data), chunk('IEND', Buffer.alloc(0))]).toString('base64')}`; };
    const invoice = (await get('/invoices')).rows[0];
    const { token } = await ok(client()('POST', '/auth/login', { email: a.email, password: 'Own-Secret-2041', token: true }));
    const size = async () => { const url = `${await app.getUrl()}/api/v1/invoices/${invoice.id}/pdf`; const r = await fetch(url, { headers: { authorization: `Bearer ${token}` } }); expect(r.headers.get('content-type')).toBe('application/pdf'); return (await r.arrayBuffer()).byteLength; };
    const before = await size();
    for (const logo of [png(20, 20, Buffer.from('broken')), png(50_000, 50_000, deflateSync(Buffer.alloc(9))), 'data:image/svg+xml;base64,PHN2Zy8+', 'https://example.com/logo.png']) await fail(a.owner('PUT', '/company/logo', { logo }), 400);
    const { logo_url } = await ok(a.owner('PUT', '/company/logo', { logo: png(200, 60) }));
    expect(logo_url).toMatch(/^\/api\/v1\/company\/logo\?v=/);
    expect((await get(`/invoices/${invoice.id}`)).company.logo_url).toBe(logo_url);
    expect(await size()).toBeGreaterThan(before + 100);
    await ok(a.owner('PATCH', '/company', { phone: '1234' })); // other details leave it as it is
    expect((await get('/company')).company.logo_url).toBe(logo_url);
    await ok(a.owner('DELETE', '/company/logo'));
    await fail(a.owner('GET', '/company/logo'), 404);
    expect(await size()).toBeLessThan(before + 100);
  });
});

describe('roles that make documents', () => {
  it('get the names to choose from, and nothing else', async () => {
    const store = (await addUser(a.owner, 'Storekeeper', 'store@movingco.test')).call;
    for (const [path, keys] of [['/customers', ['code', 'id', 'name', 'name_ar']], ['/suppliers', ['code', 'id', 'name']]] as const) {
      const r = await ok(store('GET', path));
      expect(r.rows.length).toBeGreaterThan(0);
      expect(Object.keys(r.rows[0]).sort()).toEqual(keys);
      await fail(store('GET', `${path}/${r.rows[0].id}`), 403);
    }
    const books = (await addUser(a.owner, 'Accountant', 'acc@movingco.test')).call;
    expect((await ok(books('GET', '/items'))).rows.length).toBeGreaterThan(0);
    const driver = (await addUser(a.owner, 'Driver', 'driver@movingco.test')).call;
    for (const path of ['/customers', '/suppliers']) await fail(driver('GET', path), 403);
  });
});
