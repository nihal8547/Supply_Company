import type { Ctx } from '../auth/context.js';
import { day } from '../common/scope.js';
import { Prisma, type Tx } from '../db.js';
import { levels } from '../inventory/stock.js';
import type { Van } from './vans.js';

const D = Prisma.Decimal;
const DAYS = 84;
interface Sold { item_id: string; per_day: Prisma.Decimal | null; same_day: Prisma.Decimal | null; stops: Prisma.Decimal | null }

/**
 * What to put in a van for one day: what it usually sells on that weekday, or what the customers of the day usually buy, whichever is more,
 * with a fifth on top, less what is still in the van. Never more than the warehouse can spare or the van can carry.
 */
export async function suggestLoad(tx: Tx, van: Van, from_warehouse_id: string, date: string) {
  const to = day(date);
  const from = new Date(to.getTime() - DAYS * 86_400_000);
  const weekday = to.getUTCDay();
  const stops = await tx.$queryRaw<{ customer_id: string }[]>`
    SELECT s.customer_id FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.deleted_at IS NULL AND r.deleted_at IS NULL AND r.is_active AND r.salesman_id = ${van.salesman_id}::uuid AND ${weekday} = ANY (r.weekdays)
    UNION SELECT s.customer_id FROM trip_stops s JOIN trips t ON t.id = s.trip_id WHERE s.deleted_at IS NULL AND t.deleted_at IS NULL AND s.customer_id IS NOT NULL AND t.vehicle_id = ${van.id}::uuid AND t.trip_date = ${to}::date AND s.delivery_note_id IS NULL`;
  const customers = stops.map((s) => s.customer_id);
  const sold = await tx.$queryRaw<Sold[]>`
    WITH mine AS (SELECT id, doc_date FROM invoices WHERE status = 'posted' AND is_van_sale AND warehouse_id = ${van.warehouse_id}::uuid AND doc_date >= ${from}::date AND doc_date < ${to}::date),
      days AS (SELECT nullif(count(DISTINCT doc_date), 0) AS every, nullif(count(DISTINCT doc_date) FILTER (WHERE extract(dow FROM doc_date) = ${weekday}), 0) AS same FROM mine),
      van AS (SELECT l.item_id, sum(l.quantity * l.unit_factor) / (SELECT every FROM days) AS per_day,
          CASE WHEN (SELECT same FROM days) >= 2 THEN coalesce(sum(l.quantity * l.unit_factor) FILTER (WHERE extract(dow FROM m.doc_date) = ${weekday}), 0) / (SELECT same FROM days) END AS same_day
        FROM invoice_items l JOIN mine m ON m.id = l.invoice_id WHERE l.item_id IS NOT NULL GROUP BY 1),
      bought AS (SELECT id, customer_id FROM invoices WHERE status = 'posted' AND customer_id = ANY (${customers}::uuid[]) AND doc_date >= ${from}::date AND doc_date < ${to}::date),
      times AS (SELECT customer_id, count(*) AS n FROM bought GROUP BY 1),
      route AS (SELECT item_id, sum(q) AS stops FROM (SELECT l.item_id, sum(l.quantity * l.unit_factor) / max(t.n) AS q FROM invoice_items l JOIN bought b ON b.id = l.invoice_id JOIN times t ON t.customer_id = b.customer_id WHERE l.item_id IS NOT NULL GROUP BY 1, b.customer_id) x GROUP BY 1)
    SELECT coalesce(v.item_id, r.item_id) AS item_id, v.per_day, v.same_day, r.stops FROM van v FULL JOIN route r ON r.item_id = v.item_id`;
  const ids = sold.map((s) => s.item_id);
  const items = new Map((await tx.items.findMany({ where: { id: { in: ids }, deleted_at: null, is_active: true, track_stock: true }, include: { units: { select: { symbol: true, allow_fraction: true } } } })).map((i) => [i.id, i]));
  const there = await levels(tx, ids, from_warehouse_id);
  const held = await tx.stock_balances.groupBy({ by: ['item_id'], where: { warehouse_id: van.warehouse_id, quantity: { gt: 0 } }, _sum: { quantity: true } });
  const inVan = new Map(held.map((h) => [h.item_id, h._sum.quantity ?? new D(0)]));
  const lines = sold.flatMap((s) => {
    const i = items.get(s.item_id);
    if (!i) return [];
    const usual = s.same_day ?? s.per_day ?? new D(0);
    const need = D.max(usual, s.stops ?? 0);
    const whole = (q: Prisma.Decimal, up: boolean) => (i.units.allow_fraction ? q.toDecimalPlaces(2, up ? D.ROUND_UP : D.ROUND_DOWN) : up ? q.ceil() : q.floor());
    const van_has = inVan.get(i.id) ?? new D(0);
    const wanted = whole(need.mul('1.2').toDecimalPlaces(4), true).minus(van_has);
    if (wanted.lte(0)) return [];
    const l = there.get(i.id);
    const spare = whole(D.max(0, l ? l.on_hand.minus(l.reserved) : 0), false);
    return [{ item: i, whole, usual, stops: s.stops ?? new D(0), van_has, spare, wanted, quantity: D.min(wanted, spare), limit: spare.lt(wanted) ? 'stock' : null as 'stock' | 'weight' | null }];
  }).sort((a, b) => b.wanted.cmp(a.wanted) || a.item.name.localeCompare(b.item.name));
  // The weight that still fits. Items without a weight are not counted, and the answer says so.
  const { capacity_kg } = await tx.vehicles.findUniqueOrThrow({ where: { id: van.id }, select: { capacity_kg: true } });
  const carried = await tx.items.findMany({ where: { id: { in: [...inVan.keys()] } }, select: { id: true, weight_kg: true } });
  const already = carried.reduce((s, i) => s.plus((i.weight_kg ?? new D(0)).mul(inVan.get(i.id)!)), new D(0));
  const weigh = () => lines.reduce((s, l) => s.plus((l.item.weight_kg ?? new D(0)).mul(l.quantity)), new D(0));
  if (capacity_kg?.gt(0) && weigh().plus(already).gt(capacity_kg)) {
    const share = D.max(0, capacity_kg.minus(already)).div(weigh());
    for (const l of lines) if (l.item.weight_kg?.gt(0) && l.quantity.gt(0)) { l.quantity = l.whole(l.quantity.mul(share), false); l.limit = 'weight'; }
  }
  return {
    vehicle: van.name, date, stops: customers.length, days: DAYS, capacity_kg, weight_kg: weigh().plus(already).toDecimalPlaces(2), without_weight: lines.filter((l) => l.quantity.gt(0) && !l.item.weight_kg?.gt(0)).length,
    lines: lines.map((l) => ({ item: { id: l.item.id, name: l.item.name, sku: l.item.sku, unit: { symbol: l.item.units.symbol } }, quantity: l.quantity, wanted: l.wanted, usual: l.usual.toDecimalPlaces(1), stops_buy: l.stops.toDecimalPlaces(1), in_van: l.van_has, in_stock: l.spare, limit: l.limit })),
  };
}
