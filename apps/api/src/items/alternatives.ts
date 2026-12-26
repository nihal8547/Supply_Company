import { BadRequestException } from '@nestjs/common';
import type { Ctx } from '../auth/context.js';
import { levels } from '../inventory/stock.js';
import type { Tx } from '../db.js';

const pair = (a: string, b: string) => (a < b ? { item_id: a, other_id: b } : { item_id: b, other_id: a });
const about = (ids: string[]) => ({ OR: [{ item_id: { in: ids } }, { other_id: { in: ids } }] });

/** Says which items can be given in place of this one. It counts both ways: each of them gets this item too. */
export async function setAlternatives(tx: Tx, me: Pick<Ctx, 'companyId' | 'userId'>, id: string, others: string[]) {
  const ids = [...new Set(others)];
  if (ids.includes(id)) throw new BadRequestException('An item cannot be its own alternative');
  if ((await tx.items.count({ where: { id: { in: ids }, deleted_at: null } })) !== ids.length) throw new BadRequestException('One of these items is not there any more');
  await tx.item_alternatives.deleteMany({ where: about([id]) });
  await tx.item_alternatives.createMany({ data: ids.map((x) => ({ ...pair(id, x), company_id: me.companyId, created_by: me.userId })) });
}

export interface Alternative { id: string; name: string; sku: string; selling_price: unknown; unit: string; is_active: boolean; on_hand: unknown; free: unknown }
/** What can be given in place of each item, with what is free in stock for those who may see stock. */
export async function alternatives(tx: Tx, me: Pick<Ctx, 'permissions'>, ids: string[]): Promise<Map<string, Alternative[]>> {
  const out = new Map<string, Alternative[]>();
  const rows = ids.length ? await tx.item_alternatives.findMany({ where: about(ids) }) : [];
  if (!rows.length) return out;
  const all = [...new Set(rows.flatMap((r) => [r.item_id, r.other_id]))];
  const items = new Map((await tx.items.findMany({ where: { id: { in: all }, deleted_at: null }, orderBy: { name: 'asc' }, select: { id: true, name: true, sku: true, selling_price: true, is_active: true, track_stock: true, units: { select: { symbol: true } } } })).map((i) => [i.id, i]));
  const have = me.permissions.has('stock:view') ? await levels(tx, all) : null;
  for (const id of ids) {
    const mine = new Set(rows.flatMap((r) => (r.item_id === id ? [r.other_id] : r.other_id === id ? [r.item_id] : [])));
    const list = [...items.values()].filter((i) => mine.has(i.id)).map(({ units, track_stock, ...i }) => { const h = track_stock ? have?.get(i.id) : null; return { ...i, unit: units.symbol, on_hand: h?.on_hand ?? null, free: h ? h.on_hand.minus(h.reserved) : null }; });
    if (list.length) out.set(id, list);
  }
  return out;
}
