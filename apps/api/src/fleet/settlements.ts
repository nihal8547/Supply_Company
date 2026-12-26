import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { mayApprove } from '../approvals/engine.js';
import { balances } from '../accounts/banking.js';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { settings } from '../common/links.js';
import { today } from '../common/scope.js';
import { Prisma, type Tx } from '../db.js';
import { issue, lockItems, receive, sum, undo, value } from '../inventory/stock.js';
import { openDay, post, reverse } from '../ledger/ledger.js';
import { vanFor, vanStock, type Van } from './vans.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
type Settlement = Prisma.van_settlementsGetPayload<object>;

/** Money and stock a van should have now, from the books. Counting starts here. */
export async function expected(tx: Tx, van: Van, except?: string) {
  const unfinished = await tx.invoices.findMany({ where: { warehouse_id: van.warehouse_id, status: { in: ['draft', 'pending_approval'] }, deleted_at: null }, select: { id: true, number: true, status: true } });
  const payments = await tx.payments_received.findMany({ where: { vehicle_id: van.id, status: 'posted', OR: [{ van_settlement_id: null }, ...(except ? [{ van_settlement_id: except }] : [])] }, orderBy: { created_at: 'asc' }, include: { customers: { select: { name: true } }, cheques: { select: { cheque_number: true, bank_name: true, due_on: true } } } });
  const last = await tx.van_settlements.findFirst({ where: { vehicle_id: van.id, status: 'approved', deleted_at: null }, orderBy: { approved_at: 'desc' }, select: { approved_at: true, number: true } });
  return {
    cash: (await balances(tx, [van.account_id])).get(van.account_id)!, stock: await vanStock(tx, van.warehouse_id), unfinished, last,
    payments: payments.map(({ customers, cheques, ...p }) => ({ id: p.id, number: p.number, method: p.method, amount: p.amount, payment_date: p.payment_date, customer: customers.name, cheque: cheques })),
  };
}
export const key = (l: { item_id: string; batch_id?: string | null }) => `${l.item_id}:${l.batch_id ?? ''}`;

/** Approves or sends back a settlement: the one that waits in Approvals or on its own page. */
export async function decideSettlement(tx: Tx, me: Ctx, id: string, approve: boolean, note: string | null) {
  const found = await tx.van_settlements.findFirst({ where: { id, deleted_at: null } });
  if (!found) throw new NotFoundException('Settlement not found');
  // The van first, like every other change of a van, so two of them cannot block each other.
  await tx.$queryRaw`SELECT 1 FROM vehicles WHERE id = ${found.vehicle_id}::uuid FOR UPDATE`;
  const s = await tx.van_settlements.findUniqueOrThrow({ where: { id } });
  const a = await tx.approvals.findFirst({ where: { document_type: 'van_settlement', document_id: id, status: 'pending' } });
  if (s.status !== 'pending_approval' || !a) throw new ConflictException('Someone already decided this');
  mayApprove(me, 'van_settlement', a);
  if (s.salesman_id === me.userId && !me.isOwner) throw new ForbiddenException('Someone else must check your settlement and take the money');
  await tx.approvals.update({ where: { id: a.id }, data: { status: approve ? 'approved' : 'rejected', decided_by: me.userId, decided_at: new Date(), decision_note: note } });
  if (approve) await accept(tx, me, s);
  else {
    await tx.van_settlements.update({ where: { id }, data: { status: 'rejected' } });
    await tx.payments_received.updateMany({ where: { van_settlement_id: id }, data: { van_settlement_id: null } });
  }
  await audit(tx, me, approve ? 'approve' : 'reject', 'van_settlement', id, `${approve ? 'Approved' : 'Sent back'} settlement ${s.number}${note ? `: ${note}` : ''}`);
  return { ok: true, number: s.number };
}

/**
 * The van's stock becomes what was counted and its cash moves to the office. Both differences are posted, so after
 * this the van's cash account is zero and its stock equals what is really in it.
 */
async function accept(tx: Tx, me: Ctx, s: Settlement) {
  const van = await vanFor(tx, { ...me, ownRecordsOnly: false } as Ctx, s.vehicle_id);
  const lines = await tx.van_settlement_items.findMany({ where: { settlement_id: s.id } });
  const items = await lockItems(tx, lines.map((l) => l.item_id));
  const now = await expected(tx, van, s.id);
  const held = new Map(now.stock.map((x) => [key(x), x.quantity]));
  const wasThere = new Map(lines.map((l) => [key(l), l.expected_quantity]));
  const changed = !now.cash.eq(s.expected_cash) || lines.some((l) => !(held.get(key(l)) ?? new D(0)).eq(l.expected_quantity)) || now.stock.some((x) => !wasThere.has(key(x)));
  if (changed) throw new ConflictException('The stock or cash of this van changed after it was counted. Send the settlement back and count again.');
  const cash = await tx.bank_accounts.findFirst({ where: { id: s.bank_account_id ?? undefined, kind: { in: ['cash', 'petty_cash'] }, deleted_at: null, is_active: true }, orderBy: { created_at: 'asc' } });
  if (!cash) throw new BadRequestException('Choose the cash account that takes the money');
  const src = { type: 'van_settlement', id: s.id, reason: 'Van settlement' };
  const more = [], less = [];
  for (const l of lines) {
    const difference = l.counted_quantity.minus(l.expected_quantity);
    const i = items.get(l.item_id)!;
    if (difference.gt(0)) more.push({ item_id: l.item_id, line: l.id, batch_id: l.batch_id, quantity: difference, unit_cost: i.average_cost.gt(0) ? i.average_cost : i.purchase_price });
    if (difference.lt(0)) less.push({ item_id: l.item_id, line: l.id, batch_id: l.batch_id, quantity: difference.neg() });
  }
  const lost = less.length ? (await issue(tx, me, van.warehouse_id, less, src, { anyBatch: true })).total : new D(0);
  const gained = more.length ? await receive(tx, me, van.warehouse_id, more, src) : new D(0);
  const date = await openDay(tx, s.settlement_date);
  await post(tx, me, { date, memo: `Van settlement ${s.number}: ${van.name}`, type: 'van_settlement', id: s.id }, [
    { account: cash.account_id, debit: s.counted_cash }, { account: van.account_id, credit: s.expected_cash }, { account: 'cash_difference', debit: s.expected_cash.minus(s.counted_cash), description: van.name },
    { account: 'inventory', debit: gained, credit: lost }, { account: 'stock_loss', debit: lost, credit: gained, description: van.name },
  ]);
  await tx.van_settlements.update({ where: { id: s.id }, data: { status: 'approved', approved_by: me.userId, approved_at: new Date(), bank_account_id: cash.id, stock_difference_value: gained.minus(lost) } });
  // The people who collected this cash have handed it over.
  const taken = await tx.payments_received.groupBy({ by: ['collected_by'], where: { van_settlement_id: s.id, method: 'cash' }, _sum: { amount: true } });
  for (const t of taken) if (t.collected_by) await tx.cash_handovers.create({ data: { company_id: me.companyId, created_by: me.userId, from_user_id: t.collected_by, to_user_id: me.userId, amount: t._sum.amount!, accepted_at: new Date(), notes: `Van settlement ${s.number}`, van_settlement_id: s.id } });
}

/** Undoes an approved settlement: cash and stock are as before it, and the van can be counted again. */
export async function voidSettlement(tx: Tx, me: Ctx, id: string, reason: string) {
  const found = await tx.van_settlements.findFirst({ where: { id, deleted_at: null } });
  if (!found) throw new NotFoundException('Settlement not found');
  await tx.$queryRaw`SELECT 1 FROM vehicles WHERE id = ${found.vehicle_id}::uuid FOR UPDATE`;
  const s = await tx.van_settlements.findUniqueOrThrow({ where: { id } });
  if (s.status !== 'approved') throw new ConflictException('Only an approved settlement can be voided');
  if (await tx.van_settlements.count({ where: { vehicle_id: s.vehicle_id, status: { in: ['approved', 'pending_approval'] }, deleted_at: null, created_at: { gt: s.created_at } } })) throw new ConflictException('This van was settled again later. Void the later settlement first.');
  const difference = await undo(tx, me, 'van_settlement', id, 'Void settlement');
  await reverse(tx, me, 'van_settlement', id, s.settlement_date, `Void van settlement ${s.number}`);
  if (!difference.isZero()) await post(tx, me, { date: await openDay(tx, today((await settings(tx)).timezone)), memo: `Cost change of ${s.number}`, type: 'van_settlement', id }, [{ account: 'stock_loss', debit: difference }, { account: 'inventory', credit: difference }]);
  await tx.payments_received.updateMany({ where: { van_settlement_id: id }, data: { van_settlement_id: null } });
  await tx.cash_handovers.updateMany({ where: { van_settlement_id: id }, data: { deleted_at: new Date() } });
  await tx.van_settlements.update({ where: { id }, data: { status: 'void', void_reason: reason } });
  await audit(tx, me, 'void', 'van_settlement', id, `Voided settlement ${s.number}: ${reason}`);
  return { ok: true };
}
/** What the difference in stock is worth, at today's cost. */
export const worth = (rows: { expected: Dec; counted: Dec; cost: Dec }[]) => sum(rows.map((r) => (r.counted.gte(r.expected) ? value(r.counted.minus(r.expected), r.cost) : value(r.expected.minus(r.counted), r.cost).neg())));
