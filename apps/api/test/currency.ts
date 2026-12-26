import pg from 'pg';
import { expect } from 'vitest';
import { checkBooks, checkReports } from './books.js';
import { asApi, type Call } from './client.js';

const DECIMALS: Record<string, number> = { QAR: 2, SAR: 2, AED: 2, KWD: 3, BHD: 3, OMR: 3 };
/** What every other company has, read as the owner of the database. */
async function elsewhere(id: string) {
  const db = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL }); await db.connect();
  try { return (await db.query(`SELECT (SELECT coalesce(sum(debit), 0) FROM journal_lines WHERE company_id <> $1) AS entries, (SELECT coalesce(sum(selling_price), 0) FROM items WHERE company_id <> $1) AS prices, (SELECT string_agg(currency, ',' ORDER BY company_id) FROM company_settings WHERE company_id <> $1) AS currencies, (SELECT coalesce(sum(total), 0) FROM invoices WHERE company_id <> $1) AS invoices`, [id])).rows[0]; } finally { await db.end(); }
}
/** Moves a company that already works to another currency, checks every figure, and pays what is still open in the new one. */
export async function moveTo(co: { id: string; owner: Call }, currency: string, rate: string) {
  const ok = async (method: string, path: string, body?: object) => { const r = await co.owner(method, path, body); if (r.status >= 300) throw new Error(`${path} ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const get = (path: string) => ok('GET', path);
  const balance = async () => Object.fromEntries((await get('/financial-reports/trial-balance?to=2999-12-31')).rows.map((r: any) => [r.code, Number(r.debit) - Number(r.credit)])) as Record<string, number>;
  const before = await balance();
  const others = await elsewhere(co.id);
  await ok('POST', '/company/currency', { currency, rate });
  expect(await elsewhere(co.id), 'other companies').toEqual(others);
  expect((await get('/company')).settings.currency).toBe(currency);
  await checkBooks(co.id); await checkReports(get);
  const after = await balance();
  // Only what is still open and the money in hand is rounded, so nothing moves by more than a few coins.
  let documents = 0;
  await asApi(co.id, async (db) => {
    const d = DECIMALS[currency]!;
    documents = Number((await db.query(`SELECT (SELECT count(*) FROM invoices) + (SELECT count(*) FROM bills) + (SELECT count(*) FROM payments_received) + (SELECT count(*) FROM payments_made) AS n`)).rows[0].n);
    for (const [what, q] of [
      ['open invoices', `SELECT number FROM invoices WHERE status = 'posted' AND total - amount_paid <> round(total - amount_paid, ${d})`],
      ['open bills', `SELECT number FROM bills WHERE status = 'posted' AND foreign_total IS NULL AND total - amount_paid <> round(total - amount_paid, ${d})`],
      ['open credits', `SELECT number FROM credit_notes WHERE status = 'posted' AND total - amount_applied <> round(total - amount_applied, ${d})`],
      ['quotations and orders', `SELECT number FROM quotations WHERE total <> round(total, ${d}) UNION ALL SELECT number FROM sales_orders WHERE total <> round(total, ${d}) UNION ALL SELECT number FROM purchase_orders WHERE total <> round(total, ${d})`],
      ['drafts', `SELECT number FROM invoices WHERE status = 'draft' AND (total <> round(total, ${d}) OR currency <> '${currency}')`],
      ['money', `SELECT b.name FROM bank_accounts b JOIN journal_lines l ON l.account_id = b.account_id JOIN journals j ON j.id = l.journal_id WHERE j.status = 'posted' GROUP BY b.id, b.name HAVING sum(l.debit - l.credit) <> round(sum(l.debit - l.credit), ${d})`],
    ] as const) expect((await db.query(q)).rows, what).toEqual([]);
  });
  const slack = 0.006 * (documents + 5);
  for (const [code, v] of Object.entries(before)) expect(Math.abs((after[code] ?? 0) - v * Number(rate)), `account ${code}: ${v} became ${after[code]}`).toBeLessThan(slack);
  // Everything that is open can be paid to the last coin.
  for (const [kind, list, party] of [['payments-received', '/ageing-reports/receivables', 'customer'], ['payments-made', '/ageing-reports/payables', 'supplier']] as const) {
    for (const p of (await get(list)).rows.slice(0, 6)) {
      const open = await get(`/${kind}/open?party=${p.id}`);
      const due = open.reduce((n: number, d: any) => n + Number(d.balance), 0);
      if (!(due > 0)) continue;
      await ok('POST', `/${kind}`, { party_id: p.id, method: 'cash', amount: due.toFixed(DECIMALS[currency]!), allocations: 'oldest' });
      expect(await get(`/${kind}/open?party=${p.id}`), `${party} ${p.name}`).toEqual([]);
    }
  }
  await checkBooks(co.id); await checkReports(get);
}
