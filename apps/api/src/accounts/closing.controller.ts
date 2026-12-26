import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { Id, optionalText, page, text, Zod } from '../common/http.js';
import { settings } from '../common/links.js';
import { day, today } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { post, reverse } from '../ledger/ledger.js';
import { amount } from '../purchases/costing.js';
import { balances } from './banking.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const monthEnd = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
/** Every posting takes a journal number, so holding that row means nothing is posted while a day or month is closed. */
const holdLedger = (tx: Tx) => tx.$queryRaw`SELECT 1 FROM number_sequences WHERE document_type = 'journal' FOR UPDATE`;

const month = z.strictObject({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });
@Controller('period-closing')
export class PeriodsController {
  constructor(private readonly db: Db) {}
  @Allow('period_closing', 'view') @Get()
  list(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const now = today((await settings(tx)).timezone);
      const first = await tx.journals.findFirst({ where: { status: 'posted' }, orderBy: { journal_date: 'asc' }, select: { journal_date: true } });
      const locked = await tx.accounting_periods.findMany({ where: { status: 'locked' }, orderBy: { ends_on: 'desc' } });
      const users = new Map((await tx.users.findMany({ where: { id: { in: locked.flatMap((l) => l.locked_by ?? []) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const until = locked[0]?.ends_on;
      const months = [];
      for (let d = new Date(`${iso(now).slice(0, 7)}-01`); months.length < 60 && d >= new Date(`${iso(first?.journal_date ?? now).slice(0, 7)}-01`); d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1))) {
        const p = locked.find((l) => +l.ends_on === +monthEnd(d));
        const is = !!until && monthEnd(d) <= until;
        months.push({ month: iso(d).slice(0, 7), status: is ? 'locked' : monthEnd(d) < now ? 'open' : 'running', locked_at: p?.locked_at ?? null, locked_by: p?.locked_by ? users.get(p.locked_by) ?? null : null, can_unlock: !!p && +p.ends_on === +until! });
      }
      return months;
    });
  }
  /** Things worth fixing before a month is locked. None of them stops it. */
  @Allow('period_closing', 'view') @Get('checks')
  checks(@Me() me: Ctx, @Query(new Zod(month)) q: { month: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const end = monthEnd(day(`${q.month}-01`));
      const drafts = { status: { in: ['draft', 'pending_approval'] }, doc_date: { lte: end }, deleted_at: null };
      const list: { label: string; count: number; path: string }[] = [
        { label: 'Invoices not posted', count: await tx.invoices.count({ where: drafts }), path: '/invoices' }, { label: 'Bills not posted', count: await tx.bills.count({ where: drafts }), path: '/bills' },
        { label: 'Credit notes not posted', count: await tx.credit_notes.count({ where: drafts }), path: '/credit-notes' }, { label: 'Supplier credits not posted', count: await tx.supplier_credits.count({ where: drafts }), path: '/supplier-credits' },
        { label: 'Payments received to confirm', count: await tx.payments_received.count({ where: { status: 'draft', payment_date: { lte: end }, deleted_at: null } }), path: '/payments-received' },
        { label: 'Payments made to confirm', count: await tx.payments_made.count({ where: { status: 'draft', payment_date: { lte: end }, deleted_at: null } }), path: '/payments-made' },
        { label: 'Journals not posted', count: await tx.journals.count({ where: { status: 'draft', journal_date: { lte: end }, deleted_at: null } }), path: '/journals' },
        { label: 'Goods received without a bill', count: await tx.goods_receipts.count({ where: { status: 'posted', doc_date: { lte: end }, deleted_at: null, goods_receipt_items: { some: { bill_items: { none: { bills: { status: 'posted' } } } } } } }), path: '/goods-receipts' },
        { label: 'Signed deliveries without an invoice', count: await tx.delivery_notes.count({ where: { status: 'delivered', doc_date: { lte: end }, deleted_at: null, invoices: { none: { status: { not: 'void' }, deleted_at: null } } } }), path: '/delivery-notes' },
        { label: 'Bank statement lines not matched', count: await tx.bank_transactions.count({ where: { journal_line_id: null, transaction_date: { lte: end }, deleted_at: null } }), path: '/banking' },
      ];
      return list.filter((c) => c.count && me.modules.has(c.path.slice(1).replaceAll('-', '_')));
    });
  }
  /** Locks a month and everything before it. */
  @Allow('period_closing', 'approve') @Post('lock') @HttpCode(200)
  lock(@Me() me: Ctx, @Body(new Zod(month)) b: { month: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      await holdLedger(tx);
      const starts_on = day(`${b.month}-01`);
      const ends_on = monthEnd(starts_on);
      if (ends_on >= today((await settings(tx)).timezone)) throw new ConflictException('A month can be locked once it is over');
      if (await tx.accounting_periods.count({ where: { status: 'locked', ends_on: { gte: ends_on } } })) throw new ConflictException('This month is already locked');
      const data = { status: 'locked', locked_by: me.userId, locked_at: new Date() };
      const p = await tx.accounting_periods.findFirst({ where: { starts_on, ends_on } });
      const done = p ? await tx.accounting_periods.update({ where: { id: p.id }, data }) : await tx.accounting_periods.create({ data: { ...data, company_id: me.companyId, created_by: me.userId, starts_on, ends_on } });
      await audit(tx, me, 'approve', 'accounting_period', done.id, `Locked ${b.month} and everything before it`);
      return { ok: true };
    });
  }
  @Allow('period_closing', 'approve') @Post('unlock') @HttpCode(200)
  unlock(@Me() me: Ctx, @Body(new Zod(month.extend({ reason: text(500) }))) b: { month: string; reason: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const p = await tx.accounting_periods.findFirst({ where: { status: 'locked' }, orderBy: { ends_on: 'desc' } });
      if (!p || iso(p.starts_on).slice(0, 7) !== b.month) throw new ConflictException('Only the last locked month can be unlocked');
      await tx.accounting_periods.update({ where: { id: p.id }, data: { status: 'open', locked_at: null, locked_by: null } });
      await audit(tx, me, 'update', 'accounting_period', p.id, `Unlocked ${b.month}: ${b.reason}`);
      return { ok: true };
    });
  }
}

const closeInput = z.strictObject({ date: z.iso.date().optional(), counts: z.array(z.strictObject({ bank_account_id: z.uuid(), counted: amount })).max(50), reason: optionalText(500), notes: optionalText(2000) });
/** The figures of a day, for the closing screen and the owner's report. */
export async function daySummary(tx: Tx, date: Date) {
  const n = (v: Dec | null | undefined) => v ?? new D(0);
  const inv = await tx.invoices.aggregate({ where: { doc_date: date, status: 'posted', is_opening: false }, _sum: { total: true }, _count: true });
  const credit = await tx.credit_notes.aggregate({ where: { doc_date: date, status: 'posted' }, _sum: { total: true } });
  const received = await tx.payments_received.groupBy({ by: ['method'], where: { payment_date: date, status: 'posted' }, _sum: { amount: true } });
  const paid = await tx.payments_made.aggregate({ where: { payment_date: date, status: 'posted' }, _sum: { amount: true } });
  const spent = await tx.expenses.aggregate({ where: { expense_date: date, status: 'posted' }, _sum: { amount: true } });
  const refunds = await tx.refunds.aggregate({ where: { refund_date: date, status: 'posted' }, _sum: { amount: true } });
  const owed = await tx.$queryRaw<{ k: string; b: Dec }[]>`SELECT a.system_key AS k, sum(l.debit - l.credit) AS b FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id WHERE a.system_key IN ('receivable','payable') AND j.status = 'posted' AND j.journal_date <= ${date}::date GROUP BY 1`;
  const method = (m: string) => n(received.find((r) => r.method === m)?._sum.amount);
  return {
    invoices: inv._count, sales: n(inv._sum.total), credit_notes: n(credit._sum.total), received_cash: method('cash'), received_bank: method('bank'), received_card: method('card'), received_cheque: method('cheque'),
    paid_suppliers: n(paid._sum.amount), expenses: n(spent._sum.amount), refunds: n(refunds._sum.amount), receivable: n(owed.find((o) => o.k === 'receivable')?.b), payable: n(owed.find((o) => o.k === 'payable')?.b).neg(),
  };
}
@Controller('day-closing')
export class DayClosingController {
  constructor(private readonly db: Db) {}
  private async cash(tx: Tx, date: Date) {
    const rows = await tx.bank_accounts.findMany({ where: { deleted_at: null, kind: { in: ['cash', 'petty_cash'] } }, orderBy: { created_at: 'asc' } });
    const b = await balances(tx, rows.map((r) => r.account_id), date);
    return rows.map((r) => ({ id: r.id, name: r.name, account_id: r.account_id, is_active: r.is_active, expected: b.get(r.account_id)! })).filter((r) => r.is_active || !r.expected.isZero());
  }
  @Allow('day_closing', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(page)) q: z.infer<typeof page>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where = { deleted_at: null };
      const last = await tx.day_closings.findFirst({ where, orderBy: { closing_date: 'desc' } });
      const rows = await tx.day_closings.findMany({ where, orderBy: { closing_date: 'desc' }, skip: (q.page - 1) * q.size, take: q.size, include: { users: { select: { name: true } } } });
      return { total: await tx.day_closings.count({ where }), last: last?.closing_date ?? null, today: today((await settings(tx)).timezone), rows: rows.map(({ users, ...r }) => ({ ...r, closed_by_name: users.name, difference: r.counted_cash.minus(r.expected_cash), can_reopen: r.id === last?.id && me.permissions.has('day_closing:approve') })) };
    });
  }
  @Allow('day_closing', 'view') @Get('preview')
  preview(@Me() me: Ctx, @Query(new Zod(z.strictObject({ date: z.iso.date().optional() }))) q: { date?: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const date = q.date ? day(q.date) : today((await settings(tx)).timezone);
      const closed = await tx.day_closings.findFirst({ where: { deleted_at: null, closing_date: { gte: date } }, orderBy: { closing_date: 'desc' }, select: { closing_date: true } });
      return {
        date, closed: closed?.closing_date ?? null, cash: await this.cash(tx, date), summary: await daySummary(tx, date),
        drafts: { invoices: await tx.invoices.count({ where: { status: { in: ['draft', 'pending_approval'] }, doc_date: { lte: date }, deleted_at: null } }), payments: await tx.payments_received.count({ where: { status: 'draft', payment_date: { lte: date }, deleted_at: null } }) },
      };
    });
  }
  /** Compares the counted cash with the books and closes the day. A difference is posted, with its reason. */
  @Allow('day_closing', 'create') @Post()
  close(@Me() me: Ctx, @Body(new Zod(closeInput)) b: z.infer<typeof closeInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      await holdLedger(tx);
      const s = await settings(tx);
      const now = today(s.timezone);
      const date = b.date ? day(b.date) : now;
      if (date > now) throw new BadRequestException('This day has not come yet');
      const last = await tx.day_closings.findFirst({ where: { deleted_at: null, closing_date: { gte: date } } });
      if (last) throw new ConflictException(`The day ${iso(last.closing_date)} is already closed`);
      const cash = await this.cash(tx, date);
      const counts = cash.map((c) => {
        const n = b.counts.find((x) => x.bank_account_id === c.id);
        if (!n) throw new BadRequestException(`Count the money in ${c.name}`);
        if (new D(n.counted).decimalPlaces() > s.decimals) throw new BadRequestException(`${c.name}: at most ${s.decimals} decimals`);
        return { ...c, counted: new D(n.counted), difference: new D(n.counted).minus(c.expected) };
      });
      if (b.counts.length !== cash.length) throw new BadRequestException('A cash account is there twice or was removed');
      const off = counts.filter((c) => !c.difference.isZero());
      if (off.length && !b.reason) throw new BadRequestException({ message: 'The counted cash differs from the books', fields: [{ field: 'reason', message: 'Write why the cash differs' }] });
      const id = randomUUID();
      await post(tx, me, { date, memo: `Cash count ${iso(date)}: ${b.reason ?? ''}`.slice(0, 300), type: 'day_closing', id }, off.flatMap((c) => [{ account: c.account_id, debit: c.difference }, { account: 'cash_difference', credit: c.difference, description: c.name }]));
      const sum = (k: 'expected' | 'counted') => counts.reduce((n, c) => n.plus(c[k]), new D(0));
      const summary = { ...(await daySummary(tx, date)), cash: counts.map((c) => ({ name: c.name, expected: c.expected, counted: c.counted, difference: c.difference })), notes: b.notes };
      const closing = await tx.day_closings.create({ data: { id, company_id: me.companyId, created_by: me.userId, closed_by: me.userId, closing_date: date, expected_cash: sum('expected'), counted_cash: sum('counted'), difference_reason: off.length ? b.reason : null, summary: JSON.parse(JSON.stringify(summary)) } });
      await audit(tx, me, 'create', 'day_closing', id, `Closed the day ${iso(date)}${off.length ? ` with a difference of ${sum('counted').minus(sum('expected'))}` : ''}`);
      await tx.outbox_events.create({ data: { company_id: me.companyId, created_by: me.userId, event_type: 'day.closed', payload: { id, date: iso(date) }, idempotency_key: `day:${id}` } });
      return { id: closing.id };
    });
  }
  @Allow('day_closing', 'approve') @Post(':id/reopen') @HttpCode(200)
  reopen(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ reason: text(500) }))) b: { reason: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      await holdLedger(tx);
      const last = await tx.day_closings.findFirst({ where: { deleted_at: null }, orderBy: { closing_date: 'desc' } });
      if (!last || !(await tx.day_closings.count({ where: { id, deleted_at: null } }))) throw new NotFoundException('Day closing not found');
      if (last.id !== id) throw new ConflictException('Reopen the later days first');
      if (await tx.accounting_periods.count({ where: { status: 'locked', ends_on: { gte: last.closing_date } } })) throw new ConflictException('This month is locked');
      await tx.day_closings.update({ where: { id }, data: { deleted_at: new Date() } });
      await reverse(tx, me, 'day_closing', id, last.closing_date, `Reopen ${iso(last.closing_date)}`);
      await audit(tx, me, 'update', 'day_closing', id, `Reopened the day ${iso(last.closing_date)}: ${b.reason}`);
      return { ok: true };
    });
  }
}
