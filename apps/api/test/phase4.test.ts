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
let tax5: string;
let acc: Record<string, any>;
let banks: Record<string, any>;
let supplier: any;
let shop: any;
let n = 0;

const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); };
const get = (path: string) => ok(a.owner('GET', path));
const day = (days: number) => new Date(Date.now() + 3 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const sql = async <T = any>(q: string, args: unknown[] = [], company = a.id): Promise<T[]> => { let rows: T[] = []; await asApi(company, async (db) => { rows = (await db.query(q, args)).rows as T[]; }); return rows; };
/** What a document did to the ledger, by account. */
const ledger = async (...ids: string[]) => Object.fromEntries((await sql("SELECT coalesce(a.system_key, a.name) AS k, sum(l.debit-l.credit)::float AS v FROM journal_lines l JOIN journals j ON j.id=l.journal_id JOIN accounts a ON a.id=l.account_id WHERE j.source_id = ANY ($1) GROUP BY 1 HAVING sum(l.debit-l.credit) <> 0", [ids])).map((r) => [r.k, r.v]));
const item = (over: object = {}) => ok(a.owner('POST', '/items', { name: `Thing ${++n}`, category_id: cats.General, base_unit_id: units.Piece, selling_price: '10', purchase_price: '4', track_expiry: false, packs: [], ...over }));
const customer = (over: object = {}) => ok(a.owner('POST', '/customers', { name: `Buyer ${++n}`, credit_limit: '1000000', ...over }));
const stockUp = async (id: string, quantity: string, cost: string, over: object = {}) => { const r = await ok(a.owner('POST', '/goods-receipts', { supplier_id: supplier.id, lines: [{ item_id: id, unit_id: units.Piece, quantity, unit_cost: cost, ...over }] })); await ok(a.owner('POST', `/goods-receipts/${r.id}/post`)); return r; };
const sell = async (who: any, lines: object[], over: object = {}) => {
  const i = await ok(a.owner('POST', '/invoices', { customer_id: who.id, lines, ...over }));
  const r = await ok(a.owner('POST', `/invoices/${i.id}/submit`));
  if (r.status !== 'posted') { const w = (await get('/approvals')).find((x: any) => x.document_id === i.id); await ok(a.owner('POST', `/approvals/${w.id}`, { approve: true })); }
  return get(`/invoices/${i.id}`);
};
const buy = async (lines: object[], over: object = {}) => { const x = await ok(a.owner('POST', '/bills', { supplier_id: supplier.id, supplier_invoice_number: `S-${++n}`, lines, ...over })); await ok(a.owner('POST', `/bills/${x.id}/post`, {})); return get(`/bills/${x.id}`); };
const line = (i: any, quantity: string, over: object = {}) => ({ item_id: i.id, unit_id: units.Piece, quantity, ...over });
const receive = (who: any, amount: string, over: object = {}) => ok(a.owner('POST', '/payments-received', { party_id: who.id, method: 'cash', amount, ...over }));
const pay = (amount: string, over: object = {}) => ok(a.owner('POST', '/payments-made', { party_id: supplier.id, method: 'bank', amount, ...over }));

beforeAll(async () => {
  app = await start();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Books Co');
  b = await newCompany(root, 'Other Books');
  const o = await get('/items/options');
  units = Object.fromEntries(o.units.map((u: any) => [u.name, u.id]));
  cats = Object.fromEntries(o.categories.map((c: any) => [c.name, c.id]));
  tax5 = (await ok(a.owner('POST', '/company/tax-rates', { name: 'VAT 5%', percent: '5' }))).id;
  acc = Object.fromEntries((await get('/chart-of-accounts')).map((x: any) => [x.system_key ?? x.name, x]));
  banks = Object.fromEntries((await get('/banking')).map((x: any) => [x.kind, x]));
  supplier = await ok(a.owner('POST', '/suppliers', { name: 'Paper Mill', payment_terms_days: 30, lead_time_days: 7 }));
  shop = await customer({ name: 'Corner Books', payment_terms_days: 30 });
});
beforeEach(async () => { const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); });
/** After every test all books must agree with the documents, and all reports with each other. */
afterEach(async () => { await checkBooks(a.id); await checkReports(get); });
afterAll(() => app.close());

describe('payments', () => {
  it('spreads a payment over invoices, keeps the rest as credit, and refunds it', async () => {
    const c = await customer(); const i = await item();
    await stockUp(i.id, '100', '4');
    const x = await sell(c, [line(i, '10')], { due_date: undefined });
    const y = await sell(c, [line(i, '5')]);
    const p = await receive(c, '120.50', { allocations: 'oldest' });
    expect((await get(`/invoices/${x.id}`)).amount_paid).toBe('100');
    expect((await get(`/invoices/${y.id}`)).amount_paid).toBe('20.5');
    await ok(a.owner('POST', `/payments-received/${p.id}/allocations`, { allocations: [{ id: x.id, amount: '40' }] }));
    let one = await get(`/payments-received/${p.id}`);
    expect(one).toMatchObject({ unused: '80.5', status: 'posted' });
    expect((await get(`/invoices/${y.id}`)).amount_paid).toBe('0');
    expect((await get(`/customers/${c.id}`)).credit).toMatchObject({ owed: '110', credits: '80.5' });
    expect((await get('/customers?q=' + encodeURIComponent(c.name))).rows[0].balance).toBe('29.5');
    await fail(a.owner('POST', `/payments-received/${p.id}/refunds`, { amount: '80.51', method: 'cash' }), 409, /Only 80.5/);
    const back = await ok(a.owner('POST', `/payments-received/${p.id}/refunds`, { amount: '80.5', method: 'cash' }));
    expect(await ledger(back.id)).toEqual({ receivable: 80.5, cash: -80.5 });
    await fail(a.owner('POST', `/payments-received/${p.id}/void`, { reason: 'x' }), 409, /given back/);
    const s = await get(`/customers/${c.id}/statement`);
    expect(s.closing).toBe('110');
    await ok(a.owner('POST', `/payments-received/refunds/${back.id}/void`, { reason: 'mistake' }));
    await ok(a.owner('POST', `/payments-received/${p.id}/void`, { reason: 'mistake' }));
    one = await get(`/payments-received/${p.id}`);
    expect(one.status).toBe('void');
    expect(await ledger(p.id, back.id)).toEqual({});
    expect((await get(`/invoices/${x.id}`)).amount_paid).toBe('0');
  });
  it('shows a claimed payment on the invoice without clearing it, until someone confirms', async () => {
    const c = await customer(); const i = await item(); await stockUp(i.id, '10', '4');
    const x = await sell(c, [line(i, '3')]);
    const p = await receive(c, '30', { draft: true, method: 'bank', allocations: [{ id: x.id, amount: '30' }] });
    let inv = await get(`/invoices/${x.id}`);
    expect(inv.amount_paid).toBe('0');
    expect(inv.to_confirm).toHaveLength(1);
    expect(inv.to_confirm[0]).toMatchObject({ id: p.id, amount: '30' });
    expect(await ledger(p.id)).toEqual({});
    expect((await get('/dashboard')).to_confirm).toBeGreaterThan(0);
    await ok(a.owner('POST', `/payments-received/${p.id}/post`));
    inv = await get(`/invoices/${x.id}`);
    expect(inv).toMatchObject({ amount_paid: '30', to_confirm: [] });
    await fail(a.owner('POST', `/payments-received/${p.id}/post`), 409);
    await fail(a.owner('DELETE', `/payments-received/${p.id}`), 409);
    expect((await get('/invoices?status=paid&customer_id=' + c.id)).total).toBe(1);
    expect((await get('/invoices?status=unpaid&customer_id=' + c.id)).total).toBe(0);
  });
  it('refuses wrong amounts, accounts, invoices and repeated sends', async () => {
    const c = await customer(); const d = await customer(); const i = await item(); await stockUp(i.id, '10', '4');
    const x = await sell(c, [line(i, '2')]);
    await fail(a.owner('POST', '/payments-received', { party_id: c.id, method: 'cash', amount: '-5' }), 400);
    await fail(a.owner('POST', '/payments-received', { party_id: c.id, method: 'cash', amount: '0' }), 400);
    await fail(a.owner('POST', '/payments-received', { party_id: c.id, method: 'cash', amount: '1.005' }), 400, /decimals/);
    await fail(a.owner('POST', '/payments-received', { party_id: c.id, method: 'cash', amount: '5', bank_account_id: banks.bank.id }), 400, /cash account/);
    await fail(a.owner('POST', '/payments-received', { party_id: c.id, method: 'cash', amount: '50', allocations: [{ id: x.id, amount: '21' }] }), 409, /only 20 left/);
    await fail(a.owner('POST', '/payments-received', { party_id: c.id, method: 'cash', amount: '10', allocations: [{ id: x.id, amount: '11' }] }), 400, /more than the amount/);
    await fail(a.owner('POST', '/payments-received', { party_id: d.id, method: 'cash', amount: '10', allocations: [{ id: x.id, amount: '10' }] }), 400);
    await fail(a.owner('POST', '/payments-received', { party_id: c.id, method: 'cheque', amount: '10' }), 400, /cheque/);
    const ref = { client_ref: 'phone-1' };
    const [p, q] = [await receive(c, '5', ref), await receive(c, '5', ref)];
    expect(q.id).toBe(p.id);
  });
  it('never pays an invoice twice when two people pay at the same moment', async () => {
    const c = await customer(); const i = await item(); await stockUp(i.id, '10', '4');
    const x = await sell(c, [line(i, '5')]);
    const r = await Promise.all(Array.from({ length: 6 }, () => a.owner('POST', '/payments-received', { party_id: c.id, method: 'cash', amount: '50', allocations: [{ id: x.id, amount: '50' }] })));
    expect(r.filter((y) => y.status === 201)).toHaveLength(1);
    expect((await get(`/invoices/${x.id}`)).amount_paid).toBe('50');
  });
  it('pays suppliers and refuses to void a paid bill', async () => {
    const i = await item();
    const x = await buy([line(i, '10', { unit_price: '4' })]);
    const p = await pay('25', { allocations: [{ id: x.id, amount: '25' }] });
    expect(await ledger(p.id)).toEqual({ payable: 25, bank: -25 });
    await fail(a.owner('POST', `/bills/${x.id}/void`, { reason: 'x' }), 409, /payments/);
    expect((await get(`/bills/${x.id}`)).settlements).toMatchObject([{ id: p.id, amount: '25' }]);
  });
});

describe('credit notes', () => {
  it('returns goods in parts at the price and cost they were sold for, to the last cent', async () => {
    const c = await customer(); const i = await item(); await stockUp(i.id, '7', '1.1111');
    const x = await sell(c, [{ ...line(i, '7', { unit_price: '3.33', discount_percent: '10', tax_rate_id: tax5 }) }]);
    const src = x.lines[0];
    let value = 0, vat = 0;
    for (const q of ['2', '2', '3']) {
      const t = await get(`/credit-notes/from/${x.id}`);
      const cn = await ok(a.owner('POST', '/credit-notes', { party_id: c.id, document_id: x.id, reason: 'Damaged', lines: [{ source_line_id: t.lines[0].source_line_id, quantity: q }] }));
      await ok(a.owner('POST', `/credit-notes/${cn.id}/post`));
      const f = await get(`/credit-notes/${cn.id}`);
      value += Number(f.total); vat += Number(f.tax_total);
      expect(f.unused).toBe('0');
    }
    expect(value).toBeCloseTo(Number(x.total), 6);
    expect(vat).toBeCloseTo(Number(x.tax_total), 6);
    await fail(a.owner('GET', `/credit-notes/from/${x.id}`), 409, /already credited/);
    expect((await get(`/invoices/${x.id}`)).amount_paid).toBe(x.total);
    expect((await get(`/stock/items/${i.id}`)).on_hand).toBe('7');
    await fail(a.owner('POST', `/invoices/${x.id}/void`, { reason: 'x' }), 409);
    expect(src.quantity).toBe('7');
  });
  it('keeps the credit of a paid invoice for later, refunds it, and can be voided', async () => {
    const c = await customer(); const i = await item(); await stockUp(i.id, '20', '4');
    const x = await sell(c, [line(i, '10')]);
    await receive(c, '100', { allocations: 'oldest' });
    const cn = await ok(a.owner('POST', '/credit-notes', { party_id: c.id, document_id: x.id, reason: 'Back', lines: [{ source_line_id: x.lines[0].id, quantity: '4' }] }));
    await fail(a.owner('POST', `/credit-notes/${cn.id}/refunds`, { amount: '1', method: 'cash' }), 409);
    await ok(a.owner('POST', `/credit-notes/${cn.id}/post`));
    expect(await ledger(cn.id)).toEqual({ receivable: -40, sales_returns: 40, inventory: 16, cogs: -16 });
    expect((await get(`/credit-notes/${cn.id}`)).unused).toBe('40');
    const y = await sell(c, [line(i, '3')]);
    await ok(a.owner('POST', `/credit-notes/${cn.id}/allocations`, { allocations: [{ id: y.id, amount: '30' }] }));
    const r = await ok(a.owner('POST', `/credit-notes/${cn.id}/refunds`, { amount: '10', method: 'cash' }));
    expect((await get(`/credit-notes/${cn.id}`)).unused).toBe('0');
    await fail(a.owner('POST', `/credit-notes/${cn.id}/void`, { reason: 'x' }), 409, /refund/);
    await ok(a.owner('POST', `/credit-notes/refunds/${r.id}/void`, { reason: 'x' }));
    await ok(a.owner('POST', `/credit-notes/${cn.id}/void`, { reason: 'x' }));
    expect(await ledger(cn.id, r.id)).toEqual({});
    expect((await get(`/invoices/${y.id}`)).amount_paid).toBe('0');
    expect((await get(`/stock/items/${i.id}`)).on_hand).toBe('7');
  });
  it('voids a return after the cost of the item moved on', async () => {
    const c = await customer(); const i = await item(); await stockUp(i.id, '10', '4');
    const x = await sell(c, [line(i, '6')]);
    const cn = await ok(a.owner('POST', '/credit-notes', { party_id: c.id, document_id: x.id, reason: 'Back', lines: [{ source_line_id: x.lines[0].id, quantity: '6' }] }));
    await ok(a.owner('POST', `/credit-notes/${cn.id}/post`));
    await stockUp(i.id, '10', '9');
    await ok(a.owner('POST', `/credit-notes/${cn.id}/void`, { reason: 'x' }));
  });
  it('gives a price reduction without goods, and a credit without an invoice', async () => {
    const c = await customer(); const i = await item(); await stockUp(i.id, '10', '4');
    const x = await sell(c, [line(i, '5')]);
    const cn = await ok(a.owner('POST', '/credit-notes', { party_id: c.id, document_id: x.id, reason: 'Late', goods: false, lines: [{ source_line_id: x.lines[0].id, quantity: '1' }] }));
    await ok(a.owner('POST', `/credit-notes/${cn.id}/post`));
    expect(await ledger(cn.id)).toEqual({ receivable: -10, sales_returns: 10 });
    const free = await ok(a.owner('POST', '/credit-notes', { party_id: c.id, reason: 'Old return', lines: [line(i, '2', { unit_price: '8' })] }));
    await ok(a.owner('POST', `/credit-notes/${free.id}/post`));
    expect(await ledger(free.id)).toEqual({ receivable: -16, sales_returns: 16, inventory: 8, cogs: -8 });
    await fail(a.owner('POST', '/credit-notes', { party_id: c.id, document_id: x.id, reason: 'x', lines: [{ source_line_id: x.lines[0].id, quantity: '4.5' }] }), 409, /only 4/);
  });
  it('returns goods to a supplier and takes a lower price without a return', async () => {
    const i = await item();
    const g = await stockUp(i.id, '10', '4');
    const t = await get(`/bills/template?from=goods_receipt&id=${g.id}`);
    const x = await buy(t.lines.map((l: any) => ({ item_id: l.item_id, unit_id: l.unit_id, quantity: l.quantity, unit_price: '4', goods_receipt_item_id: l.goods_receipt_item_id, tax_rate_id: tax5 })), { goods_receipt_id: g.id });
    const sc = await ok(a.owner('POST', '/supplier-credits', { party_id: supplier.id, document_id: x.id, reason: 'Broken', lines: [{ source_line_id: x.lines[0].id, quantity: '3' }] }));
    await ok(a.owner('POST', `/supplier-credits/${sc.id}/post`));
    expect(await ledger(sc.id)).toEqual({ payable: 12.6, tax_payable: -0.6, inventory: -12 });
    const less = await ok(a.owner('POST', '/supplier-credits', { party_id: supplier.id, document_id: x.id, reason: 'Rebate', goods: false, lines: [{ source_line_id: x.lines[0].id, quantity: '2' }] }));
    await ok(a.owner('POST', `/supplier-credits/${less.id}/post`));
    await checkBooks(a.id);
    await ok(a.owner('POST', `/supplier-credits/${less.id}/void`, { reason: 'x' }));
    await ok(a.owner('POST', `/supplier-credits/${sc.id}/void`, { reason: 'x' }));
    expect((await get(`/stock/items/${i.id}`)).on_hand).toBe('10');
    expect((await get(`/bills/${x.id}`)).amount_paid).toBe('0');
  });
});

describe('goods that did not move', () => {
  it('cancels billed goods that never arrived without touching stock', async () => {
    const i = await item();
    const x = await buy([line(i, '10', { unit_price: '4' })]);
    const sc = await ok(a.owner('POST', '/supplier-credits', { party_id: supplier.id, document_id: x.id, reason: 'Not coming', lines: [{ source_line_id: x.lines[0].id, quantity: '4' }] }));
    await ok(a.owner('POST', `/supplier-credits/${sc.id}/post`));
    expect(await ledger(sc.id)).toEqual({ payable: 16, grn_clearing: -16 });
    const t = await get(`/goods-receipts/template?from=bill&id=${x.id}`);
    expect(t.lines[0].quantity).toBe('6');
    const g = await ok(a.owner('POST', '/goods-receipts', { supplier_id: supplier.id, bill_id: x.id, lines: t.lines.map((l: any) => ({ item_id: l.item_id, unit_id: l.unit_id, quantity: l.quantity, unit_cost: l.unit_cost })) }));
    await ok(a.owner('POST', `/goods-receipts/${g.id}/post`));
    expect(await ledger(x.id, sc.id, g.id)).toEqual({ payable: -24, inventory: 24 });
    await ok(a.owner('POST', `/supplier-credits/${sc.id}/void`, { reason: 'x' }));
    expect((await get(`/stock/items/${i.id}`)).on_hand).toBe('6');
  });
  it('takes back only goods that were delivered', async () => {
    const c = await customer(); const i = await item(); await stockUp(i.id, '20', '4');
    const o = await ok(a.owner('POST', '/sales-orders', { customer_id: c.id, lines: [line(i, '10')] }));
    if ((await ok(a.owner('POST', `/sales-orders/${o.id}/submit`))).status !== 'approved') await ok(a.owner('POST', `/approvals/${(await get('/approvals')).find((w: any) => w.document_id === o.id).id}`, { approve: true }));
    const inv = await ok(a.owner('POST', `/invoices/from-order/${o.id}`, {}));
    await ok(a.owner('POST', `/invoices/${inv.id}/submit`));
    const x = await get(`/invoices/${inv.id}`);
    const body = { party_id: c.id, document_id: x.id, reason: 'x', lines: [{ source_line_id: x.lines[0].id, quantity: '2' }] };
    const cn = await ok(a.owner('POST', '/credit-notes', body));
    await fail(a.owner('POST', `/credit-notes/${cn.id}/post`), 409, /nothing was delivered/);
    await ok(a.owner('PATCH', `/credit-notes/${cn.id}`, { ...body, goods: false }));
    await ok(a.owner('POST', `/credit-notes/${cn.id}/post`));
  });
});

describe('cheques and banking', () => {
  it('follows a customer cheque through clearing and bouncing', async () => {
    const c = await customer(); const i = await item(); await stockUp(i.id, '20', '4');
    const x = await sell(c, [line(i, '10')]);
    const p = await receive(c, '100', { method: 'cheque', cheque: { number: '000123', bank_name: 'QNB', due_on: day(0) }, allocations: 'oldest' });
    expect(await ledger(p.id)).toEqual({ receivable: -100, pdc_receivable: 100 });
    const ch = (await get('/cheques?q=000123')).rows[0];
    expect(ch).toMatchObject({ status: 'pending', party: c.name });
    await ok(a.owner('POST', `/cheques/${ch.id}/deposit`, {}));
    await ok(a.owner('POST', `/cheques/${ch.id}/clear`, {}));
    expect(await ledger(p.id, ch.id)).toEqual({ receivable: -100, bank: 100 });
    await fail(a.owner('POST', `/payments-received/${p.id}/void`, { reason: 'x' }), 409, /cleared/);
    await ok(a.owner('POST', `/cheques/${ch.id}/bounce`, { reason: 'No funds' }));
    expect(await ledger(p.id, ch.id)).toEqual({});
    expect((await get(`/invoices/${x.id}`)).amount_paid).toBe('0');
    const later = await receive(c, '50', { method: 'cheque', cheque: { number: '000124', bank_name: 'QNB', due_on: day(20) } });
    const l = (await get('/cheques?q=000124')).rows[0];
    await fail(a.owner('POST', `/cheques/${l.id}/clear`, {}), 409, /dated/);
    await ok(a.owner('POST', `/payments-received/${later.id}/void`, { reason: 'x' }));
    expect((await get('/cheques?q=000124')).rows[0].status).toBe('cancelled');
  });
  it('moves money, matches the bank statement, and protects what is matched', async () => {
    const bank = await ok(a.owner('POST', '/banking', { name: 'Doha Bank', kind: 'bank', bank_name: 'Doha Bank' }));
    const t = await ok(a.owner('POST', '/banking/transfers', { from_id: banks.cash.id, to_id: bank.id, amount: '321.45' }));
    await ok(a.owner('POST', '/banking/transfers', { from_id: banks.cash.id, to_id: bank.id, amount: '50' }));
    await ok(a.owner('POST', '/banking/transfers', { from_id: banks.cash.id, to_id: bank.id, amount: '50' }));
    const rows = [{ date: day(0), description: 'CASH DEPOSIT', amount: '321.45' }, { date: day(0), description: 'DEP', amount: '50' }, { date: day(0), description: 'DEP', amount: '50' }, { date: day(0), description: 'CHARGES', amount: '-12.5' }];
    expect(await ok(a.owner('POST', `/banking/${bank.id}/statement`, { rows }))).toEqual({ added: 4, skipped: 0, matched: 1 });
    expect(await ok(a.owner('POST', `/banking/${bank.id}/statement`, { rows }))).toEqual({ added: 0, skipped: 4, matched: 0 });
    await fail(a.owner('POST', `/banking/transfers/${t.id}/void`, { reason: 'x' }), 409, /matched/);
    const open = (await get(`/banking/${bank.id}/statement?state=open`)).rows;
    const charge = open.find((r: any) => r.amount === '-12.5');
    await fail(a.owner('POST', `/banking/statement/${charge.id}/record`, { account_id: acc.receivable.id }), 400);
    await ok(a.owner('POST', `/banking/statement/${charge.id}/record`, { account_id: acc.general_expense.id }));
    for (const dep of open.filter((r: any) => r.amount === '50')) { const [first] = await get(`/banking/statement/${dep.id}/candidates`); await ok(a.owner('POST', `/banking/statement/${dep.id}/match`, { journal_line_id: first.id })); }
    const s = await get(`/banking/${bank.id}/statement`);
    expect(s.account.balance).toBe('408.95');
    expect(s.account.statement_total).toBe('408.95');
    expect((await get(`/banking/${bank.id}/entries`)).rows[0].balance).toBe('408.95');
    await fail(a.owner('DELETE', `/banking/${bank.id}`), 409);
    await ok(a.owner('POST', `/banking/statement/${charge.id}/unmatch`));
  });
});

describe('expenses, journals and accounts', () => {
  it('records an expense with tax, changes it and voids it', async () => {
    const e = await ok(a.owner('POST', '/expenses', { account_id: acc.rent.id, bank_account_id: banks.cash.id, amount: '105', tax_amount: '5', description: 'Shop rent' }));
    expect(await ledger(e.id)).toEqual({ rent: 100, tax_payable: 5, cash: -105 });
    await ok(a.owner('PATCH', `/expenses/${e.id}`, { account_id: acc.utilities.id, bank_account_id: banks.bank.id, amount: '80', description: 'Power' }));
    expect(await ledger(e.id)).toEqual({ utilities: 80, bank: -80 });
    await fail(a.owner('POST', '/expenses', { account_id: acc.payable.id, bank_account_id: banks.cash.id, amount: '5', description: 'x' }), 400);
    await fail(a.owner('POST', '/expenses', { account_id: acc.rent.id, bank_account_id: banks.cash.id, amount: '5', tax_amount: '5', description: 'x' }), 400);
    await ok(a.owner('POST', `/expenses/${e.id}/void`, { reason: 'x' }));
    expect(await ledger(e.id)).toEqual({});
  });
  it('posts only balanced journals and never touches the accounts of documents', async () => {
    const l = (k: string, debit: string, credit: string) => ({ account_id: acc[k].id, debit, credit });
    await fail(a.owner('POST', '/journals', { memo: 'x', draft: false, lines: [l('rent', '10', '0'), l('cash', '0', '9')] }), 400, /differ by 1/);
    await fail(a.owner('POST', '/journals', { memo: 'x', lines: [l('receivable', '10', '0'), l('cash', '0', '10')] }), 400, /by hand/);
    await fail(a.owner('POST', '/journals', { memo: 'x', lines: [l('rent', '10', '10'), l('cash', '0', '10')] }), 400);
    const d = await ok(a.owner('POST', '/journals', { memo: 'Opening', lines: [l('bank', '5000', '0'), l('opening_equity', '0', '4000')] }));
    await fail(a.owner('POST', `/journals/${d.id}/post`), 400);
    await ok(a.owner('PATCH', `/journals/${d.id}`, { memo: 'Opening', draft: false, lines: [l('bank', '5000', '0'), l('opening_equity', '0', '5000')] }));
    await fail(a.owner('PATCH', `/journals/${d.id}`, { memo: 'x', lines: [l('bank', '1', '0'), l('cash', '0', '1')] }), 409);
    expect(await ledger(d.id)).toEqual({ bank: 5000, opening_equity: -5000 });
    await ok(a.owner('POST', `/journals/${d.id}/void`, { reason: 'x' }));
    await fail(a.owner('POST', `/journals/${d.id}/void`, { reason: 'x' }), 409);
    expect(await ledger(d.id)).toEqual({});
    const inv = (await get('/journals?source=documents')).rows[0];
    await fail(a.owner('POST', `/journals/${inv.id}/void`, { reason: 'x' }), 409, /document/);
  });
  it('protects system accounts and bills cannot post to control accounts', async () => {
    await fail(a.owner('DELETE', `/chart-of-accounts/${acc.cash.id}`), 409);
    await fail(a.owner('PATCH', `/chart-of-accounts/${acc.cash.id}`, { code: '1000', name: 'Cash', type: 'expense' }), 409);
    const x = await ok(a.owner('POST', '/chart-of-accounts', { code: '7777', name: 'Marketing', type: 'expense' }));
    await fail(a.owner('POST', '/chart-of-accounts', { code: '7777', name: 'Again', type: 'expense' }), 409);
    for (const k of ['receivable', 'inventory', 'cash', 'bank', 'payable']) await fail(a.owner('POST', '/bills', { supplier_id: supplier.id, supplier_invoice_number: `H-${k}`, lines: [{ account_id: acc[k].id, description: 'x', quantity: '1', unit_price: '10' }] }), 400);
    const y = await buy([{ account_id: x.id, description: 'Flyers', quantity: '3', unit_price: '15' }]);
    expect(await ledger(y.id)).toEqual({ Marketing: 45, payable: -45 });
    await fail(a.owner('DELETE', `/chart-of-accounts/${x.id}`), 409, /used/);
  });
  it('shows what each person collected and hands cash over', async () => {
    const u = await addUser(a.owner, 'Accountant', 'cashier@books.test');
    const p = (await get('/daily-collections')).people[0];
    const h = await ok(a.owner('POST', '/daily-collections/handovers', { to_user_id: u.id, amount: '10' }));
    await fail(a.owner('POST', `/daily-collections/handovers/${h.id}/accept`), 404);
    await ok(u.call('POST', `/daily-collections/handovers/${h.id}/accept`));
    expect(Number((await get('/daily-collections')).people[0].to_hand_over)).toBeCloseTo(Number(p.to_hand_over) - 10, 4);
    await fail(a.owner('DELETE', `/daily-collections/handovers/${h.id}`), 404);
  });
});

describe('rights and separation', () => {
  it('keeps companies, roles and disabled modules apart', async () => {
    const c = await customer(); const i = await item(); await stockUp(i.id, '10', '4');
    const x = await sell(c, [line(i, '2')]);
    const p = await receive(c, '20', { allocations: 'oldest' });
    for (const path of [`/payments-received/${p.id}`, `/payments-received/${p.id}/pdf`, `/invoices/${x.id}`, `/banking/${banks.cash.id}/entries`, `/credit-notes/from/${x.id}`]) await fail(b.owner('GET', path), 404);
    await fail(b.owner('POST', `/payments-received/${p.id}/void`, { reason: 'x' }), 404);
    await fail(b.owner('POST', '/payments-received', { party_id: c.id, method: 'cash', amount: '5' }), 400);
    const s = await addUser(a.owner, 'Salesman', 'sales@books.test');
    await fail(s.call('GET', `/payments-received/${p.id}`), 403);
    for (const path of ['/journals', '/banking', '/financial-reports/profit-loss', '/period-closing', '/chart-of-accounts']) await fail(s.call('GET', path), 403);
    await fail(client()('GET', '/financial-reports/profit-loss'), 401);
    await ok(a.owner('PUT', '/modules/journals', { state: 'disabled', confirm: true }));
    await fail(a.owner('GET', '/journals'), 404);
    await ok(a.owner('PUT', '/modules/journals', { state: 'enabled', confirm: true }));
  });
  it('sends receipts, credit notes and Excel files', async () => {
    const p = (await get('/payments-received?status=posted')).rows[0];
    const token = (await client()('POST', '/auth/login', { email: a.email, password: 'Own-Secret-2041', token: true })).body.token;
    const raw = (path: string) => fetch(`${process.env.TEST_BASE ?? ''}${path}`, { headers: { authorization: `Bearer ${token}` } });
    const base = `${await app.getUrl()}/api/v1`;
    for (const path of [`/payments-received/${p.id}/pdf`, `/payments-received/${p.id}/pdf?lang=ar`, `/credit-notes/${(await get('/credit-notes')).rows[0].id}/pdf`]) {
      const r = await raw(base + path); expect(r.status).toBe(200);
      const pdf = Buffer.from(await r.arrayBuffer()).toString('latin1');
      expect(pdf.slice(0, 5)).toBe('%PDF-'); expect(pdf).toContain('595.28 841.89');
    }
    for (const path of ['/financial-reports/trial-balance', '/financial-reports/profit-loss', '/financial-reports/balance-sheet', '/financial-reports/cash-flow', '/ageing-reports/receivables', '/sales-reports', '/inventory-reports', `/financial-reports/general-ledger?account_id=${acc.cash.id}`]) {
      const r = await raw(`${base}${path}${path.includes('?') ? '&' : '?'}format=xlsx`); expect(r.status, path).toBe(200); expect(Buffer.from(await r.arrayBuffer()).subarray(0, 2).toString()).toBe('PK');
    }
    for (const k of ['payments_received', 'payments_made', 'credit_notes', 'supplier_credits', 'expenses', 'cheques', 'journals', 'chart_of_accounts']) expect((await raw(`${base}/exports/${k}`)).status, k).toBe(200);
  });
});

describe('three decimals', () => {
  it('keeps thousandths in Kuwaiti dinar, with tax and part returns', async () => {
    const k = await newCompany(await signIn('root@test.local', 'first-Secret-77'), 'Kuwait Co', { currency: 'KWD' });
    const o = await ok(k.owner('GET', '/items/options'));
    const vat = await ok(k.owner('POST', '/company/tax-rates', { name: 'VAT', percent: '7.5' }));
    const i = await ok(k.owner('POST', '/items', { name: 'Tea', category_id: o.categories.find((c: any) => c.name === 'General').id, base_unit_id: o.units.find((u: any) => u.name === 'Piece').id, selling_price: '1.337', purchase_price: '0.455', track_expiry: false, packs: [] }));
    const s = await ok(k.owner('POST', '/suppliers', { name: 'Tea house' }));
    const c = await ok(k.owner('POST', '/customers', { name: 'Diwan', credit_limit: '9999' }));
    const x = await ok(k.owner('POST', '/bills', { supplier_id: s.id, supplier_invoice_number: '1', lines: [{ item_id: i.id, unit_id: i.base_unit_id, quantity: '13', unit_price: '0.455', tax_rate_id: vat.id }] }));
    await ok(k.owner('POST', `/bills/${x.id}/post`, {}));
    const g = await ok(k.owner('POST', '/goods-receipts', { supplier_id: s.id, bill_id: x.id, lines: [{ item_id: i.id, unit_id: i.base_unit_id, quantity: '13', unit_cost: '0.455' }] }));
    await ok(k.owner('POST', `/goods-receipts/${g.id}/post`));
    const inv = await ok(k.owner('POST', '/invoices', { customer_id: c.id, lines: [{ item_id: i.id, unit_id: i.base_unit_id, quantity: '7', discount_percent: '3.3', tax_rate_id: vat.id }] }));
    await ok(k.owner('POST', `/invoices/${inv.id}/submit`));
    const full = await ok(k.owner('GET', `/invoices/${inv.id}`));
    expect(full.status).toBe('posted');
    // 7 x 1.337 = 9.359, less 3.3% = 9.050, tax 7.5% = 0.679
    expect(full.total).toBe('9.729');
    for (const quantity of ['3', '4']) { const cn = await ok(k.owner('POST', '/credit-notes', { party_id: c.id, document_id: inv.id, reason: 'r', lines: [{ source_line_id: full.lines[0].id, quantity }] })); await ok(k.owner('POST', `/credit-notes/${cn.id}/post`)); }
    await fail(k.owner('POST', '/payments-received', { party_id: c.id, method: 'cash', amount: '1.2345' }), 400, /At most 3/);
    await ok(k.owner('POST', '/payments-received', { party_id: c.id, method: 'cash', amount: '1.234' }));
    await checkBooks(k.id);
    await checkReports((path) => ok(k.owner('GET', path)));
  });
});

/** Hundreds of random steps with a fixed seed. Whatever the order, the books must agree after them. */
describe('random work', () => {
  it('keeps the books right through 260 mixed steps', async () => {
    let seed = 20261226;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    const money = (max: number) => (Math.floor(rnd() * max * 100) / 100 + 0.01).toFixed(2);
    const things = await Promise.all([item(), item(), item({ packs: [{ unit_id: units.Carton, factor: '12' }] })]);
    const people = [await customer(), await customer()];
    const done: Record<string, string[]> = { inv: [], bill: [], rec: [], paid: [], cn: [], sc: [], exp: [] };
    const outcome: Record<number, number> = {};
    const go = async (method: string, path: string, body?: object) => { const r = await a.owner(method, path, body); outcome[r.status] = (outcome[r.status] ?? 0) + 1; expect(r.status, `${method} ${path} ${JSON.stringify(r.body)}`).toBeLessThan(500); return r.status < 300 ? r.body : null; };
    const { RateLimiter } = await import('../dist/common/rate-limit.js');
    for (const t of things) await stockUp(t.id, '200', money(9));
    for (let s = 0; s < 260; s++) {
      (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear();
      const who = pick(people); const t = pick(things); const kind = Math.floor(rnd() * 15);
      if (kind <= 2) { const r = await go('POST', '/invoices', { customer_id: who.id, lines: [1, 2].map(() => { const u = pick(things); return line(u, String(1 + Math.floor(rnd() * 9)), { unit_price: money(30), discount_percent: String(Math.floor(rnd() * 15)), tax_rate_id: rnd() < 0.6 ? tax5 : null }); }) }); if (r) { await go('POST', `/invoices/${r.id}/submit`); for (const w of await get('/approvals')) await go('POST', `/approvals/${w.id}`, { approve: true }); done.inv!.push(r.id); } }
      else if (kind === 3) { const r = await go('POST', '/bills', { supplier_id: supplier.id, supplier_invoice_number: `R-${s}`, lines: [line(t, String(5 + Math.floor(rnd() * 20)), { unit_price: money(9), tax_rate_id: rnd() < 0.5 ? tax5 : null })] }); if (r) { await go('POST', `/bills/${r.id}/post`, {}); done.bill!.push(r.id); } }
      else if (kind <= 5) { const cheque = rnd() < 0.3; const r = await go('POST', '/payments-received', { party_id: who.id, method: cheque ? 'cheque' : pick(['cash', 'bank', 'card']), amount: money(300), allocations: rnd() < 0.7 ? 'oldest' : [], draft: rnd() < 0.2, ...(cheque && { cheque: { number: `R${s}`, bank_name: 'QIB', due_on: day(0) } }) }); if (r) done.rec!.push(r.id); }
      else if (kind === 6) { const r = await go('POST', '/payments-made', { party_id: supplier.id, method: pick(['cash', 'bank']), amount: money(150), allocations: 'oldest' }); if (r) done.paid!.push(r.id); }
      else if (kind === 7 && done.inv!.length) { const from = await go('GET', `/credit-notes/from/${pick(done.inv!)}`); if (from) { const r = await go('POST', '/credit-notes', { party_id: from.party.id, document_id: from.document_id, reason: 'r', goods: rnd() < 0.8, lines: from.lines.filter(() => rnd() < 0.8).map((l: any) => ({ source_line_id: l.source_line_id, quantity: String(1 + Math.floor(rnd() * Number(l.quantity))) })) }); if (r) { await go('POST', `/credit-notes/${r.id}/post`); done.cn!.push(r.id); } } }
      else if (kind === 8 && done.bill!.length) { const from = await go('GET', `/supplier-credits/from/${pick(done.bill!)}`); if (from) { const r = await go('POST', '/supplier-credits', { party_id: from.party.id, document_id: from.document_id, reason: 'r', goods: rnd() < 0.7, lines: from.lines.map((l: any) => ({ source_line_id: l.source_line_id, quantity: String(1 + Math.floor(rnd() * Number(l.quantity))) })) }); if (r) { await go('POST', `/supplier-credits/${r.id}/post`); done.sc!.push(r.id); } } }
      else if (kind === 9) { const r = await go('POST', '/expenses', { account_id: pick([acc.rent, acc.salaries, acc.utilities]).id, bank_account_id: pick([banks.cash, banks.bank]).id, amount: money(80), tax_amount: rnd() < 0.3 ? '0.01' : '0', description: 'r' }); if (r) done.exp!.push(r.id); }
      else if (kind === 10) { const [k, path] = pick([['rec', 'payments-received'], ['paid', 'payments-made'], ['cn', 'credit-notes'], ['sc', 'supplier-credits'], ['exp', 'expenses'], ['inv', 'invoices'], ['bill', 'bills']]) as [string, string]; if (done[k]!.length) await go('POST', `/${path}/${pick(done[k]!)}/void`, { reason: 'r' }); }
      else if (kind === 11) { const [k, path] = pick([['rec', 'payments-received'], ['cn', 'credit-notes'], ['paid', 'payments-made'], ['sc', 'supplier-credits']]) as [string, string]; if (done[k]!.length) await go('POST', `/${path}/${pick(done[k]!)}/refunds`, { amount: money(20), method: 'cash' }); }
      else if (kind === 12 && done.rec!.length) await go('POST', `/payments-received/${pick(done.rec!)}/${pick(['post', 'allocations'])}`, { allocations: 'oldest' }).catch((e) => { throw e; });
      else if (kind === 13) { const open = (await get('/cheques?status=open')).rows; if (open.length) await go('POST', `/cheques/${pick<any>(open).id}/${pick(['clear', 'bounce', 'clear'])}`, {}); }
      else if (kind === 14 && done.cn!.length) await go('POST', `/credit-notes/${pick(done.cn!)}/allocations`, { allocations: 'oldest' });
      if (s % 20 === 19) await checkBooks(a.id);
    }
    expect(outcome[500]).toBeUndefined();
    expect((outcome[201] ?? 0) + (outcome[200] ?? 0)).toBeGreaterThan(150);
  }, 180_000);
});

describe('closing', () => {
  it('counts the cash, posts the difference and locks the day', async () => {
    const pre = await get('/day-closing/preview');
    const counts = pre.cash.map((x: any) => ({ bank_account_id: x.id, counted: '0' }));
    const cash = pre.cash.find((x: any) => x.name === 'Cash');
    const expected = Number(cash.expected);
    if (expected < 0) { await ok(a.owner('POST', '/banking/transfers', { from_id: banks.bank.id, to_id: banks.cash.id, amount: (1000 - expected).toFixed(2) })); }
    const now = await get('/day-closing/preview');
    const c1 = now.cash.map((x: any) => ({ bank_account_id: x.id, counted: x.name === 'Cash' ? (Number(x.expected) - 2.5).toFixed(2) : x.expected }));
    await fail(a.owner('POST', '/day-closing', { counts: c1 }), 400, /why/);
    await fail(a.owner('POST', '/day-closing', { counts: counts.slice(1) }), 400);
    const c = await ok(a.owner('POST', '/day-closing', { counts: c1, reason: 'Change given' }));
    expect(await ledger(c.id)).toEqual({ cash: -2.5, cash_difference: 2.5 });
    const row = (await get('/day-closing')).rows[0];
    expect(Number(row.difference)).toBeCloseTo(-2.5, 6);
    await fail(a.owner('POST', '/day-closing', { counts: c1 }), 409, /already closed/);
    await fail(a.owner('POST', '/payments-received', { party_id: shop.id, method: 'cash', amount: '5', payment_date: day(0) }), 409, /is closed/);
    await fail(a.owner('POST', '/expenses', { account_id: acc.rent.id, bank_account_id: banks.cash.id, amount: '5', description: 'x', expense_date: day(-1) }), 409, /is closed/);
    const next = await receive(shop, '5');
    expect((await get(`/payments-received/${next.id}`)).payment_date.slice(0, 10)).toBe(day(1));
    await ok(a.owner('POST', `/day-closing/${row.id}/reopen`, { reason: 'Forgot one' }));
    expect(await ledger(c.id)).toEqual({});
    await receive(shop, '5', { payment_date: day(0) });
  });
  it('locks a month and everything before it', async () => {
    const last = new Date(); last.setUTCDate(0);
    const month = last.toISOString().slice(0, 7);
    await fail(a.owner('POST', '/period-closing/lock', { month: day(0).slice(0, 7) }), 409, /over/);
    await get(`/period-closing/checks?month=${month}`);
    await ok(a.owner('POST', '/period-closing/lock', { month }));
    await fail(a.owner('POST', '/journals', { memo: 'x', draft: false, journal_date: `${month}-10`, lines: [{ account_id: acc.rent.id, debit: '1' }, { account_id: acc.cash.id, credit: '1' }] }), 409, /locked/);
    await fail(a.owner('POST', '/expenses', { account_id: acc.rent.id, bank_account_id: banks.cash.id, amount: '5', description: 'x', expense_date: '2020-01-01' }), 409, /locked/);
    await ok(a.owner('POST', '/period-closing/unlock', { month, reason: 'Late bill' }));
    await ok(a.owner('POST', '/expenses', { account_id: acc.rent.id, bank_account_id: banks.cash.id, amount: '5', description: 'x', expense_date: `${month}-10` }));
  });
  it('works out the financial year, and profit of earlier years', async () => {
    const old = async () => Number((await get(`/financial-reports/balance-sheet?to=${day(1)}`)).equity.find((e: any) => e.name === 'Profit of earlier years')?.amount ?? 0);
    const before = await old();
    const year = (await get('/financial-reports/profit-loss')).net_profit;
    await ok(a.owner('POST', '/journals', { memo: 'Old profit', draft: false, journal_date: '2024-06-01', lines: [{ account_id: acc.bank.id, debit: '700' }, { account_id: acc.other_income.id, credit: '700' }] }));
    expect((await old()) - before).toBeCloseTo(700, 4);
    expect((await get('/financial-reports/profit-loss')).net_profit).toBe(year);
  });
});

describe('sales performance', () => {
  it('counts sales for the chosen salesperson, against targets and the month before', async () => {
    const [u1, u2] = [await addUser(a.owner, 'Salesman', 'ali@books.test'), await addUser(a.owner, 'Salesman', 'sara@books.test')];
    const [ali, aliId, saraId] = [u1.call, u1.id, u2.id];
    const c = await customer({ salesman_id: aliId });
    const i = await item(); await stockUp(i.id, '1000', '4');
    const first = `${day(0).slice(0, 7)}-01`;
    const past = new Date(first); past.setUTCDate(0);
    const month = day(0).slice(0, 7); const before = past.toISOString().slice(0, 7);
    // The month before: 200 on its first day, which counts in the comparison whatever day today is.
    await sell(c, [line(i, '20')], { doc_date: `${before}-01` });
    const inv = await sell(c, [line(i, '30', { tax_rate_id: tax5 })]);
    expect([inv.salesman, inv.salesman_id]).toEqual([expect.any(String), aliId]);
    await sell(c, [line(i, '5')], { salesman_id: saraId });
    const back = await ok(a.owner('POST', '/credit-notes', { party_id: c.id, document_id: inv.id, reason: 'Damaged', lines: [{ source_line_id: inv.lines[0].id, quantity: '3' }] }));
    if ((await get(`/credit-notes/${back.id}`)).status === 'draft') await ok(a.owner('POST', `/credit-notes/${back.id}/post`));
    const r = await get('/sales-performance');
    const of = (x: any, u: string) => x.rows.find((y: any) => y.id === u);
    expect(Number(of(r, aliId).sales)).toBe(270);
    expect(Number(of(r, aliId).previous)).toBe(200);
    expect(Number(of(r, aliId).change_percent)).toBe(35);
    expect(Number(of(r, aliId).profit)).toBe(162);
    expect(Number(of(r, saraId).sales)).toBe(50);
    expect([of(r, saraId).change_percent, of(r, saraId).target]).toEqual([null, null]);
    // Targets.
    await fail(a.owner('PUT', '/sales-performance/targets', { month, rows: [{ user_id: '00000000-0000-4000-8000-000000000000', amount: '5' }] }), 400);
    await ok(a.owner('PUT', '/sales-performance/targets', { month, months: 3, rows: [{ user_id: aliId, amount: '400' }, { user_id: saraId, amount: '100' }] }));
    const t = await get('/sales-performance');
    expect([of(t, aliId).achieved_percent, of(t, aliId).left, of(t, saraId).achieved_percent].map(Number)).toEqual([67.5, 130, 50]);
    expect(Number(t.totals.target)).toBe(500);
    await ok(a.owner('PUT', '/sales-performance/targets', { month, rows: [{ user_id: saraId, amount: null }] }));
    expect((await get(`/sales-performance/targets?month=${month}`)).rows.find((x: any) => x.user_id === saraId).amount).toBeNull();
    // The person's page, and only their own for a salesman.
    const one = await ok(ali('GET', `/sales-performance/people/${aliId}`));
    expect(one.months).toHaveLength(12);
    expect(one.months.slice(-2).map((m: any) => Number(m.sales))).toEqual([200, 270]);
    expect([one.now.profit, one.cost]).toEqual([undefined, false]);
    expect((await ok(ali('GET', '/sales-performance'))).rows.map((x: any) => x.id)).toEqual([aliId]);
    await fail(ali('GET', `/sales-performance/people/${saraId}`), 404);
    await fail(ali('PUT', '/sales-performance/targets', { month, rows: [{ user_id: aliId, amount: '1' }] }), 403);
    // Payments count for the salesperson of the customer, or the one chosen.
    await receive(c, '40'); const p = await receive(c, '25', { salesman_id: saraId });
    expect((await get(`/payments-received/${p.id}`)).salesman_id).toBe(saraId);
    const paid = await get('/sales-performance');
    expect([of(paid, aliId).collected, of(paid, saraId).collected].map(Number)).toEqual([40, 25]);
    // Someone else made the sale after all.
    await ok(a.owner('PATCH', `/invoices/${inv.id}/posted`, { salesman_id: saraId }));
    expect(Number(of(await get('/sales-performance'), saraId).sales)).toBe(320);
    await fail(a.owner('POST', '/quotations', { customer_id: c.id, salesman_id: '00000000-0000-4000-8000-000000000000', lines: [line(i, '1')] }), 400, /salesperson/);
    // Every figure agrees with the sales report, and all of it with the documents.
    const report = await get('/sales-reports?by=salesman');
    const now = await get('/sales-performance');
    for (const x of report.rows) expect(Number(of(now, x.id).sales), x.name).toBeCloseTo(Number(x.net), 4);
    expect(Number(now.totals.sales)).toBeCloseTo(Number(report.totals.net), 4);
    expect(Number(now.totals.profit)).toBeCloseTo(Number(report.totals.profit), 2);
    const [docs] = await sql(`SELECT (SELECT coalesce(sum(subtotal - discount_total), 0) FROM invoices WHERE status='posted' AND doc_date >= $1::date AND doc_date <= $2::date)::float - (SELECT coalesce(sum(subtotal - discount_total), 0) FROM credit_notes WHERE status='posted' AND doc_date >= $1::date AND doc_date <= $2::date)::float AS v`, [first, day(0)]);
    expect(Number(now.totals.sales)).toBeCloseTo(docs.v, 4);
  });
  it('gives the state and balance of an invoice', async () => {
    const c = await customer(); const i = await item(); await stockUp(i.id, '10', '4');
    const x = await sell(c, [line(i, '10')], { doc_date: day(-5), due_date: day(-2) }).catch(() => sell(c, [line(i, '10')]));
    const y = await get(`/invoices/${x.id}`);
    expect([y.balance, y.state].map(String)).toEqual(['100', y.days_left < 0 ? 'overdue' : 'unpaid']);
    await receive(c, '100', { allocations: 'oldest' });
    const row = (await get(`/invoices?customer_id=${c.id}`)).rows[0];
    expect([Number(row.balance), row.state]).toEqual([0, 'paid']);
    expect(Number((await get(`/customers/${c.id}`)).credit.net)).toBe(0);
  });
});

describe('figures shown while someone types', () => {
  it('previews a payment, a credit and a journal exactly as they are saved', async () => {
    const c = await customer(); const i = await item();
    await stockUp(i.id, '100', '4');
    const x = await sell(c, [line(i, '7', { tax_rate_id: tax5, discount_percent: '3.5' })]);
    const y = await sell(c, [line(i, '5')]);
    const ask = { party_id: c.id, amount: '90', allocations: 'oldest' };
    const shown = await ok(a.owner('POST', '/payments-received/spread', ask));
    const saved = await ok(a.owner('POST', '/payments-received', { ...ask, method: 'cash' }));
    const one = await get(`/payments-received/${saved.id}`);
    expect(Number(shown.left)).toBe(Number(one.unused));
    const part = (rows: any[]) => rows.map((r) => [r.id, Number(r.paid ?? r.amount)]).filter(([, v]) => v).sort();
    expect(part(shown.rows)).toEqual(part(one.allocations.map((r: any) => ({ id: r.document_id ?? r.id, amount: r.amount }))));
    expect(part(shown.rows).reduce((s, [, v]) => s + (v as number), 0)).toBeCloseTo(90 - Number(shown.left), 6);
    // Another customer's invoice, and more than is open, are marked in the preview as well.
    expect((await ok(a.owner('POST', '/payments-received/spread', { party_id: shop.id, amount: '5', allocations: [{ id: y.id, amount: '5' }] }))).over).toEqual([y.id]);
    expect((await ok(a.owner('POST', '/payments-received/spread', { party_id: c.id, amount: '500', allocations: [{ id: y.id, amount: '50.01' }] }))).over).toEqual([y.id]);

    const from = await get(`/credit-notes/from/${x.id}`);
    const body = { party_id: c.id, document_id: x.id, reason: 'Returned', lines: from.lines.map((l: any) => ({ source_line_id: l.source_line_id, item_id: l.item_id, unit_id: l.unit_id, quantity: '3', unit_price: l.unit_price })) };
    const calc = await ok(a.owner('POST', '/credit-notes/calculate', body));
    const note = await get(`/credit-notes/${(await ok(a.owner('POST', '/credit-notes', body))).id}`);
    for (const k of ['subtotal', 'discount_total', 'tax_total', 'total']) expect(Number(calc[k]), k).toBe(Number(note[k]));

    expect(await ok(a.owner('POST', '/journals/check', { lines: [{ debit: '0.1', credit: '0' }, { debit: '0.2', credit: '0' }, { debit: '0', credit: '0.3' }] }))).toMatchObject({ balanced: true });
    const off = await ok(a.owner('POST', '/journals/check', { lines: [{ debit: '10', credit: '0' }, { debit: '0', credit: '9.99' }] }));
    expect([Number(off.difference), off.balanced]).toEqual([0.01, false]);
  });
  it('counts a payment for the seller of the invoice when nobody was chosen', async () => {
    const c = await customer(); const i = await item(); await stockUp(i.id, '5', '4');
    const seller = await addUser(a.owner, 'Sales Manager', 'payseller@books.test');
    const x = await sell(c, [line(i, '2')], { salesman_id: seller.id });
    expect((await get(`/payments-received/${(await receive(c, '20', { allocations: [{ id: x.id, amount: '20' }] })).id}`)).salesman_id).toBe(seller.id);
    expect((await get('/sales-performance/targets?month=' + day(0).slice(0, 7))).rows.length).toBeGreaterThan(1);
  });
  it('reads money in and money out columns of a bank statement', async () => {
    const bank = await ok(a.owner('POST', '/banking', { name: 'Two columns', kind: 'bank' }));
    await ok(a.owner('POST', `/banking/${bank.id}/statement`, { rows: [{ date: day(0), description: 'IN', money_in: '100.25' }, { date: day(0), description: 'OUT', money_out: '40' }] }));
    const s = await get(`/banking/${bank.id}/statement?sort=amount`);
    expect(s.rows.map((r: any) => Number(r.amount))).toEqual([-40, 100.25]);
    expect(Number(s.account.statement_total)).toBe(60.25);
    await fail(a.owner('POST', `/banking/${bank.id}/statement`, { rows: [{ date: day(0), description: 'NOTHING' }] }), 400);
  });
  it('searches and sorts reports, with totals of what was found', async () => {
    const c = await customer({ name: 'Zebra Findable' }); const i = await item({ name: 'Findable thing' });
    await stockUp(i.id, '9', '4');
    await sell(c, [line(i, '2')]);
    const age = await get('/ageing-reports/receivables?q=zebra%20find');
    expect([age.rows.length, Number(age.totals.balance)]).toEqual([1, 20]);
    const up = (await get('/ageing-reports/receivables?sort=balance')).rows.map((r: any) => Number(r.balance));
    expect(up).toEqual([...up].sort((p, q) => p - q));
    const sales = await get('/sales-reports?by=item&q=findable');
    expect([Number(sales.totals.net), Number(sales.totals.profit)]).toEqual([20, 12]);
    const stock = await get('/inventory-reports?q=findable&sort=-stock_value');
    expect([stock.total, Number(stock.rows[0].on_hand), Number(stock.value)]).toEqual([1, 7, 28]);
    const names = (await get('/chart-of-accounts?type=income&sort=-code')).map((r: any) => r.code);
    expect(names).toEqual([...names].sort().reverse());
  });
});

describe('another currency for the company', () => {
  it('converts everything that was done here, and work goes on', async () => {
    await moveTo(a, 'KWD', '0.08437');
    await moveTo(a, 'AED', '11.9633');
  }, 120_000);
});
