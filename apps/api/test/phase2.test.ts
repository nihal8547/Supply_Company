import type { NestExpressApplication } from '@nestjs/platform-express';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addUser, asApi, client, newCompany, signIn, start, type Call } from './client.js';

let app: NestExpressApplication;
let a: Awaited<ReturnType<typeof newCompany>>;
let b: typeof a;
let sales: Awaited<ReturnType<typeof addUser>>;
let units: Record<string, string>;
let general: string;
let cup: any;
let box: any;
let shop: any;

const ok = async (p: Promise<{ status: number; body: any }>) => {
  const r = await p;
  if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const item = (call: Call, over: object = {}) => ok(call('POST', '/items', { name: 'Cup 500ml', category_id: general, base_unit_id: units.Piece, selling_price: '1.50', purchase_price: '1', track_expiry: false, ...over }));
const doc = (customer: string, lines: object[], over: object = {}) => ({ customer_id: customer, lines, ...over });
const line = (i: any, quantity = '10', over: object = {}) => ({ item_id: i.id, unit_id: units.Piece, quantity, ...over });
const ledger = async (id: string, companyId = a.id) => {
  let rows: any[] = [];
  await asApi(companyId, async (db) => { rows = (await db.query("SELECT a.system_key AS k, sum(l.debit-l.credit)::float AS v FROM journal_lines l JOIN journals j ON j.id=l.journal_id JOIN accounts a ON a.id=l.account_id WHERE j.source_id=$1 GROUP BY 1", [id])).rows; });
  return Object.fromEntries(rows.map((r) => [r.k, r.v]));
};

beforeAll(async () => {
  app = await start();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Sales Co');
  b = await newCompany(root, 'Other Co');
  sales = await addUser(a.owner, 'Salesman', 'man@salesco.test');
  const o = await ok(a.owner('GET', '/items/options'));
  units = Object.fromEntries(o.units.map((u: any) => [u.name, u.id]));
  general = o.categories.find((c: any) => c.name === 'General').id;
  cup = await item(a.owner, { sku: 'CUP-500', name_ar: 'كوب', barcodes: [{ barcode: '6290001' }, { barcode: '6290002', unit_id: units.Carton }], packs: [{ unit_id: units.Carton, factor: '24', selling_price: '33' }] });
  box = await item(a.owner, { name: 'Box 1L', selling_price: '4', purchase_price: '3' });
  shop = await ok(a.owner('POST', '/customers', { name: 'Al Noor Trading', credit_limit: '1000', payment_terms_days: 30 }));
});
// These tests save far faster than a person. The limits themselves are tested in phase1.test.ts.
beforeEach(async () => {
  const { RateLimiter } = await import('../dist/common/rate-limit.js');
  (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear();
});
afterAll(() => app.close());

describe('items', () => {
  it('requires both prices above zero, name, unit and category, and unique codes', async () => {
    const base = { name: 'X', category_id: general, base_unit_id: units.Piece, selling_price: '1', purchase_price: '1', track_expiry: false };
    for (const bad of [{ selling_price: '0' }, { purchase_price: undefined }, { purchase_price: '-1' }, { name: ' ' }, { base_unit_id: undefined }, { category_id: undefined }]) expect((await a.owner('POST', '/items', { ...base, ...bad })).status, JSON.stringify(bad)).toBe(400);
    expect((await a.owner('POST', '/items', { ...base, sku: 'CUP-500' })).status).toBe(409);
    expect((await a.owner('POST', '/items', base)).body.sku).toMatch(/^ITM-/);
  });
  it('finds the item and pack behind a barcode, and makes valid new barcodes', async () => {
    expect((await ok(a.owner('GET', '/items/barcode/6290002'))).unit_id).toBe(units.Carton);
    expect((await a.owner('GET', '/items/barcode/999')).status).toBe(404);
    const { barcode } = await ok(a.owner('POST', `/items/${box.id}/barcode`));
    expect(barcode).toMatch(/^20\d{11}$/);
    expect([...barcode].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0) % 10).toBe(0);
  });
  it('hides cost from people without the right', async () => {
    for (const p of ['/items', `/items/${cup.id}`, '/items/barcode/6290001']) expect(JSON.stringify((await sales.call('GET', p)).body), p).not.toMatch(/purchase_price|average_cost/);
  });
  it('leaves other fields alone when only one is changed', async () => {
    await ok(a.owner('PATCH', '/company', { cr_number: '777', address: 'Doha' }));
    await ok(a.owner('PATCH', '/company', { phone: '5' }));
    expect((await ok(a.owner('GET', '/company'))).company).toMatchObject({ cr_number: '777', address: 'Doha', phone: '5' });
  });
});

describe('prices', () => {
  const calc = async (customer_id: string | null, lines: object[], call = a.owner) => ok(call('POST', '/quotations/calculate', { customer_id, lines }));
  it('follows customer list, then group list, then pack price, then item price', async () => {
    const list = (name: string, price: string, min = '1', over: object = {}) => ok(a.owner('POST', '/price-lists', { name, items: [{ item_id: cup.id, unit_id: units.Piece, min_quantity: min, price }], ...over }));
    const own = await list('Own', '1.20', '100');
    const forGroup = await list('Group', '1.30');
    const old = await list('Old', '0.50', '1', { valid_to: '2020-01-01' });
    const group = await ok(a.owner('POST', '/customers/groups', { name: 'Shops', price_list_id: forGroup.id }));
    const c = await ok(a.owner('POST', '/customers', { name: 'Priced', price_list_id: own.id, group_id: group.id }));
    const c2 = await ok(a.owner('POST', '/customers', { name: 'Expired list', price_list_id: old.id }));
    expect((await calc(c.id, [line(cup, '100')])).lines[0].unit_price).toBe('1.2');
    expect((await calc(c.id, [line(cup, '99')])).lines[0].unit_price).toBe('1.3');
    expect((await calc(c2.id, [line(cup)])).lines[0].unit_price).toBe('1.5');
    expect((await calc(null, [line(cup, '2', { unit_id: units.Carton })])).lines[0]).toMatchObject({ unit_price: '33', unit_factor: '24', line_total: '66' });
    expect((await a.owner('POST', '/quotations/calculate', { lines: [line(box, '1', { unit_id: units.Carton })] })).status).toBe(400);
  });
  it('does not use up the save limit while someone types', async () => {
    for (let i = 0; i < 65; i++) await calc(null, [line(cup)]);
    expect((await a.owner('PATCH', '/company', { phone: '6' })).status).toBe(200);
  });
  it('rounds each line and keeps totals exact', async () => {
    const r = await calc(null, [line(cup, '3', { unit_price: '0.335', discount_percent: '10' }), line(box, '1', { discount_percent: '33.33' })]);
    expect(r.lines.map((l: any) => l.line_total)).toEqual(['0.91', '2.67']); // 1.005 -> 1.01 -> 0.909
    expect(r).toMatchObject({ subtotal: '5.01', discount_total: '1.43', total: '3.58', below_cost: true });
    expect(await calc(null, [line(cup)], sales.call)).not.toHaveProperty('margin_percent');
  });
});

describe('enquiry to invoice', () => {
  it('goes all the way by hand, and posts to the ledger once', async () => {
    const o = a.owner;
    const e = await ok(o('POST', '/enquiries', { customer_id: shop.id, subject: '20 cups', items: [{ item_id: cup.id, unit_id: units.Piece, description: 'Cup', quantity: '20' }] }));
    const q = await ok(o('POST', '/quotations', doc(shop.id, [line(cup, '20'), line(box, '5')], { enquiry_id: e.id })));
    expect(q).toMatchObject({ status: 'draft', total: '50' });
    expect((await ok(o('GET', `/enquiries/${e.id}`))).status).toBe('quoted');
    expect((await ok(o('POST', `/quotations/${q.id}/submit`))).status).toBe('pending_approval');
    expect((await o('POST', `/sales-orders/from-quotation/${q.id}`)).status).toBe(409);
    const waiting = (await ok(o('GET', '/approvals'))).find((x: any) => x.document_id === q.id);
    expect(waiting).toMatchObject({ reason: 'Auto approval is off', can_decide: true });
    await ok(o('POST', `/approvals/${waiting.id}`, { approve: true }));
    expect((await o('POST', `/approvals/${waiting.id}`, { approve: true })).status).toBe(409);
    await ok(o('POST', `/quotations/${q.id}/status`, { status: 'sent' }));
    expect((await o('PATCH', `/quotations/${q.id}`, doc(shop.id, [line(cup)]))).status).toBe(409);

    const both = await Promise.all([o('POST', `/sales-orders/from-quotation/${q.id}`), o('POST', `/sales-orders/from-quotation/${q.id}`)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const so = both.find((r) => r.status === 201)!.body;
    expect((await ok(o('GET', `/enquiries/${e.id}`))).status).toBe('won');
    await ok(o('POST', `/sales-orders/${so.id}/submit`));
    const approve = async () => { const ap = (await ok(o('GET', '/approvals'))).find((x: any) => x.document_id === so.id); await ok(o('POST', `/approvals/${ap.id}`, { approve: true })); };
    await approve();
    // Changing an approved order takes its approval away.
    await ok(o('POST', `/sales-orders/${so.id}/status`, { status: 'draft' }));
    expect((await o('POST', `/invoices/from-order/${so.id}`)).status).toBe(409);
    await ok(o('POST', `/sales-orders/${so.id}/submit`));
    await approve();

    const first = await ok(o('POST', `/invoices/from-order/${so.id}`));
    expect((await o('POST', `/sales-orders/${so.id}/status`, { status: 'draft' })).status).toBe(409);
    const full = await ok(o('GET', `/invoices/${first.id}`));
    const part = full.lines.map((l: any) => ({ item_id: l.item_id, unit_id: l.unit_id, quantity: l.sku === 'CUP-500' ? '15' : l.quantity, unit_price: l.unit_price, sales_order_item_id: l.sales_order_item_id }));
    await ok(o('PATCH', `/invoices/${first.id}`, doc(shop.id, part)));
    expect((await o('PATCH', `/invoices/${first.id}`, doc(shop.id, [{ ...part[0], quantity: '21' }]))).status).toBe(409);
    expect((await ok(o('POST', `/invoices/${first.id}/submit`))).status).toBe('posted');
    expect((await o('POST', `/invoices/${first.id}/submit`)).status).toBe(409);
    expect(await ledger(first.id)).toEqual({ receivable: 42.5, sales: -42.5 });

    const second = await ok(o('POST', `/invoices/from-order/${so.id}`));
    expect((await ok(o('GET', `/invoices/${second.id}`))).lines.map((l: any) => Number(l.quantity))).toEqual([5]);
    expect((await ok(o('GET', `/sales-orders/${so.id}`))).status).toBe('invoiced');
    expect((await o('POST', `/invoices/from-order/${so.id}`)).status).toBe(409);

    expect((await o('DELETE', `/invoices/${first.id}`)).status).toBe(409);
    await ok(o('POST', `/invoices/${first.id}/void`, { reason: 'Wrong address' }));
    expect(await ledger(first.id)).toEqual({ receivable: 0, sales: 0 });
    expect((await o('POST', `/invoices/${first.id}/void`, { reason: 'again' })).status).toBe(409);
    expect((await ok(o('GET', `/sales-orders/${so.id}`))).status).toBe('approved');
    const st = await ok(o('GET', `/customers/${shop.id}/statement`));
    expect(st.closing).toBe('0');
  });

  it('makes a new version instead of changing a sent quotation', async () => {
    const q = await ok(a.owner('POST', '/quotations', doc(shop.id, [line(cup)])));
    await ok(a.owner('POST', `/quotations/${q.id}/submit`));
    const ap = (await ok(a.owner('GET', '/approvals'))).find((x: any) => x.document_id === q.id);
    expect((await a.owner('POST', `/approvals/${ap.id}`, { approve: false })).status).toBe(400);
    await ok(a.owner('POST', `/approvals/${ap.id}`, { approve: false, note: 'Too cheap' }));
    expect((await ok(a.owner('GET', `/quotations/${q.id}`)))).toMatchObject({ status: 'draft', approval: { status: 'rejected', note: 'Too cheap' } });
    await ok(a.owner('POST', `/quotations/${q.id}/submit`));
    const again = (await ok(a.owner('GET', '/approvals'))).find((x: any) => x.document_id === q.id);
    await ok(a.owner('POST', `/approvals/${again.id}`, { approve: true }));
    const v2 = await ok(a.owner('POST', `/quotations/${q.id}/revise`));
    expect(v2.number).toBe(`${q.number}-R2`);
    expect((await ok(a.owner('GET', `/quotations/${q.id}`))).status).toBe('cancelled');
    expect((await ok(a.owner('GET', `/quotations/${v2.id}`))).lines).toHaveLength(1);
  });
});

describe('approval and credit', () => {
  it('approves by rule only when switched on, and never over the credit limit or below cost', async () => {
    const o = a.owner;
    await ok(o('POST', '/approval-rules', { name: 'Under 500', document_type: 'sales_order', outcome: 'auto_approve', conditions: [{ field: 'amount', operator: 'below', value: '500' }] }));
    await ok(o('PUT', '/approval-rules/switches', { sales_order: true }));
    const c = await ok(o('POST', '/customers', { name: 'Limited', credit_limit: '100' }));
    const order = async (lines: object[]) => { const s = await ok(o('POST', '/sales-orders', doc(c.id, lines))); return { ...s, ...(await ok(o('POST', `/sales-orders/${s.id}/submit`))) }; };
    const one = await order([line(box, '20')]);
    expect(one).toMatchObject({ status: 'approved', reason: 'Rule “Under 500”' });
    expect(await order([line(box, '10')])).toMatchObject({ status: 'pending_approval', reason: 'Over the credit limit' });
    const inv = await ok(o('POST', `/invoices/from-order/${one.id}`));
    expect((await ok(o('POST', `/invoices/${inv.id}/submit`))).status).toBe('posted');
    const direct = await ok(o('POST', '/invoices', doc(c.id, [line(box, '10')])));
    expect(await ok(o('POST', `/invoices/${direct.id}/submit`))).toMatchObject({ status: 'pending_approval', reason: 'Over the credit limit' });
    expect(await ledger(direct.id)).toEqual({});
    const rich = await ok(o('POST', '/customers', { name: 'Rich', credit_limit: '99999' }));
    const cheap = await ok(o('POST', '/sales-orders', doc(rich.id, [line(box, '1', { unit_price: '2' })])));
    expect((await ok(o('POST', `/sales-orders/${cheap.id}/submit`))).reason).toBe('Priced below cost');
  });
  it('respects the approval limit of a role', async () => {
    const m = await addUser(a.owner, 'Sales Manager', 'mgr@salesco.test');
    const role = (await ok(a.owner('GET', '/roles'))).roles.find((r: any) => r.id === m.roleId);
    await ok(a.owner('PATCH', `/roles/${m.roleId}`, { name: role.name, description: role.description, permissions: role.permissions, own_records_only: false, can_see_cost: true, approve_limit: '50', branch_ids: [] }));
    const q = await ok(a.owner('POST', '/quotations', doc(shop.id, [line(box, '20')])));
    await ok(a.owner('POST', `/quotations/${q.id}/submit`));
    const ap = (await ok(m.call('GET', '/approvals'))).find((x: any) => x.document_id === q.id);
    expect(ap.can_decide).toBe(false);
    expect((await m.call('POST', `/approvals/${ap.id}`, { approve: true })).status).toBe(403);
    expect((await sales.call('POST', `/approvals/${ap.id}`, { approve: true })).status).toBe(403);
  });
});

describe('who sees what', () => {
  it('keeps a salesman to own customers and documents, without cost', async () => {
    const s = sales.call;
    expect((await ok(s('GET', '/customers'))).rows).toEqual([]);
    expect((await s('GET', `/customers/${shop.id}`)).status).toBe(404);
    expect((await s('POST', '/quotations', doc(shop.id, [line(cup)]))).status).toBe(400);
    const mine = await ok(s('POST', '/customers', { name: 'My shop', credit_limit: '50000' }));
    expect(mine).toMatchObject({ credit_limit: '0', salesman_id: sales.id });
    const q = await ok(s('POST', '/quotations', doc(mine.id, [line(cup)])));
    expect(q).not.toHaveProperty('margin_percent');
    expect(JSON.stringify(await ok(s('GET', `/quotations/${q.id}`)))).not.toMatch(/unit_cost|margin_percent/);
    expect((await ok(s('GET', '/quotations'))).total).toBe(1);
    const other = (await ok(a.owner('GET', '/quotations'))).rows.find((r: any) => r.id !== q.id);
    for (const p of ['', '/pdf']) expect((await s('GET', `/quotations/${other.id}${p}`)).status).toBe(404);
    expect((await s('POST', '/invoices', doc(mine.id, [line(cup)]))).status).toBe(403);
  });
  it('keeps companies apart, documents included', async () => {
    const q = (await ok(a.owner('GET', '/quotations'))).rows[0];
    const c = await ok(b.owner('POST', '/customers', { name: 'B customer' }));
    for (const [m, p, body] of [['GET', `/quotations/${q.id}`], ['GET', `/quotations/${q.id}/pdf`], ['POST', `/quotations/${q.id}/submit`], ['DELETE', `/items/${cup.id}`], ['GET', `/customers/${shop.id}/statement`], ['POST', `/invoices/from-quotation/${q.id}`]] as [string, string, unknown?][]) expect((await b.owner(m, p, body)).status, p).toBe(404);
    expect((await b.owner('POST', '/quotations', doc(c.id, [line(cup)]))).status).toBe(400);
    expect((await b.owner('POST', '/quotations', doc(shop.id, [line(cup)]))).status).toBe(400);
  });
  it('closes document routes when the module is off', async () => {
    await b.owner('PUT', '/modules/quotations', { state: 'disabled', confirm: true });
    expect((await b.owner('GET', '/quotations')).body.code).toBe('MODULE_OFF');
    expect((await b.owner('GET', '/dashboard')).body).not.toHaveProperty('quotations');
    await b.owner('PUT', '/modules/quotations', { state: 'enabled' });
  });
});

describe('import', () => {
  const row = (over: object) => ({ name: 'Plate', sku: 'PL-1', unit: 'piece', selling_price: '1,250.50', purchase_price: '900', ...over });
  it('checks first, adds only on confirm, and can be undone until used', async () => {
    const r = await ok(a.owner('POST', '/imports/items', { file_name: 'items.xlsx', on_existing: 'skip', rows: [
      row({}), row({ sku: 'PL-2', category: 'Plates', barcode: '555', pack_unit: 'ctn', pack_quantity: 12 }), row({ sku: 'PL-1' }), row({ sku: 'PL-3', selling_price: '' }), row({ sku: 'PL-4', unit: 'bag' }), row({ sku: 'CUP-500' }), row({ sku: 'PL-5', barcode: '6290001' }),
    ] }));
    expect(r.counts).toEqual({ ok: 2, error: 4, existing: 1 });
    expect(r.problems.map((p: any) => [p.row_no, p.errors[0]])).toEqual([[4, 'sku: Repeated in this file'], [5, 'selling price: Enter a price'], [6, 'unit: “bag” is not one of your units'], [8, 'barcode: Another item has it']]);
    expect((await ok(a.owner('GET', '/items?q=PL-'))).total).toBe(0);
    expect(await ok(a.owner('POST', `/imports/${r.id}/confirm`))).toEqual({ added: 2, updated: 0, skipped: 1 });
    expect((await a.owner('POST', `/imports/${r.id}/confirm`)).status).toBe(409);
    const got = (await ok(a.owner('GET', '/items?q=PL-2'))).rows[0];
    expect(got).toMatchObject({ selling_price: '1250.5', category: { name: 'Plates' }, packs: [{ factor: '12' }] });
    expect(await ok(a.owner('POST', `/imports/${r.id}/undo`))).toEqual({ removed: 2 });
    expect((await ok(a.owner('GET', '/items?q=PL-'))).total).toBe(0);
  });
  it('imports 2,000 rows in reasonable time, and customers too', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => row({ sku: `BULK-${i}`, name: `Bulk ${i}` }));
    const r = await ok(a.owner('POST', '/imports/items', { file_name: 'big.csv', on_existing: 'skip', rows }));
    const t = Date.now();
    expect((await ok(a.owner('POST', `/imports/${r.id}/confirm`))).added).toBe(2000);
    expect(Date.now() - t).toBeLessThan(25_000);
    const c = await ok(a.owner('POST', '/imports/customers', { file_name: 'c.csv', on_existing: 'skip', rows: [{ name: 'Imported', credit_limit: '5,000', address: 'Street 1' }, { name: '' }] }));
    expect(c.counts).toEqual({ ok: 1, error: 1 });
    await ok(a.owner('POST', `/imports/${c.id}/confirm`));
    expect((await ok(a.owner('GET', '/customers?q=Imported'))).rows[0].credit_limit).toBe('5000');
    expect((await sales.call('POST', `/imports/${r.id}/undo`)).status).toBe(404);
  });
});

describe('the rest', () => {
  it('draws PDFs in English and Arabic, over several pages', async () => {
    const o = a.owner;
    await ok(o('PATCH', '/company/templates', { quotation_terms: 'Payment in 30 days.\nالدفع خلال 30 يوم', document_footer: 'Thank you' }));
    const c = await ok(o('POST', '/customers', { name: 'Noor Trading', name_ar: 'شركة النور للتجارة', addresses: [{ label: 'Main', line1: 'شارع 15, Doha', is_default: true }] }));
    const q = await ok(o('POST', '/quotations', doc(c.id, [line(cup, '20', { discount_percent: '5' }), line(box), ...Array.from({ length: 45 }, () => line(cup, '1'))])));
    const { default: http } = await import('node:http');
    const token = (await client()('POST', '/auth/login', { email: a.email, password: 'Own-Secret-2041', token: true })).body.token;
    for (const lang of ['en', 'ar']) {
      const url = `${await app.getUrl()}/api/v1/quotations/${q.id}/pdf?lang=${lang}`;
      const buf = await new Promise<Buffer>((res, rej) => http.get(url, { headers: { authorization: `Bearer ${token}` } }, (r) => { const x: Buffer[] = []; r.on('data', (d) => x.push(d)); r.on('end', () => (r.statusCode === 200 ? res(Buffer.concat(x)) : rej(new Error(String(Buffer.concat(x)))))); }));
      expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
      if (process.env.PDF_OUT) writeFileSync(`${process.env.PDF_OUT}/${lang}.pdf`, buf);
    }
  });
  it('restores deleted drafts from Trash', async () => {
    const q = await ok(a.owner('POST', '/quotations', doc(shop.id, [line(cup)])));
    await ok(a.owner('DELETE', `/quotations/${q.id}`));
    expect((await a.owner('GET', `/quotations/${q.id}`)).status).toBe(404);
    expect((await ok(a.owner('GET', '/trash'))).rows.map((x: any) => x.id)).toContain(q.id);
    await ok(a.owner('POST', `/trash/quotation/${q.id}/restore`));
    expect((await a.owner('GET', `/quotations/${q.id}`)).status).toBe(200);
    expect((await a.owner('DELETE', `/customers/${shop.id}`)).status).toBe(409);
    expect((await a.owner('DELETE', `/items/${cup.id}`)).status).toBe(409);
  });
  it('keeps tasks and follow-ups, and fills the dashboard', async () => {
    const t = await ok(a.owner('POST', '/tasks', { title: 'Call Noor' }));
    await ok(a.owner('PATCH', `/tasks/${t.id}`, { status: 'done' }));
    expect((await ok(a.owner('GET', '/tasks?status=done'))).rows[0].title).toBe('Call Noor');
    const f = await ok(a.owner('POST', '/follow-ups', { customer_id: shop.id, due_at: '2026-12-30T08:00:00+03:00' }));
    await ok(a.owner('POST', `/follow-ups/${f.id}/done`, { notes: 'Called' }));
    const d = await ok(a.owner('GET', '/dashboard'));
    expect(d.receivable.open).toBe('80');
    expect(d.overdue.count).toBe(0);
  });
});

describe('exports', () => {
  it('gives a safe CSV, only with the export right, and never cost to people who may not see it', async () => {
    const raw = async (path: string, token: string) => { const r = await fetch(`${await app.getUrl()}/api/v1${path}`, { headers: { authorization: `Bearer ${token}` } }); return { status: r.status, text: await r.text() }; };
    const token = async (email: string) => (await client()('POST', '/auth/login', { email, password: 'Own-Secret-2041', token: true })).body.token;
    await ok(a.owner('POST', '/customers', { name: '=HYPERLINK("http://bad.test")', phone: '+974 5555 1234' }));
    const mine = await raw('/exports/customers', await token(a.email));
    expect(mine.text).toContain(`"'=HYPERLINK(""http://bad.test"")"`);
    expect(mine.text).toContain(',+974 5555 1234,');
    expect((await raw('/exports/items', await token(a.email))).text).toContain('purchase_price');
    const theirs = await raw('/exports/items', await token('man@salesco.test'));
    expect(theirs.status === 403 || !theirs.text.includes('purchase_price')).toBe(true);
    expect((await raw('/exports/customers', await token(b.email))).text).not.toContain('Al Noor');
    expect((await raw('/exports/constructor', await token(a.email))).status).toBe(404);
  });
  it('lists overdue invoices only', async () => {
    const c = await ok(a.owner('POST', '/customers', { name: 'Late payer', credit_limit: '9000' }));
    const opening = await ok(a.owner('POST', '/stock-counts', { kind: 'opening', lines: [{ item_id: box.id, counted_quantity: '10', unit_cost: '1' }] }));
    await ok(a.owner('POST', `/stock-counts/${opening.id}/post`));
    const inv = await ok(a.owner('POST', '/invoices', doc(c.id, [line(box, '2')], { doc_date: '2026-01-01', due_date: '2026-01-31' })));
    await ok(a.owner('POST', `/invoices/${inv.id}/submit`));
    expect((await ok(a.owner('GET', '/invoices?status=overdue'))).rows.map((r: any) => r.id)).toEqual([inv.id]);
    expect((await ok(a.owner('GET', `/customers/${c.id}`))).credit.overdue).toBe('8');
  });
});
