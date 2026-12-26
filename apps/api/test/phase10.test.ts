import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkBooks, checkReports } from './books.js';
import { asApi, newCompany, signIn, start } from './client.js';
import { moveTo } from './currency.js';

let app: NestExpressApplication;
let a: Awaited<ReturnType<typeof newCompany>>;
let units: Record<string, string>;
let cats: Record<string, string>;
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); };
const get = (path: string) => ok(a.owner('GET', path));
const post = (path: string, body: object = {}) => ok(a.owner('POST', path, body));
const day = (n = 0) => new Date(Date.now() + 3 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const newItem = (name: string, over: object = {}) => post('/items', { name, category_id: cats.General, base_unit_id: units.Piece, selling_price: '10', purchase_price: '4', track_expiry: false, track_stock: true, ...over });
const exchange = async () => { let v = 0; await asApi(a.id, async (db) => { v = Number((await db.query(`SELECT coalesce(sum(l.debit - l.credit), 0) AS v FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.system_key = 'exchange'`)).rows[0].v); }); return v; };

beforeAll(async () => {
  app = await start();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Import House');
  const o = await get('/items/options');
  units = Object.fromEntries(o.units.map((u: any) => [u.name, u.id])); cats = Object.fromEntries(o.categories.map((c: any) => [c.name, c.id]));
});
beforeEach(async () => { const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); });
afterEach(async () => { await checkBooks(a.id); await checkReports(get); });
afterAll(() => app?.close());

describe('suppliers in another currency', () => {
  let usd: any; let cup: any; let bill: any;
  it('orders, receives and bills in dollars, and keeps the books in riyals', async () => {
    await fail(a.owner('POST', '/suppliers', { name: 'Guangzhou Paper', currency: 'USD' }), 400, /worth in QAR/);
    await fail(a.owner('POST', '/suppliers', { name: 'Guangzhou Paper', currency: 'XXX', exchange_rate: '2' }), 400, /not known/);
    usd = await post('/suppliers', { name: 'Guangzhou Paper', currency: 'usd', exchange_rate: '3.65' });
    expect(await get(`/suppliers/${usd.id}`)).toMatchObject({ currency: 'USD', exchange_rate: '3.65' });
    cup = await newItem('Paper cup');
    // Without a price: the purchase price in riyals, at the last rate.
    const shown = await post('/purchase-orders/calculate', { supplier_id: usd.id, lines: [{ item_id: cup.id, unit_id: units.Piece, quantity: '10' }] });
    expect(shown).toMatchObject({ currency: 'USD', exchange_rate: '3.65', foreign_total: '11' }); expect(shown.lines[0].foreign_price).toBe('1.1');
    const line = { item_id: cup.id, unit_id: units.Piece, quantity: '300', unit_price: '1.17' };
    const o = await post('/purchase-orders', { supplier_id: usd.id, exchange_rate: '3.64', lines: [line] });
    expect(o).toMatchObject({ currency: 'USD', exchange_rate: '3.64', foreign_total: '351', total: '1277.64' });
    await post(`/purchase-orders/${o.id}/submit`);
    if ((await get(`/purchase-orders/${o.id}`)).status === 'pending_approval') await post(`/approvals/${(await get(`/purchase-orders/${o.id}`)).approval.id}`, { approve: true });
    const t = await get(`/goods-receipts/template?from=purchase_order&id=${o.id}`);
    expect(Number(t.lines[0].unit_cost)).toBeCloseTo(4.2588, 4); // stock is counted in riyals
    const r = await post('/goods-receipts', { supplier_id: usd.id, purchase_order_id: o.id, lines: [{ item_id: cup.id, unit_id: units.Piece, quantity: '300', purchase_order_item_id: t.lines[0].purchase_order_item_id }] });
    await post(`/goods-receipts/${r.id}/post`);
    // The bill comes at another day's rate: the price agrees, the cost of the goods is corrected.
    const b = await get(`/bills/template?from=purchase_order&id=${o.id}`);
    expect(b).toMatchObject({ currency: 'USD', exchange_rate: '3.64' }); expect(Number(b.lines[0].unit_price)).toBe(1.17);
    bill = await post('/bills', { supplier_id: usd.id, purchase_order_id: o.id, supplier_invoice_number: 'GZ-1', exchange_rate: '3.66', lines: b.lines.map(({ item_id, unit_id, quantity, unit_price, purchase_order_item_id, goods_receipt_item_id }: any) => ({ item_id, unit_id, quantity, unit_price, purchase_order_item_id, goods_receipt_item_id })) });
    expect(bill).toMatchObject({ problems: [], foreign_total: '351', total: '1284.66' });
    await post(`/bills/${bill.id}/post`);
    expect(Number((await get(`/items/${cup.id}`)).average_cost)).toBeCloseTo(4.2822, 4);
    expect(await get(`/bills/${bill.id}`)).toMatchObject({ balance: '1284.66', foreign_balance: '351' });
    expect(Number((await get(`/suppliers/${usd.id}`)).balance)).toBe(1284.66);
    await fail(a.owner('PATCH', `/suppliers/${usd.id}`, { name: 'Guangzhou Paper', currency: 'CNY', exchange_rate: '0.5' }), 409, /cannot change/);
  });
  it('pays in dollars and books the difference as a gain or loss', async () => {
    expect(await get(`/payments-made/currency?party=${usd.id}`)).toEqual({ currency: 'USD', exchange_rate: '3.66' });
    expect(await get(`/payments-made/open?party=${usd.id}`)).toMatchObject([{ total: '351', balance: '351' }]);
    const spread = await post('/payments-made/spread', { party_id: usd.id, amount: '400', allocations: 'oldest' });
    expect(spread).toMatchObject({ used: '351', left: '49' });
    // 151 of the 351 dollars at 3.70: 151 × 3.66 = 552.66 off the bill, 558.70 out of the bank.
    const p1 = await post('/payments-made', { party_id: usd.id, method: 'bank', amount: '151', bank_amount: '558.70', allocations: [{ id: bill.id, amount: '151' }] });
    expect(await exchange()).toBeCloseTo(6.04, 4);
    expect(await get(`/bills/${bill.id}`)).toMatchObject({ balance: '732', foreign_balance: '200' });
    expect(await get(`/payments-made/${p1.id}`)).toMatchObject({ currency: 'USD', amount: '558.7', foreign_amount: '151', unused: '0', foreign_unused: '0', allocations: [{ amount: '552.66', foreign_amount: '151', foreign_total: '351' }] });
    // 250 dollars in advance and for the rest, at 3.60.
    const p2 = await post('/payments-made', { party_id: usd.id, method: 'bank', amount: '250', bank_amount: '900', allocations: 'oldest' });
    expect(await get(`/payments-made/${p2.id}`)).toMatchObject({ unused: '180', foreign_unused: '50' });
    expect(await get(`/bills/${bill.id}`)).toMatchObject({ state: 'paid', balance: '0', foreign_balance: '0' });
    expect(await exchange()).toBeCloseTo(6.04 - 12, 4);
    expect((await get('/payments-made?status=unused')).rows).toMatchObject([{ id: p2.id, foreign_unused: '50' }]);
    // Their statement is in dollars.
    const s = await get(`/suppliers/${usd.id}/statement`);
    expect(s).toMatchObject({ currency: 'USD', closing: '-50' });
    // Taking the bill off the first payment gives its difference back, using it again books it again.
    await post(`/payments-made/${p1.id}/allocations`, { allocations: [] }); expect(await exchange()).toBeCloseTo(-12, 4);
    await post(`/payments-made/${p1.id}/allocations`, { allocations: 'oldest' }); expect(await exchange()).toBeCloseTo(-5.96, 4);
    // Money back: 20 dollars that the books hold at 3.60 come in at 3.62.
    const back = await post(`/payments-made/${p2.id}/refunds`, { amount: '20', bank_amount: '72.40', method: 'bank' });
    expect(await exchange()).toBeCloseTo(-6.36, 4); expect(await get(`/payments-made/${p2.id}`)).toMatchObject({ unused: '108', foreign_unused: '30' });
    await fail(a.owner('POST', `/payments-made/${p2.id}/refunds`, { amount: '31', method: 'bank' }), 409, /Only 30/);
    await post(`/payments-made/refunds/${back.id}/void`, { reason: 'Wrong day' }); expect(await exchange()).toBeCloseTo(-5.96, 4);
    await post(`/payments-made/${p1.id}/void`, { reason: 'Bank sent it back' }); expect(await exchange()).toBeCloseTo(-12, 4);
    expect(await get(`/bills/${bill.id}`)).toMatchObject({ balance: '552.66', foreign_balance: '151' });
  });
  it('credits a returned part at the rate of the bill', async () => {
    const t = await get(`/supplier-credits/from/${bill.id}`);
    expect(t).toMatchObject({ currency: 'USD', exchange_rate: '3.66' });
    const c = await post('/supplier-credits', { party_id: usd.id, document_id: bill.id, reason: 'Broken', lines: [{ source_line_id: t.lines[0].source_line_id, quantity: '100' }] });
    await post(`/supplier-credits/${c.id}/post`);
    expect(await get(`/supplier-credits/${c.id}`)).toMatchObject({ foreign_total: '117', total: '428.22', unused: '0', foreign_unused: '0' });
    expect(await get(`/bills/${bill.id}`)).toMatchObject({ foreign_balance: '34', balance: '124.44' });
    await post(`/supplier-credits/${c.id}/void`, { reason: 'They came back' });
    // One without a bill.
    const d = await post('/supplier-credits', { party_id: usd.id, reason: 'Bonus', goods: false, exchange_rate: '3.7', lines: [{ item_id: cup.id, unit_id: units.Piece, quantity: '10', unit_price: '1' }] });
    await post(`/supplier-credits/${d.id}/post`);
    await post(`/supplier-credits/${d.id}/allocations`, { allocations: 'oldest' });
    expect(await get(`/supplier-credits/${d.id}`)).toMatchObject({ foreign_total: '10', total: '37', unused: '0', amount_applied: '37' });
    expect(await exchange()).toBeCloseTo(-12 + 0.4, 4);
    for (const path of [`/supplier-credits/${d.id}/pdf`, `/suppliers/${usd.id}/statement/pdf`, `/payments-made/${(await get('/payments-made')).rows[0].id}/pdf`]) expect((await a.owner('GET', path)).status).toBe(200);
  });
  it('never leaves a cent behind, whatever the rates', async () => {
    const cny = await post('/suppliers', { name: 'Yiwu Trading', currency: 'CNY', exchange_rate: '0.5033' });
    let seed = 7; const rnd = (n: number) => { seed = (seed * 16807) % 2147483647; return seed % n; };
    for (let i = 0; i < 6; i++) {
      const lines = Array.from({ length: 1 + rnd(3) }, () => ({ item_id: cup.id, unit_id: units.Piece, quantity: String(1 + rnd(50)), unit_price: ((1 + rnd(999)) / 100).toFixed(2), discount_percent: String(rnd(3) * 5) }));
      const b = await post('/bills', { supplier_id: cny.id, supplier_invoice_number: `YW-${i}`, exchange_rate: (0.49 + rnd(300) / 10000).toFixed(4), lines });
      await post(`/bills/${b.id}/post`);
    }
    let owed = (await get(`/payments-made/open?party=${cny.id}`)).reduce((n: number, d: any) => n + Math.round(Number(d.balance) * 100), 0);
    while (owed > 0) {
      const part = Math.min(owed, 1 + rnd(40000)); owed -= part;
      await post('/payments-made', { party_id: cny.id, method: rnd(2) ? 'cash' : 'bank', amount: (part / 100).toFixed(2), ...(part > 50 && { bank_amount: ((part * (49 + rnd(4))) / 10000).toFixed(2) }), allocations: 'oldest' });
      await checkBooks(a.id);
    }
    expect(await get(`/payments-made/open?party=${cny.id}`)).toEqual([]);
    expect(Number((await get(`/suppliers/${cny.id}`)).balance)).toBe(0);
    expect((await get(`/suppliers/${cny.id}/statement`)).closing).toBe('0');
  });
  it('brings over old bills in the currency of the supplier', async () => {
    const u = await post('/imports/unpaid_bills', { file_name: 'old.xlsx', on_existing: 'skip', rows: [{ supplier: 'Guangzhou Paper', number: 'OLD-9', date: day(-20), amount_due: '100' }] });
    await post(`/imports/${u.id}/confirm`);
    const b = (await get('/bills?q=OLD-9')).rows[0]; expect(b).toMatchObject({ currency: 'USD', foreign_total: '100' }); expect(Number(b.total)).toBeGreaterThan(300);
  });
});

describe('another currency for the company', () => {
  it('converts everything that was done here, and work goes on', async () => {
    await moveTo(a, 'AED', '1.0089');
  }, 120_000);
});
