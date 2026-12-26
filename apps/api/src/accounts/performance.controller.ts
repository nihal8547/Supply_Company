import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { arrange, Id, Zod } from '../common/http.js';
import { settings } from '../common/links.js';
import { addDays, day, today } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { amount } from '../purchases/costing.js';
import { answer } from './reports.controller.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
const zero = new D(0);
const month = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/, 'Choose a month');
const query = z.strictObject({ month: month.optional(), sort: z.string().max(30).optional(), format: z.enum(['xlsx']).optional() });
const targetInput = z.strictObject({
  month, /** The same target for this many months, starting with this one. */ months: z.int().min(1).max(12).default(1),
  rows: z.array(z.strictObject({ user_id: z.uuid(), /** Empty or 0 takes the target away. */ amount: amount.nullable() })).min(1).max(500),
});

const first = (m: string) => day(`${m}-01`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const label = (d: Date) => iso(d).slice(0, 7);
const move = (d: Date, months: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
const percent = (a: Dec, b: Dec) => (b.gt(0) ? a.div(b).mul(100).toDecimalPlaces(1) : null);
/** How much better or worse than before. Nothing to compare with gives no figure. */
const change = (now: Dec, before: Dec) => (before.gt(0) ? now.minus(before).div(before).mul(100).toDecimalPlaces(1) : null);

interface Figures { sales: Dec; profit: Dec; collected: Dec; invoices: number; quotations: number; won: number }
const NOTHING: Figures = { sales: zero, profit: zero, collected: zero, invoices: 0, quotations: 0, won: 0 };
const plus = (a: Figures, b: Figures): Figures => ({ sales: a.sales.plus(b.sales), profit: a.profit.plus(b.profit), collected: a.collected.plus(b.collected), invoices: a.invoices + b.invoices, quotations: a.quotations + b.quotations, won: a.won + b.won });

/**
 * What every salesperson did between two days, by month. Sales are posted invoices without tax, less credit notes.
 * Collected is posted payments, less what was given back. An answer of a quotation counts in the month of the quotation.
 */
async function figures(tx: Tx, me: Ctx, from: Date, to: Date) {
  const where = (date: string, party = 'd.salesman_id') => Prisma.sql`d.status NOT IN ('draft','void') AND d.deleted_at IS NULL AND ${Prisma.raw(date)} BETWEEN ${from}::date AND ${to}::date ${me.ownRecordsOnly ? Prisma.sql`AND ${Prisma.raw(party)} = ${me.userId}::uuid` : Prisma.empty}`;
  const branch = me.branchIds.length ? Prisma.sql`AND (d.branch_id IS NULL OR d.branch_id = ANY (${me.branchIds}::uuid[]))` : Prisma.empty;
  const payer = me.branchIds.length ? Prisma.sql`AND EXISTS (SELECT 1 FROM customers c WHERE c.id = d.customer_id AND (c.branch_id IS NULL OR c.branch_id = ANY (${me.branchIds}::uuid[])))` : Prisma.empty;
  const rows = await tx.$queryRaw<({ id: string | null; month: string } & Figures)[]>`
    SELECT id, month, coalesce(sum(sales), 0) AS sales, coalesce(sum(sales - cost), 0) AS profit, coalesce(sum(collected), 0) AS collected, sum(invoices)::int AS invoices, sum(quotations)::int AS quotations, sum(won)::int AS won FROM (
      SELECT d.salesman_id AS id, to_char(d.doc_date, 'YYYY-MM') AS month, d.total - d.tax_total AS sales, (SELECT coalesce(sum(l.unit_cost * l.quantity), 0) FROM invoice_items l WHERE l.invoice_id = d.id) AS cost, 0 AS collected, 1 AS invoices, 0 AS quotations, 0 AS won FROM invoices d WHERE ${where('d.doc_date')} AND d.status = 'posted' AND NOT d.is_opening ${branch}
      UNION ALL SELECT d.salesman_id, to_char(d.doc_date, 'YYYY-MM'), -(d.total - d.tax_total), CASE WHEN d.restock THEN -(SELECT coalesce(sum(l.unit_cost * l.quantity), 0) FROM credit_note_items l WHERE l.credit_note_id = d.id) ELSE 0 END, 0, 0, 0, 0 FROM credit_notes d WHERE ${where('d.doc_date')} AND d.status = 'posted' ${branch}
      UNION ALL SELECT d.salesman_id, to_char(d.payment_date, 'YYYY-MM'), 0, 0, d.amount, 0, 0, 0 FROM payments_received d WHERE ${where('d.payment_date')} AND d.method <> 'opening' ${payer}
      UNION ALL SELECT p.salesman_id, to_char(d.refund_date, 'YYYY-MM'), 0, 0, -d.amount, 0, 0, 0 FROM refunds d JOIN payments_received p ON p.id = d.payment_received_id WHERE ${where('d.refund_date', 'p.salesman_id')} AND p.method <> 'opening' ${payer}
      UNION ALL SELECT d.salesman_id, to_char(d.doc_date, 'YYYY-MM'), 0, 0, 0, 0, 1, CASE WHEN d.status IN ('accepted','converted') THEN 1 ELSE 0 END FROM quotations d WHERE ${where('d.doc_date')} AND d.status NOT IN ('pending_approval','cancelled') ${branch}
    ) t GROUP BY 1, 2`;
  return rows.map(({ id, ...r }) => ({ ...r, id: id ?? 'none' }));
}
type Row = Awaited<ReturnType<typeof figures>>[number];
const total = (rows: Row[]) => rows.reduce<Figures>(plus, NOTHING);

/** A month, and the days it is compared with: while the month still runs, only the same days of the month before. */
function period(q: string | undefined, now: Date) {
  const start = q ? first(q) : first(label(now));
  if (start > now) throw new BadRequestException('This month has not started yet');
  const end = addDays(move(start, 1), -1);
  const running = end > now;
  const before = move(start, -1);
  const beforeEnd = addDays(start, -1);
  const same = new Date(Math.min(+addDays(before, now.getUTCDate() - 1), +beforeEnd));
  return { start, end: running ? now : end, running, before, compareTo: running ? same : beforeEnd };
}
const shown = (me: Ctx, f: Figures, target: Dec, previous: Dec) => {
  const { profit, ...rest } = f;
  return { ...rest, ...(me.canSeeCost && { profit }), target: target.gt(0) ? target : null, achieved_percent: percent(f.sales, target), left: target.gt(0) ? D.max(0, target.minus(f.sales)) : null, previous, change_percent: change(f.sales, previous), won_percent: f.quotations ? new D(f.won).div(f.quotations).mul(100).toDecimalPlaces(1) : null };
};

@Controller('sales-performance')
export class SalesPerformanceController {
  constructor(private readonly db: Db) {}

  /** Who can sell: the owner, and everyone with the right to make quotations, orders or invoices. */
  private people(tx: Tx, me: Ctx) {
    return tx.$queryRaw<{ id: string; name: string }[]>`
      SELECT u.id, u.name FROM users u WHERE u.deleted_at IS NULL AND u.status = 'active' AND u.company_id = ${me.companyId}::uuid ${me.ownRecordsOnly ? Prisma.sql`AND u.id = ${me.userId}::uuid` : Prisma.empty}
        AND (u.is_owner OR EXISTS (SELECT 1 FROM user_roles r JOIN role_permissions p ON p.role_id = r.role_id WHERE r.user_id = u.id AND p.action = 'create' AND p.module_key IN ('quotations','sales_orders','invoices','van_sales'))) ORDER BY u.name`;
  }

  @Allow('sales_performance', 'view') @Get()
  team(@Me() me: Ctx, @Res() res: Response, @Query(new Zod(query)) q: z.infer<typeof query>) {
    return answer(this.db, me, res, 'sales_performance', `Sales Performance ${q.month ?? ''}`.trim(), q.format, async (tx) => {
      const now = today((await settings(tx)).timezone);
      const p = period(q.month, now);
      const trendFrom = move(p.start, -5);
      const [all, previous, targets, people] = [await figures(tx, me, trendFrom, p.end), await figures(tx, me, p.before, p.compareTo), await tx.sales_targets.findMany({ where: { month: { gte: trendFrom, lte: p.start }, ...(me.ownRecordsOnly && { user_id: me.userId }) } }), await this.people(tx, me)];
      const names = new Map(people.map((u) => [u.id, u.name]));
      const m = label(p.start);
      const here = all.filter((r) => r.month === m);
      // Someone who left, or no longer sells, stays in the months they sold in.
      const others = [...new Set([...here, ...previous].map((r) => r.id).concat(targets.filter((t) => +t.month === +p.start).map((t) => t.user_id)))].filter((id) => id !== 'none' && !names.has(id));
      if (others.length) for (const u of await tx.users.findMany({ where: { id: { in: others } }, select: { id: true, name: true } })) names.set(u.id, u.name);
      if ([...here, ...previous].some((r) => r.id === 'none')) names.set('none', 'No salesperson');
      const target = (id: string, at: Date) => targets.find((t) => t.user_id === id && +t.month === +at)?.amount ?? zero;
      const rows = [...names].map(([id, name]) => ({ id, name, ...shown(me, total(here.filter((r) => r.id === id)), target(id, p.start), total(previous.filter((r) => r.id === id)).sales) }));
      const months = Array.from({ length: 6 }, (_, i) => move(trendFrom, i));
      return {
        month: m, running: p.running, compared_with: { from: p.before, to: p.compareTo }, cost: me.canSeeCost, own: me.ownRecordsOnly,
        rows: arrange(rows.sort((a, b) => b.sales.cmp(a.sales) || a.name.localeCompare(b.name)), q.sort, { name: 'name', sales: 'sales', target: 'target', achieved_percent: 'achieved_percent', change_percent: 'change_percent', invoices: 'invoices', quotations: 'quotations', won_percent: 'won_percent', collected: 'collected', ...(me.canSeeCost && { profit: 'profit' }) }),
        totals: shown(me, total(here), targets.filter((t) => +t.month === +p.start).reduce((n, t) => n.plus(t.amount), zero), total(previous).sales),
        trend: months.map((at) => ({ month: label(at), sales: total(all.filter((r) => r.month === label(at))).sales, target: targets.filter((t) => +t.month === +at).reduce((n, t) => n.plus(t.amount), zero) })),
      };
    }, (r) => r.rows.map(({ id: _, name, sales, target, achieved_percent, left, previous, change_percent, ...x }) => ({ salesperson: name, sales, target, achieved_percent, left_to_target: left, compared_month: previous, change_percent, ...x })));
  }

  /** One salesperson: twelve months, each against its target and the month before, and their best customers. */
  @Allow('sales_performance', 'view') @Get('people/:id')
  one(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(query.pick({ month: true }))) q: { month?: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const user = me.ownRecordsOnly && id !== me.userId ? null : await tx.users.findFirst({ where: { id }, select: { id: true, name: true } });
      if (!user) throw new NotFoundException('Salesperson not found');
      const p = period(q.month, today((await settings(tx)).timezone));
      const from = move(p.start, -12);
      const rows = (await figures(tx, me, from, p.end)).filter((r) => r.id === id);
      const same = total((await figures(tx, me, p.before, p.compareTo)).filter((r) => r.id === id)).sales;
      const targets = await tx.sales_targets.findMany({ where: { user_id: id, month: { gte: from, lte: p.start } } });
      const months = Array.from({ length: 12 }, (_, i) => move(p.start, i - 11)).map((at) => {
        const f = (d: Date) => total(rows.filter((r) => r.month === label(d)));
        return { month: label(at), ...shown(me, f(at), targets.find((t) => +t.month === +at)?.amount ?? zero, +at === +p.start ? same : f(move(at, -1)).sales) };
      });
      const own = me.branchIds.length ? Prisma.sql`AND (d.branch_id IS NULL OR d.branch_id = ANY (${me.branchIds}::uuid[]))` : Prisma.empty;
      const customers = await tx.$queryRaw<{ id: string; name: string; sales: Dec }[]>`
        SELECT c.id, c.name, sum(d.v) AS sales FROM (
          SELECT customer_id, salesman_id, branch_id, doc_date, total - tax_total AS v FROM invoices WHERE status = 'posted' AND NOT is_opening UNION ALL SELECT customer_id, salesman_id, branch_id, doc_date, tax_total - total FROM credit_notes WHERE status = 'posted'
        ) d JOIN customers c ON c.id = d.customer_id WHERE d.salesman_id = ${id}::uuid AND d.doc_date BETWEEN ${p.start}::date AND ${p.end}::date ${own} GROUP BY c.id ORDER BY sales DESC, c.name LIMIT 10`;
      return { ...user, month: label(p.start), running: p.running, compared_with: { from: p.before, to: p.compareTo }, cost: me.canSeeCost, now: months.at(-1), months, customers };
    });
  }

  /** The targets of one month, for the form that sets them. */
  @Allow('sales_performance', 'edit') @Get('targets')
  targets(@Me() me: Ctx, @Query(new Zod(z.strictObject({ month }))) q: { month: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const at = first(q.month);
      const have = await tx.sales_targets.findMany({ where: { month: { in: [at, move(at, -1)] } }, include: { users: { select: { name: true } } } });
      const people = await this.people(tx, me);
      const former = have.filter((t) => +t.month === +at && !people.some((u) => u.id === t.user_id)).map((t) => ({ id: t.user_id, name: t.users.name }));
      const amount = (id: string, m: Date) => have.find((t) => t.user_id === id && +t.month === +m)?.amount ?? null;
      return { month: q.month, rows: [...people, ...former].map((u) => ({ user_id: u.id, name: u.name, amount: amount(u.id, at), last_month: amount(u.id, move(at, -1)) })) };
    });
  }
  @Allow('sales_performance', 'edit') @Put('targets')
  setTargets(@Me() me: Ctx, @Body(new Zod(targetInput)) b: z.infer<typeof targetInput>) {
    if (me.ownRecordsOnly) throw new ForbiddenException('You cannot set targets');
    return this.db.tenant(me.companyId, async (tx) => {
      const ids = b.rows.map((r) => r.user_id);
      if (new Set(ids).size !== ids.length) throw new BadRequestException('A person is listed twice');
      if ((await tx.users.count({ where: { id: { in: ids } } })) !== ids.length) throw new BadRequestException('Unknown salesperson');
      const { decimals } = await settings(tx);
      if (b.rows.some((r) => r.amount && new D(r.amount).decimalPlaces() > decimals)) throw new BadRequestException(`At most ${decimals} decimals`);
      const months = Array.from({ length: b.months }, (_, i) => move(first(b.month), i));
      const before = await tx.sales_targets.findMany({ where: { user_id: { in: ids }, month: { in: months } }, select: { user_id: true, month: true, amount: true } });
      const keep = b.rows.filter((r) => r.amount && new D(r.amount).gt(0));
      await tx.sales_targets.deleteMany({ where: { user_id: { in: ids }, month: { in: months } } });
      await tx.sales_targets.createMany({ data: months.flatMap((m) => keep.map((r) => ({ company_id: me.companyId, created_by: me.userId, user_id: r.user_id, month: m, amount: r.amount! }))) });
      await audit(tx, me, 'update', 'sales_target', null, `Set sales targets from ${b.month}${b.months > 1 ? ` for ${b.months} months` : ''}`, { before, after: b });
      return { ok: true };
    });
  }
}
