import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Ctx } from '../auth/context.js';
import { today } from '../common/scope.js';
import { Prisma, type Tx } from '../db.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
type Who = Pick<Ctx, 'companyId' | 'userId'>;
export interface Source { type: string; id: string; reason: string }
/** Quantities are always in the item's base unit here. */
export interface StockLine { item_id: string; quantity: Dec; batch_id?: string | null; line?: string | null }
export interface Taken { item_id: string; line: string | null; batch_id: string | null; quantity: Dec; unit_cost: Dec }

export const sum = (xs: Dec[]) => xs.reduce((a, b) => a.plus(b), new D(0));
/** Stock value in the ledger keeps four decimals, so it stays equal to quantity times average cost. */
export const value = (quantity: Dec, cost: Dec) => quantity.mul(cost).toDecimalPlaces(4, D.ROUND_HALF_UP);
export const base = (quantity: Dec, factor: Dec) => quantity.mul(factor).toDecimalPlaces(4, D.ROUND_HALF_UP);

interface Locked { id: string; name: string; average_cost: Dec; purchase_price: Dec; track_stock: boolean; track_expiry: boolean; on_hand: Dec }
/**
 * Holds the items until the transaction ends. Everything that changes stock or average cost starts here, in the
 * same order, so two people can neither sell the same last carton nor block each other.
 */
export async function lockItems(tx: Tx, ids: string[]): Promise<Map<string, Locked>> {
  const unique = [...new Set(ids)].sort();
  if (!unique.length) return new Map();
  const rows = await tx.$queryRaw<Omit<Locked, 'on_hand'>[]>`SELECT id, name, average_cost, purchase_price, track_stock, track_expiry FROM items WHERE id = ANY (${unique}::uuid[]) ORDER BY id FOR UPDATE`;
  const held = await tx.$queryRaw<{ item_id: string; q: Dec }[]>`SELECT item_id, sum(quantity) AS q FROM stock_balances WHERE item_id = ANY (${unique}::uuid[]) GROUP BY 1`;
  return new Map(rows.map((r) => [r.id, { ...r, on_hand: held.find((h) => h.item_id === r.id)?.q ?? new D(0) }]));
}

const write = (tx: Tx, me: Who, warehouse_id: string, src: Source, rows: Taken[]) =>
  tx.stock_movements.createMany({
    data: rows.filter((r) => !r.quantity.isZero()).map((r) => ({ company_id: me.companyId, created_by: me.userId, warehouse_id, item_id: r.item_id, batch_id: r.batch_id, quantity: r.quantity, unit_cost: r.unit_cost, source_line: r.line, source_type: src.type, source_id: src.id, reason: src.reason })),
  });

/** Adds stock and blends its cost into the item's average. Returns the value added. */
export async function receive(tx: Tx, me: Who, warehouse: string, lines: (StockLine & { unit_cost: Dec })[], src: Source): Promise<Dec> {
  const items = await lockItems(tx, lines.map((l) => l.item_id));
  const rows: Taken[] = [];
  let total = new D(0);
  for (const l of lines) {
    const i = items.get(l.item_id);
    if (!i?.track_stock || l.quantity.lte(0)) continue;
    const worth = value(l.quantity, l.unit_cost);
    const after = i.on_hand.plus(l.quantity);
    i.average_cost = i.on_hand.mul(i.average_cost).plus(worth).div(after).toDecimalPlaces(6);
    i.on_hand = after;
    total = total.plus(worth);
    rows.push({ item_id: l.item_id, line: l.line ?? null, batch_id: l.batch_id ?? null, quantity: l.quantity, unit_cost: l.unit_cost });
  }
  await write(tx, me, warehouse, src, rows);
  for (const id of new Set(rows.map((r) => r.item_id))) await tx.items.update({ where: { id }, data: { average_cost: items.get(id)!.average_cost } });
  return total;
}

/**
 * Takes stock out at average cost. Without a chosen batch, the one that expires first goes first.
 * Expired stock is never picked for a customer; `anyBatch` allows it for moving, counting and returning to a supplier.
 */
export async function issue(tx: Tx, me: Who, warehouse: string, lines: StockLine[], src: Source, o: { anyBatch?: boolean } = {}): Promise<{ picks: Taken[]; total: Dec }> {
  const items = await lockItems(tx, lines.map((l) => l.item_id));
  const { timezone } = await tx.company_settings.findFirstOrThrow({ select: { timezone: true } });
  const now = today(timezone);
  const held = await tx.$queryRaw<{ item_id: string; batch_id: string | null; quantity: Dec; batch_number: string | null; expires_on: Date | null }[]>`
    SELECT s.item_id, s.batch_id, s.quantity, b.batch_number, b.expires_on FROM stock_balances s LEFT JOIN batches b ON b.id = s.batch_id
    WHERE s.warehouse_id = ${warehouse}::uuid AND s.item_id = ANY (${[...items.keys()]}::uuid[]) AND s.quantity > 0 ORDER BY b.expires_on NULLS LAST, b.created_at`;
  const expired = (h: { expires_on: Date | null }) => !!h.expires_on && h.expires_on < now;
  const picks: Taken[] = [];
  // Lines with a chosen batch go first, so automatic picking never takes what someone chose by hand.
  for (const l of [...lines].sort((a, b) => Number(!!b.batch_id) - Number(!!a.batch_id))) {
    const i = items.get(l.item_id);
    if (!i?.track_stock || l.quantity.lte(0)) continue;
    let left = l.quantity;
    const own = held.filter((h) => h.item_id === l.item_id && (l.batch_id ? h.batch_id === l.batch_id : true));
    if (l.batch_id && !o.anyBatch && own.some(expired)) throw new ConflictException(`${i.name}: batch ${own[0]!.batch_number} has expired`);
    for (const h of own) {
      if (left.isZero()) break;
      if (h.quantity.isZero() || (!o.anyBatch && expired(h))) continue;
      const q = D.min(left, h.quantity);
      h.quantity = h.quantity.minus(q);
      left = left.minus(q);
      picks.push({ item_id: l.item_id, line: l.line ?? null, batch_id: h.batch_id, quantity: q, unit_cost: i.average_cost });
    }
    if (left.gt(0)) {
      const old = !o.anyBatch && own.some((h) => expired(h) && h.quantity.gt(0));
      throw new ConflictException(`${i.name}: only ${l.quantity.minus(left)} of ${l.quantity} in this warehouse${old ? '. The rest has expired' : ''}`);
    }
  }
  await write(tx, me, warehouse, src, picks.map((p) => ({ ...p, quantity: p.quantity.neg() })));
  return { picks, total: sum(picks.map((p) => value(p.quantity, p.unit_cost))) };
}

/** Moves stock between two warehouses, batch by batch. Its value does not change. */
export async function move(tx: Tx, me: Who, from: string, to: string, lines: StockLine[], src: Source) {
  const { picks } = await issue(tx, me, from, lines, src, { anyBatch: true });
  await write(tx, me, to, src, picks);
}

/**
 * Takes back everything a document did to stock. What left returns at the cost it left with. What arrived leaves at
 * today's average; the difference from its original cost is returned, to be posted to cost of goods sold.
 */
export async function undo(tx: Tx, me: Who, type: string, id: string, reason: string): Promise<Dec> {
  const rows = await tx.stock_movements.findMany({ where: { source_type: type, source_id: id }, orderBy: { created_at: 'asc' } });
  const src = { type, id, reason };
  let difference = new D(0);
  await lockItems(tx, rows.map((r) => r.item_id));
  for (const w of new Set(rows.map((r) => r.warehouse_id))) {
    const here = rows.filter((r) => r.warehouse_id === w);
    const back = here.filter((r) => r.quantity.lt(0)).map((r) => ({ item_id: r.item_id, line: r.source_line, batch_id: r.batch_id, quantity: r.quantity.neg(), unit_cost: r.unit_cost }));
    if (back.length) await receive(tx, me, w, back, src);
    for (const r of here.filter((x) => x.quantity.gt(0))) {
      const { total } = await issue(tx, me, w, [{ item_id: r.item_id, line: r.source_line, batch_id: r.batch_id, quantity: r.quantity }], src, { anyBatch: true });
      difference = difference.plus(total.minus(value(r.quantity, r.unit_cost)));
    }
  }
  return difference;
}

/**
 * Corrects the cost of stock that already arrived, when the bill differs from the receipt. The part still in stock
 * changes the average; the part already sold goes to cost of goods sold.
 */
export async function revalue(tx: Tx, item_id: string, amount: Dec, quantity: Dec): Promise<{ inventory: Dec; cogs: Dec }> {
  const i = (await lockItems(tx, [item_id])).get(item_id)!;
  const still = D.min(i.on_hand, quantity);
  let inventory = quantity.gt(0) ? amount.mul(still).div(quantity).toDecimalPlaces(4, D.ROUND_HALF_UP) : new D(0);
  // Stock can become free, but its cost cannot go below zero.
  if (inventory.lt(0)) inventory = D.max(inventory, value(i.on_hand, i.average_cost).neg());
  if (!inventory.isZero()) await tx.items.update({ where: { id: item_id }, data: { average_cost: D.max(0, i.average_cost.plus(inventory.div(i.on_hand))).toDecimalPlaces(6) } });
  return { inventory, cogs: amount.minus(inventory) };
}

export interface BatchInput { batch_number?: string | null; manufactured_on?: string | null; expires_on?: string | null }
/** Finds or adds the batch of a line that brings stock in. Returns null when batches are switched off or not used for the item. */
export async function batchFor(tx: Tx, me: Pick<Ctx, 'companyId' | 'userId' | 'modules'>, item: { id: string; name: string; track_expiry: boolean; track_stock: boolean; shelf_life_days: number | null }, b: BatchInput, field: string): Promise<string | null> {
  if (!me.modules.has('batches') || !item.track_stock) return null;
  const made = b.manufactured_on ? new Date(b.manufactured_on) : null;
  let expires = b.expires_on ? new Date(b.expires_on) : null;
  if (!expires && made && item.shelf_life_days) expires = new Date(made.getTime() + item.shelf_life_days * 86_400_000);
  const wrong = (name: string, message: string) => new BadRequestException({ message: `${item.name}: ${message}`, fields: [{ field: `${field}.${name}`, message }] });
  if (item.track_expiry && !expires) throw wrong('expires_on', 'Enter the expiry date');
  if (made && expires && expires < made) throw wrong('expires_on', 'The expiry date is before the production date');
  // A batch without a number of its own is known by its expiry date.
  const batch_number = b.batch_number?.trim() || (expires ? `EXP-${expires.toISOString().slice(0, 10)}` : null);
  if (!batch_number) return null;
  const found = await tx.batches.findFirst({ where: { item_id: item.id, batch_number } });
  if (!found) return (await tx.batches.create({ data: { company_id: me.companyId, created_by: me.userId, item_id: item.id, batch_number, manufactured_on: made, expires_on: expires } })).id;
  const same = (x: Date | null, y: Date | null) => !y || x?.getTime() === y.getTime();
  if (!same(found.expires_on, expires) || !same(found.manufactured_on, made)) {
    if (await tx.stock_movements.count({ where: { batch_id: found.id } })) {
      if (!same(found.expires_on, expires)) throw wrong('expires_on', `Batch ${batch_number} already has the expiry date ${found.expires_on?.toISOString().slice(0, 10) ?? 'none'}`);
    } else await tx.batches.update({ where: { id: found.id }, data: { manufactured_on: made ?? found.manufactured_on, expires_on: expires ?? found.expires_on } });
  }
  return found.id;
}

/** The warehouse a document uses when nobody chose one: the branch's own, or the first. Vans are never the default. */
export async function warehouseFor(tx: Tx, me: Pick<Ctx, 'branchIds'>, chosen: string | null | undefined, branch?: string | null): Promise<string> {
  if (chosen) {
    const w = await tx.warehouses.findFirst({ where: { id: chosen, deleted_at: null } });
    if (!w) throw new BadRequestException('Choose a warehouse');
    if (!w.is_active) throw new BadRequestException(`${w.name} is inactive`);
    if (me.branchIds.length && w.branch_id && !me.branchIds.includes(w.branch_id)) throw new BadRequestException('You do not work in this branch');
    return w.id;
  }
  const all = await tx.warehouses.findMany({ where: { deleted_at: null, is_active: true, vehicle_id: null }, orderBy: { created_at: 'asc' } });
  const mine = all.filter((w) => !me.branchIds.length || !w.branch_id || me.branchIds.includes(w.branch_id));
  const w = mine.find((x) => branch && x.branch_id === branch) ?? mine[0];
  if (!w) throw new BadRequestException('Add a warehouse first');
  return w.id;
}

export interface Level { item_id: string; on_hand: Dec; reserved: Dec; incoming: Dec }
/** In stock, promised to approved orders, and on the way from suppliers, in base units. */
export async function levels(tx: Tx, ids: string[], warehouse?: string): Promise<Map<string, Level>> {
  const w = warehouse ? Prisma.sql`= ${warehouse}::uuid` : Prisma.sql`IS NOT NULL`;
  // An order without a warehouse counts in the company's total only.
  const orders = warehouse ? Prisma.sql`o.warehouse_id = ${warehouse}::uuid` : Prisma.sql`true`;
  const rows = await tx.$queryRaw<Level[]>`
    SELECT i.id AS item_id,
      coalesce((SELECT sum(quantity) FROM stock_balances s WHERE s.item_id = i.id AND s.warehouse_id ${w}), 0) AS on_hand,
      coalesce((SELECT sum((l.quantity - l.delivered_quantity) * l.unit_factor) FROM sales_order_items l JOIN sales_orders o ON o.id = l.sales_order_id
        WHERE l.item_id = i.id AND ${orders} AND o.deleted_at IS NULL AND o.status IN ('approved','partially_delivered','invoiced') AND l.delivered_quantity < l.quantity), 0) AS reserved,
      coalesce((SELECT sum((l.quantity - l.received_quantity) * l.unit_factor) FROM purchase_order_items l JOIN purchase_orders o ON o.id = l.purchase_order_id
        WHERE l.item_id = i.id AND ${orders} AND o.deleted_at IS NULL AND o.status IN ('approved','sent','partially_received') AND l.received_quantity < l.quantity), 0) AS incoming
    FROM items i WHERE i.id = ANY (${ids}::uuid[])`;
  return new Map(rows.map((r) => [r.item_id, r]));
}
