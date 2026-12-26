import { Controller, ForbiddenException, Get, NotFoundException, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { arrange, Zod } from '../common/http.js';
import { settings } from '../common/links.js';
import { addDays, day, today } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { sheet } from '../items/import-columns.js';
import { XLSX } from '../items/imports.controller.js';
import { credits, SIDES, type Side } from './settle.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
type Rows = Record<string, unknown>[];
const zero = new D(0);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const format = { format: z.enum(['xlsx']).optional() };
const span = z.strictObject({ from: z.iso.date().optional(), to: z.iso.date().optional(), ...format });
const raw = Prisma.raw;
/** Search and order of a report. Its totals are of the rows that were found. */
const view = { q: z.string().trim().max(100).optional(), sort: z.string().max(40).optional() };
export const found = <T extends object>(rows: T[], q: string | undefined, keys: (keyof T)[]) => { const words = q?.toLowerCase().split(/\s+/) ?? []; return q ? rows.filter((r) => { const text = keys.map((k) => String(r[k] ?? '')).join(' ').toLowerCase(); return words.every((w) => text.includes(w)); }) : rows; };
/** A page for the screen, everything for Excel. */
export const paged = <T>(rows: T[], q: { page: number; format?: string }) => (q.format ? rows : rows.slice((q.page - 1) * PAGE, q.page * PAGE));
const PAGE = 100;
const self = (...names: string[]) => Object.fromEntries(names.map((n) => [n, n]));

/** Runs a report, and sends it as a page or as an Excel file. */
export async function answer<T>(db: Db, me: Ctx, res: Response, module: string, name: string, xlsx: string | undefined, run: (tx: Tx) => Promise<T>, rows: (r: T) => Rows) {
  if (xlsx && !me.permissions.has(`${module}:export`)) throw new ForbiddenException('You do not have permission to export this');
  const r = await db.tenant(me.companyId, async (tx) => {
    const got = await run(tx);
    if (xlsx) await audit(tx, me, 'export', module, null, `Exported ${name}`);
    return got;
  });
  if (!xlsx) return void res.json(r);
  res.set({ 'Content-Type': XLSX, 'Content-Disposition': `attachment; filename="${name.toLowerCase().replaceAll(' ', '-')}.xlsx"` }).send(await sheet(name, rows(r)));
}
/** The first day of the company's financial year that a date falls in. */
const yearStart = (d: Date, startMonth: number) => new Date(Date.UTC(d.getUTCFullYear() - (d.getUTCMonth() + 1 < startMonth ? 1 : 0), startMonth - 1, 1));
interface Sum { id: string; code: string; name: string; type: string; key: string | null; amount: Dec }
/** Debit less credit of every account that moved in a period. `recent` is the part of it since a later day. */
const sums = (tx: Tx, from: Date | null, to: Date, since: Date = to) => tx.$queryRaw<(Sum & { debit: Dec; credit: Dec; recent: Dec })[]>`
  SELECT a.id, a.code, a.name, a.type, a.system_key AS key, sum(l.debit) AS debit, sum(l.credit) AS credit, sum(l.debit - l.credit) AS amount, coalesce(sum(l.debit - l.credit) FILTER (WHERE j.journal_date >= ${since}::date), 0) AS recent
  FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id
  WHERE j.status = 'posted' AND j.journal_date <= ${to}::date ${from ? Prisma.sql`AND j.journal_date >= ${from}::date` : Prisma.empty} GROUP BY a.id ORDER BY a.code`;
const total = (rows: { amount: Dec }[]) => rows.reduce((n, r) => n.plus(r.amount), zero);
const flat = (section: string, rows: { code: string; name: string; amount: Dec }[]) => rows.map((r) => ({ section, code: r.code, account: r.name, amount: r.amount }));

const ledgerQuery = span.extend({ account_id: z.uuid('Choose an account'), page: z.coerce.number().int().min(1).max(10_000).default(1) });
@Controller('financial-reports')
export class FinancialReportsController {
  constructor(private readonly db: Db) {}
  private async span(tx: Tx, q: { from?: string; to?: string }) {
    const s = await settings(tx);
    const row = await tx.company_settings.findFirstOrThrow({ select: { fiscal_year_start_month: true } });
    const to = q.to ? day(q.to) : today(s.timezone);
    return { from: q.from ? day(q.from) : yearStart(to, row.fiscal_year_start_month), to, month: row.fiscal_year_start_month };
  }
  private send<T>(me: Ctx, res: Response, name: string, xlsx: string | undefined, run: (tx: Tx) => Promise<T>, rows: (r: T) => Rows) { return answer(this.db, me, res, 'financial_reports', name, xlsx, run, rows); }

  @Allow('financial_reports', 'view') @Get('profit-loss')
  profit(@Me() me: Ctx, @Res() res: Response, @Query(new Zod(span.extend({ compare: z.enum(['previous', 'year']).optional() }))) q: z.infer<typeof span> & { compare?: 'previous' | 'year' }) {
    const one = async (tx: Tx, from: Date, to: Date) => {
      const rows = (await sums(tx, from, to)).filter((r) => (r.type === 'income' || r.type === 'expense') && !r.amount.isZero());
      const pick = (f: (r: Sum) => boolean, sign: number) => rows.filter(f).map((r) => ({ id: r.id, code: r.code, name: r.name, amount: r.amount.mul(sign) }));
      const cost = (r: Sum) => r.type === 'expense' && (r.key === 'cogs' || r.key === 'stock_loss');
      const income = pick((r) => r.type === 'income', -1);
      const cost_of_sales = pick(cost, 1);
      const expenses = pick((r) => r.type === 'expense' && !cost(r), 1);
      const gross = total(income).minus(total(cost_of_sales));
      return { from, to, income, cost_of_sales, expenses, total_income: total(income), total_cost: total(cost_of_sales), gross_profit: gross, total_expenses: total(expenses), net_profit: gross.minus(total(expenses)) };
    };
    return this.send(me, res, 'Profit and Loss', q.format, async (tx) => {
      const { from, to } = await this.span(tx, q);
      const now = await one(tx, from, to);
      if (!q.compare) return { ...now, before: null };
      const back = (d: Date) => { const last = new Date(Date.UTC(d.getUTCFullYear() - 1, d.getUTCMonth() + 1, 0)).getUTCDate(); return new Date(Date.UTC(d.getUTCFullYear() - 1, d.getUTCMonth(), Math.min(d.getUTCDate(), last))); };
      return { ...now, before: q.compare === 'year' ? await one(tx, back(from), back(to)) : await one(tx, addDays(from, -Math.round((+to - +from) / 86_400_000) - 1), addDays(from, -1)) };
    }, (r) => [
      ...flat('Income', r.income), { section: 'Income', code: '', account: 'Total income', amount: r.total_income }, ...flat('Cost of sales', r.cost_of_sales), { section: 'Cost of sales', code: '', account: 'Gross profit', amount: r.gross_profit },
      ...flat('Expenses', r.expenses), { section: 'Expenses', code: '', account: 'Total expenses', amount: r.total_expenses }, { section: 'Result', code: '', account: 'Net profit', amount: r.net_profit },
    ]);
  }

  /** No closing entries are needed: profit of earlier years is worked out and shown as retained earnings. */
  @Allow('financial_reports', 'view') @Get('balance-sheet')
  balance(@Me() me: Ctx, @Res() res: Response, @Query(new Zod(z.strictObject({ to: z.iso.date().optional(), ...format }))) q: { to?: string; format?: 'xlsx' }) {
    return this.send(me, res, 'Balance Sheet', q.format, async (tx) => {
      const { to, month } = await this.span(tx, q);
      const all = await sums(tx, null, to, yearStart(to, month));
      const results = all.filter((r) => r.type === 'income' || r.type === 'expense');
      const year = results.reduce((n, r) => n.minus(r.recent), zero);
      const part = (type: string, sign: number) => all.filter((r) => r.type === type && !r.amount.isZero()).map((r) => ({ id: r.id as string | null, code: r.code, name: r.name, amount: r.amount.mul(sign) }));
      const assets = part('asset', 1);
      const liabilities = part('liability', -1);
      const equity = [...part('equity', -1), ...[['Profit of earlier years', total(results).neg().minus(year)], ['Profit of this year', year]].filter(([, v]) => !(v as Dec).isZero()).map(([name, v]) => ({ id: null, code: '', name: name as string, amount: v as Dec }))];
      return { to, assets, liabilities, equity, total_assets: total(assets), total_liabilities: total(liabilities), total_equity: total(equity), total_claims: total(liabilities).plus(total(equity)) };
    }, (r) => [...flat('Assets', r.assets), { section: 'Assets', code: '', account: 'Total assets', amount: r.total_assets }, ...flat('Liabilities', r.liabilities), { section: 'Liabilities', code: '', account: 'Total liabilities', amount: r.total_liabilities }, ...flat('Equity', r.equity), { section: 'Equity', code: '', account: 'Total equity', amount: r.total_equity }, { section: 'Total', code: '', account: 'Total liabilities and equity', amount: r.total_claims }]);
  }

  @Allow('financial_reports', 'view') @Get('trial-balance')
  trial(@Me() me: Ctx, @Res() res: Response, @Query(new Zod(z.strictObject({ to: z.iso.date().optional(), ...format }))) q: { to?: string; format?: 'xlsx' }) {
    return this.send(me, res, 'Trial Balance', q.format, async (tx) => {
      const { to } = await this.span(tx, q);
      const rows = (await sums(tx, null, to)).filter((r) => !r.amount.isZero()).map((r) => ({ id: r.id, code: r.code, name: r.name, type: r.type, debit: r.amount.gt(0) ? r.amount : zero, credit: r.amount.lt(0) ? r.amount.neg() : zero }));
      return { to, rows, debit: rows.reduce((n, r) => n.plus(r.debit), zero), credit: rows.reduce((n, r) => n.plus(r.credit), zero) };
    }, (r) => [...r.rows.map((x) => ({ code: x.code, account: x.name, debit: x.debit, credit: x.credit })), { code: '', account: 'Total', debit: r.debit, credit: r.credit }]);
  }

  /** Where cash and bank money came from and went to, by the other side of each entry. */
  @Allow('financial_reports', 'view') @Get('cash-flow')
  cash(@Me() me: Ctx, @Res() res: Response, @Query(new Zod(span)) q: z.infer<typeof span>) {
    return this.send(me, res, 'Cash Flow', q.format, async (tx) => {
      const { from, to } = await this.span(tx, q);
      const cash = (await tx.$queryRaw<{ id: string }[]>`SELECT DISTINCT account_id AS id FROM bank_accounts WHERE account_id IS NOT NULL`).map((r) => r.id);
      const at = async (d: Date) => (await tx.$queryRaw<{ v: Dec }[]>`SELECT coalesce(sum(l.debit - l.credit), 0) AS v FROM journal_lines l JOIN journals j ON j.id = l.journal_id WHERE j.status = 'posted' AND j.journal_date <= ${d}::date AND l.account_id = ANY (${cash}::uuid[])`)[0]!.v;
      // One pass over the entries. Looking up the cash side of each entry with a subquery could take the database minutes when it guessed the sizes wrong.
      const rows = await tx.$queryRaw<{ id: string; code: string; name: string; amount: Dec }[]>`
        SELECT a.id, a.code, a.name, x.amount FROM (
          SELECT account_id, sum(amount) AS amount FROM (
            SELECT l.account_id, l.credit - l.debit AS amount, bool_or(l.account_id = ANY (${cash}::uuid[])) OVER (PARTITION BY l.journal_id) AS moved_cash
            FROM journal_lines l JOIN journals j ON j.id = l.journal_id WHERE j.status = 'posted' AND j.journal_date BETWEEN ${from}::date AND ${to}::date
          ) e WHERE moved_cash AND NOT account_id = ANY (${cash}::uuid[]) GROUP BY account_id HAVING sum(amount) <> 0
        ) x JOIN accounts a ON a.id = x.account_id ORDER BY a.code`;
      return { from, to, opening: await at(addDays(from, -1)), closing: await at(to), money_in: rows.filter((r) => r.amount.gt(0)), money_out: rows.filter((r) => r.amount.lt(0)).map((r) => ({ ...r, amount: r.amount.neg() })), change: total(rows) };
    }, (r) => [{ section: 'Opening balance', code: '', account: '', amount: r.opening }, ...flat('Money in', r.money_in), ...flat('Money out', r.money_out), { section: 'Closing balance', code: '', account: '', amount: r.closing }]);
  }

  @Allow('financial_reports', 'view') @Get('accounts')
  accounts(@Me() me: Ctx) { return this.db.tenant(me.companyId, (tx) => tx.accounts.findMany({ where: { deleted_at: null }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true } })); }
  /** Every entry of one account with its running balance. */
  @Allow('financial_reports', 'view') @Get('general-ledger')
  ledger(@Me() me: Ctx, @Res() res: Response, @Query(new Zod(ledgerQuery)) q: z.infer<typeof ledgerQuery>) {
    return this.send(me, res, 'General Ledger', q.format, async (tx) => {
      const { from, to } = await this.span(tx, q);
      const account = await tx.accounts.findFirst({ where: { id: q.account_id }, select: { id: true, code: true, name: true, type: true } });
      if (!account) throw new NotFoundException('Account not found');
      const of = Prisma.sql`FROM journal_lines l JOIN journals j ON j.id = l.journal_id LEFT JOIN customers c ON c.id = l.customer_id LEFT JOIN suppliers s ON s.id = l.supplier_id WHERE l.account_id = ${account.id}::uuid AND j.status = 'posted'`;
      const [sum] = await tx.$queryRaw<{ opening: Dec; closing: Dec; total: number }[]>`SELECT coalesce(sum(l.debit - l.credit) FILTER (WHERE j.journal_date < ${from}::date), 0) AS opening, coalesce(sum(l.debit - l.credit), 0) AS closing, count(*) FILTER (WHERE j.journal_date >= ${from}::date)::int AS total ${of} AND j.journal_date <= ${to}::date`;
      const { opening, closing, total: count } = sum!;
      const lines = await tx.$queryRaw<{ journal_id: string; date: Date; number: string; memo: string; source_type: string; source_id: string; party: string | null; debit: Dec; credit: Dec; balance: Dec }[]>`
        SELECT j.id AS journal_id, j.journal_date AS date, j.number, coalesce(l.description, j.memo) AS memo, j.source_type, j.source_id, coalesce(c.name, s.name) AS party, l.debit, l.credit,
          ${opening}::numeric + sum(l.debit - l.credit) OVER (ORDER BY j.journal_date, j.created_at, l.id) AS balance
        ${of} AND j.journal_date BETWEEN ${from}::date AND ${to}::date ORDER BY j.journal_date, j.created_at, l.id LIMIT ${q.format ? 50_000 : PAGE} OFFSET ${q.format ? 0 : (q.page - 1) * PAGE}`;
      return { from, to, account, opening, closing, total: count, more: !!q.format && count > lines.length, lines };
    }, (r) => [{ date: iso(r.from), number: '', memo: 'Opening balance', party: null, debit: null, credit: null, balance: r.opening }, ...r.lines.map((l) => ({ date: iso(l.date), number: l.number, memo: l.memo, party: l.party, debit: l.debit, credit: l.credit, balance: l.balance })), { date: iso(r.to), number: '', memo: r.more ? 'Closing balance (only the first 50,000 entries are listed)' : 'Closing balance', party: null, debit: null, credit: null, balance: r.closing }]);
  }
}

/** Records of a person who may only see their own, and of their branches. */
const mine = (me: Ctx, t: string) => Prisma.sql`${me.ownRecordsOnly ? Prisma.sql`AND (${raw(t)}.salesman_id = ${me.userId}::uuid OR ${raw(t)}.created_by = ${me.userId}::uuid)` : Prisma.empty} ${me.branchIds.length ? Prisma.sql`AND (${raw(t)}.branch_id IS NULL OR ${raw(t)}.branch_id = ANY (${me.branchIds}::uuid[]))` : Prisma.empty}`;

const ageingQuery = z.strictObject({ page: z.coerce.number().int().min(1).max(1000).default(1), ...view, ...format });
type AgeingQuery = z.infer<typeof ageingQuery>;
@Controller('ageing-reports')
export class AgeingReportsController {
  constructor(private readonly db: Db) {}
  /** What is owed by age, with advances and credits that were not used yet taken off. */
  private async ageing(tx: Tx, me: Ctx, side: Side, q: AgeingQuery) {
    const x = SIDES[side];
    const now = today((await settings(tx)).timezone);
    const own = side === 'customer' ? mine(me, 'd') : mine({ ...me, ownRecordsOnly: false }, 'd');
    const rows = await tx.$queryRaw<{ id: string; name: string; phone: string | null; current: Dec; d30: Dec; d60: Dec; d90: Dec; over: Dec; open: Dec }[]>`
      SELECT p.id, p.name, p.phone, ${Prisma.join([['current', '-100000', '0'], ['d30', '1', '30'], ['d60', '31', '60'], ['d90', '61', '90'], ['over', '91', '100000']].map(([k, a, b]) => Prisma.sql`coalesce(sum(d.total - d.amount_paid) FILTER (WHERE ${now}::date - d.due_date BETWEEN ${raw(a!)} AND ${raw(b!)}), 0) AS ${raw(`"${k}"`)}`))}, coalesce(sum(d.total - d.amount_paid), 0) AS open
      FROM ${raw(x.parties)} p JOIN ${raw(x.docs)} d ON d.${raw(x.party)} = p.id WHERE d.status = 'posted' AND d.total > d.amount_paid ${own} GROUP BY p.id`;
    const left = new Map((await credits(tx, side)).map((c) => [c.party, c.amount]));
    const missing = [...left.keys()].filter((id) => !rows.some((r) => r.id === id));
    if (missing.length && !(side === 'customer' && me.ownRecordsOnly)) for (const p of await (tx as any)[x.parties].findMany({ where: { id: { in: missing } }, select: { id: true, name: true, phone: true } })) rows.push({ ...p, current: zero, d30: zero, d60: zero, d90: zero, over: zero, open: zero });
    const all = rows.map((r) => { const credit = left.get(r.id) ?? zero; return { ...r, credit, balance: r.open.minus(credit) }; }).sort((a, b) => b.balance.cmp(a.balance));
    const list = arrange(found(all, q.q, ['name', 'phone']), q.sort, self('name', 'current', 'd30', 'd60', 'd90', 'over', 'credit', 'balance') as Record<string, keyof (typeof all)[number]>);
    const sum = (k: 'current' | 'd30' | 'd60' | 'd90' | 'over' | 'credit' | 'balance') => list.reduce((n, r) => n.plus(r[k]), zero);
    return { as_of: now, total: list.length, rows: paged(list, q), totals: { current: sum('current'), d30: sum('d30'), d60: sum('d60'), d90: sum('d90'), over: sum('over'), credit: sum('credit'), balance: sum('balance') } };
  }
  private send(me: Ctx, res: Response, side: Side, q: AgeingQuery) {
    return answer(this.db, me, res, 'ageing_reports', side === 'customer' ? 'Receivables' : 'Payables', q.format, (tx) => this.ageing(tx, me, side, q), (r) => r.rows.map((x) => ({ [side]: x.name, phone: x.phone, not_due: x.current, days_1_30: x.d30, days_31_60: x.d60, days_61_90: x.d90, over_90: x.over, unused_credit: x.credit, balance: x.balance })));
  }
  @Allow('ageing_reports', 'view') @Get('receivables') receivables(@Me() me: Ctx, @Res() res: Response, @Query(new Zod(ageingQuery)) q: AgeingQuery) { return this.send(me, res, 'customer', q); }
  @Allow('ageing_reports', 'view') @Get('payables')
  payables(@Me() me: Ctx, @Res() res: Response, @Query(new Zod(ageingQuery)) q: AgeingQuery) {
    if (!me.modules.has('bills')) throw new NotFoundException();
    return this.send(me, res, 'supplier', q);
  }
}

const GROUP: Record<string, [string, string]> = {
  customer: ['c.id::text', 'max(c.name)'], item: ["coalesce(l.item_id::text, 'none')", "coalesce(max(i.name), 'Other')"], salesman: ["coalesce(d.salesman_id::text, 'none')", "coalesce(max(u.name), 'No salesperson')"],
  category: ["coalesce(i.category_id::text, 'none')", "coalesce(max(g.name), 'Other')"], month: ["to_char(d.doc_date, 'YYYY-MM')", "to_char(d.doc_date, 'YYYY-MM')"],
};
const salesQuery = span.extend({ by: z.enum(['customer', 'item', 'salesman', 'category', 'month']).default('customer'), page: z.coerce.number().int().min(1).max(1000).default(1), ...view });
@Controller('sales-reports')
export class SalesReportsController {
  constructor(private readonly db: Db) {}
  /** Sales without tax, less what was credited. */
  @Allow('sales_reports', 'view') @Get()
  sales(@Me() me: Ctx, @Res() res: Response, @Query(new Zod(salesQuery)) q: z.infer<typeof salesQuery>) {
    return answer(this.db, me, res, 'sales_reports', `Sales by ${q.by}`, q.format, async (tx) => {
      const now = today((await settings(tx)).timezone);
      const to = q.to ? day(q.to) : now;
      const from = q.from ? day(q.from) : new Date(`${iso(to).slice(0, 7)}-01`);
      const [key, name] = GROUP[q.by]!;
      const part = (docs: string, lines: string, parent: string, sign: number, cost: string) => Prisma.sql`
        SELECT ${raw(key)} AS id, ${raw(name)} AS name, ${raw(sign > 0 ? 'count(DISTINCT d.id)' : '0')} AS documents, ${raw(String(sign))} * sum(l.quantity * l.unit_factor) AS quantity, ${raw(sign > 0 ? 'sum(l.line_total)' : '0')} AS sold, ${raw(sign < 0 ? 'sum(l.line_total)' : '0')} AS returned, ${raw(cost)} AS cost
        FROM ${raw(docs)} d JOIN ${raw(lines)} l ON l.${raw(parent)} = d.id JOIN customers c ON c.id = d.customer_id LEFT JOIN items i ON i.id = l.item_id LEFT JOIN categories g ON g.id = i.category_id LEFT JOIN users u ON u.id = d.salesman_id
        WHERE d.status = 'posted' ${raw(sign > 0 ? 'AND NOT d.is_opening' : '')} AND d.deleted_at IS NULL AND d.doc_date BETWEEN ${from}::date AND ${to}::date ${mine(me, 'd')} GROUP BY ${raw(key)}`;
      const got = await tx.$queryRaw<{ id: string; name: string; documents: number; quantity: Dec; sold: Dec; returned: Dec; net: Dec; cost: Dec }[]>`
        SELECT id, max(name) AS name, sum(documents)::int AS documents, sum(quantity) AS quantity, sum(sold) AS sold, sum(returned) AS returned, sum(sold) - sum(returned) AS net, sum(cost) AS cost
        FROM (${part('invoices', 'invoice_items', 'invoice_id', 1, 'sum(l.unit_cost * l.quantity)')} UNION ALL ${part('credit_notes', 'credit_note_items', 'credit_note_id', -1, '-coalesce(sum(l.unit_cost * l.quantity) FILTER (WHERE d.restock), 0)')}) t
        GROUP BY id ORDER BY ${q.by === 'month' ? Prisma.sql`id` : Prisma.sql`net DESC, name`} LIMIT 20000`;
      const rows = found(got, q.q, ['name']);
      const list = arrange(rows.map(({ cost, ...r }) => ({ ...r, ...(me.canSeeCost && { profit: r.net.minus(cost).toDecimalPlaces(4), profit_percent: r.net.isZero() ? null : r.net.minus(cost).div(r.net).mul(100).toDecimalPlaces(1) }) })), q.sort, self('name', 'documents', 'quantity', 'sold', 'returned', 'net', ...(me.canSeeCost ? ['profit', 'profit_percent'] : [])) as Record<string, 'name'>);
      const sum = (k: 'sold' | 'returned' | 'net') => rows.reduce((n, r) => n.plus(r[k]), zero);
      return { from, to, by: q.by, cost: me.canSeeCost, total: list.length, rows: paged(list, q), totals: { sold: sum('sold'), returned: sum('returned'), net: sum('net'), ...(me.canSeeCost && { profit: sum('net').minus(rows.reduce((n, r) => n.plus(r.cost), zero)) }) } };
    }, (r) => r.rows.map(({ id: _, name, ...x }) => ({ [q.by]: name, ...x })));
  }
}

const stockQuery = span.extend({ report: z.enum(['valuation', 'movement', 'slow']).default('valuation'), days: z.coerce.number().int().min(1).max(1000).default(60), page: z.coerce.number().int().min(1).max(1000).default(1), ...view });
@Controller('inventory-reports')
export class InventoryReportsController {
  constructor(private readonly db: Db) {}
  @Allow('inventory_reports', 'view') @Get()
  stock(@Me() me: Ctx, @Res() res: Response, @Query(new Zod(stockQuery)) q: z.infer<typeof stockQuery>) {
    const place = me.branchIds.length ? Prisma.sql`AND warehouse_id IN (SELECT id FROM warehouses WHERE branch_id IS NULL OR branch_id = ANY (${me.branchIds}::uuid[]))` : Prisma.empty;
    const names = { valuation: 'Stock Valuation', movement: 'Stock Movement', slow: 'Slow Items' };
    return answer(this.db, me, res, 'inventory_reports', names[q.report], q.format, async (tx) => {
      const now = today((await settings(tx)).timezone);
      const to = q.to ? day(q.to) : now;
      const from = q.from ? day(q.from) : new Date(`${iso(to).slice(0, 7)}-01`);
      const { timezone } = await tx.company_settings.findFirstOrThrow({ select: { timezone: true } });
      const base = Prisma.sql`SELECT i.id, i.sku, i.name, coalesce(g.name, '') AS category, u.symbol AS unit`;
      const joins = Prisma.sql`FROM items i JOIN units u ON u.id = i.base_unit_id LEFT JOIN categories g ON g.id = i.category_id`;
      let rows: Record<string, any>[];
      if (q.report === 'valuation') rows = await tx.$queryRaw`${base}, s.q AS on_hand, i.average_cost, s.q * i.average_cost AS stock_value, s.q * i.selling_price AS selling_value ${joins} JOIN (SELECT item_id, sum(quantity) AS q FROM stock_balances WHERE true ${place} GROUP BY 1) s ON s.item_id = i.id WHERE s.q <> 0 ORDER BY stock_value DESC, i.name LIMIT 20000`;
      else if (q.report === 'movement') rows = await tx.$queryRaw`${base}, s.opening, s.came_in, s.went_out, s.opening + s.came_in - s.went_out AS closing ${joins} JOIN (
        SELECT item_id, coalesce(sum(quantity) FILTER (WHERE d < ${from}::date), 0) AS opening, coalesce(sum(quantity) FILTER (WHERE d >= ${from}::date AND quantity > 0), 0) AS came_in, coalesce(-sum(quantity) FILTER (WHERE d >= ${from}::date AND quantity < 0), 0) AS went_out
        FROM (SELECT item_id, quantity, (moved_at AT TIME ZONE ${timezone})::date AS d FROM stock_movements WHERE true ${place}) m WHERE d <= ${to}::date GROUP BY 1) s ON s.item_id = i.id WHERE s.opening <> 0 OR s.came_in <> 0 OR s.went_out <> 0 ORDER BY i.name LIMIT 20000`;
      else rows = await tx.$queryRaw`${base}, s.q AS on_hand, s.q * i.average_cost AS stock_value, m.last_sold, CASE WHEN m.last_sold IS NULL THEN NULL ELSE ${now}::date - m.last_sold END AS days ${joins} JOIN (SELECT item_id, sum(quantity) AS q FROM stock_balances WHERE true ${place} GROUP BY 1) s ON s.item_id = i.id
        LEFT JOIN (SELECT item_id, max((moved_at AT TIME ZONE ${timezone})::date) AS last_sold FROM stock_movements WHERE quantity < 0 AND source_type IN ('invoice','delivery_note') ${place} GROUP BY 1) m ON m.item_id = i.id
        WHERE s.q > 0 AND (m.last_sold IS NULL OR m.last_sold < ${addDays(now, -q.days)}::date) ORDER BY m.last_sold NULLS FIRST, i.name LIMIT 20000`;
      rows = arrange(found(rows, q.q, ['sku', 'name', 'category']), q.sort, self('sku', 'name', 'category', 'on_hand', 'selling_value', 'opening', 'came_in', 'went_out', 'closing', 'last_sold', 'days', ...(me.canSeeCost ? ['average_cost', 'stock_value'] : [])));
      if (!me.canSeeCost) rows = rows.map(({ average_cost: _a, stock_value: _v, ...r }) => r);
      const value = me.canSeeCost && q.report !== 'movement' ? rows.reduce((n, r) => n.plus(r.stock_value), zero) : null;
      return { report: q.report, from, to, cost: me.canSeeCost, total: rows.length, rows: paged(rows, q), value };
    }, (r) => r.rows.map(({ id: _, ...x }) => x));
  }
}
