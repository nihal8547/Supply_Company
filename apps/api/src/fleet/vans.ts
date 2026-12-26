import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { balances } from '../accounts/banking.js';
import type { Ctx } from '../auth/context.js';
import { Prisma, type Tx } from '../db.js';

/** People limited to their own records work with the van that is assigned to them. */
export const ownVans = (me: Ctx) => (me.ownRecordsOnly ? { salesman_id: me.userId } : {});

export interface Van { id: string; name: string; registration: string; salesman_id: string | null; warehouse_id: string; bank_account_id: string; account_id: string }
/** A van that sells, with its stock and its cash. `lock` lets one change at a time through: sales, loads and settlements of one van never overlap. */
export async function vanFor(tx: Tx, me: Ctx, id: string | null | undefined, lock = false): Promise<Van> {
  const found = await tx.vehicles.findFirst({ where: { ...(id && { id }), deleted_at: null, is_active: true, ...ownVans(me), warehouses: { deleted_at: null, is_active: true } }, orderBy: { created_at: 'asc' } });
  if (!found) {
    if (!id && me.ownRecordsOnly) throw new BadRequestException('No van is assigned to you. Ask your manager to choose you as its salesperson in Vehicles.');
    throw new BadRequestException({ message: 'Choose a van', fields: [{ field: 'vehicle_id', message: 'Choose a van' }] });
  }
  if (!id && !me.ownRecordsOnly) throw new BadRequestException({ message: 'Choose a van', fields: [{ field: 'vehicle_id', message: 'Choose a van' }] });
  if (lock) await tx.$queryRaw`SELECT 1 FROM vehicles WHERE id = ${found.id}::uuid FOR UPDATE`;
  const w = await tx.warehouses.findFirstOrThrow({ where: { vehicle_id: found.id, deleted_at: null } });
  if (me.branchIds.length && w.branch_id && !me.branchIds.includes(w.branch_id)) throw new ForbiddenException('You do not work in this branch');
  const b = await tx.bank_accounts.findFirstOrThrow({ where: { vehicle_id: found.id, deleted_at: null } });
  return { id: found.id, name: found.name, registration: found.registration, salesman_id: found.salesman_id, warehouse_id: w.id, bank_account_id: b.id, account_id: b.account_id };
}
/** While a settlement waits, the van stands still, so what was counted stays true. */
export async function notSettling(tx: Tx, van: { id: string; name: string }) {
  const s = await tx.van_settlements.findFirst({ where: { vehicle_id: van.id, status: 'pending_approval', deleted_at: null }, select: { number: true } });
  if (s) throw new ConflictException(`${van.name} is being settled (${s.number}). Wait until the settlement is approved or sent back.`);
}

/** Gives a vehicle its own stock and cash account, or closes them when it stops selling. */
export async function setSelling(tx: Tx, me: Ctx, v: { id: string; name: string; registration: string }, sells: boolean, branch_id: string | null) {
  const w = await tx.warehouses.findFirst({ where: { vehicle_id: v.id, deleted_at: null } });
  const b = await tx.bank_accounts.findFirst({ where: { vehicle_id: v.id, deleted_at: null } });
  if (!sells) {
    if (w?.is_active) {
      if (await tx.stock_balances.count({ where: { warehouse_id: w.id, quantity: { gt: 0 } } })) throw new ConflictException('This van still has stock. Unload it first.');
      if (b && !(await balances(tx, [b.account_id])).get(b.account_id)!.isZero()) throw new ConflictException('This van still has cash. Settle it first.');
      if (await tx.van_loads.count({ where: { vehicle_id: v.id, status: { in: ['draft', 'store_confirmed'] }, deleted_at: null } })) throw new ConflictException('A load of this van is not finished');
      if (await tx.van_settlements.count({ where: { vehicle_id: v.id, status: 'pending_approval', deleted_at: null } })) throw new ConflictException('A settlement of this van is waiting');
      if (await tx.invoices.count({ where: { warehouse_id: w.id, status: { in: ['draft', 'pending_approval'] }, deleted_at: null } })) throw new ConflictException('A sale of this van is not finished');
      await tx.warehouses.update({ where: { id: w.id }, data: { is_active: false } });
    }
    if (b?.is_active) await tx.bank_accounts.update({ where: { id: b.id }, data: { is_active: false } });
    return;
  }
  const name = v.name === v.registration ? v.name : `${v.name} (${v.registration})`;
  if (w) await tx.warehouses.update({ where: { id: w.id }, data: { name, is_active: true, branch_id } });
  else await tx.warehouses.create({ data: { company_id: me.companyId, created_by: me.userId, name, code: `VAN-${v.id.slice(0, 8)}`.toUpperCase(), vehicle_id: v.id, branch_id } });
  if (b) {
    await tx.bank_accounts.update({ where: { id: b.id }, data: { name: `Cash ${name}`, is_active: true } });
    await tx.accounts.update({ where: { id: b.account_id }, data: { name: `Cash ${name}` } });
    return;
  }
  await tx.$queryRaw`SELECT 1 FROM companies WHERE id = ${me.companyId}::uuid FOR UPDATE`;
  const used = new Set((await tx.accounts.findMany({ select: { code: true } })).map((a) => a.code));
  // 1021 to 1099, next to Van Cash; a very large fleet goes on at 10200.
  const code = [...Array.from({ length: 79 }, (_, i) => String(1021 + i)), ...Array.from({ length: 800 }, (_, i) => String(10200 + i))].find((c) => !used.has(c));
  if (!code) throw new ConflictException('No account number is free for the cash of this van');
  const account = await tx.accounts.create({ data: { company_id: me.companyId, created_by: me.userId, code, name: `Cash ${name}`, type: 'asset' } });
  await tx.bank_accounts.create({ data: { company_id: me.companyId, created_by: me.userId, account_id: account.id, name: `Cash ${name}`, kind: 'van_cash', vehicle_id: v.id } });
}

/** What stands in a van now, one row per item and batch. */
export const vanStock = (tx: Tx, warehouse_id: string) =>
  tx.$queryRaw<{ item_id: string; batch_id: string | null; quantity: Prisma.Decimal; name: string; sku: string; unit: string; batch_number: string | null; expires_on: Date | null; average_cost: Prisma.Decimal }[]>`
    SELECT s.item_id, s.batch_id, s.quantity, i.name, i.sku, u.symbol AS unit, b.batch_number, b.expires_on, i.average_cost
    FROM stock_balances s JOIN items i ON i.id = s.item_id JOIN units u ON u.id = i.base_unit_id LEFT JOIN batches b ON b.id = s.batch_id
    WHERE s.warehouse_id = ${warehouse_id}::uuid AND s.quantity > 0 ORDER BY i.name, b.expires_on NULLS LAST, b.batch_number`;
