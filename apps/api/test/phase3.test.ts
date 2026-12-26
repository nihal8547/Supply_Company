import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkBooks } from './books.js';
import { addUser, asApi, client, newCompany, signIn, start, type Call } from './client.js';
import { moveTo } from './currency.js';

let app: NestExpressApplication;
let a: Awaited<ReturnType<typeof newCompany>>;
let b: typeof a;
let units: Record<string, string>;
let cats: Record<string, string>;
let main: string;
let second: string;
let supplier: any;
let shop: any;
let n = 0;

const ok = async (p: Promise<{ status: number; body: any }>) => {
  const r = await p;
  if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const item = (over: object = {}, call: Call = a.owner) => ok(call('POST', '/items', { name: `Item ${++n}`, category_id: cats.General, base_unit_id: units.Piece, selling_price: '5', purchase_price: '2', track_expiry: false, packs: [{ unit_id: units.Carton, factor: '10' }], ...over }));
const sql = async <T = any>(q: string, args: unknown[] = [], company = a.id): Promise<T[]> => { let rows: T[] = []; await asApi(company, async (db) => { rows = (await db.query(q, args)).rows as T[]; }); return rows; };
const ledger = async (...ids: string[]) => Object.fromEntries((await sql("SELECT a.system_key AS k, sum(l.debit-l.credit)::float AS v FROM journal_lines l JOIN journals j ON j.id=l.journal_id JOIN accounts a ON a.id=l.account_id WHERE j.source_id = ANY ($1) GROUP BY 1", [ids])).map((r) => [r.k, r.v]));
const level = (id: string) => ok(a.owner('GET', `/stock/items/${id}`));
/** Dates as in Qatar, where the test companies are. */
const day = (days: number) => new Date(Date.now() + 3 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const get = async (id: string, quantity: string, cost: string, over: object = {}, head: object = {}) => {
  const r = await ok(a.owner('POST', '/goods-receipts', { supplier_id: supplier.id, lines: [{ item_id: id, unit_id: units.Piece, quantity, unit_cost: cost, ...over }], ...head }));
  await ok(a.owner('POST', `/goods-receipts/${r.id}/post`));
  return r;
};
const order = async (lines: object[], over: object = {}) => {
  const o = await ok(a.owner('POST', '/sales-orders', { customer_id: shop.id, lines, ...over }));
  const r = await ok(a.owner('POST', `/sales-orders/${o.id}/submit`));
  if (r.status === 'pending_approval') { const all = await ok(a.owner('GET', '/approvals')); await ok(a.owner('POST', `/approvals/${all.find((x: any) => x.document_id === o.id).id}`, { approve: true })); }
  return o;
};
const sell = (i: any, quantity: string, over: object = {}) => ({ item_id: i.id, unit_id: units.Piece, quantity, ...over });
const PNG = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000 1f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082'.replace(' ', ''), 'hex').toString('base64')}`;
const modules = async (key: string, state: 'enabled' | 'disabled') => { const r = await a.owner('PUT', `/modules/${key}`, { state, confirm: true }); if (r.status >= 300) throw new Error(JSON.stringify(r)); };

beforeAll(async () => {
  app = await start();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Stock Co');
  b = await newCompany(root, 'Else Co');
  const o = await ok(a.owner('GET', '/items/options'));
  units = Object.fromEntries(o.units.map((u: any) => [u.name, u.id]));
  cats = Object.fromEntries(o.categories.map((c: any) => [c.name, c.id]));
  main = (await ok(a.owner('GET', '/warehouses')))[0].id;
  second = (await ok(a.owner('POST', '/warehouses', { name: 'Second', code: 'two' }))).id;
  supplier = await ok(a.owner('POST', '/suppliers', { name: 'Gulf Packaging', payment_terms_days: 30, lead_time_days: 7 }));
  shop = await ok(a.owner('POST', '/customers', { name: 'Corner Shop', credit_limit: '1000000' }));
});
beforeEach(async () => {
  const { RateLimiter } = await import('../dist/common/rate-limit.js');
  (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear();
});
/** After every test: the inventory account equals quantity times average cost, and balances equal the movements. */
afterEach(async () => {
  const [x] = await sql("SELECT (SELECT coalesce(sum(l.debit-l.credit),0) FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE a.system_key='inventory')::float AS book, (SELECT coalesce(sum(s.quantity*i.average_cost),0) FROM stock_balances s JOIN items i ON i.id=s.item_id)::float AS shelf, (SELECT count(*) FROM (SELECT item_id, warehouse_id, batch_id, sum(quantity) q FROM stock_movements GROUP BY 1,2,3) m JOIN stock_balances s ON s.item_id=m.item_id AND s.warehouse_id=m.warehouse_id AND s.batch_id IS NOT DISTINCT FROM m.batch_id WHERE s.quantity<>m.q)::int AS off");
  expect(Math.abs(x.book - x.shelf), `inventory account ${x.book}, stock ${x.shelf}`).toBeLessThan(0.02);
  expect(x.off).toBe(0);
  await checkBooks(a.id);
});
afterAll(() => app.close());

describe('buying', () => {
  it('goes from order through partial receipts to a matched bill, and clears the clearing account', async () => {
    const i = await item();
    const po = await ok(a.owner('POST', '/purchase-orders', { supplier_id: supplier.id, lines: [{ item_id: i.id, unit_id: units.Carton, quantity: '10', unit_price: '20', discount_percent: '10' }] }));
    expect(po).toMatchObject({ total: '180', warehouse_id: main });
    expect(po.expected_on.slice(0, 10)).toBe(day(7));
    expect((await a.owner('GET', `/goods-receipts/template?from=purchase_order&id=${po.id}`)).status).toBe(409);
    expect((await ok(a.owner('POST', `/purchase-orders/${po.id}/submit`))).status).toBe('pending_approval');
    const wait = (await ok(a.owner('GET', '/approvals'))).find((x: any) => x.document_id === po.id);
    expect(wait).toMatchObject({ type: 'purchase_order', party: 'Gulf Packaging', can_decide: true });
    await ok(a.owner('POST', `/approvals/${wait.id}`, { approve: true }));
    expect(await level(i.id)).toMatchObject({ on_hand: '0', incoming: '100' });

    const t = await ok(a.owner('GET', `/goods-receipts/template?from=purchase_order&id=${po.id}`));
    expect(t.lines[0]).toMatchObject({ quantity: '10', unit_cost: '18' });
    const line = { item_id: i.id, unit_id: units.Carton, purchase_order_item_id: t.lines[0].purchase_order_item_id };
    const receipt = (quantity: string, extra = {}) => ok(a.owner('POST', '/goods-receipts', { supplier_id: supplier.id, purchase_order_id: po.id, ...extra, lines: [{ ...line, quantity, damaged_quantity: '1' }] }));
    const g1 = await receipt('4', { landed_cost: '8' });
    expect(await level(i.id)).toMatchObject({ on_hand: '0' });
    await ok(a.owner('POST', `/goods-receipts/${g1.id}/post`));
    expect((await a.owner('POST', `/goods-receipts/${g1.id}/post`)).status).toBe(409);
    expect(await level(i.id)).toMatchObject({ on_hand: '40', incoming: '60', average_cost: '2' }); // (72 + 8) / 40
    expect(await ledger(g1.id)).toEqual({ inventory: 80, grn_clearing: -80 });
    expect((await ok(a.owner('GET', `/purchase-orders/${po.id}`))).status).toBe('partially_received');
    const more = await receipt('7');
    expect((await a.owner('POST', `/goods-receipts/${more.id}/post`)).body.message).toMatch(/more than the order/);
    await ok(a.owner('DELETE', `/goods-receipts/${more.id}`));
    const g2 = await receipt('6');
    await ok(a.owner('POST', `/goods-receipts/${g2.id}/post`));
    expect((await ok(a.owner('GET', `/purchase-orders/${po.id}`))).status).toBe('received');

    const bt = await ok(a.owner('GET', `/bills/template?from=purchase_order&id=${po.id}`));
    expect(bt.lines.map((l: any) => l.quantity)).toEqual(['4', '6']);
    const pick = ({ item_id, unit_id, quantity, unit_price, discount_percent, goods_receipt_item_id }: any) => ({ item_id, unit_id, quantity, unit_price, discount_percent, goods_receipt_item_id });
    const bill = await ok(a.owner('POST', '/bills', { supplier_id: supplier.id, supplier_invoice_number: 'GP-1', purchase_order_id: po.id, lines: bt.lines.map(pick) }));
    expect(bill).toMatchObject({ total: '180', problems: [] });
    expect((await a.owner('POST', '/bills', { supplier_id: supplier.id, supplier_invoice_number: 'gp-1', lines: bt.lines.map(pick) })).status).toBe(409);
    await ok(a.owner('POST', `/bills/${bill.id}/post`, {}));
    expect(await ledger(g1.id, g2.id, bill.id)).toMatchObject({ inventory: 188, grn_clearing: -8, payable: -180 }); // 8 waits for the freight bill
    expect(await ok(a.owner('GET', `/bills/${bill.id}`))).toMatchObject({ match_status: 'matched', status: 'posted' });
    expect((await ok(a.owner('GET', `/purchase-orders/${po.id}`))).status).toBe('billed');
    expect((await a.owner('POST', `/goods-receipts/${g1.id}/void`, { reason: 'x' })).status).toBe(409);
    expect((await a.owner('GET', `/bills/template?from=purchase_order&id=${po.id}`)).status).toBe(409);

    const clearing = (await ok(a.owner('GET', '/bills/options'))).accounts.find((x: any) => x.system_key === 'grn_clearing').id;
    const freight = await ok(a.owner('POST', '/bills', { supplier_id: supplier.id, supplier_invoice_number: 'FR-1', lines: [{ description: 'Freight', account_id: clearing, quantity: '1', unit_price: '8' }] }));
    await ok(a.owner('POST', `/bills/${freight.id}/post`, {}));
    expect((await ledger(g1.id, g2.id, bill.id, freight.id)).grn_clearing ?? 0).toBeCloseTo(0, 6);
  });

  it('finds a bill that differs, needs approval for it, and corrects the cost of what is still in stock', async () => {
    const i = await item();
    const g = await get(i.id, '100', '2');
    const buyer = await addUser(a.owner, 'Purchase', 'buyer@stockco.test');
    const o = await order([sell(i, '40')]);
    const t = await ok(a.owner('GET', `/delivery-notes/template?id=${o.id}`));
    const dn = await ok(a.owner('POST', '/delivery-notes', { customer_id: shop.id, sales_order_id: o.id, lines: t.lines.map(({ item_id, unit_id, quantity, sales_order_item_id }: any) => ({ item_id, unit_id, quantity, sales_order_item_id })) }));
    await ok(a.owner('POST', `/delivery-notes/${dn.id}/dispatch`));
    const bt = await ok(buyer.call('GET', `/bills/template?from=goods_receipt&id=${g.id}`));
    const bill = await ok(buyer.call('POST', '/bills', { supplier_id: supplier.id, supplier_invoice_number: 'GP-2', goods_receipt_id: g.id, lines: [{ item_id: i.id, unit_id: units.Piece, quantity: '100', unit_price: '2.50', goods_receipt_item_id: bt.lines[0].goods_receipt_item_id }] }));
    expect(bill.problems).toHaveLength(1);
    expect((await buyer.call('POST', `/bills/${bill.id}/post`, {})).body.problems).toHaveLength(1);
    expect((await buyer.call('POST', `/bills/${bill.id}/post`, { accept_differences: true })).status).toBe(403);
    await ok(a.owner('POST', `/bills/${bill.id}/post`, { accept_differences: true }));
    expect((await ledger(bill.id))).toEqual({ payable: -250, grn_clearing: 200, inventory: 30, cogs: 20 });
    expect(Number((await level(i.id)).average_cost)).toBe(2.5);
    await ok(a.owner('POST', `/bills/${bill.id}/void`, { reason: 'Wrong price' }));
    expect(Number((await level(i.id)).average_cost)).toBe(2);
    expect(Object.values(await ledger(bill.id)).every((v) => Math.abs(v as number) < 1e-6)).toBe(true);
    // The same supplier number can be used again after the void, and the goods can be voided only while they are still here.
    await ok(a.owner('POST', '/bills', { supplier_id: supplier.id, supplier_invoice_number: 'GP-2', lines: [{ item_id: i.id, unit_id: units.Piece, quantity: '1' }] }));
    expect((await a.owner('POST', `/goods-receipts/${g.id}/void`, { reason: 'x' })).body.message).toMatch(/only 60 of 100/);
  });

  it('takes goods that come after their bill at the price of the bill', async () => {
    const i = await item();
    const bill = await ok(a.owner('POST', '/bills', { supplier_id: supplier.id, supplier_invoice_number: 'GP-3', lines: [{ item_id: i.id, unit_id: units.Carton, quantity: '2', unit_price: '30' }] }));
    await ok(a.owner('POST', `/bills/${bill.id}/post`, {}));
    expect(await ledger(bill.id)).toEqual({ payable: -60, grn_clearing: 60 });
    const t = await ok(a.owner('GET', `/goods-receipts/template?from=bill&id=${bill.id}`));
    const g = await ok(a.owner('POST', '/goods-receipts', { supplier_id: supplier.id, bill_id: bill.id, lines: [{ item_id: i.id, unit_id: units.Carton, quantity: t.lines[0].quantity }] }));
    await ok(a.owner('POST', `/goods-receipts/${g.id}/post`));
    expect((await ledger(bill.id, g.id)).grn_clearing).toBeCloseTo(0, 6);
    expect(await level(i.id)).toMatchObject({ on_hand: '20', average_cost: '3' });
    expect(await ok(a.owner('GET', `/bills/${bill.id}`))).toMatchObject({ awaiting_goods: false });
    await ok(a.owner('POST', `/bills/${bill.id}/void`, { reason: 'Entered twice' }));
    expect(await level(i.id)).toMatchObject({ on_hand: '20', average_cost: '3' });
    await ok(a.owner('POST', `/goods-receipts/${g.id}/void`, { reason: 'Entered twice' }));
    expect(await level(i.id)).toMatchObject({ on_hand: '0' });
  });

  it('orders what stock cannot cover, one order per supplier, and what fell below its reorder level', async () => {
    const [x, y] = [await item({ reorder_level: '50', reorder_quantity: '200' }), await item()];
    const other = await ok(a.owner('POST', '/suppliers', { name: 'Doha Foods', items: [{ item_id: y.id, price: '1.75', is_preferred: true, min_quantity: '30' }] }));
    await get(x.id, '6', '2');
    const o = await order([sell(x, '10'), sell(y, '10')]);
    expect((await ok(a.owner('GET', `/sales-orders/${o.id}`))).lines.map((l: any) => l.missing)).toEqual(['4', '10']);
    const made = await ok(a.owner('POST', `/purchase-orders/from-order/${o.id}`, {}));
    expect(made).toHaveLength(2);
    const pos = await Promise.all(made.map((m: any) => ok(a.owner('GET', `/purchase-orders/${m.id}`))));
    expect(pos.find((p) => p.supplier.id === other.id).lines[0]).toMatchObject({ quantity: '30', unit_price: '1.75' });
    expect(pos.find((p) => p.supplier.id === supplier.id).lines[0]).toMatchObject({ quantity: '4' });
    expect(pos[0].related.map((r: any) => r.type)).toContain('sales_order');
    const low = await ok(a.owner('GET', '/stock?show=low'));
    expect(low.rows.map((r: any) => r.id)).toContain(x.id);
    const [re] = await ok(a.owner('POST', '/purchase-orders/reorder', { items: [x.id] }));
    expect((await ok(a.owner('GET', `/purchase-orders/${re.id}`))).lines[0].quantity).toBe('200');
  });

  it('keeps an old version when a sent order changes', async () => {
    const i = await item();
    const po = await ok(a.owner('POST', '/purchase-orders', { supplier_id: supplier.id, lines: [sell(i, '5')] }));
    await ok(a.owner('POST', `/purchase-orders/${po.id}/submit`));
    const w = (await ok(a.owner('GET', '/approvals'))).find((x: any) => x.document_id === po.id);
    await ok(a.owner('POST', `/approvals/${w.id}`, { approve: true }));
    await ok(a.owner('POST', `/purchase-orders/${po.id}/status`, { status: 'sent' }));
    expect((await a.owner('PATCH', `/purchase-orders/${po.id}`, { supplier_id: supplier.id, lines: [sell(i, '6')] })).status).toBe(409);
    const next = await ok(a.owner('POST', `/purchase-orders/${po.id}/revise`));
    expect(next.number).toBe(`${po.number}-R2`);
    expect((await ok(a.owner('GET', `/purchase-orders/${po.id}`))).status).toBe('cancelled');
  });
});

describe('batches and expiry', () => {
  it('needs an expiry date, sells the first to expire, never sells expired stock, and traces a batch', async () => {
    const i = await item({ track_expiry: true, category_id: cats.Food, barcodes: [{ barcode: '6291041500213' }] });
    expect((await a.owner('POST', '/goods-receipts', { supplier_id: supplier.id, lines: [{ ...sell(i, '5'), unit_cost: '1' }] })).body.fields[0].field).toBe('lines.0.expires_on');
    await get(i.id, '10', '1', { batch_number: 'LATE', expires_on: day(300) });
    await get(i.id, '10', '2', { batch_number: 'SOON', expires_on: day(20) });
    await get(i.id, '10', '3', { batch_number: 'OLD', expires_on: day(-1) });
    expect((await a.owner('POST', '/goods-receipts', { supplier_id: supplier.id, lines: [{ ...sell(i, '5'), batch_number: 'SOON', expires_on: day(21) }] })).status).toBe(400);
    const note = async (quantity: string, over = {}) => ok(a.owner('POST', '/delivery-notes', { customer_id: shop.id, lines: [{ ...sell(i, quantity), ...over }] }));
    const d = await note('15');
    await ok(a.owner('POST', `/delivery-notes/${d.id}/dispatch`));
    const full = await ok(a.owner('GET', `/delivery-notes/${d.id}`));
    expect(full.lines[0].batches.map((x: any) => [x.batch_number, x.quantity])).toEqual([['SOON', '10'], ['LATE', '5']]);
    expect(await ledger(d.id)).toEqual({ cogs: 30, inventory: -30 });
    expect((await a.owner('POST', `/delivery-notes/${(await note('6')).id}/dispatch`)).body.message).toMatch(/only 5 of 6.*expired/);
    const list = await ok(a.owner('GET', `/batches?item_id=${i.id}&show=all&sort=expires_on`));
    expect(list.rows.map((r: any) => [r.batch_number, r.on_hand])).toEqual([['OLD', '10'], ['SOON', '0'], ['LATE', '5']]);
    expect((await a.owner('POST', `/delivery-notes/${(await note('1', { batch_id: list.rows[0].id })).id}/dispatch`)).body.message).toMatch(/expired/);
    expect((await ok(a.owner('GET', `/batches?item_id=${i.id}&show=expired`))).rows.map((r: any) => r.batch_number)).toEqual(['OLD']);
    const trace = await ok(a.owner('GET', `/batches/${list.rows[1].id}`));
    expect(trace).toMatchObject({ on_hand: '0', customers: [{ name: 'Corner Shop', quantity: '10' }], suppliers: [{ name: 'Gulf Packaging' }] });
    await ok(a.owner('POST', `/delivery-notes/${d.id}/void`, { reason: 'Shop was closed' }));
    expect((await level(i.id)).places).toHaveLength(3);
    // A GS1 code carries the product, the batch and the expiry date.
    const scan = await ok(a.owner('GET', `/items/barcode/${encodeURIComponent(`]C1010629104150021317301031${'10'}ABC-7\u001d3724`)}`));
    expect(scan).toMatchObject({ batch_number: 'ABC-7', expires_on: '2030-10-31', quantity: '24', item: { id: i.id } });
  });
});

describe('delivery', () => {
  it('signs, invoices only what was delivered, and gives the goods back when voided in order', async () => {
    const i = await item();
    await get(i.id, '100', '2');
    const o = await order([sell(i, '10', { unit_price: '7' })]);
    expect(await level(i.id)).toMatchObject({ reserved: '10', available: '90' });
    const t = await ok(a.owner('GET', `/delivery-notes/template?id=${o.id}`));
    const make = (quantity: string) => ok(a.owner('POST', '/delivery-notes', { customer_id: shop.id, sales_order_id: o.id, driver_name: 'Rashid', lines: [{ ...sell(i, quantity), sales_order_item_id: t.lines[0].sales_order_item_id }] }));
    const d1 = await make('6');
    expect((await a.owner('POST', `/delivery-notes/${d1.id}/sign`, { received_by: 'Sam', signature: 'data:image/png;base64,PHNjcmlwdD4=' })).status).toBe(400);
    const signed = await ok(a.owner('POST', `/delivery-notes/${d1.id}/sign`, { received_by: 'Sam', signature: PNG, latitude: 25.28, longitude: 51.53 }));
    expect(signed.invoice).toMatchObject({ status: 'posted' });
    const inv = await ok(a.owner('GET', `/invoices/${signed.invoice.id}`));
    expect(inv).toMatchObject({ total: '42', delivery_note_id: d1.id });
    expect(await ledger(inv.id)).toEqual({ receivable: 42, sales: -42 }); // the cost went with the delivery
    expect(await ledger(d1.id)).toEqual({ cogs: 12, inventory: -12 });
    expect((await ok(a.owner('GET', `/sales-orders/${o.id}`))).status).toBe('partially_delivered');
    expect(await level(i.id)).toMatchObject({ on_hand: '94', reserved: '4' });
    const d2 = await make('5');
    expect((await a.owner('POST', `/delivery-notes/${d2.id}/dispatch`)).body.message).toMatch(/more than the order/);
    expect((await a.owner('POST', `/delivery-notes/${d1.id}/void`, { reason: 'x' })).body.message).toMatch(/Void invoice/);
    await ok(a.owner('POST', `/invoices/${inv.id}/void`, { reason: 'x' }));
    await ok(a.owner('POST', `/invoices/from-delivery/${d1.id}`));
    const again = (await ok(a.owner('GET', `/delivery-notes/${d1.id}`))).invoice;
    await ok(a.owner('DELETE', `/invoices/${again.id}`));
    await ok(a.owner('POST', `/delivery-notes/${d1.id}/void`, { reason: 'x' }));
    expect(await level(i.id)).toMatchObject({ on_hand: '100', reserved: '10' });
  });

  it('keeps the signature even when the invoice cannot be made', async () => {
    const i = await item();
    await get(i.id, '5', '2');
    const c = await ok(a.owner('POST', '/customers', { name: 'Closing Shop', credit_limit: '100' }));
    const d = await ok(a.owner('POST', '/delivery-notes', { customer_id: c.id, lines: [sell(i, '1')] }));
    await ok(a.owner('PATCH', `/customers/${c.id}`, { name: 'Closing Shop', is_active: false }));
    expect(await ok(a.owner('POST', `/delivery-notes/${d.id}/sign`, { received_by: 'Sam', signature: PNG }))).toMatchObject({ invoice: null, invoice_problem: expect.stringMatching(/inactive/) });
    expect(await ok(a.owner('GET', `/delivery-notes/${d.id}`))).toMatchObject({ status: 'delivered', has_signature: true, invoiced: false });
  });

  it('shows pictures and deliveries only to the people who may see them', async () => {
    const i = await item();
    await get(i.id, '5', '2');
    const d = await ok(a.owner('POST', '/delivery-notes', { customer_id: shop.id, lines: [sell(i, '1')] }));
    await ok(a.owner('POST', `/delivery-notes/${d.id}/sign`, { received_by: 'Sam', signature: PNG }));
    const driver = await addUser(a.owner, 'Driver', 'driver@stockco.test');
    for (const [who, call] of [['driver', driver.call], ['other company', b.owner], ['nobody', client()]] as const) for (const p of ['', '/pdf', '/files/signature']) expect((await call('GET', `/delivery-notes/${d.id}${p}`)).status, `${who} ${p}`).toBeGreaterThanOrEqual(401);
    const keeper = await addUser(a.owner, 'Storekeeper', 'keeper@stockco.test');
    const g = await get(i.id, '5', '3', {}, { landed_cost: '1' });
    for (const p of [`/goods-receipts/${g.id}`, '/goods-receipts', '/stock', `/stock/items/${i.id}`, '/stock/movements']) expect(JSON.stringify(await ok(keeper.call('GET', p))), p).not.toMatch(/unit_cost|average_cost|landed_cost|stock_value|goods_value/);
  });
});

describe('invoices and stock', () => {
  it('a direct sale takes stock at once and its void returns it', async () => {
    const i = await item();
    await get(i.id, '10', '2');
    const inv = await ok(a.owner('POST', '/invoices', { customer_id: shop.id, lines: [sell(i, '1', { unit_id: units.Carton })] }));
    await ok(a.owner('POST', `/invoices/${inv.id}/submit`));
    expect(await level(i.id)).toMatchObject({ on_hand: '0' });
    expect(await ledger(inv.id)).toMatchObject({ cogs: 20, inventory: -20 });
    const more = await ok(a.owner('POST', '/invoices', { customer_id: shop.id, lines: [sell(i, '1')] }));
    expect((await a.owner('POST', `/invoices/${more.id}/submit`)).body.message).toMatch(/only 0 of 1/);
    await ok(a.owner('POST', `/invoices/${inv.id}/void`, { reason: 'x' }));
    expect(await level(i.id)).toMatchObject({ on_hand: '10', average_cost: '2' });
  });

  it('with delivery notes switched off, the invoice of an order takes the stock', async () => {
    const i = await item();
    await get(i.id, '10', '2');
    const o = await order([sell(i, '4')]);
    await modules('delivery_notes', 'disabled');
    try {
      expect((await a.owner('GET', '/delivery-notes')).status).toBe(404);
      const inv = await ok(a.owner('POST', `/invoices/from-order/${o.id}`));
      expect(await level(i.id)).toMatchObject({ on_hand: '10', reserved: '4' });
      await ok(a.owner('POST', `/invoices/${inv.id}/submit`));
      expect(await level(i.id)).toMatchObject({ on_hand: '6', reserved: '0' });
      await ok(a.owner('POST', `/invoices/${inv.id}/void`, { reason: 'x' }));
      expect(await level(i.id)).toMatchObject({ on_hand: '10', reserved: '4' });
    } finally { await modules('delivery_notes', 'enabled'); }
  });

  it('two sales at the same moment cannot both take the last stock', async () => {
    const i = await item();
    await get(i.id, '10', '2');
    const all = await Promise.all(Array.from({ length: 6 }, () => ok(a.owner('POST', '/invoices', { customer_id: shop.id, lines: [sell(i, '4')] }))));
    const done = await Promise.all(all.map((x) => a.owner('POST', `/invoices/${x.id}/submit`)));
    expect(done.filter((r) => r.status === 200)).toHaveLength(2);
    expect(done.filter((r) => r.status === 409)).toHaveLength(4);
    expect(await level(i.id)).toMatchObject({ on_hand: '2' });
  });
});

describe('warehouses, transfers and counts', () => {
  it('moves batches between warehouses without changing their value, and back', async () => {
    const i = await item({ track_expiry: true });
    await get(i.id, '10', '2', { batch_number: 'T1', expires_on: day(50) });
    const t = await ok(a.owner('POST', '/transfers', { from_warehouse_id: main, to_warehouse_id: second, lines: [{ item_id: i.id, quantity: '4' }] }));
    await ok(a.owner('POST', `/transfers/${t.id}/complete`));
    expect((await level(i.id)).places.map((p: any) => [p.warehouse, p.batch_number, p.quantity])).toEqual([['Main warehouse', 'T1', '6'], ['Second', 'T1', '4']]);
    expect(await ledger(t.id)).toEqual({});
    expect((await a.owner('DELETE', `/warehouses/${second}`)).status).toBe(409);
    await ok(a.owner('POST', `/transfers/${t.id}/void`, { reason: 'x' }));
    expect((await level(i.id)).places).toHaveLength(1);
    expect((await a.owner('POST', '/transfers', { from_warehouse_id: main, to_warehouse_id: main, lines: [{ item_id: i.id, quantity: '4' }] })).status).toBe(400);
  });

  it('makes stock equal to the count; only someone with approval rights may post it', async () => {
    const [i, j] = [await item(), await item()];
    await get(i.id, '10', '2'); await get(j.id, '10', '5');
    const keeper = await signIn('keeper@stockco.test', 'Own-Secret-2041');
    const sheet = await ok(keeper('GET', `/stock/sheet/${main}`));
    expect(sheet.find((r: any) => r.item_id === i.id)).toMatchObject({ system_quantity: '10' });
    const c = await ok(keeper('POST', '/stock-counts', { kind: 'count', warehouse_id: main, lines: [{ item_id: i.id, counted_quantity: '7' }, { item_id: j.id, counted_quantity: '11' }] }));
    expect((await keeper('POST', `/stock-counts/${c.id}/post`)).status).toBe(403);
    // Something is sold between counting and posting: the count still decides.
    const inv = await ok(a.owner('POST', '/invoices', { customer_id: shop.id, lines: [sell(i, '1')] }));
    await ok(a.owner('POST', `/invoices/${inv.id}/submit`));
    await ok(a.owner('POST', `/stock-counts/${c.id}/post`));
    expect(await level(i.id)).toMatchObject({ on_hand: '7' });
    expect(await level(j.id)).toMatchObject({ on_hand: '11' });
    expect(await ledger(c.id)).toEqual({ inventory: 1, stock_loss: -1 }); // lost 2 at 2, found 1 at 5
    expect((await ok(a.owner('GET', `/stock-counts/${c.id}`))).lines.map((l: any) => l.difference)).toEqual(['-2', '1']);
    await ok(a.owner('POST', `/stock-counts/${c.id}/void`, { reason: 'x' }));
    expect(await level(i.id)).toMatchObject({ on_hand: '9' });
    expect((await a.owner('POST', '/stock-counts', { kind: 'adjustment', lines: [{ item_id: i.id, counted_quantity: '1' }] })).status).toBe(400);
  });

  it('imports items with opening stock from the template', async () => {
    const row = { name: 'Dates 1kg', sku: 'DAT-1', unit: 'Piece', selling_price: '12', purchase_price: '8', track_expiry: 'yes', opening_stock: '20', batch_number: 'D1', expiry_date: '31/12/2030' };
    const send = (rows: object[]) => ok(a.owner('POST', '/imports/items', { file_name: 'x.xlsx', on_existing: 'skip', rows }));
    expect((await send([{ ...row, expiry_date: '' }, { ...row, sku: 'x2', expiry_date: '2030-02-31' }])).problems.map((p: any) => p.errors.length)).toEqual([1, 1]);
    const job = await send([row]);
    await ok(a.owner('POST', `/imports/${job.id}/confirm`, {}));
    const i = (await ok(a.owner('GET', '/items?q=DAT-1'))).rows[0];
    expect(await level(i.id)).toMatchObject({ on_hand: '20', average_cost: '8', places: [{ batch_number: 'D1' }] });
    const cols = await ok(a.owner('GET', '/imports/items/columns'));
    expect(cols.filter((c: any) => c.required).map((c: any) => c.key)).toEqual(['name', 'unit', 'selling_price', 'purchase_price']);
  });
});

describe('modules, lists and other companies', () => {
  it('without the stock module, items sell like services', async () => {
    const i = await item({}, a.owner);
    await modules('stock', 'disabled');
    try {
      const inv = await ok(a.owner('POST', '/invoices', { customer_id: shop.id, lines: [sell(i, '3')] }));
      expect(await ok(a.owner('POST', `/invoices/${inv.id}/submit`))).toMatchObject({ status: 'posted' });
      for (const p of ['/stock', '/batches', '/transfers', '/stock-counts', '/goods-receipts', '/delivery-notes']) expect((await a.owner('GET', p)).status, p).toBe(404);
      const bill = await ok(a.owner('POST', '/bills', { supplier_id: supplier.id, supplier_invoice_number: `S-${n}`, lines: [sell(i, '3')] }));
      await ok(a.owner('POST', `/bills/${bill.id}/post`, {}));
      expect(await ledger(bill.id)).toEqual({ payable: -6, cogs: 6 });
    } finally { await modules('stock', 'enabled'); }
  });
  it('sorts every list and ignores a sort it does not know', async () => {
    for (const p of ['customers?sort=-name', 'items?sort=-selling_price', 'suppliers?sort=-name', 'quotations?sort=customer', 'sales-orders?sort=-total', 'invoices?sort=due_date', 'purchase-orders?sort=supplier', 'goods-receipts?sort=-supplier', 'bills?sort=-due_date', 'delivery-notes?sort=customer', 'stock?sort=-stock_value', 'batches?sort=item', 'transfers?sort=-number', 'stock-counts?sort=kind', 'enquiries?sort=assignee', 'tasks?sort=-due_at', 'follow-ups?sort=customer', 'price-lists?sort=name', 'customers?owing=true', 'invoices?sort=password_hash', 'purchase-orders?status=late', 'bills?status=overdue', 'stock?show=out', 'company/audit-log?sort=user_name']) expect((await a.owner('GET', `/${p}`)).status, p).toBe(200);
    const names = (await ok(a.owner('GET', '/suppliers?sort=-name'))).rows.map((r: any) => r.name);
    expect(names).toEqual([...names].sort().reverse());
    expect((await a.owner('GET', '/customers?sort=name;drop')).status).toBe(400);
  });
  it('never crosses companies', async () => {
    const i = await item();
    const g = await get(i.id, '1', '1');
    const [po] = (await ok(a.owner('GET', '/purchase-orders'))).rows;
    const [bill] = (await ok(a.owner('GET', '/bills'))).rows;
    for (const p of [`/goods-receipts/${g.id}`, `/purchase-orders/${po.id}`, `/purchase-orders/${po.id}/pdf`, `/bills/${bill.id}`, `/suppliers/${supplier.id}`, `/stock/items/${i.id}`]) expect((await b.owner('GET', p)).status, p).toBe(404);
    expect((await b.owner('POST', '/goods-receipts', { supplier_id: supplier.id, lines: [sell(i, '1')] })).status).toBe(400);
    expect((await ok(b.owner('GET', '/stock'))).total).toBe(0);
    expect((await b.owner('POST', '/transfers', { from_warehouse_id: main, to_warehouse_id: second, lines: [{ item_id: i.id, quantity: '1' }] })).status).toBe(400);
  });
  it('makes every PDF A4 until the company chooses another paper', async () => {
    const root = { purchase: (await ok(a.owner('GET', '/purchase-orders'))).rows[0].id, note: (await ok(a.owner('GET', '/delivery-notes'))).rows[0].id, invoice: (await ok(a.owner('GET', '/invoices'))).rows[0].id };
    const base = `${await app.getUrl()}/api/v1`;
    const login = await client()('POST', '/auth/login', { email: a.email, password: 'Own-Secret-2041', token: true });
    const boxes = async () => Promise.all([`purchase-orders/${root.purchase}`, `delivery-notes/${root.note}`, `invoices/${root.invoice}`].map(async (p) => {
      const r = await fetch(`${base}/${p}/pdf`, { headers: { authorization: `Bearer ${login.body.token}` } });
      expect(r.status, p).toBe(200);
      return /MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(Buffer.from(await r.arrayBuffer()).toString('latin1'))!.slice(1, 3).map((x) => Math.round(Number(x)));
    }));
    expect(await boxes()).toEqual([[595, 842], [595, 842], [595, 842]]);
    for (const [size, box] of [['A3', [842, 1191]], ['A5', [420, 595]], ['B2', [1417, 2004]], ['B4', [709, 1001]], ['B5', [499, 709]]] as const) {
      await ok(a.owner('PATCH', '/company/templates', { paper_size: size }));
      expect(await boxes(), size).toEqual([box, box, box]);
    }
    expect((await a.owner('PATCH', '/company/templates', { paper_size: 'A9' })).status).toBe(400);
    await ok(a.owner('PATCH', '/company/templates', { paper_size: 'A4' }));
  });
});

describe('another currency for the company', () => {
  it('converts everything that was done here, and work goes on', async () => {
    await moveTo(a, 'SAR', '1.03021978');
  }, 120_000);
});
