import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkBooks, checkReports } from './books.js';
import { addUser, asApi, newCompany, signIn, start } from './client.js';

type Call = Awaited<ReturnType<typeof signIn>>;
const SIGN = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
let app: NestExpressApplication;
let a: Awaited<ReturnType<typeof newCompany>>;
let units: Record<string, string>;
let cats: Record<string, string>;
let supplier: any;
let c: any;
let seller: Awaited<ReturnType<typeof addUser>>;
let n = 0;
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); return r.body; };
const get = (path: string, who: Call = a.owner) => ok(who('GET', path));
const day = (days = 0) => new Date(Date.now() + 3 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const sql = async <T = any>(q: string, args: unknown[] = []): Promise<T[]> => { let rows: T[] = []; await asApi(a.id, async (db) => { rows = (await db.query(q, args)).rows as T[]; }); return rows; };
const ledger = async (id: string) => Object.fromEntries((await sql('SELECT coalesce(a.system_key, a.name) AS k, sum(l.debit-l.credit)::float AS v FROM journal_lines l JOIN journals j ON j.id=l.journal_id JOIN accounts a ON a.id=l.account_id WHERE j.source_id=$1 GROUP BY 1 HAVING sum(l.debit-l.credit)<>0', [id])).map((r) => [r.k, r.v]));
const item = (over: object = {}) => ok(a.owner('POST', '/items', { name: `Ware ${++n}`, category_id: cats.General, base_unit_id: units.Piece, selling_price: '10', purchase_price: '4', track_expiry: false, ...over }));
const stockUp = async (id: string, quantity: string, cost: string, over: object = {}) => { const r = await ok(a.owner('POST', '/goods-receipts', { supplier_id: supplier.id, lines: [{ item_id: id, unit_id: units.Piece, quantity, unit_cost: cost, ...over }] })); await ok(a.owner('POST', `/goods-receipts/${r.id}/post`)); };
const held = async (i: any) => Number((await sql('SELECT coalesce(sum(quantity),0) AS q FROM stock_balances WHERE item_id=$1', [i.id]))[0].q);
const order = async (lines: object[]) => {
  const o = await ok(a.owner('POST', '/sales-orders', { customer_id: c.id, lines }));
  const r = await ok(a.owner('POST', `/sales-orders/${o.id}/submit`));
  if (r.status === 'pending_approval') await ok(a.owner('POST', `/approvals/${(await get('/approvals')).find((x: any) => x.document_id === o.id).id}`, { approve: true }));
  return get(`/sales-orders/${o.id}`);
};
const note = async (o: any, dispatch: boolean) => {
  const t = await get(`/delivery-notes/template?id=${o.id}`);
  const d = await ok(a.owner('POST', '/delivery-notes', { customer_id: c.id, sales_order_id: o.id, lines: t.lines.map((l: any) => ({ item_id: l.item_id, unit_id: l.unit_id, quantity: l.quantity, sales_order_item_id: l.sales_order_item_id })) }));
  if (dispatch) await ok(a.owner('POST', `/delivery-notes/${d.id}/dispatch`));
  return get(`/delivery-notes/${d.id}`);
};
const sign = (d: any, over: object = {}) => a.owner('POST', `/delivery-notes/${d.id}/sign`, { received_by: 'Ali', signature: SIGN, ...over });

beforeAll(async () => {
  app = await start();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Part Taken Co');
  const o = await get('/items/options');
  units = Object.fromEntries(o.units.map((u: any) => [u.name, u.id])); cats = Object.fromEntries(o.categories.map((x: any) => [x.name, x.id]));
  supplier = await ok(a.owner('POST', '/suppliers', { name: 'Mill', payment_terms_days: 30, lead_time_days: 3 }));
  c = await ok(a.owner('POST', '/customers', { name: 'Noor Grocery', credit_limit: '100000' }));
  seller = await addUser(a.owner, 'Van Salesman', 'van@parttaken.test');
});
beforeEach(async () => { const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); });
afterEach(async () => { await checkBooks(a.id); await checkReports(get); });
afterAll(() => app?.close());

describe('a customer who takes only a part', () => {
  for (const dispatched of [true, false]) it(`is invoiced for that part, and the rest is back in stock and still to deliver (${dispatched ? 'after' : 'without'} dispatch)`, async () => {
    const [x, y] = [await item(), await item()];
    for (const i of [x, y]) await stockUp(i.id, '10', '4');
    const o = await order([{ item_id: x.id, unit_id: units.Piece, quantity: '10', unit_price: '10' }, { item_id: y.id, unit_id: units.Piece, quantity: '3', unit_price: '10' }]);
    const d = await note(o, dispatched);
    const [lx, ly] = d.lines;
    await fail(sign(d, { accepted: [{ line: lx.id, quantity: '11' }] }), 400, /only 10 were sent/);
    await fail(sign(d, { accepted: [{ line: lx.id, quantity: '0' }, { line: ly.id, quantity: '0' }] }), 409, /took nothing/);
    await fail(sign(d, { accepted: [{ line: c.id, quantity: '1' }] }), 400, /not on this/);
    const r = await ok(sign(d, { accepted: [{ line: lx.id, quantity: '8' }, { line: ly.id, quantity: '0' }], refused_reason: 'Boxes were wet' }));
    const inv = await get(`/invoices/${r.invoice.id}`);
    expect(inv.lines).toMatchObject([{ quantity: '8' }]); expect(inv.lines).toHaveLength(1); expect(Number(inv.total)).toBe(80);
    expect([await held(x), await held(y)]).toEqual([2, 10]);
    expect(await ledger(d.id)).toEqual({ cogs: 32, inventory: -32 });
    const after = await get(`/delivery-notes/${d.id}`);
    expect(after).toMatchObject({ status: 'delivered', refused_reason: 'Boxes were wet', lines: [{ quantity: '8', sent_quantity: '10' }, { quantity: '0', sent_quantity: '3' }] });
    expect((await get(`/sales-orders/${o.id}`)).lines).toMatchObject([{ delivered_quantity: '8' }, { delivered_quantity: '0' }]);
    expect((await get(`/delivery-notes/template?id=${o.id}`)).lines).toMatchObject([{ quantity: '2' }, { quantity: '3' }]);
    expect((await a.owner('GET', `/delivery-notes/${d.id}/pdf`)).status).toBe(200);
    expect(JSON.stringify(await get('/notifications'))).toContain('did not take everything');
    // Voided after the average cost moved: the books still agree with the stock.
    await stockUp(x.id, '10', '7');
    await ok(a.owner('POST', `/invoices/${r.invoice.id}/void`, { reason: 'Wrong' }));
    await ok(a.owner('POST', `/delivery-notes/${d.id}/void`, { reason: 'Wrong' }));
    expect([await held(x), await held(y)]).toEqual([20, 10]);
  });
  it('gives each batch back to where it came from', async () => {
    const x = await item({ track_expiry: true, storage: 'dry' });
    await stockUp(x.id, '5', '4', { batch_number: 'B1', expires_on: day(60) }); await stockUp(x.id, '5', '6', { batch_number: 'B2', expires_on: day(90) });
    const d = await note(await order([{ item_id: x.id, unit_id: units.Piece, quantity: '8', unit_price: '10' }]), true);
    await ok(sign(d, { accepted: [{ line: d.lines[0].id, quantity: '6' }] }));
    expect((await get(`/delivery-notes/${d.id}`)).lines[0].batches.map((b: any) => [b.batch_number, Number(b.quantity)])).toEqual([['B1', 5], ['B2', 1]]);
    expect((await sql('SELECT b.batch_number, s.quantity::float AS q FROM stock_balances s JOIN batches b ON b.id=s.batch_id WHERE s.item_id=$1 AND s.quantity>0', [x.id]))).toEqual([{ batch_number: 'B2', q: 4 }]);
  });
});

describe('advances from before the start', () => {
  const bring = async (entity: string, rows: object[]) => ok(a.owner('POST', `/imports/${entity}`, { file_name: 'a.xlsx', on_existing: 'skip', rows }));
  it('count as money that is still owed to the customer, and pay the next invoice', async () => {
    const bad = await bring('customer_advances', [{ customer: 'Nobody', date: day(-3), amount: '5' }, { customer: 'Noor Grocery', date: day(-3), amount: '0' }]);
    expect(bad.problems).toHaveLength(2);
    const job = await bring('customer_advances', [{ customer: 'Noor Grocery', date: day(-3), amount: '1,500.00', reference: 'R-1' }]);
    expect(job.problems).toEqual([]);
    await ok(a.owner('POST', `/imports/${job.id}/confirm`));
    const p = (await get('/payments-received?method=opening')).rows[0];
    expect(p).toMatchObject({ method: 'opening', amount: '1500', unused: '1500', status: 'posted', reference: 'R-1' });
    expect(await ledger(p.id)).toEqual({ opening_equity: 1500, receivable: -1500 });
    expect((await a.owner('GET', `/payments-received/${p.id}/pdf`)).status).toBe(200);
    expect((await bring('customer_advances', [{ customer: 'Noor Grocery', date: day(-3), amount: '1500', reference: 'R-1' }])).problems[0].errors[0]).toMatch(/already/);
    const undone = await bring('customer_advances', [{ customer: 'Noor Grocery', date: day(-2), amount: '20' }]);
    await ok(a.owner('POST', `/imports/${undone.id}/confirm`)); await ok(a.owner('POST', `/imports/${undone.id}/undo`));
    expect((await get('/payments-received?method=opening&status=posted')).rows).toHaveLength(1);
    const open = (await sql("SELECT id FROM invoices WHERE customer_id=$1 AND status='posted'", [c.id]))[0].id;
    await ok(a.owner('POST', `/payments-received/${p.id}/allocations`, { allocations: [{ id: open, amount: '10' }] }));
    await fail(a.owner('POST', `/imports/${job.id}/undo`), 409, /already used/);
  });
  it('work for suppliers, also in their own currency', async () => {
    await ok(a.owner('POST', '/suppliers', { name: 'Guangzhou Paper', currency: 'USD', exchange_rate: '3.65' }));
    const abroad = await bring('supplier_advances', [{ supplier: 'Guangzhou Paper', date: day(-3), amount: '100', reference: 'TT-9' }]);
    await ok(a.owner('POST', `/imports/${abroad.id}/confirm`));
    const f = (await get('/payments-made?method=opening')).rows[0];
    expect(f).toMatchObject({ amount: '365', foreign_amount: '100', currency: 'USD', foreign_unused: '100' });
    expect((await bring('supplier_advances', [{ supplier: 'Guangzhou Paper', date: day(-3), amount: '100', reference: 'TT-9' }])).problems).toHaveLength(1);
    await ok(a.owner('POST', `/imports/${abroad.id}/undo`));
    const job = await bring('supplier_advances', [{ supplier: 'Mill', date: day(-3), amount: '300' }]);
    await ok(a.owner('POST', `/imports/${job.id}/confirm`));
    const p = (await get('/payments-made?method=opening&status=posted')).rows[0];
    expect(await ledger(p.id)).toEqual({ opening_equity: -300, payable: 300 });
  });
});

describe('what to load into a van', () => {
  it('follows past sales, the customers of the day, the stock and the weight', async () => {
    const [x, y, z] = [await item({ weight_kg: '10' }), await item(), await item()];
    for (const i of [x, y, z]) await stockUp(i.id, '200', '4');
    const v = await ok(a.owner('POST', '/vehicles', { registration: 'V 1', name: 'Hiace', kind: 'van', sells: true, salesman_id: seller.id, capacity_kg: '10000' }));
    const van = (await get('/vehicles?sells=true')).rows[0];
    const other = await addUser(a.owner, 'Storekeeper', 'store@parttaken.test');
    const l = await ok(other.call('POST', '/van-loading', { vehicle_id: van.id, lines: [{ item_id: x.id, quantity: '30' }, { item_id: y.id, quantity: '30' }] }));
    await ok(other.call('POST', `/van-loading/${l.id}/confirm-store`)); await ok(seller.call('POST', `/van-loading/${l.id}/confirm-salesman`));
    const shop = await ok(a.owner('POST', '/customers', { name: 'Corner Shop', credit_limit: '5000', salesman_id: seller.id }));
    for (const [q, ago] of [['10', 1], ['20', 0]] as const) await ok(seller.call('POST', '/van-sales', { client_ref: `sug-${q}-${Date.now()}`, customer_id: shop.id, sold_at: new Date(Date.now() - ago * 86_400_000).toISOString(), lines: [{ item_id: x.id, unit_id: units.Piece, quantity: q }] }));
    const tomorrow = day(1);
    const ask = (who: Call = a.owner, date = tomorrow) => get(`/van-loading/suggestion?vehicle_id=${van.id}&date=${date}`, who);
    let s = await ask();
    // 15 on a selling day, a fifth more, nothing left in the van.
    expect(s.lines).toMatchObject([{ item: { id: x.id }, quantity: '18', usual: '15', in_van: '0', limit: null }]);
    await ok(a.owner('POST', '/routes', { name: 'Day route', salesman_id: seller.id, weekdays: [new Date(tomorrow).getUTCDay()], customers: [c.id] }));
    s = await ask();
    expect(s.stops).toBe(1); expect(s.lines.length).toBeGreaterThan(0);
    await ok(a.owner('PATCH', `/vehicles/${v.id}`, { registration: 'V 1', name: 'Hiace', kind: 'van', sells: true, salesman_id: seller.id, capacity_kg: '100' }));
    s = await ask(seller.call);
    expect(s.lines.find((q: any) => q.item.id === x.id)).toMatchObject({ quantity: '10', limit: 'weight' });
    expect(Number(s.weight_kg)).toBeLessThanOrEqual(100);
    const stranger = await addUser(a.owner, 'Accountant', 'acc@parttaken.test');
    await fail(stranger.call('GET', '/van-loading/suggestion'), 403);
  });
});
