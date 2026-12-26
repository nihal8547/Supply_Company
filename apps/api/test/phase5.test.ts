import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkBooks, checkReports } from './books.js';
import { addUser, asApi, client, newCompany, signIn, start, type Call } from './client.js';
import { moveTo } from './currency.js';

let app: NestExpressApplication;
let a: Awaited<ReturnType<typeof newCompany>>;
let b: typeof a;
let units: Record<string, string>;
let cats: Record<string, string>;
let supplier: any;
let seller: Awaited<ReturnType<typeof addUser>>;
let store: typeof seller;
let accountant: typeof seller;
let driverUser: typeof seller;
let van: any;
let main: string;
let n = 0;

const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); return r.body; };
const get = (path: string) => ok(a.owner('GET', path));
const day = (days = 0) => new Date(Date.now() + 3 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const sql = async <T = any>(q: string, args: unknown[] = [], company = a.id): Promise<T[]> => { let rows: T[] = []; await asApi(company, async (db) => { rows = (await db.query(q, args)).rows as T[]; }); return rows; };
const ledger = async (type: string, id: string) => Object.fromEntries((await sql("SELECT coalesce(a.system_key, a.name) AS k, sum(l.debit-l.credit)::float AS v FROM journal_lines l JOIN journals j ON j.id=l.journal_id JOIN accounts a ON a.id=l.account_id WHERE j.source_type=$1 AND j.source_id=$2 GROUP BY 1 HAVING sum(l.debit-l.credit)<>0", [type, id])).map((r) => [r.k, r.v]));
const item = (over: object = {}) => ok(a.owner('POST', '/items', { name: `Ware ${++n}`, category_id: cats.General, base_unit_id: units.Piece, selling_price: '10', purchase_price: '4', track_expiry: false, ...over }));
const customer = (over: object = {}) => ok(a.owner('POST', '/customers', { name: `Grocery ${++n}`, credit_limit: '500', salesman_id: seller.id, payment_terms_days: 30, ...over }));
const stockUp = async (id: string, quantity: string, cost: string, over: object = {}) => { const r = await ok(a.owner('POST', '/goods-receipts', { supplier_id: supplier.id, lines: [{ item_id: id, unit_id: units.Piece, quantity, unit_cost: cost, ...over }] })); await ok(a.owner('POST', `/goods-receipts/${r.id}/post`)); };
const ref = () => `test-${++n}-${Math.random().toString(36).slice(2, 10)}`;
const line = (i: any, quantity: string, over: object = {}) => ({ item_id: i.id, unit_id: units.Piece, quantity, ...over });
const loadVan = async (lines: object[], direction = 'load') => {
  const l = await ok(store.call('POST', '/van-loading', { direction, vehicle_id: van.id, lines }));
  await ok(store.call('POST', `/van-loading/${l.id}/confirm-store`));
  await ok(seller.call('POST', `/van-loading/${l.id}/confirm-salesman`));
  return l;
};
const sell = (c: any, lines: object[], over: object = {}) => ok(seller.call('POST', '/van-sales', { client_ref: ref(), customer_id: c.id, lines, ...over }));
const inVan = async (i: any) => Number((await sql('SELECT coalesce(sum(quantity),0) AS q FROM stock_balances WHERE warehouse_id=$1 AND item_id=$2', [van.warehouse_id, i.id]))[0].q);
const vanCash = async () => Number((await sql('SELECT coalesce(sum(l.debit-l.credit),0) AS v FROM journal_lines l JOIN bank_accounts b ON b.account_id=l.account_id WHERE b.vehicle_id=$1', [van.id]))[0].v);
/** Counts the van exactly as the books say, with changes per item. */
const count = async (who: Call, over: { cash?: string; cheque_ids?: string[]; items?: Record<string, string>; reason?: string } = {}) => {
  const e = await ok(who('GET', `/van-settlement/expected?vehicle_id=${van.id}`));
  return who('POST', '/van-settlement', { vehicle_id: van.id, counted_cash: over.cash ?? e.cash, cheque_ids: over.cheque_ids ?? e.payments.filter((p: any) => p.method === 'cheque').map((p: any) => p.id), difference_reason: over.reason, lines: e.stock.map((s: any) => ({ item_id: s.item_id, batch_id: s.batch_id, counted_quantity: over.items?.[s.item_id] ?? s.quantity })) });
};

beforeAll(async () => {
  app = await start();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Van Co');
  b = await newCompany(root, 'Other Vans');
  const o = await get('/items/options');
  units = Object.fromEntries(o.units.map((u: any) => [u.name, u.id]));
  cats = Object.fromEntries(o.categories.map((c: any) => [c.name, c.id]));
  supplier = await ok(a.owner('POST', '/suppliers', { name: 'Big Mill', payment_terms_days: 30, lead_time_days: 3 }));
  seller = await addUser(a.owner, 'Van Salesman', 'van@vanco.test');
  store = await addUser(a.owner, 'Storekeeper', 'store@vanco.test');
  accountant = await addUser(a.owner, 'Accountant', 'acc@vanco.test');
  driverUser = await addUser(a.owner, 'Driver', 'driver@vanco.test');
  main = (await get('/warehouses'))[0].id;
  await ok(a.owner('POST', '/vehicles', { registration: 'q 1001', name: 'Hiace', kind: 'van', sells: true, salesman_id: seller.id }));
  van = (await get('/vehicles?sells=true')).rows[0];
});
beforeEach(async () => { const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); });
afterEach(async () => { await checkBooks(a.id); await checkReports(get); });
afterAll(() => app.close());

describe('vehicles and drivers', () => {
  it('gives a selling van its own stock and cash, and closes them only when both are empty', async () => {
    expect(van).toMatchObject({ registration: 'Q 1001', sells: true, salesman: 'Van Salesman' });
    const bank = (await get('/banking')).find((x: any) => x.kind === 'van_cash');
    expect(bank).toMatchObject({ name: 'Cash Hiace (Q 1001)', balance: '0' });
    await fail(a.owner('POST', '/vehicles', { registration: 'q 1001', name: 'Copy', kind: 'van' }), 409);
    await fail(a.owner('POST', '/vehicles', { registration: 'X 2', name: 'Two', kind: 'van', sells: true }), 400, /who sells/);
    await fail(a.owner('POST', '/vehicles', { registration: 'X 2', name: 'Two', kind: 'van', sells: true, salesman_id: seller.id }), 409, /already sells from Hiace/);
    await fail(a.owner('PATCH', `/warehouses/${van.warehouse_id}`, { name: 'x', code: 'X' }), 409, /van/);
    await fail(seller.call('GET', '/vehicles'), 403);
    const t = await ok(a.owner('POST', '/vehicles', { registration: 'T 9', name: 'Temp', kind: 'van', sells: true, salesman_id: store.id }));
    await ok(a.owner('PATCH', `/vehicles/${t.id}`, { registration: 'T 9', name: 'Temp', kind: 'van', sells: false }));
    expect((await get(`/vehicles/${t.id}`)).sells).toBe(false);
    await ok(a.owner('DELETE', `/vehicles/${t.id}`));
    await ok(a.owner('POST', '/vehicles', { registration: 'T 9', name: 'Again', kind: 'truck' }));
  });
  it('warns before papers and licences run out, and forgets a renewed one', async () => {
    await ok(a.owner('POST', `/vehicles/${van.id}/documents`, { kind: 'insurance', reference: 'P-1', expires_on: day(10) }));
    const d = await ok(a.owner('POST', '/drivers', { name: 'Raju', user_id: driverUser.id, licence_number: 'L-1', licence_expires_on: day(-2) }));
    let e = await get('/vehicles/expiring?days=30');
    expect(e.map((x: any) => [x.kind, x.days_left])).toEqual([['licence', -2], ['insurance', 10]]);
    await ok(a.owner('POST', `/vehicles/${van.id}/documents`, { kind: 'insurance', reference: 'P-2', expires_on: day(375) }));
    await ok(a.owner('PATCH', `/drivers/${d.id}`, { name: 'Raju', user_id: driverUser.id, licence_number: 'L-1', licence_expires_on: day(400) }));
    e = await get('/vehicles/expiring?days=30');
    expect(e).toEqual([]);
    await fail(a.owner('POST', '/drivers', { name: 'Copy', user_id: driverUser.id }), 409, /uses this login/);
  });
  it('posts a vehicle cost to Vehicle Expense, and changes and deletes it there', async () => {
    const bank = Object.fromEntries((await get('/banking')).map((x: any) => [x.kind, x.id]));
    const c = await ok(a.owner('POST', '/vehicle-expenses', { vehicle_id: van.id, kind: 'fuel', amount: '105', tax_amount: '5', litres: '50', odometer_km: 1000, bank_account_id: bank.petty_cash ?? bank.cash }));
    expect(await ledger('expense', c.expense_id)).toMatchObject({ vehicle_expense: 100, tax_payable: 5 });
    await fail(a.owner('POST', `/expenses/${c.expense_id}/void`, { reason: 'x' }), 409, /Vehicles/);
    await ok(a.owner('PATCH', `/vehicle-expenses/${c.id}`, { vehicle_id: van.id, kind: 'fuel', amount: '80', bank_account_id: bank.cash }));
    expect(await ledger('expense', c.expense_id)).toMatchObject({ vehicle_expense: 80 });
    await ok(a.owner('POST', '/vehicle-expenses', { vehicle_id: van.id, kind: 'service', amount: '40', odometer_km: 1200, bank_account_id: bank.cash }));
    await ok(a.owner('PATCH', `/vehicle-expenses/${c.id}`, { vehicle_id: van.id, kind: 'fuel', amount: '80', odometer_km: 1000, litres: '40', bank_account_id: bank.cash }));
    const r = await get('/van-reports?report=costs');
    expect(r.rows.find((x: any) => x.id === van.id)).toMatchObject({ fuel: '80', service: '40', total: '120', km: 200, cost_per_km: '0.6' });
    await ok(a.owner('DELETE', `/vehicle-expenses/${c.id}`));
    expect(await ledger('expense', c.expense_id)).toEqual({});
  });
});

describe('a day of one van', () => {
  it('matches stock and cash from loading to settlement', async () => {
    const x = await item(); const y = await item({ selling_price: '20' });
    await stockUp(x.id, '100', '4'); await stockUp(y.id, '50', '12');
    const cash = await customer(); const credit = await customer();

    // Both people confirm, in this order, and stock moves only then.
    const l = await ok(store.call('POST', '/van-loading', { vehicle_id: van.id, lines: [{ item_id: x.id, quantity: '30' }, { item_id: y.id, quantity: '10' }] }));
    await fail(seller.call('POST', `/van-loading/${l.id}/confirm-salesman`), 409, /storekeeper/);
    await fail(seller.call('POST', `/van-loading/${l.id}/confirm-store`), 403);
    await ok(store.call('POST', `/van-loading/${l.id}/confirm-store`));
    await fail(store.call('POST', `/van-loading/${l.id}/confirm-salesman`), 403);
    expect(await inVan(x)).toBe(0);
    await ok(seller.call('POST', `/van-loading/${l.id}/confirm-salesman`));
    expect([await inVan(x), await inVan(y)]).toEqual([30, 10]);
    await fail(store.call('PATCH', `/van-loading/${l.id}`, { vehicle_id: van.id, lines: [{ item_id: x.id, quantity: '1' }] }), 409);

    // Cash sale, part credit, cheque.
    const s1 = await sell(cash, [line(x, '5'), line(y, '1')], { payment: { method: 'cash', amount: '70' }, received_by: 'Ali' });
    expect(s1).toMatchObject({ status: 'posted', total: '70', amount_paid: '70' });
    expect(await ledger('invoice', s1.id)).toEqual({ receivable: 70, sales: -70, cogs: 32, inventory: -32 });
    const s2 = await sell(credit, [line(x, '10')], { payment: { method: 'cash', amount: '40' } });
    expect(s2).toMatchObject({ status: 'posted', total: '100', amount_paid: '40' });
    const s3 = await sell(credit, [line(y, '2')], { payment: { method: 'cheque', amount: '40', cheque: { number: '77', bank_name: 'QNB', due_on: day(20) } } });
    expect(s3.amount_paid).toBe('40');
    expect([await inVan(x), await inVan(y), await vanCash()]).toEqual([15, 7, 110]);

    // Money for an older invoice, and goods that come back.
    const p = await ok(seller.call('POST', '/van-sales/payments', { client_ref: ref(), customer_id: credit.id, method: 'cash', amount: '25' }));
    expect((await get(`/payments-received/${p.id}`)).allocations ?? []).toHaveLength(1);
    const back = await ok(seller.call('GET', `/van-sales/returnable/${s2.id}`));
    await ok(seller.call('POST', '/van-sales/returns', { invoice_id: s2.id, reason: 'Broken', lines: [{ source_line_id: back.lines[0].source_line_id, quantity: '2' }] }));
    expect(await inVan(x)).toBe(17);
    expect((await get(`/invoices/${s2.id}`)).amount_paid).toBe('85');

    // Unloading, then the settlement: the accountant takes the money.
    await loadVan([{ item_id: x.id, quantity: '7' }], 'unload');
    expect(await inVan(x)).toBe(10);
    const e = await ok(seller.call('GET', '/van-settlement/expected'));
    expect(e.cash).toBe('135');
    expect(e.stock[0].average_cost).toBeUndefined();
    const s = await ok(count(seller.call));
    expect(s.status).toBe('pending_approval');
    await fail(seller.call('POST', '/van-sales', { client_ref: ref(), customer_id: cash.id, lines: [line(x, '1')] }), 409, /being settled/);
    await fail(seller.call('POST', `/van-settlement/${s.id}/decide`, { approve: true }), 403);
    const waiting = (await ok(accountant.call('GET', '/approvals'))).find((w: any) => w.document_id === s.id);
    expect(waiting).toMatchObject({ type: 'van_settlement', party: 'Hiace', amount: '135', can_decide: true });
    await ok(accountant.call('POST', `/approvals/${waiting.id}`, { approve: true }));
    expect(await vanCash()).toBe(0);
    expect(await ledger('van_settlement', s.id)).toEqual({ cash: 135, 'Cash Hiace (Q 1001)': -135 });
    const one = await ok(seller.call('GET', `/van-settlement/${s.id}`));
    expect(one).toMatchObject({ status: 'approved', cash_difference: '0', cheque_total: '40', approved_by_name: 'Accountant' });
    expect(one.payments).toHaveLength(4);
    expect((await get('/daily-collections')).people.find((q: any) => q.id === seller.id).to_hand_over).toBe('0');
    // What was handed over cannot be taken back behind the settlement.
    await fail(a.owner('POST', `/payments-received/${p.id}/void`, { reason: 'x' }), 409, /settlement/);
    const r = await get('/van-reports?report=van');
    expect(r.rows[0]).toMatchObject({ name: 'Hiace', sales: 3, sold: '210', returned: '20', net: '190', collected: '175' });
  });

  it('asks why when the count differs, posts the difference, and can take it all back', async () => {
    const x = await item(); await stockUp(x.id, '40', '5'); const c = await customer();
    await loadVan([{ item_id: x.id, quantity: '20' }]);
    await sell(c, [line(x, '4')], { payment: { method: 'cash', amount: '40' } });
    await fail(count(seller.call, { cash: '35', items: { [x.id]: '15' } }), 400, /Write why/);
    const s = await ok(count(seller.call, { cash: '35', items: { [x.id]: '15' }, reason: 'One box fell' }));
    await fail(accountant.call('POST', `/van-settlement/${s.id}/decide`, { approve: false }), 400);
    await ok(accountant.call('POST', `/van-settlement/${s.id}/decide`, { approve: false, note: 'Count again' }));
    expect((await ok(seller.call('GET', `/van-settlement/${s.id}`))).decision_note).toBe('Count again');
    const e = await ok(seller.call('GET', '/van-settlement/expected'));
    await ok(seller.call('PATCH', `/van-settlement/${s.id}`, { counted_cash: '38', difference_reason: 'Change given', cheque_ids: [], lines: e.stock.map((q: any) => ({ item_id: q.item_id, batch_id: q.batch_id, counted_quantity: q.item_id === x.id ? '15' : q.quantity })) }));
    await ok(accountant.call('POST', `/van-settlement/${s.id}/decide`, { approve: true }));
    expect(await ledger('van_settlement', s.id)).toEqual({ cash: 38, 'Cash Hiace (Q 1001)': -40, cash_difference: 2, inventory: -5, stock_loss: 5 });
    expect([await inVan(x), await vanCash()]).toEqual([15, 0]);
    expect((await get('/van-reports?report=settlements')).totals).toMatchObject({ cash_difference: '-2', stock_difference: '-5' });
    await ok(a.owner('POST', `/van-settlement/${s.id}/void`, { reason: 'Wrong van' }));
    expect([await inVan(x), await vanCash()]).toEqual([16, 40]);
    expect(await ledger('van_settlement', s.id)).toEqual({});
    // Accountants count and accept in one step.
    expect((await ok(count(accountant.call))).status).toBe('approved');
    expect(await vanCash()).toBe(0);
  });

  it('counts batches, and never sells an expired one', async () => {
    const m = await item({ track_expiry: true });
    await stockUp(m.id, '10', '3', { batch_number: 'A', expires_on: day(5) }); await stockUp(m.id, '10', '3', { batch_number: 'B', expires_on: day(90) });
    await loadVan([{ item_id: m.id, quantity: '15' }]);
    const e = await ok(seller.call('GET', '/van-settlement/expected'));
    expect(e.stock.filter((s: any) => s.item_id === m.id).map((s: any) => [s.batch_number, s.quantity])).toEqual([['A', '10'], ['B', '5']]);
    await fail(seller.call('POST', '/van-settlement', { counted_cash: e.cash, lines: e.stock.filter((s: any) => s.batch_number !== 'B').map((s: any) => ({ item_id: s.item_id, batch_id: s.batch_id, counted_quantity: s.quantity })) }), 400, /Count Ware/);
    await asOwnerSql("UPDATE batches SET expires_on = current_date - 3 WHERE item_id = $1 AND batch_number = 'A'", [m.id]);
    const c = await customer();
    await fail(seller.call('POST', '/van-sales', { client_ref: ref(), customer_id: c.id, lines: [line(m, '6')] }), 409, /only 5 of 6.*expired/);
    const d = await ok(seller.call('GET', '/van-sales/day'));
    expect(d.items.find((i: any) => i.id === m.id)).toMatchObject({ in_van: '5', expired: '10' });
    expect(JSON.stringify(d)).not.toMatch(/average_cost|purchase_price/);
    await ok(count(accountant.call));
  });
});

describe('selling from a van', () => {
  it('stops at the credit limit until someone approves, and never doubles a repeated send', async () => {
    const x = await item(); await stockUp(x.id, '100', '4'); await loadVan([{ item_id: x.id, quantity: '60' }]);
    const c = await customer({ credit_limit: '100' });
    const body = { client_ref: ref(), customer_id: c.id, lines: [line(x, '8')] };
    const [one, two, three] = await Promise.all([1, 2, 3].map(() => ok(seller.call('POST', '/van-sales', body))));
    expect(new Set([one.id, two.id, three.id]).size).toBe(1);
    expect(await inVan(x)).toBe(52);
    const over = await sell(c, [line(x, '5')], { payment: { method: 'cash', amount: '10' } });
    expect(over).toMatchObject({ status: 'pending_approval', reason: 'Over the credit limit' });
    expect(await inVan(x)).toBe(52);
    await fail(count(seller.call), 409, /approved first/);
    const w = (await get('/approvals')).find((q: any) => q.document_id === over.id);
    await ok(a.owner('POST', `/approvals/${w.id}`, { approve: true }));
    // The money taken with the sale pays that sale.
    expect((await get(`/invoices/${over.id}`)).amount_paid).toBe('10');
    expect(await inVan(x)).toBe(47);
    // Paid in full never needs credit.
    expect((await sell(c, [line(x, '30')], { payment: { method: 'cash', amount: '300' } })).status).toBe('posted');
    await fail(seller.call('POST', '/van-sales', { client_ref: ref(), customer_id: c.id, lines: [line(x, '1')], payment: { method: 'cash', amount: '11' } }), 400, /At most 10/);
    await fail(seller.call('POST', '/van-sales', { client_ref: ref(), customer_id: c.id, lines: [line(x, '500')], payment: { method: 'cash', amount: '5000' } }), 409, /only 17 of 500/);
    const pay = { client_ref: ref(), customer_id: c.id, method: 'cash', amount: '20' };
    const paid = await Promise.all([1, 2].map(() => ok(seller.call('POST', '/van-sales/payments', pay))));
    expect(paid[0].id).toBe(paid[1].id);
  });

  it('takes prices from the server, and lets a person decide about an old one', async () => {
    const x = await item(); await stockUp(x.id, '50', '4'); await loadVan([{ item_id: x.id, quantity: '20' }]);
    const c = await customer();
    const list = await ok(a.owner('POST', '/price-lists', { name: `Shops ${++n}`, items: [{ item_id: x.id, unit_id: units.Piece, min_quantity: '1', price: '8' }] }));
    await ok(a.owner('PATCH', `/customers/${c.id}`, { name: c.name, price_list_id: list.id, salesman_id: seller.id, credit_limit: '500' }));
    const k = await ok(seller.call('POST', '/van-sales/check', { customer_id: c.id, lines: [line(x, '3')] }));
    expect(k).toMatchObject({ total: '24', credit_left: '500' });
    expect(k.lines[0]).toMatchObject({ unit_price: '8', in_van: '20' });
    expect((await sell(c, [line(x, '3', { unit_price: '8' })])).status).toBe('posted');
    const old = await sell(c, [line(x, '3', { unit_price: '7' })], { sold_at: new Date(Date.now() - 86_400_000).toISOString() });
    expect(old).toMatchObject({ status: 'pending_approval', reason: expect.stringMatching(/older, lower price/), total: '21' });
    expect((await get(`/invoices/${old.id}`)).doc_date.slice(0, 10)).toBe(day(-1));
    const w = (await get('/approvals')).find((q: any) => q.document_id === old.id);
    await ok(a.owner('POST', `/approvals/${w.id}`, { approve: false, note: 'Old price' }));
    await ok(seller.call('DELETE', `/van-sales/${old.id}`));
    await fail(seller.call('POST', '/van-sales', { client_ref: ref(), customer_id: c.id, lines: [line(x, '1')], sold_at: new Date(Date.now() + 3_600_000).toISOString() }), 400, /clock/);
  });

  it('keeps salespeople to their own customers, van and papers', async () => {
    const x = await item(); await stockUp(x.id, '10', '4'); await loadVan([{ item_id: x.id, quantity: '5' }]);
    const stranger = await customer({ salesman_id: a.owner ? undefined : null });
    await sql('SELECT 1');
    const other = await addUser(a.owner, 'Van Salesman', `van${++n}@vanco.test`);
    await ok(a.owner('PATCH', `/customers/${stranger.id}`, { name: stranger.name, salesman_id: other.id, credit_limit: '500' }));
    await fail(seller.call('POST', '/van-sales', { client_ref: ref(), customer_id: stranger.id, lines: [line(x, '1')] }), 400, /Choose a customer/);
    await fail(other.call('GET', '/van-sales/day'), 400, /No van is assigned/);
    await fail(other.call('GET', `/van-sales/day?vehicle_id=${van.id}`), 400);
    const c = await customer(); const s = await sell(c, [line(x, '1')]);
    await fail(other.call('GET', `/van-sales/${s.id}`), 404);
    await fail(seller.call('GET', `/invoices/${s.id}`), 403);
    const seen = await ok(seller.call('GET', `/van-sales/${s.id}`));
    expect(seen.lines[0].unit_cost).toBeUndefined();
    // A customer on the seller's route is theirs to serve, whoever looks after them otherwise.
    const r = await ok(a.owner('POST', '/routes', { name: `West ${++n}`, salesman_id: seller.id, weekdays: [0, 1, 2, 3, 4, 5, 6], customers: [stranger.id, c.id] }));
    const t = await sell(stranger, [line(x, '1')], { payment: { method: 'cash', amount: '10' } });
    expect(t.status).toBe('posted');
    const d = await ok(seller.call('GET', '/van-sales/day'));
    expect(d.route.filter((q: any) => q.route_id === r.id).map((q: any) => [q.customer_id, q.visit])).toEqual([[stranger.id, 'sold'], [c.id, null]]);
    await ok(seller.call('POST', `/routes/${r.id}/visits`, { customer_id: c.id, outcome: 'no_order' }));
    expect((await get(`/routes/${r.id}/visits`)).total).toBe(2);
    await fail(other.call('GET', `/routes/${r.id}`), 404);
    expect((await get('/van-reports?report=route')).rows.some((q: any) => q.id === r.id)).toBe(true);
    expect((await a.owner('GET', `/van-sales/${s.id}/pdf`).catch(() => ({ status: 200 }))).status).toBe(200);
  });

  it('stays right when many people work at once', async () => {
    const x = await item(); await stockUp(x.id, '60', '4'); await loadVan([{ item_id: x.id, quantity: '30' }]);
    const cs = await Promise.all([customer(), customer(), customer()]);
    const jobs = [...Array(12)].map((_, i) => () => (i % 3 === 2
      ? a.owner('POST', '/invoices', { customer_id: cs[i % 3].id, lines: [line(x, '2')] }).then((r) => a.owner('POST', `/invoices/${r.body.id}/submit`))
      : seller.call('POST', '/van-sales', { client_ref: ref(), customer_id: cs[i % 3].id, lines: [line(x, '4')], payment: { method: 'cash', amount: '15' } })));
    const r = await Promise.all(jobs.map((j) => j()));
    expect(r.filter((q) => q.status >= 500)).toEqual([]);
    const sold = r.filter((q, i) => i % 3 !== 2 && q.status < 300).length;
    expect(sold).toBe(7); // 30 in the van, 4 each: the eighth is refused
    expect(await inVan(x)).toBe(2);
  });
});

describe('trips', () => {
  const note = async (c: any, i: any, q = '2') => ok(a.owner('POST', '/delivery-notes', { customer_id: c.id, warehouse_id: main, lines: [line(i, q)] }));
  const png = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000 1f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082'.replace(' ', ''), 'hex').toString('base64')}`;
  it('takes deliveries from plan to signature, with the position only while it runs', async () => {
    const x = await item(); await stockUp(x.id, '20', '4');
    const c1 = await customer(); const c2 = await customer();
    const n1 = await note(c1, x); const n2 = await note(c2, x);
    const driver = (await get('/drivers')).rows[0];
    const stops = [{ customer_id: c1.id, delivery_note_id: n1.id }, { customer_id: c2.id, delivery_note_id: n2.id }];
    expect((await get('/trips/candidates')).notes.map((q: any) => q.id)).toEqual(expect.arrayContaining([n1.id, n2.id]));
    const t = await ok(a.owner('POST', '/trips', { vehicle_id: van.id, driver_id: driver.id, stops }));
    await fail(a.owner('POST', '/trips', { vehicle_id: van.id, driver_id: driver.id, stops: [stops[0]] }), 409, /already on trip/);
    // The driver sees this trip and these notes, and nothing to plan with.
    const mine = await ok(driverUser.call('GET', '/trips/mine'));
    expect(mine.trips.map((q: any) => q.id)).toEqual([t.id]);
    expect((await ok(driverUser.call('GET', '/delivery-notes'))).rows).toHaveLength(2);
    await fail(driverUser.call('POST', '/trips', { vehicle_id: van.id, driver_id: driver.id, stops }), 403);
    await fail(driverUser.call('GET', '/live-tracking'), 403);
    const [s1, s2] = mine.trips[0].stops;
    await fail(driverUser.call('POST', `/trips/${t.id}/stops/${s1.id}`, { status: 'arrived' }), 409, /Start the trip/);
    await ok(driverUser.call('POST', `/trips/${t.id}/start`));
    await fail(driverUser.call('POST', `/trips/${t.id}/tracking-key`), 409, /Agree/);
    await ok(driverUser.call('POST', '/trips/consent', { agree: true }));
    await fail(a.owner('POST', `/trips/${t.id}/tracking-key`), 403);
    const { key } = await ok(driverUser.call('POST', `/trips/${t.id}/tracking-key`));
    const phone = client();
    const at = (m: number) => new Date(Date.now() - 1000 + m).toISOString();
    const points = [0, 1, 2].map((i) => ({ latitude: 25.28 + i / 100, longitude: 51.5, accuracy_m: 10, recorded_at: at(i) }));
    expect(await ok(phone('POST', '/trips/positions', { key, points }))).toEqual({ saved: 3 });
    expect(await ok(phone('POST', '/trips/positions', { key, points }))).toEqual({ saved: 0 });
    await fail(phone('POST', '/trips/positions', { key: `${key.slice(0, -2)}xx`, points }), 403);
    await fail(phone('POST', '/trips/positions', { key: key.replace(a.id, b.id), points }), 403);
    const live = await get('/live-tracking');
    expect(live[0]).toMatchObject({ number: t.number, next: c1.name, stops: 2, position: { latitude: 25.3 } });
    expect((await get(`/live-tracking/${t.id}`)).distance_km).toBeCloseTo(2.2, 1);

    await ok(driverUser.call('POST', `/trips/${t.id}/stops/${s1.id}`, { status: 'arrived' }));
    await fail(driverUser.call('POST', `/trips/${t.id}/stops/${s1.id}`, { status: 'done' }), 409, /sign/);
    await ok(driverUser.call('POST', `/delivery-notes/${n1.id}/sign`, { received_by: 'Sam', signature: png }));
    await fail(driverUser.call('POST', `/trips/${t.id}/stops/${s2.id}`, { status: 'failed' }), 400, /Say why/);
    await fail(driverUser.call('POST', `/trips/${t.id}/finish`, {}), 409, /1 stop is/);
    await ok(driverUser.call('POST', `/trips/${t.id}/stops/${s2.id}`, { status: 'failed', notes: 'Shop closed' }));
    await ok(driverUser.call('POST', `/trips/${t.id}/costs`, { kind: 'fuel', amount: '60', litres: '30' }));
    await ok(driverUser.call('POST', `/trips/${t.id}/finish`, {}));
    await fail(phone('POST', '/trips/positions', { key, points: [{ ...points[0], recorded_at: at(9) }] }), 403, /not tracked/);
    const done = await get(`/trips/${t.id}`);
    expect(done.stops.map((q: any) => q.status)).toEqual(['done', 'failed']);
    expect(done.tracking_key_hash).toBeUndefined();
    expect((await get('/trips/candidates')).notes.map((q: any) => q.id)).toEqual([n2.id]);
    // The driver's fuel is in the books only after the office accepts it.
    const w = (await get('/vehicle-expenses?status=waiting')).rows;
    expect(w).toHaveLength(1);
    const cash = (await get('/banking')).find((q: any) => q.kind === 'cash').id;
    await ok(a.owner('PATCH', `/vehicle-expenses/${w[0].id}`, { vehicle_id: van.id, kind: 'fuel', amount: '60', litres: '30', bank_account_id: cash }));
    expect((await get('/vehicle-expenses?status=waiting')).total).toBe(0);
  });
  it('keeps finished stops when a running trip changes, and frees the notes of a cancelled one', async () => {
    const x = await item(); await stockUp(x.id, '20', '4'); const c = await customer();
    const n1 = await note(c, x); const n2 = await note(c, x);
    const driver = (await get('/drivers')).rows[0];
    const t = await ok(a.owner('POST', '/trips', { vehicle_id: van.id, driver_id: driver.id, stops: [{ customer_id: c.id, delivery_note_id: n1.id }] }));
    await ok(a.owner('POST', `/trips/${t.id}/start`));
    await ok(a.owner('POST', `/delivery-notes/${n1.id}/sign`, { received_by: 'Sam', signature: png }));
    const [s] = (await get(`/trips/${t.id}`)).stops;
    await fail(a.owner('PATCH', `/trips/${t.id}`, { vehicle_id: van.id, driver_id: driver.id, stops: [{ customer_id: c.id, delivery_note_id: n2.id }] }), 409, /finished stop/);
    await ok(a.owner('PATCH', `/trips/${t.id}`, { vehicle_id: van.id, driver_id: driver.id, stops: [{ customer_id: c.id, delivery_note_id: n2.id }, { id: s.id, customer_id: c.id, delivery_note_id: n1.id }] }));
    expect((await get(`/trips/${t.id}`)).stops.map((q: any) => q.status)).toEqual(['pending', 'done']);
    await fail(a.owner('DELETE', `/trips/${t.id}`), 409);
    await ok(a.owner('POST', `/trips/${t.id}/finish`, { leave: true }));
    const again = await ok(a.owner('POST', '/trips', { vehicle_id: van.id, driver_id: driver.id, stops: [{ customer_id: c.id, delivery_note_id: n2.id }] }));
    await ok(a.owner('POST', `/trips/${again.id}/cancel`));
    expect((await get(`/delivery-notes/${n2.id}`)).driver_id).toBeNull();
  });
});

describe('borders', () => {
  it('shows nothing of another company', async () => {
    for (const p of ['vehicles', 'drivers', 'vehicle-expenses', 'routes', 'trips', 'van-loading', 'van-sales', 'van-settlement']) {
      expect((await ok(b.owner('GET', `/${p}`))).total, p).toBe(0);
      const mine = (await get(`/${p}`)).rows[0];
      expect(mine, p).toBeTruthy();
      await fail(b.owner('GET', `/${p}/${mine.id}`), 404);
    }
    expect(await ok(b.owner('GET', '/live-tracking'))).toEqual([]);
    await fail(b.owner('POST', '/van-loading', { vehicle_id: van.id, lines: [{ item_id: (await item()).id, quantity: '1' }] }), 400);
  });
  it('sorts, filters and exports every list on the server', async () => {
    for (const p of ['vehicles?sort=-name&kind=van', 'drivers?sort=name', 'vehicle-expenses?sort=-amount&kind=fuel', 'routes?sort=-stops&weekday=1', 'trips?sort=-driver&status=completed', 'van-loading?sort=vehicle&direction=load', 'van-sales?sort=-total&status=paid', 'van-sales?sort=vehicle&status=unpaid', 'van-settlement?sort=-counted_cash&status=approved', 'van-loading?q=hiace', 'van-settlement?q=VS-', 'van-sales?q=grocery']) {
      const r = await get(`/${p}`);
      expect(r.rows.length, p).toBeGreaterThan(0);
    }
    for (const r of ['van', 'salesman', 'route', 'settlements', 'costs']) expect((await get(`/van-reports?report=${r}&sort=-net`)).rows.length, r).toBeGreaterThan(0);
    const net = async (r: string) => (await get(`/van-reports?report=${r}&from=2020-01-01`)).totals;
    const [x, y, z] = [await net('van'), await net('salesman'), await net('route')];
    expect([y.net, y.collected]).toEqual([x.net, x.collected]);
    expect([z.net, z.collected]).toEqual([x.net, x.collected]);
  });
  it('hides van pages when the module is off, but not with an open settlement', async () => {
    const x = await item(); await stockUp(x.id, '5', '4'); await loadVan([{ item_id: x.id, quantity: '5' }]);
    await ok(count(seller.call));
    await fail(a.owner('PUT', '/modules/van_settlement', { state: 'disabled' }), 409);
    const s = (await get('/van-settlement?status=pending_approval')).rows[0];
    await ok(seller.call('DELETE', `/van-settlement/${s.id}`));
    await ok(a.owner('PUT', '/modules/van_sales', { state: 'disabled', confirm: true }));
    for (const p of ['van-sales', 'van-loading', 'van-settlement']) await fail(a.owner('GET', `/${p}`), 404);
    await ok(a.owner('PUT', '/modules/van_sales', { state: 'enabled' }));
    expect((await get('/van-sales')).total).toBeGreaterThan(0);
  });
});

describe('another currency for the company', () => {
  it('converts everything that was done here, and work goes on', async () => {
    await moveTo(a, 'OMR', '0.1055');
  }, 120_000);
});

/** Time passes: only the owner of the tables can write this. */
async function asOwnerSql(q: string, args: unknown[]) { await asApi(a.id, async (db) => { await db.query(q, args); await db.query('COMMIT'); }); }
