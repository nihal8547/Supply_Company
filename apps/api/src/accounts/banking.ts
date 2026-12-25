import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Injectable, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { settings } from '../common/links.js';
import { addDays, contains, day, today } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { openDay, post, reverse } from '../ledger/ledger.js';
import { Payments, positive } from './payments.js';
import { moneyAccount, notReconciled } from './settle.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
/** Balance of ledger accounts, optionally up to a day. */
export async function balances(tx: Tx, ids: string[], to?: Date): Promise<Map<string, Dec>> {
  const until = to ? Prisma.sql`AND j.journal_date <= ${to}::date` : Prisma.empty;
  const rows = await tx.$queryRaw<{ id: string; b: Dec }[]>`SELECT l.account_id AS id, sum(l.debit - l.credit) AS b FROM journal_lines l JOIN journals j ON j.id = l.journal_id WHERE l.account_id = ANY (${ids}::uuid[]) AND j.status = 'posted' ${until} GROUP BY 1`;
  return new Map(ids.map((id) => [id, rows.find((r) => r.id === id)?.b ?? new D(0)]));
}
export async function bankAccount(tx: Tx, id: string, lock = false) {
  if (lock) await tx.$queryRaw`SELECT 1 FROM bank_accounts WHERE id = ${id}::uuid FOR UPDATE`;
  const a = await tx.bank_accounts.findFirst({ where: { id, deleted_at: null } });
  if (!a) throw new NotFoundException('Account not found');
  return a;
}

const accountInput = z.strictObject({ name: text(100), kind: z.enum(['bank', 'cash', 'petty_cash']), bank_name: optionalText(100), iban: z.string().trim().max(40).regex(/^[A-Za-z0-9 ]*$/, 'Letters and numbers only').nullish().transform((v) => v || null), is_active: z.boolean().default(true) });
const transferInput = z.strictObject({ from_id: z.uuid('Choose an account'), to_id: z.uuid('Choose an account'), amount: positive, date: z.iso.date().optional(), reference: optionalText(200) });
const linesQuery = page.extend({ from: z.iso.date().optional(), to: z.iso.date().optional() });
const signed = z.string().trim().regex(/^-?\d{1,12}(\.\d{1,4})?$/, 'Enter an amount').refine((v) => Number(v) !== 0, 'Not 0');
const unsigned = z.string().trim().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Enter an amount');
const statementInput = z.strictObject({ rows: z.array(z.strictObject({ date: z.iso.date(), description: text(500), reference: optionalText(100), /** Below 0 for money that left. Banks that use two columns give money_in and money_out instead. */ amount: signed.optional(), money_in: unsigned.optional(), money_out: unsigned.optional() }).transform(({ money_in, money_out, ...r }, c) => {
    const amount = r.amount ?? new D(money_in ?? 0).minus(money_out ?? 0).toString();
    if (new D(amount).isZero()) { c.addIssue({ code: 'custom', message: 'A row has no amount' }); return z.NEVER; }
    return { ...r, amount };
  })).min(1, 'The file has no rows').max(2000, 'Import at most 2,000 rows at a time') });
const statementQuery = page.extend({ state: z.enum(['open', 'matched']).optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
const matchInput = z.strictObject({ journal_line_id: z.uuid() });
const recordInput = z.strictObject({ account_id: z.uuid('Choose an account'), memo: optionalText(300) });

/** Cash and bank accounts, money moved between them, and matching with the bank's own statement. */
@Controller('banking')
export class BankingController {
  constructor(private readonly db: Db) {}

  @Allow('banking', 'view') @Get()
  list(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const rows = await tx.bank_accounts.findMany({ where: { deleted_at: null }, orderBy: [{ is_active: 'desc' }, { created_at: 'asc' }] });
      const b = await balances(tx, rows.map((r) => r.account_id));
      const open = await tx.bank_transactions.groupBy({ by: ['bank_account_id'], where: { deleted_at: null, journal_line_id: null }, _count: true });
      return rows.map((r) => ({ ...r, balance: b.get(r.account_id), unmatched: open.find((o) => o.bank_account_id === r.id)?._count ?? 0 }));
    });
  }
  @Allow('banking', 'create') @Post()
  create(@Me() me: Ctx, @Body(new Zod(accountInput)) b: z.infer<typeof accountInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      // Every cash or bank account has its own ledger account, next to the others of its kind.
      const [from, to] = b.kind === 'bank' ? [1100, 1199] : [1000, 1099];
      await tx.$queryRaw`SELECT 1 FROM companies WHERE id = ${me.companyId}::uuid FOR UPDATE`;
      const used = new Set((await tx.accounts.findMany({ select: { code: true } })).map((a) => a.code));
      const code = Array.from({ length: to! - from! }, (_, i) => String(from! + i + 1)).find((c) => !used.has(c));
      if (!code) throw new ConflictException('No account number is free for this kind');
      const account = await tx.accounts.create({ data: { company_id: me.companyId, created_by: me.userId, code, name: b.name, type: 'asset' } });
      const a = await tx.bank_accounts.create({ data: { ...b, company_id: me.companyId, created_by: me.userId, account_id: account.id } });
      await audit(tx, me, 'create', 'bank_account', a.id, `Added account ${a.name}`, { after: a });
      return a;
    });
  }
  @Allow('banking', 'edit') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(accountInput)) b: z.infer<typeof accountInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await bankAccount(tx, id, true);
      if (before.kind !== b.kind && (before.kind === 'bank' || b.kind === 'bank') && (await tx.journal_lines.count({ where: { account_id: before.account_id } }))) throw new ConflictException('This account already has entries, so it stays a ' + before.kind.replace('_', ' ') + ' account');
      if (before.kind === 'van_cash') throw new ConflictException('Van cash is managed in Van Sales');
      if (!b.is_active) await this.mayClose(tx, before);
      const after = await tx.bank_accounts.update({ where: { id }, data: b });
      const ledger = await tx.accounts.findUniqueOrThrow({ where: { id: before.account_id } });
      if (!ledger.system_key) await tx.accounts.update({ where: { id: ledger.id }, data: { name: b.name } });
      await audit(tx, me, 'update', 'bank_account', id, `Changed account ${after.name}`, { before, after });
      return after;
    });
  }
  /** The last cash and the last bank account stay, because payments need them. */
  private async mayClose(tx: Tx, a: { id: string; kind: string; account_id: string }) {
    if (!(await balances(tx, [a.account_id])).get(a.account_id)!.isZero()) throw new ConflictException('Move the balance to another account first');
    if (a.kind !== 'petty_cash' && !(await tx.bank_accounts.count({ where: { id: { not: a.id }, kind: a.kind, is_active: true, deleted_at: null } }))) throw new ConflictException(`The company needs at least one ${a.kind} account`);
  }
  @Allow('banking', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const a = await bankAccount(tx, id, true);
      await this.mayClose(tx, a);
      const ledger = await tx.accounts.findUniqueOrThrow({ where: { id: a.account_id } });
      if (ledger.system_key || (await tx.journal_lines.count({ where: { account_id: a.account_id } })) || (await tx.bank_transactions.count({ where: { bank_account_id: id, deleted_at: null } })) || (await tx.payments_received.count({ where: { bank_account_id: id } })) || (await tx.payments_made.count({ where: { bank_account_id: id } }))) throw new ConflictException('This account was used. Make it inactive instead.');
      await tx.bank_accounts.update({ where: { id }, data: { deleted_at: new Date(), name: `${a.name} (deleted ${id.slice(0, 8)})` } });
      await tx.accounts.update({ where: { id: ledger.id }, data: { deleted_at: new Date(), code: `${ledger.code}-${id.slice(0, 8)}` } });
      await audit(tx, me, 'delete', 'bank_account', id, `Deleted account ${a.name}`);
      return { ok: true };
    });
  }

  /** Every entry of one account with the running balance, latest first. */
  @Allow('banking', 'view') @Get(':id/entries')
  entries(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(linesQuery)) q: z.infer<typeof linesQuery>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const a = await bankAccount(tx, id);
      const from = q.from ?? '1900-01-01';
      const to = q.to ?? '2999-12-31';
      const like = q.q ? `%${q.q.replace(/[\\%_]/g, '\\$&')}%` : '%';
      const rows = await tx.$queryRaw<{ id: string; total: number }[]>`
        WITH all_lines AS (
          SELECT l.id, l.journal_id, j.number, j.journal_date AS date, j.memo, j.source_type, j.source_id, j.reverses_id, l.debit, l.credit, sum(l.debit - l.credit) OVER (ORDER BY j.journal_date, j.created_at, l.id) AS balance, j.created_at
          FROM journal_lines l JOIN journals j ON j.id = l.journal_id WHERE l.account_id = ${a.account_id}::uuid AND j.status = 'posted'),
        found AS (SELECT t.*, count(*) OVER ()::int AS total FROM all_lines t WHERE date BETWEEN ${from}::date AND ${to}::date ${q.q ? Prisma.sql`AND (memo ILIKE ${like} OR EXISTS (SELECT 1 FROM journal_lines o LEFT JOIN customers c ON c.id = o.customer_id LEFT JOIN suppliers s ON s.id = o.supplier_id WHERE o.journal_id = t.journal_id AND coalesce(c.name, s.name) ILIKE ${like}))` : Prisma.empty}
          ORDER BY date DESC, created_at DESC, id DESC LIMIT ${q.size} OFFSET ${(q.page - 1) * q.size})
        SELECT f.id, f.journal_id, f.number, f.date, f.memo, f.source_type, f.source_id, f.debit, f.credit, f.balance, f.total, f.created_at,
          (SELECT max(coalesce(c.name, s.name)) FROM journal_lines o LEFT JOIN customers c ON c.id = o.customer_id LEFT JOIN suppliers s ON s.id = o.supplier_id WHERE o.journal_id = f.journal_id) AS party,
          EXISTS (SELECT 1 FROM bank_transactions b WHERE b.journal_line_id = f.id AND b.deleted_at IS NULL) AS matched, (f.reverses_id IS NOT NULL OR EXISTS (SELECT 1 FROM journals r WHERE r.reverses_id = f.journal_id)) AS voided
        FROM found f ORDER BY f.date DESC, f.created_at DESC, f.id DESC`;
      return { account: { ...a, balance: (await balances(tx, [a.account_id])).get(a.account_id) }, total: rows[0]?.total ?? 0, rows: rows.map(({ total: _, ...r }) => r) };
    });
  }

  /** Moves money between two of the company's own accounts, such as cash taken to the bank. */
  @Allow('banking', 'create') @Post('transfers')
  transfer(@Me() me: Ctx, @Body(new Zod(transferInput)) b: z.infer<typeof transferInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (b.from_id === b.to_id) throw new BadRequestException('Choose two different accounts');
      const [from, to] = [await bankAccount(tx, b.from_id), await bankAccount(tx, b.to_id)];
      if (!from.is_active || !to.is_active) throw new BadRequestException('One of the accounts is inactive');
      const date = b.date ? day(b.date) : await openDay(tx, today((await settings(tx)).timezone));
      const id = randomUUID();
      const j = await post(tx, me, { date, memo: `${from.name} to ${to.name}${b.reference ? `: ${b.reference}` : ''}`, type: 'transfer', id }, [{ account: to.account_id, debit: b.amount }, { account: from.account_id, credit: b.amount }]);
      await audit(tx, me, 'create', 'transfer', id, `Moved ${b.amount} from ${from.name} to ${to.name}`);
      return { id, number: j!.number };
    });
  }
  @Allow('banking', 'delete') @Post('transfers/:id/void') @HttpCode(200)
  voidTransfer(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ reason: text(500) }))) b: { reason: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const [j, more] = await tx.journals.findMany({ where: { source_type: 'transfer', source_id: id } });
      if (!j) throw new NotFoundException('Transfer not found');
      if (more) throw new ConflictException('This transfer is already void');
      await notReconciled(tx, 'transfer', id);
      await reverse(tx, me, 'transfer', id, j.journal_date, `Void ${j.memo}`);
      await audit(tx, me, 'void', 'transfer', id, `Voided transfer ${j.number}: ${b.reason}`);
      return { ok: true };
    });
  }

  /** The bank's statement, as read from its file. Rows that were imported before are left out. */
  @Allow('banking', 'edit') @Post(':id/statement')
  importStatement(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(statementInput)) b: z.infer<typeof statementInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const a = await bankAccount(tx, id, true);
      if (a.kind !== 'bank') throw new BadRequestException('Only a bank account has a statement');
      const dates = b.rows.map((r) => r.date).sort();
      const key = (d: string, amount: Dec, text: string, ref: string | null) => `${d}|${amount.toFixed(4)}|${text}|${ref ?? ''}`;
      // The same row can really be there twice, such as two equal card payments, so equal rows are counted.
      const have = new Map<string, number>();
      for (const r of await tx.bank_transactions.findMany({ where: { bank_account_id: id, deleted_at: null, transaction_date: { gte: day(dates[0]!), lte: day(dates.at(-1)!) } } })) { const k = key(r.transaction_date.toISOString().slice(0, 10), r.amount, r.description, r.reference); have.set(k, (have.get(k) ?? 0) + 1); }
      const fresh = b.rows.filter((r) => { const k = key(r.date, new D(r.amount), r.description, r.reference); const n = have.get(k) ?? 0; if (n) have.set(k, n - 1); return !n; });
      await tx.bank_transactions.createMany({ data: fresh.map((r) => ({ company_id: me.companyId, created_by: me.userId, bank_account_id: id, transaction_date: day(r.date), description: r.description, reference: r.reference, amount: r.amount })) });
      const matched = await this.auto(tx, me, a);
      await audit(tx, me, 'import', 'bank_account', id, `Imported ${fresh.length} statement lines into ${a.name}, ${matched} matched`);
      return { added: fresh.length, skipped: b.rows.length - fresh.length, matched };
    });
  }
  /** Matches lines where exactly one ledger entry has the same amount within a week. */
  private async auto(tx: Tx, me: Ctx, a: { id: string; account_id: string }) {
    const open = await tx.bank_transactions.findMany({ where: { bank_account_id: a.id, deleted_at: null, journal_line_id: null }, orderBy: { transaction_date: 'asc' }, take: 2000 });
    if (!open.length) return 0;
    const lines = await this.unmatched(tx, a.account_id, addDays(open[0]!.transaction_date, -7), addDays(open.at(-1)!.transaction_date, 7));
    let n = 0;
    for (const t of open) {
      const near = (x: { amount: Dec; date: Date }) => x.amount.eq(t.amount) && Math.abs(+x.date - +t.transaction_date) <= 7 * 86_400_000;
      const fits = lines.filter(near);
      const rivals = open.filter((o) => o.amount.eq(t.amount) && fits.some((f) => Math.abs(+f.date - +o.transaction_date) <= 7 * 86_400_000));
      if (fits.length !== 1 || rivals.length !== 1) continue;
      await tx.bank_transactions.update({ where: { id: t.id }, data: { journal_line_id: fits[0]!.id, reconciled_at: new Date() } });
      lines.splice(lines.indexOf(fits[0]!), 1);
      n++;
    }
    return n;
  }
  private unmatched(tx: Tx, account: string, from: Date, to: Date) {
    // A voided entry and its reversal cancel each other out and never reach the bank.
    return tx.$queryRaw<{ id: string; date: Date; memo: string; number: string; amount: Dec }[]>`
      SELECT l.id, j.journal_date AS date, j.memo, j.number, l.debit - l.credit AS amount FROM journal_lines l JOIN journals j ON j.id = l.journal_id
      WHERE l.account_id = ${account}::uuid AND j.status = 'posted' AND j.journal_date BETWEEN ${from}::date AND ${to}::date AND j.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM journals r WHERE r.reverses_id = j.id)
        AND NOT EXISTS (SELECT 1 FROM bank_transactions b WHERE b.journal_line_id = l.id AND b.deleted_at IS NULL) ORDER BY j.journal_date DESC, j.number DESC LIMIT 2000`;
  }
  @Allow('banking', 'view') @Get(':id/statement')
  statement(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(statementQuery)) q: z.infer<typeof statementQuery>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const a = await bankAccount(tx, id);
      const where: Prisma.bank_transactionsWhereInput = { bank_account_id: id, deleted_at: null, ...(q.state && { journal_line_id: q.state === 'open' ? null : { not: null } }), transaction_date: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined }, ...(q.q && { OR: [{ description: contains(q.q) }, { reference: contains(q.q) }] }) };
      const rows = await tx.bank_transactions.findMany({ where, orderBy: sorted<Prisma.bank_transactionsOrderByWithRelationInput>(q.sort, columns('transaction_date', 'description', 'amount'), [{ transaction_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { journal_lines: { select: { journals: { select: { number: true, memo: true, journal_date: true } } } } } });
      const sum = await tx.bank_transactions.aggregate({ where: { bank_account_id: id, deleted_at: null }, _sum: { amount: true } });
      return { account: { ...a, balance: (await balances(tx, [a.account_id])).get(a.account_id), statement_total: sum._sum.amount ?? '0' }, total: await tx.bank_transactions.count({ where }), rows: rows.map(({ journal_lines, ...r }) => ({ ...r, entry: journal_lines?.journals ?? null })) };
    });
  }
  /** Ledger entries that could be this statement line, the closest first. */
  @Allow('banking', 'view') @Get('statement/:id/candidates')
  candidates(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { t, a } = await this.line(tx, id);
      const rows = await this.unmatched(tx, a.account_id, addDays(t.transaction_date, -60), addDays(t.transaction_date, 60));
      const far = (r: { amount: Dec; date: Date }) => (r.amount.eq(t.amount) ? 0 : 1000) + Math.abs(+r.date - +t.transaction_date) / 86_400_000;
      return rows.filter((r) => r.amount.isPositive() === t.amount.isPositive()).sort((x, y) => far(x) - far(y)).slice(0, 30);
    });
  }
  private async line(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT 1 FROM bank_transactions WHERE id = ${id}::uuid FOR UPDATE`;
    const t = await tx.bank_transactions.findFirst({ where: { id, deleted_at: null } });
    if (!t) throw new NotFoundException('Statement line not found');
    return { t, a: await bankAccount(tx, t.bank_account_id) };
  }
  @Allow('banking', 'edit') @Post('statement/:id/match') @HttpCode(200)
  match(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(matchInput)) b: z.infer<typeof matchInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { t, a } = await this.line(tx, id);
      if (t.journal_line_id) throw new ConflictException('This line is already matched');
      const l = (await this.unmatched(tx, a.account_id, day('1900-01-01'), day('2999-12-31'))).find((x) => x.id === b.journal_line_id);
      if (!l) throw new BadRequestException('This entry is not open any more');
      if (!l.amount.eq(t.amount)) throw new BadRequestException(`The amounts differ: ${t.amount} on the statement, ${l.amount} in the books`);
      await tx.bank_transactions.update({ where: { id }, data: { journal_line_id: l.id, reconciled_at: new Date() } });
      await audit(tx, me, 'update', 'bank_account', a.id, `Matched a statement line of ${a.name} with ${l.number}`);
      return { ok: true };
    });
  }
  @Allow('banking', 'edit') @Post('statement/:id/unmatch') @HttpCode(200)
  unmatch(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { t, a } = await this.line(tx, id);
      if (!t.journal_line_id) throw new ConflictException('This line is not matched');
      await tx.bank_transactions.update({ where: { id }, data: { journal_line_id: null, reconciled_at: null } });
      await audit(tx, me, 'update', 'bank_account', a.id, `Took off a match on ${a.name}`);
      return { ok: true };
    });
  }
  /** Records a statement line that is not in the books yet, such as bank charges. */
  @Allow('banking', 'edit') @Post('statement/:id/record')
  record(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(recordInput)) b: z.infer<typeof recordInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { t, a } = await this.line(tx, id);
      if (t.journal_line_id) throw new ConflictException('This line is already matched');
      const other = await plainAccount(tx, b.account_id);
      const source = randomUUID();
      const j = await post(tx, me, { date: t.transaction_date, memo: b.memo ?? t.description, type: 'bank_entry', id: source }, [{ account: a.account_id, debit: t.amount }, { account: other.id, credit: t.amount, description: t.description }]);
      const l = await tx.journal_lines.findFirstOrThrow({ where: { journal_id: j!.id, account_id: a.account_id } });
      await tx.bank_transactions.update({ where: { id }, data: { journal_line_id: l.id, reconciled_at: new Date() } });
      await audit(tx, me, 'create', 'bank_account', a.id, `Recorded ${t.amount} on ${a.name} to ${other.name} as ${j!.number}`);
      return { number: j!.number };
    });
  }
  @Allow('banking', 'delete') @Delete('statement/:id')
  removeLine(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { t, a } = await this.line(tx, id);
      if (t.journal_line_id) throw new ConflictException('Take off the match first');
      await tx.bank_transactions.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'bank_account', a.id, `Deleted a statement line of ${a.name}`);
      return { ok: true };
    });
  }
}

/** Accounts that only documents may post to. Entries by hand would make them differ from the documents. */
export const CONTROL = ['receivable', 'payable', 'inventory', 'pdc_receivable', 'pdc_payable', 'grn_clearing', 'van_cash'];
export async function plainAccount(tx: Tx, id: string, money = false) {
  const a = await tx.accounts.findFirst({ where: { id, deleted_at: null } });
  const wrong = (message: string) => new BadRequestException({ message, fields: [{ field: 'account_id', message }] });
  if (!a || !a.is_active) throw wrong('Choose an account');
  if (a.system_key && CONTROL.includes(a.system_key)) throw wrong(`${a.name} is kept by its own documents, so nothing can be entered there by hand`);
  if (!money && (await tx.bank_accounts.count({ where: { account_id: id, deleted_at: null } }))) throw wrong('Use a transfer to move money between your own accounts');
  return a;
}

const chequeQuery = page.extend({ direction: z.enum(['received', 'issued']).optional(), status: z.enum(['open', 'pending', 'deposited', 'cleared', 'bounced', 'cancelled']).optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
const moveInput = z.strictObject({ bank_account_id: z.uuid().nullish(), date: z.iso.date().optional() });

/** Cheques from customers and to suppliers, from the day they are written until the bank pays them. */
@Injectable()
export class Cheques {
  constructor(private readonly db: Db, private readonly payments: Payments) {}
  list(me: Ctx, q: z.infer<typeof chequeQuery>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const real = { some: { status: { not: 'draft' }, deleted_at: null } };
      const where: Prisma.chequesWhereInput = {
        AND: [{ OR: [{ payments_received: real }, { payments_made: real }] }, ...(q.q ? [{ OR: [{ cheque_number: contains(q.q) }, { bank_name: contains(q.q) }, { customers: { name: contains(q.q) } }, { suppliers: { name: contains(q.q) } }] }] : [])],
        direction: q.direction, status: q.status === 'open' ? { in: ['pending', 'deposited'] } : q.status, due_on: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined },
      };
      const rows = await tx.cheques.findMany({ where, orderBy: sorted<Prisma.chequesOrderByWithRelationInput>(q.sort, columns('due_on', 'amount', 'status', 'cheque_number', 'bank_name'), [{ due_on: 'asc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { customers: { select: { name: true } }, suppliers: { select: { name: true } }, bank_accounts: { select: { name: true } }, payments_received: { select: { id: true, number: true } }, payments_made: { select: { id: true, number: true } } } });
      const sum = await tx.cheques.groupBy({ by: ['direction'], where: { ...where, status: { in: ['pending', 'deposited'] } }, _sum: { amount: true } });
      return {
        total: await tx.cheques.count({ where }), open: Object.fromEntries(sum.map((s) => [s.direction, s._sum.amount])),
        rows: rows.map(({ customers, suppliers, bank_accounts, payments_received: r, payments_made: m, ...c }) => ({ ...c, party: customers?.name ?? suppliers?.name ?? null, account: bank_accounts?.name ?? null, payment: r[0] ?? m[0] ?? null })),
      };
    });
  }
  private async load(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT 1 FROM cheques WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.cheques.findFirst({ where: { id, deleted_at: null }, include: { payments_received: true, payments_made: true } });
    const p = c && (c.payments_received[0] ?? c.payments_made[0]);
    if (!c || !p || p.status === 'draft' || p.deleted_at) throw new NotFoundException('Cheque not found');
    return { c, p };
  }
  deposit(me: Ctx, id: string, b: z.infer<typeof moveInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { c } = await this.load(tx, id);
      if (c.direction !== 'received' || c.status !== 'pending') throw new ConflictException(`This cheque is ${c.status}`);
      const now = today((await settings(tx)).timezone);
      if (c.due_on > (b.date ? day(b.date) : now)) throw new ConflictException(`This cheque can be deposited from ${c.due_on.toISOString().slice(0, 10)}`);
      const a = await moneyAccount(tx, 'bank', b.bank_account_id ?? c.bank_account_id);
      await tx.cheques.update({ where: { id }, data: { status: 'deposited', bank_account_id: a.id } });
      await audit(tx, me, 'update', 'cheque', id, `Took cheque ${c.cheque_number} to ${a.name}`);
      return { ok: true };
    });
  }
  /** The bank paid the cheque, so the money moves from cheques in hand to the bank account. */
  clear(me: Ctx, id: string, b: z.infer<typeof moveInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { c } = await this.load(tx, id);
      if (!['pending', 'deposited'].includes(c.status)) throw new ConflictException(`This cheque is ${c.status}`);
      const date = b.date ? day(b.date) : await openDay(tx, today((await settings(tx)).timezone));
      if (date < c.due_on) throw new ConflictException(`This cheque is dated ${c.due_on.toISOString().slice(0, 10)}`);
      const a = await moneyAccount(tx, 'bank', b.bank_account_id ?? c.bank_account_id);
      const sign = c.direction === 'received' ? 1 : -1;
      await post(tx, me, { date, memo: `Cheque ${c.cheque_number} cleared`, type: 'cheque', id }, [{ account: a.account_id, debit: c.amount.mul(sign) }, { account: sign > 0 ? 'pdc_receivable' : 'pdc_payable', credit: c.amount.mul(sign) }]);
      await tx.cheques.update({ where: { id }, data: { status: 'cleared', cleared_on: date, bank_account_id: a.id } });
      await audit(tx, me, 'update', 'cheque', id, `Cheque ${c.cheque_number} cleared at ${a.name}`);
      return { ok: true };
    });
  }
  /** The bank refused the cheque: the payment is taken back and its invoices are open again. */
  bounce(me: Ctx, id: string, reason: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { c, p } = await this.load(tx, id);
      if (!['pending', 'deposited', 'cleared'].includes(c.status)) throw new ConflictException(`This cheque is ${c.status}`);
      if (c.status === 'cleared') { await notReconciled(tx, 'cheque', id); await reverse(tx, me, 'cheque', id, c.cleared_on!, `Cheque ${c.cheque_number} returned`); }
      const side = c.direction === 'received' ? 'customer' : 'supplier';
      await this.payments.cancel(tx, me, side, p as any, `Cheque returned: ${reason}`);
      await tx.cheques.update({ where: { id }, data: { status: 'bounced', cleared_on: null } });
      await audit(tx, me, 'void', side === 'customer' ? 'payment_received' : 'payment_made', p.id, `Cheque ${c.cheque_number} was returned: ${reason}`);
      await tx.outbox_events.create({ data: { company_id: me.companyId, created_by: me.userId, event_type: 'cheque.bounced', payload: { id, payment_id: p.id }, idempotency_key: `cheque:${id}:bounced` } });
      return { ok: true };
    });
  }
}
@Controller('cheques')
export class ChequesController {
  constructor(private readonly cheques: Cheques) {}
  @Allow('cheques', 'view') @Get() list(@Me() me: Ctx, @Query(new Zod(chequeQuery)) q: z.infer<typeof chequeQuery>) { return this.cheques.list(me, q); }
  @Allow('cheques', 'edit') @Post(':id/deposit') @HttpCode(200) deposit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(moveInput)) b: z.infer<typeof moveInput>) { return this.cheques.deposit(me, id, b); }
  @Allow('cheques', 'edit') @Post(':id/clear') @HttpCode(200) clear(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(moveInput)) b: z.infer<typeof moveInput>) { return this.cheques.clear(me, id, b); }
  @Allow('cheques', 'edit') @Post(':id/bounce') @HttpCode(200) bounce(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ reason: text(500) }))) b: { reason: string }) { return this.cheques.bounce(me, id, b.reason); }
}
