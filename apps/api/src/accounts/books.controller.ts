import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Allow, Me, SavesNothing, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { arrange, columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { history, settings } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { contains, day, today } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { openDay, post, reverse } from '../ledger/ledger.js';
import { amount } from '../purchases/costing.js';
import { picture } from '../sales/deliveries.js';
import { CONTROL, balances, plainAccount } from './banking.js';
import { positive } from './payments.js';
import { notReconciled } from './settle.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
const reason = z.strictObject({ reason: text(500) });

const expenseInput = z.strictObject({
  expense_date: z.iso.date().optional(), account_id: z.uuid('Choose an account'), bank_account_id: z.uuid('Choose how it was paid'), supplier_id: z.uuid().nullish(), amount: positive, tax_amount: amount.default('0'), description: text(500),
  /** A photo of the receipt. Leave out to keep the one that is there. */
  receipt: picture(500).nullish(),
});
const expenseQuery = page.extend({ status: z.enum(['posted', 'void']).optional(), account_id: z.uuid().optional(), bank_account_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });

/** Fuel and service costs keep their litres and odometer on the vehicle, so they change there. */
async function notOfVehicle(tx: Tx, id: string) {
  if (await tx.vehicle_expenses.count({ where: { expense_id: id, deleted_at: null } })) throw new ConflictException('This expense comes from a vehicle. Change it in Vehicles & Drivers.');
}
/** Saves an expense and posts it. A changed one takes back its old entry and posts a new one. */
export async function postExpense(tx: Tx, me: Ctx, id: string | null, b: Omit<z.infer<typeof expenseInput>, 'receipt'> & { vehicle_id?: string }) {
  const before = id ? await tx.expenses.findUniqueOrThrow({ where: { id } }) : null;
  if (before && before.status !== 'posted') throw new ConflictException(`This expense is ${before.status}`);
  const s = await settings(tx);
  if ([b.amount, b.tax_amount].some((v) => new D(v).decimalPlaces() > s.decimals)) throw new BadRequestException(`At most ${s.decimals} decimals`);
  if (new D(b.tax_amount).gte(b.amount)) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'tax_amount', message: 'The tax is part of the amount, so it must be less' }] });
  const account = await plainAccount(tx, b.account_id);
  const paid = await tx.bank_accounts.findFirst({ where: { id: b.bank_account_id, deleted_at: null, is_active: true } });
  if (!paid) throw new BadRequestException('Choose how it was paid');
  if (b.supplier_id && !(await tx.suppliers.count({ where: { id: b.supplier_id, deleted_at: null } }))) throw new BadRequestException('Choose a supplier');
  const expense_date = b.expense_date ? day(b.expense_date) : await openDay(tx, today(s.timezone));
  const data = { ...b, supplier_id: b.supplier_id ?? null, expense_date };
  const e = before ? await tx.expenses.update({ where: { id: before.id }, data }) : await tx.expenses.create({ data: { ...data, company_id: me.companyId, created_by: me.userId, number: await nextNumber(tx, 'expense') } });
  const same = before && before.amount.eq(e.amount) && before.tax_amount.eq(e.tax_amount) && before.account_id === e.account_id && before.bank_account_id === e.bank_account_id && +before.expense_date === +e.expense_date;
  if (!same) {
    if (before) { await notReconciled(tx, 'expense', e.id); await reverse(tx, me, 'expense', e.id, before.expense_date, `Change expense ${e.number}`); }
    await post(tx, me, { date: expense_date, memo: `Expense ${e.number}: ${e.description}`.slice(0, 300), type: 'expense', id: e.id }, [{ account: account.id, debit: e.amount.minus(e.tax_amount), description: e.description }, { account: 'tax_payable', debit: e.tax_amount }, { account: paid.account_id, credit: e.amount }]);
  }
  await audit(tx, me, before ? 'update' : 'create', 'expense', e.id, `${before ? 'Changed' : 'Recorded'} expense ${e.number}`, { before, after: e });
  return e;
}
export async function voidExpense(tx: Tx, me: Ctx, id: string, reason: string) {
  const e = await tx.expenses.findUniqueOrThrow({ where: { id } });
  if (e.status !== 'posted') throw new ConflictException('This expense is already void');
  await notReconciled(tx, 'expense', id);
  await tx.expenses.update({ where: { id }, data: { status: 'void', void_reason: reason } });
  await reverse(tx, me, 'expense', id, e.expense_date, `Void expense ${e.number}`);
  await audit(tx, me, 'void', 'expense', id, `Voided expense ${e.number}: ${reason}`);
}

/** Money the company spent. The amount includes tax. */
@Controller('expenses')
export class ExpensesController {
  constructor(private readonly db: Db) {}
  private seen = (me: Ctx) => ({ deleted_at: null, ...(me.ownRecordsOnly && { created_by: me.userId }) });

  @Allow('expenses', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(expenseQuery)) q: z.infer<typeof expenseQuery>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.expensesWhereInput = { AND: [this.seen(me)], status: q.status, account_id: q.account_id, bank_account_id: q.bank_account_id, expense_date: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined }, ...(q.q && { OR: [{ number: contains(q.q) }, { description: contains(q.q) }, { suppliers: { name: contains(q.q) } }] }) };
      const rows = await tx.expenses.findMany({ where, orderBy: sorted<Prisma.expensesOrderByWithRelationInput>(q.sort, { ...columns('number', 'expense_date', 'description', 'amount', 'status'), account: (d) => ({ accounts: { name: d } }) }, [{ expense_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { accounts: { select: { name: true } }, bank_accounts: { select: { name: true } }, suppliers: { select: { name: true } } } });
      const sum = await tx.expenses.aggregate({ where: { AND: [where, { status: 'posted' }] }, _sum: { amount: true } });
      return { total: await tx.expenses.count({ where }), sum: sum._sum.amount ?? '0', rows: rows.map(({ accounts, bank_accounts, suppliers, ...r }) => ({ ...r, account: accounts.name, paid_from: bank_accounts?.name ?? null, supplier: suppliers?.name ?? null })) };
    });
  }
  @Allow('expenses', 'view') @Get('options')
  options(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => ({
      accounts: await tx.accounts.findMany({ where: { deleted_at: null, is_active: true, type: 'expense' }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true } }),
      paid_from: await tx.bank_accounts.findMany({ where: { deleted_at: null, is_active: true, kind: { not: 'van_cash' } }, orderBy: { created_at: 'asc' }, select: { id: true, name: true, kind: true } }),
      suppliers: me.permissions.has('suppliers:view') ? await tx.suppliers.findMany({ where: { deleted_at: null, is_active: true }, orderBy: { name: 'asc' }, take: 1000, select: { id: true, name: true } }) : [],
    }));
  }
  @Allow('expenses', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { accounts, bank_accounts, suppliers, ...e } = await this.load(tx, me, id);
      return { ...e, account: accounts.name, paid_from: bank_accounts?.name ?? null, supplier: suppliers?.name ?? null, has_receipt: !!(await tx.attachments.count({ where: this.photo(id) })), history: await history(tx, 'expense', id) };
    });
  }
  private photo = (id: string) => ({ entity_type: 'expense', entity_id: id, deleted_at: null });
  private async load(tx: Tx, me: Ctx, id: string, lock = false) {
    if (lock) await tx.$queryRaw`SELECT 1 FROM expenses WHERE id = ${id}::uuid FOR UPDATE`;
    const e = await tx.expenses.findFirst({ where: { AND: [{ id }, this.seen(me)] }, include: { accounts: { select: { name: true } }, bank_accounts: { select: { name: true } }, suppliers: { select: { name: true } } } });
    if (!e) throw new NotFoundException('Expense not found');
    return e;
  }
  @Allow('expenses', 'view') @Get(':id/receipt')
  async receipt(@Me() me: Ctx, @Param('id', Id) id: string, @Res() res: Response) {
    const f = await this.db.tenant(me.companyId, async (tx) => { await this.load(tx, me, id); return tx.attachments.findFirst({ where: this.photo(id), select: { mime_type: true, content: true } }); });
    if (!f?.content) throw new NotFoundException('No receipt');
    res.set({ 'Content-Type': f.mime_type, 'Content-Disposition': 'inline' }).send(Buffer.from(f.content));
  }
  @Allow('expenses', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(expenseInput)) b: z.infer<typeof expenseInput>) { return this.save(me, null, b); }
  /** A changed expense takes back its old entry and posts a new one, so the ledger keeps both. */
  @Allow('expenses', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(expenseInput)) b: z.infer<typeof expenseInput>) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, { receipt, ...b }: z.infer<typeof expenseInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (id) { await this.load(tx, me, id, true); await notOfVehicle(tx, id); }
      const e = await postExpense(tx, me, id, b);
      if (receipt !== undefined) await tx.attachments.updateMany({ where: this.photo(e.id), data: { deleted_at: new Date(), content: null } });
      if (receipt) await tx.attachments.create({ data: { company_id: me.companyId, created_by: me.userId, entity_type: 'expense', entity_id: e.id, file_name: 'receipt', mime_type: receipt.mime, size_bytes: receipt.content.length, storage_key: `db:${randomUUID()}`, content: new Uint8Array(receipt.content) } });
      return { id: e.id, number: e.number };
    });
  }
  @Allow('expenses', 'delete') @Post(':id/void') @HttpCode(200)
  void(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(reason)) b: { reason: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      await this.load(tx, me, id, true);
      await notOfVehicle(tx, id);
      await voidExpense(tx, me, id, b.reason);
      return { ok: true };
    });
  }
}

const journalInput = z.strictObject({
  journal_date: z.iso.date().optional(), memo: text(300), draft: z.boolean().default(true),
  lines: z.array(z.strictObject({ account_id: z.uuid('Choose an account'), description: optionalText(300), debit: amount.default('0'), credit: amount.default('0') })).min(2, 'Add at least two lines').max(200),
});
const journalQuery = page.extend({ status: z.enum(['draft', 'posted']).optional(), source: z.enum(['manual', 'documents']).optional(), account_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });

/** Every entry in the ledger, and the ones made by hand. */
@Controller('journals')
export class JournalsController {
  constructor(private readonly db: Db) {}
  @Allow('journals', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(journalQuery)) q: z.infer<typeof journalQuery>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.journalsWhereInput = { deleted_at: null, status: q.status, source_type: q.source === 'manual' ? 'manual' : q.source ? { not: 'manual' } : undefined, journal_date: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined }, ...(q.account_id && { journal_lines: { some: { account_id: q.account_id } } }), ...(q.q && { OR: [{ number: contains(q.q) }, { memo: contains(q.q) }] }) };
      const rows = await tx.journals.findMany({ where, orderBy: sorted<Prisma.journalsOrderByWithRelationInput>(q.sort, columns('number', 'journal_date', 'memo', 'status'), [{ journal_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { journal_lines: { select: { debit: true } }, other_journals: { select: { id: true } } } });
      return { total: await tx.journals.count({ where }), rows: rows.map(({ journal_lines, other_journals, ...r }) => ({ ...r, amount: journal_lines.reduce((n, l) => n.plus(l.debit), new D(0)), reversed: other_journals.length > 0 })) };
    });
  }
  @Allow('journals', 'view') @Get('options')
  options(@Me() me: Ctx) { return this.db.tenant(me.companyId, async (tx) => (await tx.accounts.findMany({ where: { deleted_at: null, is_active: true }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, type: true, system_key: true } })).map(({ system_key, ...a }) => ({ ...a, by_hand: !CONTROL.includes(system_key ?? ''), opening: system_key === 'opening_equity' }))); }
  /** The totals while someone types. */
  @Allow('journals', 'view') @SavesNothing() @Post('check') @HttpCode(200)
  check(@Body(new Zod(z.strictObject({ lines: z.array(z.strictObject({ debit: amount.default('0'), credit: amount.default('0') })).max(200) }))) b: { lines: { debit: string; credit: string }[] }) {
    const sum = (k: 'debit' | 'credit') => b.lines.reduce((n, l) => n.plus(l[k]), new D(0));
    return { debit: sum('debit'), credit: sum('credit'), difference: sum('debit').minus(sum('credit')).abs(), balanced: sum('debit').eq(sum('credit')) && !sum('debit').isZero() };
  }
  @Allow('journals', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const j = await tx.journals.findFirst({ where: { id, deleted_at: null }, include: { journal_lines: { orderBy: [{ created_at: 'asc' }, { debit: 'desc' }], include: { accounts: { select: { code: true, name: true } }, customers: { select: { name: true } }, suppliers: { select: { name: true } } } }, other_journals: { select: { id: true, number: true } }, journals: { select: { id: true, number: true } } } });
      if (!j) throw new NotFoundException('Journal not found');
      const { journal_lines, other_journals, journals, ...rest } = j;
      return { ...rest, reverses: journals, reversed_by: other_journals[0] ?? null, lines: journal_lines.map(({ accounts, customers, suppliers, ...l }) => ({ ...l, code: accounts.code, account: accounts.name, party: customers?.name ?? suppliers?.name ?? null })), history: await history(tx, 'journal', id) };
    });
  }
  @Allow('journals', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(journalInput)) b: z.infer<typeof journalInput>) { return this.save(me, null, b); }
  @Allow('journals', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(journalInput)) b: z.infer<typeof journalInput>) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, b: z.infer<typeof journalInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.draft(tx, id) : null;
      const s = await settings(tx);
      let sum = new D(0);
      for (const [i, l] of b.lines.entries()) {
        const [dr, cr] = [new D(l.debit), new D(l.credit)];
        if (dr.isZero() === cr.isZero()) throw new BadRequestException(`Line ${i + 1}: enter a debit or a credit`);
        if (Math.max(dr.decimalPlaces(), cr.decimalPlaces()) > s.decimals) throw new BadRequestException(`Line ${i + 1}: at most ${s.decimals} decimals`);
        await plainAccount(tx, l.account_id, true);
        sum = sum.plus(dr).minus(cr);
      }
      if (!b.draft && !sum.isZero()) throw new BadRequestException(`Debit and credit differ by ${sum.abs()}`);
      const data = { journal_date: b.journal_date ? day(b.journal_date) : await openDay(tx, today(s.timezone)), memo: b.memo };
      const key = id ?? randomUUID();
      const j = before ? await tx.journals.update({ where: { id: key }, data }) : await tx.journals.create({ data: { ...data, id: key, company_id: me.companyId, created_by: me.userId, number: await nextNumber(tx, 'journal'), source_type: 'manual', source_id: key, status: 'draft' } });
      await tx.journal_lines.deleteMany({ where: { journal_id: j.id } });
      await tx.journal_lines.createMany({ data: b.lines.map((l) => ({ ...l, company_id: me.companyId, journal_id: j.id })) });
      await audit(tx, me, before ? 'update' : 'create', 'journal', j.id, `${before ? 'Changed' : 'Entered'} journal ${j.number}`);
      if (!b.draft) await postJournal(tx, me, j.id);
      return { id: j.id, number: j.number };
    });
  }
  private async draft(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT 1 FROM journals WHERE id = ${id}::uuid FOR UPDATE`;
    const j = await tx.journals.findFirst({ where: { id, deleted_at: null } });
    if (!j) throw new NotFoundException('Journal not found');
    if (j.status !== 'draft') throw new ConflictException('A posted journal cannot be changed. Void it instead.');
    return j;
  }
  @Allow('journals', 'edit') @Post(':id/post') @HttpCode(200)
  post(@Me() me: Ctx, @Param('id', Id) id: string) { return this.db.tenant(me.companyId, async (tx) => { await this.draft(tx, id); await postJournal(tx, me, id); return { ok: true }; }); }
  @Allow('journals', 'approve') @Post(':id/void') @HttpCode(200)
  void(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(reason)) b: { reason: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const j = await tx.journals.findFirst({ where: { id, deleted_at: null }, include: { other_journals: true } });
      if (!j) throw new NotFoundException('Journal not found');
      if (j.source_type !== 'manual') throw new ConflictException('This entry belongs to a document. Void the document instead.');
      if (j.status !== 'posted' || j.reverses_id || j.other_journals.length) throw new ConflictException('This journal cannot be voided');
      await notReconciled(tx, 'manual', id);
      await reverse(tx, me, 'manual', id, j.journal_date, `Void journal ${j.number}`);
      await audit(tx, me, 'void', 'journal', id, `Voided journal ${j.number}: ${b.reason}`);
      return { ok: true };
    });
  }
  @Allow('journals', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const j = await this.draft(tx, id);
      await tx.journals.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'journal', id, `Deleted draft journal ${j.number}`);
      return { ok: true };
    });
  }
}
async function cashDay(tx: Tx, date: Date) {
  const c = await tx.day_closings.findFirst({ where: { deleted_at: null, closing_date: { gte: date } } });
  if (c) throw new ConflictException(`The day ${date.toISOString().slice(0, 10)} is closed, and its cash was counted`);
}

export const TYPES = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
const accountInput = z.strictObject({ code: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/, 'Letters, numbers, dots and dashes'), name: text(100), name_ar: optionalText(100), type: z.enum(TYPES), parent_id: z.uuid().nullish(), is_active: z.boolean().default(true) });
@Controller('chart-of-accounts')
export class AccountsController {
  constructor(private readonly db: Db) {}
  /** All accounts with their balance on the side that grows them. */
  @Allow('chart_of_accounts', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(page.extend({ type: z.enum(TYPES).optional() }))) q: { type?: string; q?: string; sort?: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const rows = await tx.accounts.findMany({ where: { deleted_at: null, type: q.type, ...(q.q && { OR: [{ name: contains(q.q) }, { code: contains(q.q) }] }) }, orderBy: { code: 'asc' }, include: { bank_accounts: { where: { deleted_at: null }, select: { id: true } } } });
      const b = await balances(tx, rows.map((r) => r.id));
      return arrange(rows.map(({ bank_accounts, ...r }) => ({ ...r, bank_account_id: bank_accounts[0]?.id ?? null, balance: ['asset', 'expense'].includes(r.type) ? b.get(r.id)! : b.get(r.id)!.neg() })), q.sort, { code: 'code', name: 'name', type: 'type', balance: 'balance' });
    });
  }
  @Allow('chart_of_accounts', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(accountInput)) b: z.infer<typeof accountInput>) { return this.save(me, null, b); }
  @Allow('chart_of_accounts', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(accountInput)) b: z.infer<typeof accountInput>) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, b: z.infer<typeof accountInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.load(tx, id) : null;
      if (before && before.type !== b.type && (before.system_key || (await tx.journal_lines.count({ where: { account_id: id! } })))) throw new ConflictException('The type of a used account stays as it is');
      if (before && !b.is_active && (before.system_key || (await tx.bank_accounts.count({ where: { account_id: id!, deleted_at: null } })))) throw new ConflictException(before.system_key ? 'The system needs this account' : 'Change this account in Banking');
      if (b.parent_id) {
        const p = await tx.accounts.findFirst({ where: { id: b.parent_id, deleted_at: null } });
        if (!p || p.type !== b.type || p.id === id || p.parent_id) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'parent_id', message: 'Choose a main account of the same type' }] });
        if (id && (await tx.accounts.count({ where: { parent_id: id, deleted_at: null } }))) throw new BadRequestException('This account has accounts under it');
      }
      const data = { ...b, parent_id: b.parent_id ?? null };
      const a = before ? await tx.accounts.update({ where: { id: before.id }, data }) : await tx.accounts.create({ data: { ...data, company_id: me.companyId, created_by: me.userId } });
      await audit(tx, me, before ? 'update' : 'create', 'account', a.id, `${before ? 'Changed' : 'Added'} account ${a.code} ${a.name}`, { before, after: a });
      return a;
    });
  }
  private async load(tx: Tx, id: string) {
    const a = await tx.accounts.findFirst({ where: { id, deleted_at: null } });
    if (!a) throw new NotFoundException('Account not found');
    return a;
  }
  @Allow('chart_of_accounts', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const a = await this.load(tx, id);
      if (a.system_key) throw new ConflictException('The system needs this account');
      const used = (await tx.journal_lines.count({ where: { account_id: id } })) || (await tx.bank_accounts.count({ where: { account_id: id, deleted_at: null } })) || (await tx.accounts.count({ where: { parent_id: id, deleted_at: null } })) || (await tx.bill_items.count({ where: { account_id: id } })) || (await tx.supplier_credit_items.count({ where: { account_id: id } })) || (await tx.items.count({ where: { OR: [{ sales_account_id: id }, { purchase_account_id: id }] } }));
      if (used) throw new ConflictException('This account is used. Make it inactive instead.');
      await tx.accounts.update({ where: { id }, data: { deleted_at: new Date(), code: `${a.code}-${id.slice(0, 8)}` } });
      await audit(tx, me, 'delete', 'account', id, `Deleted account ${a.code} ${a.name}`);
      return { ok: true };
    });
  }
}

const range = z.strictObject({ from: z.iso.date().optional(), to: z.iso.date().optional(), sort: z.string().max(30).optional() });
const handoverInput = z.strictObject({ to_user_id: z.uuid('Choose who takes the money'), amount: positive, notes: optionalText(300) });
/** What each person collected, and cash they hand to the office. Handing over moves no money in the books: it is cash all the time. */
@Controller('daily-collections')
export class CollectionsController {
  constructor(private readonly db: Db) {}
  @Allow('daily_collections', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(range)) q: z.infer<typeof range>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const now = today((await settings(tx)).timezone);
      const from = q.from ? day(q.from) : now;
      const to = q.to ? day(q.to) : from > now ? from : now;
      const own = me.ownRecordsOnly ? Prisma.sql`AND u.id = ${me.userId}::uuid` : Prisma.empty;
      const people = await tx.$queryRaw<{ id: string; name: string; cash: Dec; cheque: Dec; bank: Dec; card: Dec; total: Dec; payments: number; to_hand_over: Dec }[]>`
        SELECT u.id, u.name, ${Prisma.join(['cash', 'cheque', 'bank', 'card'].map((m) => Prisma.sql`coalesce(sum(p.amount) FILTER (WHERE p.method = ${m}), 0) AS ${Prisma.raw(m)}`))}, coalesce(sum(p.amount), 0) AS total, count(p.id)::int AS payments,
          coalesce((SELECT sum(amount) FROM payments_received c WHERE c.collected_by = u.id AND c.method = 'cash' AND c.status = 'posted'), 0) - coalesce((SELECT sum(amount) FROM cash_handovers h WHERE h.from_user_id = u.id AND h.deleted_at IS NULL AND h.accepted_at IS NOT NULL), 0) AS to_hand_over
        FROM users u LEFT JOIN payments_received p ON p.collected_by = u.id AND p.status = 'posted' AND p.payment_date BETWEEN ${from}::date AND ${to}::date
        WHERE u.company_id = ${me.companyId}::uuid ${own} GROUP BY u.id, u.name HAVING count(p.id) > 0 OR EXISTS (SELECT 1 FROM payments_received c WHERE c.collected_by = u.id AND c.method = 'cash' AND c.status = 'posted') ORDER BY u.name`;
      const mine = me.ownRecordsOnly ? { OR: [{ from_user_id: me.userId }, { to_user_id: me.userId }] } : {};
      const handovers = await tx.cash_handovers.findMany({ where: { deleted_at: null, ...mine, OR: [{ accepted_at: null }, { handed_at: { gte: from, lt: new Date(+to + 2 * 86_400_000) } }], ...(me.ownRecordsOnly && { AND: [mine] }) }, orderBy: { handed_at: 'desc' }, take: 200, include: { users_cash_handovers_company_id_from_user_idTousers: { select: { name: true } }, users_cash_handovers_company_id_to_user_idTousers: { select: { name: true } } } });
      return {
        from, to, people: arrange(people, q.sort, { name: 'name', cash: 'cash', cheque: 'cheque', bank: 'bank', card: 'card', total: 'total', payments: 'payments', to_hand_over: 'to_hand_over' }), handovers: handovers.map(({ users_cash_handovers_company_id_from_user_idTousers: f, users_cash_handovers_company_id_to_user_idTousers: t, ...h }) => ({ ...h, from_name: f.name, to_name: t.name, can_accept: h.to_user_id === me.userId && !h.accepted_at, can_cancel: h.from_user_id === me.userId && !h.accepted_at })),
        users: await tx.users.findMany({ where: { company_id: me.companyId, id: { not: me.userId }, status: 'active', deleted_at: null }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      };
    });
  }
  @Allow('daily_collections', 'view') @Post('handovers')
  hand(@Me() me: Ctx, @Body(new Zod(handoverInput)) b: z.infer<typeof handoverInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const to = await tx.users.findFirst({ where: { id: b.to_user_id, company_id: me.companyId, status: 'active', deleted_at: null } });
      if (!to || to.id === me.userId) throw new BadRequestException('Choose who takes the money');
      const h = await tx.cash_handovers.create({ data: { ...b, company_id: me.companyId, created_by: me.userId, from_user_id: me.userId } });
      await audit(tx, me, 'create', 'cash_handover', h.id, `Handed ${b.amount} in cash to ${to.name}`);
      return h;
    });
  }
  /** Only the person who took the money can say so. */
  @Allow('daily_collections', 'view') @Post('handovers/:id/accept') @HttpCode(200)
  accept(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const n = await tx.cash_handovers.updateMany({ where: { id, to_user_id: me.userId, accepted_at: null, deleted_at: null }, data: { accepted_at: new Date() } });
      if (!n.count) throw new NotFoundException('Handover not found');
      await audit(tx, me, 'approve', 'cash_handover', id, 'Accepted a cash handover');
      return { ok: true };
    });
  }
  @Allow('daily_collections', 'view') @Delete('handovers/:id')
  cancel(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const n = await tx.cash_handovers.updateMany({ where: { id, from_user_id: me.userId, accepted_at: null, deleted_at: null }, data: { deleted_at: new Date() } });
      if (!n.count) throw new NotFoundException('Handover not found');
      await audit(tx, me, 'delete', 'cash_handover', id, 'Took back a cash handover');
      return { ok: true };
    });
  }
}
export async function postJournal(tx: Tx, me: Ctx, id: string) {
  if (!me.permissions.has('journals:approve')) throw new ForbiddenException('Posting a journal needs permission to approve journals');
  const j = await tx.journals.findUniqueOrThrow({ where: { id }, include: { journal_lines: { include: { accounts: { include: { bank_accounts: true } } } } } });
  const total = j.journal_lines.reduce((n, l) => n.plus(l.debit), new D(0));
  if (!total.eq(j.journal_lines.reduce((n, l) => n.plus(l.credit), new D(0)))) throw new BadRequestException('Debit and credit differ');
  if (me.approveLimit !== null && total.gt(me.approveLimit)) throw new ForbiddenException(`You can approve up to ${me.approveLimit}`);
  // Cash was counted when the day was closed, so nothing may change it afterwards.
  if (j.journal_lines.some((l) => l.accounts.bank_accounts.some((a) => a.kind !== 'bank'))) await cashDay(tx, j.journal_date);
  await tx.journals.update({ where: { id }, data: { status: 'posted' } });
  await audit(tx, me, 'post', 'journal', id, `Posted journal ${j.number}`);
}
