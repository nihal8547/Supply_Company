import type { Ctx } from '../auth/context.js';
import { visibleCustomers } from '../common/scope.js';
import { Prisma, type Tx } from '../db.js';

/** What a phone keeps so that someone can work at the customer without a connection: used by van sales and by orders. */
const D = Prisma.Decimal;
interface Settings { timezone: string; decimals: number }
const localDay = (timezone: string, t = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(t);

/** Customers with what they owe. `seller` narrows them to the ones this salesperson looks after. */
export async function phoneCustomers(tx: Tx, me: Ctx, seller?: string) {
  const own = seller ? visibleCustomers({ ...me, ownRecordsOnly: true, userId: seller } as Ctx) : [];
  const customers = await tx.customers.findMany({ where: { AND: [...visibleCustomers(me), ...own], is_active: true }, orderBy: { name: 'asc' }, take: 1500, include: { customer_groups: { select: { price_list_id: true } }, addresses: { where: { is_default: true }, take: 1 } } });
  const money = new Map((await tx.$queryRaw<{ id: string; owed: Prisma.Decimal; free: Prisma.Decimal; ordered: Prisma.Decimal }[]>`
    SELECT c.id, coalesce((SELECT sum(total - amount_paid) FROM invoices WHERE customer_id = c.id AND status = 'posted'), 0) AS owed,
      coalesce((SELECT sum(p.amount - coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id), 0) - coalesce((SELECT sum(r.amount) FROM refunds r WHERE r.payment_received_id = p.id AND r.status = 'posted'), 0)) FROM payments_received p WHERE p.customer_id = c.id AND p.status = 'posted'), 0)
        + coalesce((SELECT sum(total - amount_applied) FROM credit_notes WHERE customer_id = c.id AND status = 'posted'), 0) AS free,
      coalesce((SELECT sum(i.line_total * (i.quantity - i.invoiced_quantity) / i.quantity) FROM sales_orders o JOIN sales_order_items i ON i.sales_order_id = o.id WHERE o.customer_id = c.id AND o.status IN ('approved','partially_delivered','delivered') AND o.deleted_at IS NULL), 0) AS ordered
    FROM customers c WHERE c.id = ANY (${customers.map((c) => c.id)}::uuid[])`).map((m) => [m.id, m]));
  return customers.map((c) => {
    const m = money.get(c.id)!;
    const net = m.owed.minus(m.free);
    return { id: c.id, name: c.name, name_ar: c.name_ar, phone: c.phone, code: c.code, address: c.addresses[0]?.line1 ?? null, latitude: c.addresses[0]?.latitude ?? null, longitude: c.addresses[0]?.longitude ?? null, lists: [c.price_list_id, c.customer_groups?.price_list_id].filter((x): x is string => !!x), owes: net, credit_limit: c.credit_limit, credit_left: D.max(0, c.credit_limit.minus(net).minus(m.ordered)) };
  });
}

/** The stops of a salesperson for today, in order, with what already happened there. */
export async function todaysRoute(tx: Tx, me: Ctx, salesman_id: string | null, { timezone }: Settings) {
  if (!salesman_id || !me.modules.has('routes')) return [];
  const now = localDay(timezone);
  const stops = await tx.route_stops.findMany({ where: { deleted_at: null, routes: { salesman_id, is_active: true, deleted_at: null, weekdays: { has: new Date(now).getUTCDay() } } }, orderBy: [{ routes: { name: 'asc' } }, { position: 'asc' }], include: { routes: { select: { name: true } } } });
  const visits = await tx.route_visits.findMany({ where: { customer_id: { in: stops.map((x) => x.customer_id) }, visited_at: { gte: new Date(Date.now() - 86_400_000) } }, orderBy: { visited_at: 'asc' } });
  return stops.map((x) => ({ customer_id: x.customer_id, route_id: x.route_id, route: x.routes.name, position: x.position, visit: visits.filter((v) => v.customer_id === x.customer_id && localDay(timezone, v.visited_at) === now).at(-1)?.outcome ?? null }));
}

/** Items with their units and normal prices, and the prices from the lists of these customers. No cost prices. */
export async function phoneItems(tx: Tx, lists: string[], { timezone, decimals }: Settings, where: Prisma.itemsWhereInput, take?: number) {
  const now = new Date(localDay(timezone));
  const items = await tx.items.findMany({ where: { AND: [where], deleted_at: null, is_active: true }, orderBy: { name: 'asc' }, take, include: { units: true, unit_conversions: { include: { units: true } }, item_unit_prices: true, tax_rates: true, item_barcodes: { select: { barcode: true, unit_id: true } } } });
  const rate = await tx.tax_rates.findFirst({ where: { is_default: true, deleted_at: null, is_active: true } });
  const prices = lists.length ? await tx.price_list_items.findMany({ where: { item_id: { in: items.map((i) => i.id) }, price_lists: { id: { in: lists }, is_active: true, deleted_at: null, AND: [{ OR: [{ valid_from: null }, { valid_from: { lte: now } }] }, { OR: [{ valid_to: null }, { valid_to: { gte: now } }] }] } }, orderBy: { min_quantity: 'desc' }, select: { price_list_id: true, item_id: true, unit_id: true, min_quantity: true, price: true } }) : [];
  const round = (d: Prisma.Decimal) => d.toDecimalPlaces(decimals, D.ROUND_HALF_UP);
  return {
    prices,
    items: items.map((i) => ({
      id: i.id, name: i.name, name_ar: i.name_ar, sku: i.sku, barcodes: i.item_barcodes, tax_percent: (i.tax_rates ?? rate)?.percent ?? '0', selling_price: i.selling_price, base_unit_id: i.base_unit_id, track_stock: i.track_stock, reorder_level: i.reorder_level,
      units: [{ id: i.base_unit_id, symbol: i.units.symbol, factor: '1' as unknown }, ...i.unit_conversions.map((u) => ({ id: u.unit_id, symbol: u.units.symbol, factor: u.factor }))].map((u) => ({ ...u, price: i.item_unit_prices.find((p) => p.unit_id === u.id)?.selling_price ?? round(i.selling_price.mul(u.factor as string)) })),
    })),
  };
}
