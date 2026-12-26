import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, SavesNothing, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { history, settings } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { contains, day, hideCost, today } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { checkLines } from '../inventory/stock.controller.js';
import { quantity } from '../items/items.controller.js';
import { openDay } from '../ledger/ledger.js';
import { amount } from '../purchases/costing.js';
import { decideSettlement, expected, key, voidSettlement, worth } from './settlements.js';
import { notSettling, ownVans, vanFor } from './vans.js';

const D = Prisma.Decimal;
const settlementInput = z.strictObject({
  vehicle_id: z.uuid().nullish(), settlement_date: z.iso.date().optional(), counted_cash: amount, cheque_ids: z.array(z.uuid()).max(300).default([]), difference_reason: optionalText(500), notes: optionalText(1000),
  /** The office cash account that takes the money. */
  bank_account_id: z.uuid().nullish(),
  lines: z.array(z.strictObject({ item_id: z.uuid(), batch_id: z.uuid().nullish(), counted_quantity: quantity })).max(1000),
});
type Input = z.infer<typeof settlementInput>;
const settlementList = page.extend({ status: z.string().max(30).optional(), vehicle_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });

@Controller('van-settlement')
export class VanSettlementsController {
  constructor(private readonly db: Db) {}
  private seen = (me: Ctx): Prisma.van_settlementsWhereInput => ({ deleted_at: null, ...(me.ownRecordsOnly && { OR: [{ salesman_id: me.userId }, { created_by: me.userId }] }), ...(me.branchIds.length && { vehicles: { warehouses: { OR: [{ branch_id: { in: me.branchIds } }, { branch_id: null }] } } }) });
  private async load(tx: Tx, me: Ctx, id: string) {
    const s = await tx.van_settlements.findFirst({ where: { AND: [{ id }, this.seen(me)] } });
    if (!s) throw new NotFoundException('Settlement not found');
    return s;
  }
  @Allow('van_settlement', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(settlementList)) q: z.infer<typeof settlementList>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.van_settlementsWhereInput = { AND: [this.seen(me)], status: q.status, vehicle_id: q.vehicle_id, settlement_date: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined }, ...(q.q && { OR: [{ number: contains(q.q) }, { vehicles: { name: contains(q.q) } }, { users: { name: contains(q.q) } }] }) };
      const rows = await tx.van_settlements.findMany({ where, orderBy: sorted<Prisma.van_settlementsOrderByWithRelationInput>(q.sort, { ...columns('number', 'settlement_date', 'status', 'expected_cash', 'counted_cash', 'cheque_total', ...(me.canSeeCost ? ['stock_difference_value'] : [])), vehicle: (d) => ({ vehicles: { name: d } }), salesman: (d) => ({ users: { name: d } }) }, [{ settlement_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { vehicles: { select: { name: true } }, users: { select: { name: true } } } });
      return { total: await tx.van_settlements.count({ where }), rows: rows.map(({ vehicles, users, ...r }) => ({ ...r, vehicle: vehicles.name, salesman: users.name, cash_difference: r.counted_cash.minus(r.expected_cash), stock_difference_value: me.canSeeCost ? r.stock_difference_value : undefined })) };
    });
  }
  @Allow('van_settlement', 'view') @Get('options')
  options(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => ({
      vans: await tx.vehicles.findMany({ where: { deleted_at: null, is_active: true, ...ownVans(me), warehouses: { deleted_at: null, is_active: true } }, orderBy: { name: 'asc' }, select: { id: true, name: true, registration: true } }),
      cash_accounts: await tx.bank_accounts.findMany({ where: { kind: { in: ['cash', 'petty_cash'] }, deleted_at: null, is_active: true }, orderBy: { created_at: 'asc' }, select: { id: true, name: true } }),
    }));
  }
  /** What the van should have now. The count starts from this. */
  @Allow('van_settlement', 'view') @Get('expected')
  expected(@Me() me: Ctx, @Query(new Zod(z.strictObject({ vehicle_id: z.uuid().optional() }))) q: { vehicle_id?: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const van = await vanFor(tx, me, q.vehicle_id);
      const waiting = await tx.van_settlements.findFirst({ where: { vehicle_id: van.id, status: 'pending_approval', deleted_at: null }, select: { id: true, number: true } });
      return hideCost(me, { van: { id: van.id, name: van.name, registration: van.registration, salesman_id: van.salesman_id }, waiting, ...(await expected(tx, van)) });
    });
  }
  /** The differences while someone counts. */
  @Allow('van_settlement', 'view') @SavesNothing() @Post('check') @HttpCode(200)
  check(@Me() me: Ctx, @Body(new Zod(settlementInput)) b: Input) {
    return this.db.tenant(me.companyId, async (tx) => {
      const van = await vanFor(tx, me, b.vehicle_id);
      const { cash, stock, payments, rows } = await this.compare(tx, van, b);
      return hideCost(me, {
        expected_cash: cash, counted_cash: b.counted_cash, cash_difference: new D(b.counted_cash).minus(cash), stock_value: worth(rows), stock_difference: rows.filter((r) => !r.expected.eq(r.counted)).length, items: stock.length,
        cheque_total: payments.filter((p) => b.cheque_ids.includes(p.id)).reduce((n, p) => n.plus(p.amount), new D(0)),
      });
    });
  }
  private async compare(tx: Tx, van: Awaited<ReturnType<typeof vanFor>>, b: Input, except?: string) {
    const now = await expected(tx, van, except);
    const counted = new Map(b.lines.map((l) => [key(l), l]));
    if (counted.size !== b.lines.length) throw new BadRequestException('An item is listed twice');
    const missing = now.stock.find((s) => !counted.has(key(s)));
    if (missing) throw new BadRequestException(`Count ${missing.name}${missing.batch_number ? ` (${missing.batch_number})` : ''} too. Enter 0 if there is none.`);
    const items = await checkLines(tx, b.lines);
    const rows = b.lines.map((l) => ({ item_id: l.item_id, batch_id: l.batch_id ?? null, expected: now.stock.find((s) => key(s) === key(l))?.quantity ?? new D(0), counted: new D(l.counted_quantity), cost: items.get(l.item_id)!.average_cost }));
    return { ...now, rows };
  }
  @Allow('van_settlement', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await this.load(tx, me, id);
      const lines = await tx.van_settlement_items.findMany({ where: { settlement_id: id }, include: { items: { select: { name: true, sku: true, average_cost: true, units: { select: { symbol: true } } } }, batches: { select: { batch_number: true, expires_on: true } } }, orderBy: [{ items: { name: 'asc' } }, { batches: { expires_on: 'asc' } }] });
      const payments = await tx.payments_received.findMany({ where: { van_settlement_id: id }, orderBy: { created_at: 'asc' }, include: { customers: { select: { name: true } }, cheques: { select: { cheque_number: true, bank_name: true, due_on: true } } } });
      const names = new Map((await tx.users.findMany({ where: { id: { in: [s.salesman_id, s.approved_by, s.created_by].filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const v = await tx.vehicles.findUniqueOrThrow({ where: { id: s.vehicle_id }, select: { name: true, registration: true } });
      const a = await tx.approvals.findFirst({ where: { document_type: 'van_settlement', document_id: id }, orderBy: { created_at: 'desc' } });
      return hideCost(me, {
        ...s, stock_difference_value: me.canSeeCost ? s.stock_difference_value : undefined, vehicle: v.name, registration: v.registration, salesman: names.get(s.salesman_id), approved_by_name: names.get(s.approved_by ?? '') ?? null, cash_difference: s.counted_cash.minus(s.expected_cash), decision_note: a?.status === 'rejected' ? a.decision_note : null,
        cash_account: s.bank_account_id ? (await tx.bank_accounts.findUnique({ where: { id: s.bank_account_id }, select: { name: true } }))?.name : null,
        can_decide: s.status === 'pending_approval' && me.permissions.has('van_settlement:approve') && (s.salesman_id !== me.userId || me.isOwner),
        lines: lines.map(({ items, batches, ...l }) => ({ ...l, description: items.name, sku: items.sku, unit: items.units.symbol, batch_number: batches?.batch_number ?? null, expires_on: batches?.expires_on ?? null, difference: l.counted_quantity.minus(l.expected_quantity) })),
        payments: payments.map(({ customers, cheques, ...p }) => ({ id: p.id, number: p.number, method: p.method, amount: p.amount, payment_date: p.payment_date, customer: customers.name, cheque: cheques })), history: await history(tx, 'van_settlement', id),
      });
    });
  }
  @Allow('van_settlement', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(settlementInput)) b: Input) { return this.save(me, null, b); }
  /** A settlement that was sent back is counted again and submitted again. */
  @Allow('van_settlement', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(settlementInput)) b: Input) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, b: Input) {
    return this.db.tenant(me.companyId, async (tx) => {
      const old = id ? await this.load(tx, me, id) : null;
      const van = await vanFor(tx, me, old?.vehicle_id ?? b.vehicle_id, true);
      const before = old ? await tx.van_settlements.findUniqueOrThrow({ where: { id: old.id } }) : null;
      if (before && before.status !== 'rejected') throw new ConflictException(before.status === 'pending_approval' ? 'This settlement is waiting for approval. Delete it to count again.' : `This settlement is ${before.status}`);
      await notSettling(tx, van);
      if (!van.salesman_id) throw new BadRequestException(`${van.name} has no salesperson. Choose one in Vehicles.`);
      const s = await settings(tx);
      if (new D(b.counted_cash).decimalPlaces() > s.decimals) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'counted_cash', message: `At most ${s.decimals} decimals` }] });
      const { cash, unfinished, payments, rows } = await this.compare(tx, van, b);
      if (unfinished.length) throw new ConflictException(`${unfinished.length === 1 ? `Sale ${unfinished[0]!.number} is` : `${unfinished.length} sales are`} not finished. ${unfinished.some((u) => u.status === 'pending_approval') ? 'Have it approved first.' : 'Submit or delete it first.'}`);
      if (cash.lt(0)) throw new ConflictException('The cash of this van is below zero in the books. Check its payments first.');
      const cheques = payments.filter((p) => p.method === 'cheque');
      const strange = b.cheque_ids.find((c) => !cheques.some((p) => p.id === c));
      if (strange) throw new BadRequestException('A cheque does not belong to this van or was handed over before');
      if (b.bank_account_id && !(await tx.bank_accounts.count({ where: { id: b.bank_account_id, kind: { in: ['cash', 'petty_cash'] }, deleted_at: null, is_active: true } }))) throw new BadRequestException('Choose the cash account that takes the money');
      const off = !new D(b.counted_cash).eq(cash) || rows.some((r) => !r.counted.eq(r.expected));
      if (off && !b.difference_reason) throw new BadRequestException({ message: 'The count differs from the books', fields: [{ field: 'difference_reason', message: 'Write why the stock or cash differs' }] });
      if (!rows.length && cash.isZero() && !payments.length) throw new ConflictException('There is nothing to settle: no stock, no cash and no payments');
      const now = today(s.timezone);
      const settlement_date = b.settlement_date ? day(b.settlement_date) : await openDay(tx, now);
      if (settlement_date > now) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'settlement_date', message: 'This day has not come yet' }] });
      const data = {
        vehicle_id: van.id, salesman_id: van.salesman_id, settlement_date, expected_cash: cash, counted_cash: b.counted_cash, cheque_total: cheques.filter((p) => b.cheque_ids.includes(p.id)).reduce((n, p) => n.plus(p.amount), new D(0)),
        stock_difference_value: worth(rows), difference_reason: off ? b.difference_reason : null, notes: b.notes, bank_account_id: b.bank_account_id ?? null, status: 'pending_approval',
      };
      const r = before ? await tx.van_settlements.update({ where: { id: before.id }, data }) : await tx.van_settlements.create({ data: { ...data, number: await nextNumber(tx, 'van_settlement'), company_id: me.companyId, created_by: me.userId } });
      await tx.van_settlement_items.deleteMany({ where: { settlement_id: r.id } });
      await tx.van_settlement_items.createMany({ data: rows.map((l) => ({ company_id: me.companyId, settlement_id: r.id, item_id: l.item_id, batch_id: l.batch_id, expected_quantity: l.expected, counted_quantity: l.counted })) });
      await tx.payments_received.updateMany({ where: { id: { in: payments.filter((p) => p.method !== 'cheque' || b.cheque_ids.includes(p.id)).map((p) => p.id) } }, data: { van_settlement_id: r.id } });
      await tx.approvals.create({ data: { company_id: me.companyId, created_by: me.userId, document_type: 'van_settlement', document_id: r.id, amount: b.counted_cash, reason: off ? `Difference: ${b.difference_reason}`.slice(0, 500) : 'Someone must take the money', status: 'pending' } });
      await audit(tx, me, before ? 'update' : 'create', 'van_settlement', r.id, `${before ? 'Counted again' : 'Counted'} ${van.name}: ${r.number}`, { before, after: r });
      // The person who takes the money can count and accept in one step.
      const accept = me.permissions.has('van_settlement:approve') && (van.salesman_id !== me.userId || me.isOwner) && (me.approveLimit === null || new D(b.counted_cash).lte(me.approveLimit));
      if (accept) await decideSettlement(tx, me, r.id, true, null);
      return { id: r.id, number: r.number, status: accept ? 'approved' : 'pending_approval' };
    });
  }
  @Allow('van_settlement', 'approve') @Post(':id/decide') @HttpCode(200)
  decide(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ approve: z.boolean(), note: optionalText(500) }))) b: { approve: boolean; note?: string | null }) {
    if (!b.approve && !b.note) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'note', message: 'Say why, so it can be corrected' }] });
    return this.db.tenant(me.companyId, async (tx) => { await this.load(tx, me, id); return decideSettlement(tx, me, id, b.approve, b.note ?? null); });
  }
  @Allow('van_settlement', 'delete') @Post(':id/void') @HttpCode(200)
  void(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ reason: text(500) }))) b: { reason: string }) { return this.db.tenant(me.companyId, async (tx) => { await this.load(tx, me, id); return voidSettlement(tx, me, id, b.reason); }); }
  /** Takes back a count that nobody accepted yet. The person who counted may always do this. */
  @Allow('van_settlement', 'edit') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { vehicle_id } = await this.load(tx, me, id);
      await tx.$queryRaw`SELECT 1 FROM vehicles WHERE id = ${vehicle_id}::uuid FOR UPDATE`;
      const s = await this.load(tx, me, id);
      if (!['pending_approval', 'rejected'].includes(s.status)) throw new ConflictException('This settlement is finished. Void it instead.');
      await tx.approvals.updateMany({ where: { document_type: 'van_settlement', document_id: id, status: 'pending' }, data: { status: 'cancelled' } });
      await tx.payments_received.updateMany({ where: { van_settlement_id: id }, data: { van_settlement_id: null } });
      await tx.van_settlements.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'van_settlement', id, `Deleted settlement ${s.number}`);
      return { ok: true };
    });
  }
}
