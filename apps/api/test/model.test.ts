import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkBooks, checkReports } from './books.js';
import { newCompany, signIn, start, type Call } from './client.js';
import { moveTo } from './currency.js';

/**
 * A second set of books. Everything typed into the app is also worked out here, with whole numbers only and none of
 * the app's code. At the end every figure the app shows must be the one that was expected before it answered.
 */
let app: NestExpressApplication;
let root: Call;
beforeAll(async () => { app = await start(); root = await signIn('root@test.local', 'first-Secret-77'); });
afterAll(() => app?.close());
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const day = (n = 0) => new Date(Date.now() + 3 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
/** a / b to the nearest whole number, halves up. */
const div = (a: bigint, b: bigint) => (2n * a + b) / (2n * b);

describe.each([['QAR', 2], ['SAR', 2], ['AED', 2], ['KWD', 3], ['BHD', 3], ['OMR', 3]] as const)('three months in %s', (currency, decimals) => {
  it('shows exactly what was expected', async () => {
    let seed = 7_000 + currency.charCodeAt(0) * 131 + currency.charCodeAt(1);
    const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    const unit = 10n ** BigInt(decimals);
    const text = (v: bigint) => { const s = v < 0n ? '-' : ''; const a = (v < 0n ? -v : v).toString().padStart(decimals + 1, '0'); return `${s}${a.slice(0, -decimals)}.${a.slice(-decimals)}`; };
    const four = (v: number) => `${Math.floor(v / 10_000)}.${String(v % 10_000).padStart(4, '0')}`;
    const same = (shown: unknown, expected: bigint, what: string) => expect(Number(shown), `${currency} ${what}`).toBe(Number(text(expected)));

    const co = await newCompany(root, `Model ${currency}`, { currency });
    const { RateLimiter } = await import('../dist/common/rate-limit.js');
    const go = (m: string, p: string, b?: object) => { (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); return ok(co.owner(m, p, b)); };
    const get = (p: string) => go('GET', p);
    const o = await get('/items/options');
    const piece = o.units.find((u: any) => u.name === 'Piece').id; const carton = o.units.find((u: any) => u.name === 'Carton').id;
    const rates = [[0n, null], [50_000n, (await go('POST', '/company/tax-rates', { name: 'Five', percent: '5' })).id], [72_500n, (await go('POST', '/company/tax-rates', { name: 'Odd', percent: '7.25' })).id]] as const;
    const items = await Promise.all([0, 1, 2].map((k) => go('POST', '/items', { name: `M${k}`, category_id: o.categories[0].id, base_unit_id: piece, selling_price: '10', purchase_price: '1', track_expiry: false, packs: [{ unit_id: carton, factor: '12' }] })));
    const supplier = await go('POST', '/suppliers', { name: 'Maker' });
    const g = await go('POST', '/goods-receipts', { supplier_id: supplier.id, doc_date: day(-85), lines: items.map((i: any) => ({ item_id: i.id, unit_id: piece, quantity: '90000', unit_cost: '1.5' })) });
    await go('POST', `/goods-receipts/${g.id}/post`);
    const people = await Promise.all([0, 1, 2].map((k) => go('POST', '/customers', { name: `Buyer ${k}`, credit_limit: '99999999', payment_terms_days: k * 20 })));
    const chart = await get('/chart-of-accounts'); const code = (key: string) => chart.find((x: any) => x.system_key === key).code;
    const rent = chart.find((x: any) => x.name === 'Rent' || x.system_key === 'rent'); const cash = (await get('/banking')).find((x: any) => x.kind === 'cash');

    const invoices: { id: string; who: number; date: string; due: number; net: bigint; tax: bigint; paid: bigint; pieces: bigint; dead?: boolean }[] = [];
    const returned: { who: number; date: string; net: bigint; tax: bigint }[] = []; const spent: { date: string; v: bigint }[] = [];
    let money = 0n; const advance = [0n, 0n, 0n];
    for (let step = 0; step < 45; step++) {
      const kind = rnd(10); const who = rnd(3); const ago = rnd(80); const date = day(-ago);
      if (kind < 5) {
        let net = 0n, tax = 0n, gross = 0n, pieces = 0n;
        const lines = Array.from({ length: 1 + rnd(5) }, () => {
          const q = 1 + rnd(40); const pack = rnd(3) === 0; const price = 1 + rnd(900_000); const off = rnd(2) ? rnd(3_000) : 0; const [percent, rate] = rates[rnd(3)]!;
          const before = div(BigInt(q) * BigInt(price) * unit, 10_000n);
          const line = div(before * (10_000n - BigInt(off)), 10_000n);
          gross += before; net += line; tax += div(line * percent, 1_000_000n); pieces += BigInt(q) * (pack ? 12n : 1n);
          return { item_id: items[rnd(3)].id, unit_id: pack ? carton : piece, quantity: String(q), unit_price: four(price), discount_percent: `${Math.floor(off / 100)}.${String(off % 100).padStart(2, '0')}`, tax_rate_id: rate };
        });
        const asked = await go('POST', '/invoices/calculate', { customer_id: people[who].id, lines });
        const i = await go('POST', '/invoices', { customer_id: people[who].id, doc_date: date, lines });
        for (const d of [asked, i]) { same(d.subtotal, gross, 'gross'); same(d.tax_total, tax, 'tax'); same(d.total, net + tax, 'total'); }
        if ((await go('POST', `/invoices/${i.id}/submit`)).status !== 'posted') await go('POST', `/approvals/${(await get('/approvals')).find((x: any) => x.document_id === i.id).id}`, { approve: true });
        invoices.push({ id: i.id, who, date, due: ago - who * 20, net, tax, paid: 0n, pieces });
      } else if (kind < 7) {
        const v = BigInt(1 + rnd(400_000)); money += v;
        await go('POST', '/payments-received', { party_id: people[who].id, payment_date: day(0), method: 'cash', amount: text(v), allocations: 'oldest' });
        // Oldest due first, then oldest made.
        let left = v; for (const i of invoices.filter((x) => x.who === who && !x.dead).sort((x, y) => y.due - x.due || (x.date < y.date ? -1 : x.date > y.date ? 1 : 0))) { const part = left < i.net + i.tax - i.paid ? left : i.net + i.tax - i.paid; i.paid += part; left -= part; }
        advance[who]! += left;
      } else if (kind === 7) {
        const v = BigInt(1 + rnd(90_000)); money -= v; spent.push({ date, v });
        await go('POST', '/expenses', { expense_date: date, account_id: rent.id, bank_account_id: cash.id, amount: text(v), description: 'Model' });
      } else if (kind === 8) {
        const [percent, rate] = rates[rnd(3)]!; const price = 1 + rnd(200_000); const net = div(BigInt(price) * 3n * unit, 10_000n); const tax = div(net * percent, 1_000_000n);
        if (!net) continue;
        const c = await go('POST', '/credit-notes', { party_id: people[who].id, doc_date: date, reason: 'Model', goods: false, lines: [{ item_id: items[0].id, unit_id: piece, quantity: '3', unit_price: four(price), tax_rate_id: rate }] });
        same(c.total, net + tax, 'credit note'); await go('POST', `/credit-notes/${c.id}/post`); returned.push({ who, date, net, tax });
      } else {
        const i = invoices.find((x) => !x.dead && !x.paid); if (!i) continue;
        i.dead = true; await go('POST', `/invoices/${i.id}/void`, { reason: 'Model' });
      }
    }

    const live = invoices.filter((i) => !i.dead); const sum = <T>(xs: T[], f: (x: T) => bigint) => xs.reduce((n, x) => n + f(x), 0n);
    for (const i of live) expect(Number((await get(`/invoices/${i.id}`)).amount_paid)).toBe(Number(text(i.paid)));
    // Every month by itself, then all of it.
    const months = [...new Set([...live, ...returned, ...spent].map((x) => x.date.slice(0, 7)))].sort();
    for (const m of [...months, '']) {
      const [from, to] = m ? [`${m}-01`, new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).toISOString().slice(0, 10)] : ['2000-01-01', '2999-12-31'];
      const inside = <T extends { date: string }>(xs: T[]) => xs.filter((x) => x.date >= from && x.date <= to);
      const pl = await get(`/financial-reports/profit-loss?from=${from}&to=${to}`);
      const at = (rows: any[], code: string) => Number(rows.find((r) => r.code === code)?.amount ?? 0);
      expect(at(pl.income, '4000') + at(pl.income, '4100'), `${currency} sales ${m}`).toBeCloseTo(Number(text(sum(inside(live), (i) => i.net) - sum(inside(returned), (r) => r.net))), 6);
      const rows = [...pl.income, ...(pl.cost_of_sales ?? []), ...pl.expenses];
      expect(at(rows, rent.code), `${currency} rent ${m}`).toBe(Number(text(sum(inside(spent), (s) => s.v))));
      expect(Number((await get(`/sales-reports?by=month&from=${from}&to=${to}`)).totals.net), `${currency} sales report ${m}`).toBeCloseTo(Number(text(sum(inside(live), (i) => i.net) - sum(inside(returned), (r) => r.net))), 6);
    }
    const tb = Object.fromEntries((await get('/financial-reports/trial-balance?to=2999-12-31')).rows.map((r: any) => [r.code, Number(r.debit) - Number(r.credit)]));
    const owed = (w: number) => sum(live.filter((i) => i.who === w), (i) => i.net + i.tax - i.paid) - advance[w]! - sum(returned.filter((r) => r.who === w), (r) => r.net + r.tax);
    expect(tb['1200']).toBeCloseTo(Number(text(owed(0) + owed(1) + owed(2))), 6);
    expect(tb[chart.find((x: any) => x.bank_account_id === cash.id)?.code ?? '1000']).toBeCloseTo(Number(text(money)), 6);
    expect(-(tb[code('tax_payable')] ?? 0)).toBeCloseTo(Number(text(sum(live, (i) => i.tax) - sum(returned, (r) => r.tax))), 6);
    // Cost: every piece was bought for 1.5, so what left the stock is known exactly.
    expect(tb[chart.find((x: any) => /cost of/i.test(x.name)).code]).toBeCloseTo(Number(sum(live, (i) => i.pieces)) * 1.5, 6);
    // What is late, by how many days.
    const age = await get('/ageing-reports/receivables');
    for (const [k, p] of people.entries()) {
      const r = age.rows.find((x: any) => x.id === p.id || x.name === p.name); const mine = live.filter((i) => i.who === k);
      const late = (a: number, b: number) => Number(text(sum(mine.filter((i) => i.due >= a && i.due <= b), (i) => i.net + i.tax - i.paid)));
      if (!r) { expect(owed(k)).toBe(0n); continue; }
      for (const [key, a, b] of [['current', -999, 0], ['d30', 1, 30], ['d60', 31, 60], ['d90', 61, 90]] as const) expect(Number(r[key]), `${currency} ${p.name} ${key}`).toBeCloseTo(late(a, b), 6);
      expect(Number(r.balance), `${currency} ${p.name} balance`).toBeCloseTo(Number(text(owed(k))), 6);
    }
    await checkBooks(co.id); await checkReports(get);
    // The same company goes on in another currency.
    await moveTo(co, currency === 'KWD' ? 'QAR' : 'KWD', currency === 'KWD' ? '11.8523' : '0.7941');
  }, 120_000);
});
