import { BadRequestException } from '@nestjs/common';
import type { Ctx } from '../auth/context.js';
import type { Prisma, Tx } from '../db.js';

/** Records this person may see: own records only, and only their branches, when the role says so. */
export function visible(me: Ctx, owner: 'salesman_id' | 'assigned_to' | null = 'salesman_id', branch = true) {
  const and: object[] = [{ deleted_at: null }];
  if (me.ownRecordsOnly) and.push({ OR: [...(owner ? [{ [owner]: me.userId }] : []), { created_by: me.userId }] });
  if (branch && me.branchIds.length) and.push({ OR: [{ branch_id: { in: me.branchIds } }, { branch_id: null }] });
  return and;
}

/** Customers a person may see: with own records only, their own and those on their route. */
export function visibleCustomers(me: Ctx) {
  const [first, ...rest] = visible({ ...me, ownRecordsOnly: false } as Ctx);
  return [first!, ...rest, ...(me.ownRecordsOnly ? [{ OR: [{ salesman_id: me.userId }, { created_by: me.userId }, { route_stops: { some: { routes: { salesman_id: me.userId, is_active: true, deleted_at: null } } } }] }] : [])];
}

const COST = new Set(['unit_cost', 'average_cost', 'purchase_price', 'margin_percent', 'below_cost', 'landed_cost', 'stock_value']);
/** Removes cost and margin at any depth for people who may not see them. */
export function hideCost<T>(me: Ctx, value: T): T {
  if (me.canSeeCost) return value;
  return JSON.parse(JSON.stringify(value, (k, v) => (COST.has(k) ? undefined : v))) as T;
}
export const contains = (q: string) => ({ contains: q, mode: 'insensitive' as const });
export const day = (d: string | Date = new Date()) => new Date(typeof d === 'string' ? d : d.toISOString().slice(0, 10));
/** The person a sale counts for must work here. */
export async function salesperson(tx: Tx, id: string) {
  if (!(await tx.users.count({ where: { id, deleted_at: null, status: 'active' } }))) throw new BadRequestException({ message: 'Choose a salesperson', fields: [{ field: 'salesman_id', message: 'Choose a salesperson' }] });
}
/** Today's date where the company is, not where the server is. */
export const today = (timezone: string) => day(new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date()));
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
/** Documents that belong to a warehouse instead of a branch. */
export const inBranch = (me: Ctx) => (me.branchIds.length ? { warehouses: { OR: [{ branch_id: { in: me.branchIds } }, { branch_id: null }] } } : {});
/** People limited to their own records see their own customers' chats, those given to them and those on their own number. */
export const visibleChats = (me: Ctx): Prisma.conversationsWhereInput => ({
  deleted_at: null, is_private: false,
  ...(me.ownRecordsOnly ? { OR: [{ assigned_to: me.userId }, { owner_id: me.userId }, { customers: { OR: [{ salesman_id: me.userId }, { created_by: me.userId }] } }] } : {}),
  ...(!me.permissions.has('suppliers:view') && { supplier_id: null }),
});
