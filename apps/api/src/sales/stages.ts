import { Prisma, type Tx } from '../db.js';

/** Where an order stands between the customer who gave it and the goods at the door. */
export const STAGES = ['approval', 'sent_back', 'new', 'picking', 'ready', 'rest', 'on_the_way', 'delivered', 'cancelled'] as const;
export type Stage = (typeof STAGES)[number];

/** What a line still needs from the shelves: ordered, less what left and what lies ready on a delivery note. In the unit of the order. */
export const REST = Prisma.sql`(l.quantity - l.delivered_quantity - coalesce((SELECT sum(d.quantity) FROM delivery_note_items d JOIN delivery_notes n ON n.id = d.delivery_note_id WHERE d.sales_order_item_id = l.id AND n.status = 'draft' AND n.deleted_at IS NULL), 0))`;
const note = (status: string) => Prisma.sql`EXISTS (SELECT 1 FROM delivery_notes n WHERE n.sales_order_id = o.id AND n.status = ${status} AND n.deleted_at IS NULL)`;
/** For a query where the order is called `o`. It is worked out from the documents, so it is right also for orders that the office delivers by hand. */
export const STAGE = Prisma.sql`CASE
  WHEN o.status = 'pending_approval' THEN 'approval' WHEN o.status = 'draft' THEN 'sent_back' WHEN o.status = 'cancelled' THEN 'cancelled'
  WHEN EXISTS (SELECT 1 FROM order_picks p WHERE p.sales_order_id = o.id AND p.status = 'picking') THEN 'picking'
  WHEN ${note('draft')} THEN 'ready'
  WHEN EXISTS (SELECT 1 FROM sales_order_items l WHERE l.sales_order_id = o.id AND l.item_id IS NOT NULL AND ${REST} > 0) THEN
    CASE WHEN EXISTS (SELECT 1 FROM sales_order_items l WHERE l.sales_order_id = o.id AND l.delivered_quantity > 0) THEN 'rest' ELSE 'new' END
  WHEN ${note('dispatched')} THEN 'on_the_way' ELSE 'delivered' END`;

export async function stageOf(tx: Tx, id: string): Promise<Stage> {
  const [r] = await tx.$queryRaw<{ stage: Stage }[]>`SELECT ${STAGE} AS stage FROM sales_orders o WHERE o.id = ${id}::uuid`;
  return r!.stage;
}

/**
 * Goods that can still be taken for an order, in base units: not expired, and not lying ready for another customer.
 * Without a warehouse it counts every warehouse, but never the vans.
 */
export async function onShelf(tx: Tx, today: Date, ids: string[] | null, warehouse?: string): Promise<Map<string, Prisma.Decimal>> {
  const rows = await tx.$queryRaw<{ item_id: string; quantity: Prisma.Decimal }[]>`
    SELECT i.id AS item_id,
      coalesce((SELECT sum(s.quantity) FROM stock_balances s JOIN warehouses w ON w.id = s.warehouse_id LEFT JOIN batches b ON b.id = s.batch_id
        WHERE s.item_id = i.id AND ${warehouse ? Prisma.sql`s.warehouse_id = ${warehouse}::uuid` : Prisma.sql`w.vehicle_id IS NULL`} AND (b.expires_on IS NULL OR b.expires_on >= ${today}::date)), 0)
      - coalesce((SELECT sum(d.quantity * d.unit_factor) FROM delivery_note_items d JOIN delivery_notes n ON n.id = d.delivery_note_id
        WHERE d.item_id = i.id AND n.status = 'draft' AND n.deleted_at IS NULL ${warehouse ? Prisma.sql`AND n.warehouse_id = ${warehouse}::uuid` : Prisma.empty}), 0) AS quantity
    FROM items i WHERE i.track_stock ${ids ? Prisma.sql`AND i.id = ANY (${ids}::uuid[])` : Prisma.empty}`;
  return new Map(rows.map((r) => [r.item_id, r.quantity]));
}
