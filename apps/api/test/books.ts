import { expect } from 'vitest';
import { asApi } from './client.js';

type Row = Record<string, any>;
/**
 * Works out what the books must say from the documents alone, with its own arithmetic, and compares that with the
 * ledger. It shares no code with the application, so a mistake there cannot hide here.
 */
export async function checkBooks(company: string) {
  await asApi(company, async (db) => {
    const all = async (q: string) => (await db.query(q)).rows as Row[];
    const none = async (what: string, q: string) => expect(await all(q), what).toEqual([]);
    await none('every entry balances', `SELECT j.number, sum(l.debit) AS d, sum(l.credit) AS c FROM journals j JOIN journal_lines l ON l.journal_id = j.id WHERE j.status = 'posted' GROUP BY j.number HAVING sum(l.debit) <> sum(l.credit)`);
    await none('no line is negative or has both sides', `SELECT id FROM journal_lines WHERE debit < 0 OR credit < 0 OR (debit > 0 AND credit > 0)`);
    await none('a reversal mirrors its entry', `SELECT r.number FROM journals r JOIN journals j ON j.id = r.reverses_id WHERE EXISTS (SELECT 1 FROM (SELECT account_id, sum(debit - credit) AS v FROM journal_lines WHERE journal_id IN (r.id, j.id) GROUP BY 1) x WHERE x.v <> 0)`);
    await none('an entry is reversed once', `SELECT reverses_id FROM journals WHERE reverses_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1`);

    // What each customer and supplier owes, from documents, against the control accounts.
    await none('receivable of every customer', `
      SELECT c.name, d.v AS documents, g.v AS ledger FROM customers c
        LEFT JOIN LATERAL (SELECT coalesce((SELECT sum(total) FROM invoices WHERE customer_id = c.id AND status = 'posted'), 0) - coalesce((SELECT sum(amount) FROM payments_received WHERE customer_id = c.id AND status = 'posted'), 0)
          - coalesce((SELECT sum(total) FROM credit_notes WHERE customer_id = c.id AND status = 'posted'), 0) + coalesce((SELECT sum(amount) FROM refunds WHERE customer_id = c.id AND status = 'posted'), 0) AS v) d ON true
        LEFT JOIN LATERAL (SELECT coalesce(sum(l.debit - l.credit), 0) AS v FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id WHERE a.system_key = 'receivable' AND l.customer_id = c.id AND j.status = 'posted') g ON true WHERE d.v <> g.v`);
    await none('payable of every supplier', `
      SELECT c.name, d.v AS documents, g.v AS ledger FROM suppliers c
        LEFT JOIN LATERAL (SELECT coalesce((SELECT sum(total) FROM bills WHERE supplier_id = c.id AND status = 'posted'), 0) - coalesce((SELECT sum(amount) FROM payments_made WHERE supplier_id = c.id AND status = 'posted'), 0)
          - coalesce((SELECT sum(total) FROM supplier_credits WHERE supplier_id = c.id AND status = 'posted'), 0) + coalesce((SELECT sum(amount) FROM refunds WHERE supplier_id = c.id AND status = 'posted'), 0)
          + coalesce((SELECT sum(a.difference) FROM bill_allocations a JOIN bills b ON b.id = a.bill_id LEFT JOIN payments_made p ON p.id = a.payment_id LEFT JOIN supplier_credits s ON s.id = a.supplier_credit_id WHERE b.supplier_id = c.id AND coalesce(p.status, s.status) = 'posted'), 0) AS v) d ON true
        LEFT JOIN LATERAL (SELECT coalesce(sum(l.credit - l.debit), 0) AS v FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id WHERE a.system_key = 'payable' AND l.supplier_id = c.id AND j.status = 'posted') g ON true WHERE d.v <> g.v`);
    await none('every receivable or payable line names its customer or supplier', `SELECT l.id FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE (a.system_key = 'receivable' AND l.customer_id IS NULL) OR (a.system_key = 'payable' AND l.supplier_id IS NULL)`);

    // Paid amounts on documents equal what was spread over them, and nothing is used twice.
    for (const [doc, alloc, key, pay, credit, ck] of [['invoices', 'payment_allocations', 'invoice_id', 'payments_received', 'credit_notes', 'credit_note_id'], ['bills', 'bill_allocations', 'bill_id', 'payments_made', 'supplier_credits', 'supplier_credit_id']]) {
      await none(`paid amount of ${doc}`, `SELECT d.number, d.amount_paid, x.v FROM ${doc} d LEFT JOIN LATERAL (SELECT coalesce(sum(a.amount), 0) AS v FROM ${alloc} a LEFT JOIN ${pay} p ON p.id = a.payment_id LEFT JOIN ${credit} c ON c.id = a.${ck} WHERE a.${key} = d.id AND coalesce(p.status, c.status) = 'posted') x ON true WHERE d.amount_paid <> x.v OR d.amount_paid > d.total OR d.amount_paid < 0`);
      const used = doc === 'invoices' ? 'amount' : 'amount + difference';
      const back = doc === 'invoices' ? ['payment_received_id', 'credit_note_id'] : ['payment_made_id', 'supplier_credit_id'];
      await none(`${pay} used at most once`, `SELECT p.number FROM ${pay} p WHERE p.amount < coalesce((SELECT sum(${used}) FROM ${alloc} WHERE payment_id = p.id), 0) + coalesce((SELECT sum(amount) FROM refunds WHERE ${back[0]} = p.id AND status = 'posted'), 0)`);
      await none(`used part of ${credit}`, `SELECT c.number FROM ${credit} c WHERE c.status = 'posted' AND (c.amount_applied > c.total OR c.amount_applied <> coalesce((SELECT sum(${used}) FROM ${alloc} WHERE ${ck} = c.id), 0) + coalesce((SELECT sum(amount) FROM refunds WHERE ${back[1]} = c.id AND status = 'posted'), 0))`);
    }
    // A supplier in another currency: what was agreed, what was paid of it and what the books say about it belong together.
    await none('paid in the currency of the supplier', `SELECT d.number FROM bills d WHERE d.foreign_paid <> coalesce((SELECT sum(a.foreign_amount) FROM bill_allocations a LEFT JOIN payments_made p ON p.id = a.payment_id LEFT JOIN supplier_credits c ON c.id = a.supplier_credit_id WHERE a.bill_id = d.id AND coalesce(p.status, c.status) = 'posted'), 0) OR (d.foreign_total IS NOT NULL AND d.status = 'posted' AND ((d.foreign_paid = d.foreign_total) <> (d.amount_paid = d.total) OR d.foreign_paid > d.foreign_total))`);
    await none('exchange differences in the ledger', `SELECT * FROM (SELECT coalesce((SELECT sum(a.difference) FROM bill_allocations a LEFT JOIN payments_made p ON p.id = a.payment_id LEFT JOIN supplier_credits c ON c.id = a.supplier_credit_id WHERE coalesce(p.status, c.status) = 'posted'), 0) AS v, coalesce((SELECT sum(l.debit - l.credit) FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id WHERE a.system_key = 'exchange' AND j.source_type = 'exchange_difference'), 0) AS g) x WHERE v <> g`);
    for (const t of ['bill', 'supplier_credit'])
      await none(`totals of ${t} in its currency`, `SELECT d.number FROM ${t}s d JOIN (SELECT ${t}_id AS id, sum(foreign_total) AS net, sum(foreign_tax) AS tax FROM ${t}_items GROUP BY 1) i ON i.id = d.id WHERE d.foreign_total <> i.net + i.tax OR d.foreign_tax <> i.tax`);
    for (const t of ['invoice', 'bill', 'credit_note', 'supplier_credit'])
      await none(`totals of ${t}`, `SELECT d.number FROM ${t}s d JOIN (SELECT ${t}_id AS id, sum(line_total) AS net, sum(tax_amount) AS tax FROM ${t}_items GROUP BY 1) i ON i.id = d.id WHERE d.total <> i.net + i.tax OR d.tax_total <> i.tax OR d.total <> d.subtotal - d.discount_total + d.tax_total`);
    for (const [t, k, p] of [['credit_note_items', 'invoice_item_id', 'credit_note'], ['supplier_credit_items', 'bill_item_id', 'supplier_credit']] as const)
      await none(`never more returned than ${k}`, `SELECT i.id FROM ${k.replace('_id', 's')} i JOIN (SELECT ${k} AS id, sum(l.quantity) AS q, sum(l.line_total) AS v, sum(l.tax_amount) AS t FROM ${t} l JOIN ${p}s d ON d.id = l.${p}_id WHERE d.status <> 'void' AND d.deleted_at IS NULL AND ${k} IS NOT NULL GROUP BY 1) r ON r.id = i.id WHERE r.q > i.quantity OR r.v > i.line_total + 0.01 OR r.t > i.tax_amount OR (r.q = i.quantity AND (abs(r.v - i.line_total) > 0.01 OR r.t <> i.tax_amount))`);

    const account = async (key: string) => Number((await all(`SELECT coalesce(sum(l.debit - l.credit), 0) AS v FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id WHERE a.system_key = '${key}' AND j.status = 'posted'`))[0]!.v);
    const one = async (q: string) => Number((await all(q))[0]!.v ?? 0);
    expect(await account('pdc_receivable'), 'cheques in hand').toBe(await one(`SELECT sum(c.amount) AS v FROM cheques c JOIN payments_received p ON p.cheque_id = c.id WHERE p.status = 'posted' AND c.status IN ('pending','deposited')`));
    expect(-(await account('pdc_payable')) + 0, 'cheques given out').toBe(await one(`SELECT sum(c.amount) AS v FROM cheques c JOIN payments_made p ON p.cheque_id = c.id WHERE p.status = 'posted' AND c.status IN ('pending','deposited')`));
    const tax = await one(`SELECT coalesce((SELECT sum(tax_total) FROM invoices WHERE status = 'posted'), 0) - coalesce((SELECT sum(tax_total) FROM credit_notes WHERE status = 'posted'), 0) - coalesce((SELECT sum(tax_total) FROM bills WHERE status = 'posted'), 0) + coalesce((SELECT sum(tax_total) FROM supplier_credits WHERE status = 'posted'), 0) - coalesce((SELECT sum(tax_amount) FROM expenses WHERE status = 'posted'), 0) AS v`);
    expect(-(await account('tax_payable')), 'tax to pay').toBeCloseTo(tax, 4);
    expect(-(await account('sales')), 'sales').toBeCloseTo(await one(`SELECT sum(total - tax_total) AS v FROM invoices WHERE status = 'posted' AND NOT is_opening`), 4);
    expect(await account('sales_returns'), 'returns').toBeCloseTo(await one(`SELECT sum(total - tax_total) AS v FROM credit_notes WHERE status = 'posted'`), 4);
    // Money: what came in less what went out, document by document.
    const cash = await one(`SELECT coalesce((SELECT sum(amount) FROM payments_received WHERE status = 'posted' AND method NOT IN ('cheque', 'opening')), 0) + coalesce((SELECT sum(c.amount) FROM cheques c WHERE direction = 'received' AND status = 'cleared'), 0) - coalesce((SELECT sum(amount) FROM payments_made WHERE status = 'posted' AND method NOT IN ('cheque', 'opening')), 0)
      - coalesce((SELECT sum(c.amount) FROM cheques c WHERE direction = 'issued' AND status = 'cleared'), 0) - coalesce((SELECT sum(amount) FROM refunds WHERE status = 'posted' AND customer_id IS NOT NULL), 0) + coalesce((SELECT sum(coalesce(bank_amount, amount)) FROM refunds WHERE status = 'posted' AND supplier_id IS NOT NULL), 0) - coalesce((SELECT sum(amount) FROM expenses WHERE status = 'posted'), 0)
      + coalesce((SELECT sum(l.debit - l.credit) FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN bank_accounts b ON b.account_id = l.account_id WHERE j.status = 'posted' AND j.source_type IN ('manual','currency_change','bank_entry','day_closing','van_settlement')), 0) AS v`);
    expect(await one(`SELECT sum(l.debit - l.credit) AS v FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN bank_accounts b ON b.account_id = l.account_id WHERE j.status = 'posted'`), 'cash and bank').toBeCloseTo(cash, 4);

    // Stock: the account equals quantity times average cost, and balances equal movements.
    const stock = await all(`SELECT i.name, coalesce(sum(b.quantity), 0) * i.average_cost AS v, coalesce(sum(b.quantity), 0) AS q, (SELECT coalesce(sum(quantity), 0) FROM stock_movements m WHERE m.item_id = i.id) AS moved FROM items i LEFT JOIN stock_balances b ON b.item_id = i.id WHERE i.track_stock GROUP BY i.id`);
    for (const s of stock) expect(Number(s.q), `quantity of ${s.name}`).toBe(Number(s.moved));
    const value = stock.reduce((n, s) => n + Number(s.v), 0);
    expect(Math.abs((await account('inventory')) - value), `inventory account against stock value ${value}`).toBeLessThan(0.01 + stock.length * 0.005);
  });
}
/** The reports against each other: they are separate queries, so they agree only if all are right. */
export async function checkReports(get: (path: string) => Promise<any>) {
  const n = Number;
  const tb = await get('/financial-reports/trial-balance?to=2999-12-31');
  expect(n(tb.debit), 'trial balance').toBeCloseTo(n(tb.credit), 4);
  const bs = await get('/financial-reports/balance-sheet?to=2999-12-31');
  expect(n(bs.total_assets), 'balance sheet').toBeCloseTo(n(bs.total_liabilities) + n(bs.total_equity), 4);
  const pl = await get('/financial-reports/profit-loss?from=1900-01-01&to=2999-12-31');
  const by = (key: string) => tb.rows.filter((r: any) => r.type === key).reduce((s: number, r: any) => s + n(r.credit) - n(r.debit), 0);
  expect(n(pl.net_profit), 'profit').toBeCloseTo(by('income') + by('expense'), 4);
  const cf = await get('/financial-reports/cash-flow?from=1900-01-01&to=2999-12-31');
  expect(n(cf.opening) + n(cf.change), 'cash flow').toBeCloseTo(n(cf.closing), 4);
  const banks = await get('/banking');
  expect(banks.reduce((s: number, b: any) => s + n(b.balance), 0), 'cash flow against accounts').toBeCloseTo(n(cf.closing), 4);
  const row = (code: string) => { const r = tb.rows.find((x: any) => x.code === code); return r ? n(r.debit) - n(r.credit) : 0; };
  expect(n((await get('/ageing-reports/receivables')).totals.balance), 'receivables by age').toBeCloseTo(row('1200'), 4);
  expect(n((await get('/ageing-reports/payables')).totals.balance), 'payables by age').toBeCloseTo(-row('2000'), 4);
  const net = pl.income.filter((r: any) => ['4000', '4100'].includes(r.code)).reduce((s: number, r: any) => s + n(r.amount), 0);
  for (const key of ['customer', 'item', 'salesman', 'category', 'month']) expect(n((await get(`/sales-reports?by=${key}&from=1900-01-01&to=2999-12-31`)).totals.net), `sales by ${key}`).toBeCloseTo(net, 4);
  expect(n((await get('/inventory-reports?report=valuation')).value), 'stock value').toBeCloseTo(row('1300'), 1);
}
