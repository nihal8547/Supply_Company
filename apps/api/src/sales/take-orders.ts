import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Injectable, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, SavesNothing, type Ctx } from '../auth/context.js';
import { Id, optionalText, page, Zod } from '../common/http.js';
import { history, settings } from '../common/links.js';
import { day, hideCost, today, visible, visibleCustomers } from '../common/scope.js';
import { creditPosition } from '../crm/customers.controller.js';
import { Db, Prisma, type Tx } from '../db.js';
import { levels } from '../inventory/stock.js';
import { quantity } from '../items/items.controller.js';
import { SalesDocuments } from './documents.js';
import { phoneCustomers, phoneItems, todaysRoute } from './phone.js';
import { priceLines } from './pricing.js';
import { onShelf, STAGE, stageOf, STAGES, type Stage } from './stages.js';

const D = Prisma.Decimal;
const MOST = 5000;
const line = z.strictObject({ item_id: z.uuid(), unit_id: z.uuid(), quantity: quantity.refine((v) => Number(v) > 0, 'Must be more than 0'), /** The price the customer agreed to. */ unit_price: z.string().trim().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Enter a price').nullish() });
const checkInput = z.strictObject({ customer_id: z.uuid().nullish(), lines: z.array(line).max(200) });
export const orderInput = z.strictObject({
  /** Made on the phone, once for each order. A repeated send with the same reference changes nothing. */
  client_ref: z.string().regex(/^[\w-]{8,64}$/), customer_id: z.uuid('Choose a customer'),
  /** When it was taken, for a phone that was offline. */
  taken_at: z.iso.datetime({ offset: true }).optional(),
  delivery_date: z.iso.date().nullish(), notes: optionalText(1000), lines: z.array(line).min(1, 'Add at least one item').max(200),
});
type OrderInput = z.infer<typeof orderInput>;
const orderList = page.extend({ stage: z.enum(STAGES).optional(), customer_id: z.uuid().optional(), salesman_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });

@Injectable()
export class TakeOrders {
  constructor(private readonly db: Db, private readonly sales: SalesDocuments) {}

  /** Everything a phone needs to take orders for a day, also without a connection. */
  day(me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await settings(tx);
      const customers = await phoneCustomers(tx, me);
      const { items, prices } = await phoneItems(tx, [...new Set(customers.flatMap((c) => c.lists))], s, {}, MOST + 1);
      const free = me.modules.has('stock') ? await this.free(tx, today(s.timezone), items.map((i) => i.id)) : null;
      return {
        at: new Date().toISOString(), date: today(s.timezone), currency: s.currency, decimals: s.decimals, customers, route: await todaysRoute(tx, me, me.userId, s), prices,
        more: items.length > MOST, items: items.slice(0, MOST).map((i) => ({ ...i, free: i.track_stock ? (free?.get(i.id) ?? null) : null })),
      };
    });
  }
  /** In the warehouses, less what approved orders already claim. Below zero when more is promised than there is. */
  private async free(tx: Tx, now: Date, ids: string[]) {
    const [shelf, claimed] = [await onShelf(tx, now, ids), await levels(tx, ids)];
    const ready = new Map((await tx.$queryRaw<{ item_id: string; q: Prisma.Decimal }[]>`SELECT d.item_id, sum(d.quantity * d.unit_factor) AS q FROM delivery_note_items d JOIN delivery_notes n ON n.id = d.delivery_note_id WHERE n.status = 'draft' AND n.deleted_at IS NULL AND d.sales_order_item_id IS NOT NULL GROUP BY 1`).map((r) => [r.item_id, r.q]));
    // Goods that lie ready are off the shelf, but their order still counts them as promised.
    return new Map([...shelf].map(([id, q]) => [id, q.plus(ready.get(id) ?? 0).minus(claimed.get(id)?.reserved ?? 0)]));
  }

  /** Prices, credit and stock while someone fills in an order. Saves nothing. */
  check(me: Ctx, b: z.infer<typeof checkInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await settings(tx);
      const customer = b.customer_id ? await tx.customers.findFirst({ where: { id: b.customer_id, AND: visibleCustomers(me) } }) : null;
      const priced = await priceLines(tx, customer?.id ?? null, today(s.timezone), b.lines, s.decimals);
      const list = b.lines.some((l) => l.unit_price != null) ? await priceLines(tx, customer?.id ?? null, today(s.timezone), b.lines.map(({ unit_price: _p, ...l }) => l), s.decimals) : priced;
      const credit = customer ? await creditPosition(tx, customer.id) : null;
      const free = me.modules.has('stock') ? await this.free(tx, today(s.timezone), b.lines.map((l) => l.item_id)) : null;
      return {
        lines: priced.lines.map((l, i) => ({ item_id: l.item_id, unit_id: l.unit_id, unit_price: l.unit_price, list_price: list.lines[i]!.unit_price, line_total: l.line_total, free: free?.get(l.item_id) ?? null })),
        subtotal: priced.subtotal, tax_total: priced.tax_total, total: priced.total, credit_left: customer && credit ? D.max(0, customer.credit_limit.minus(credit.net).minus(credit.ordered)) : null,
      };
    });
  }

  /** The order goes to the store at once. Only a lower price, a price below cost or too little credit asks a manager first. Too little stock never stops it. */
  take(me: Ctx, b: OrderInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      // A phone that got no answer sends again while the first one may still be running.
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`${me.companyId}:${b.client_ref}`}, 0))`;
      const again = await tx.sales_orders.findFirst({ where: { client_ref: b.client_ref } });
      if (again) {
        const mine = await this.sales.load(tx, me, 'sales_order', again.id);
        return { id: mine.id, number: mine.number, status: mine.status, total: mine.total, repeated: true };
      }
      const s = await settings(tx);
      const at = b.taken_at ? new Date(b.taken_at) : new Date();
      if (+at > Date.now() + 10 * 60_000) throw new BadRequestException('The clock of this phone is wrong: this has not happened yet');
      if (+at < Date.now() - 14 * 86_400_000) throw new BadRequestException('This is more than 14 days old. Enter it in the office.');
      const doc_date = new Intl.DateTimeFormat('en-CA', { timeZone: s.timezone }).format(at);
      const plain = b.lines.map(({ unit_price: _p, ...l }) => l);
      const list = await priceLines(tx, b.customer_id, day(doc_date), plain, s.decimals);
      const cheaper = b.lines.some((l, i) => l.unit_price != null && new D(l.unit_price).lt(list.lines[i]!.unit_price));
      const free = me.modules.has('stock') ? await this.free(tx, today(s.timezone), b.lines.map((l) => l.item_id)) : null;
      const doc = await this.sales.create(tx, me, 'sales_order', { customer_id: b.customer_id, doc_date, delivery_date: b.delivery_date ?? null, notes: b.notes ?? null, terms: null, lines: b.lines.map((l) => ({ ...l, description: null, discount_percent: '0' })) } as never, { client_ref: b.client_ref });
      const r = await this.sales.submitIn(tx, me, 'sales_order', doc.id, { review: cheaper ? 'The price is lower than the price list' : null, direct: s.field_orders_direct });
      const stop = await tx.route_stops.findFirst({ where: { customer_id: b.customer_id, deleted_at: null, routes: { salesman_id: me.userId, is_active: true, deleted_at: null } }, select: { route_id: true } });
      if (stop) await tx.route_visits.create({ data: { company_id: me.companyId, created_by: me.userId, route_id: stop.route_id, customer_id: b.customer_id, outcome: 'ordered', visited_at: at } });
      // Every line of one item takes from the same goods.
      const need = new Map<string, Prisma.Decimal>();
      for (const l of list.lines) need.set(l.item_id, (need.get(l.item_id) ?? new D(0)).plus(l.quantity.mul(l.unit_factor)));
      const short = [...need].flatMap(([id, q]) => { const have = free?.get(id); return have && have.lt(q) ? [{ item_id: id, name: list.lines.find((l) => l.item_id === id)!.description, free: D.max(0, have), ordered: q }] : []; });
      return { id: doc.id, number: doc.number, status: r.status, reason: r.status === 'approved' ? null : r.reason, total: doc.total, short };
    });
  }

  list(me: Ctx, q: z.infer<typeof orderList>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const own = me.ownRecordsOnly ? Prisma.sql`AND (o.salesman_id = ${me.userId}::uuid OR o.created_by = ${me.userId}::uuid)` : Prisma.empty;
      const branch = me.branchIds.length ? Prisma.sql`AND (o.branch_id IS NULL OR o.branch_id = ANY (${me.branchIds}::uuid[]))` : Prisma.empty;
      const like = `%${(q.q ?? '').replace(/[\\%_]/g, '\\$&')}%`;
      const rows = await tx.$queryRaw<{ id: string; number: string; doc_date: Date; created_at: Date; delivery_date: Date | null; total: Prisma.Decimal; customer: string; salesman: string | null; stage: Stage; count: number }[]>`
        SELECT *, count(*) OVER ()::int AS count FROM (
          SELECT o.id, o.number, o.doc_date, o.created_at, o.delivery_date, o.total, c.name AS customer, u.name AS salesman, ${STAGE} AS stage
          FROM sales_orders o JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = o.salesman_id
          WHERE o.client_ref IS NOT NULL AND o.deleted_at IS NULL ${own} ${branch}
            ${q.customer_id ? Prisma.sql`AND o.customer_id = ${q.customer_id}::uuid` : Prisma.empty} ${q.salesman_id ? Prisma.sql`AND o.salesman_id = ${q.salesman_id}::uuid` : Prisma.empty}
            ${q.from ? Prisma.sql`AND o.doc_date >= ${q.from}::date` : Prisma.empty} ${q.to ? Prisma.sql`AND o.doc_date <= ${q.to}::date` : Prisma.empty}
            ${q.q ? Prisma.sql`AND (o.number ILIKE ${like} OR c.name ILIKE ${like})` : Prisma.empty}) x
        ${q.stage ? Prisma.sql`WHERE stage = ${q.stage}` : Prisma.empty}
        ORDER BY ${order(q.sort, ['number', 'doc_date', 'delivery_date', 'total', 'customer', 'salesman', 'stage'], Prisma.sql`created_at DESC`)} LIMIT ${q.size} OFFSET ${(q.page - 1) * q.size}`;
      return { total: rows[0]?.count ?? 0, rows: rows.map(({ count: _, ...r }) => r) };
    });
  }

  one(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const o = await this.mine(tx, me, id);
      const stage = await stageOf(tx, id);
      const c = await tx.customers.findUniqueOrThrow({ where: { id: o.customer_id }, select: { id: true, name: true, phone: true, addresses: { where: { is_default: true }, take: 1, select: { line1: true } } } });
      const rows = await tx.sales_order_items.findMany({ where: { sales_order_id: id }, orderBy: { line_no: 'asc' }, include: { units: { select: { symbol: true } } } });
      const ready = await tx.delivery_note_items.groupBy({ by: ['sales_order_item_id'], where: { sales_order_item_id: { in: rows.map((l) => l.id) }, delivery_notes: { status: 'draft', deleted_at: null } }, _sum: { quantity: true } });
      const a = await tx.approvals.findFirst({ where: { document_type: 'sales_order', document_id: id }, orderBy: { created_at: 'desc' }, include: { users_approvals_company_id_decided_byTousers: { select: { name: true } } } });
      return hideCost(me, {
        id, number: o.number, stage, doc_date: o.doc_date, created_at: o.created_at, delivery_date: o.delivery_date, notes: o.notes, subtotal: o.subtotal, tax_total: o.tax_total, total: o.total, void_reason: o.void_reason,
        customer: { id: c.id, name: c.name, phone: c.phone, address: c.addresses[0]?.line1 ?? null }, salesman: o.salesman_id ? (await tx.users.findUnique({ where: { id: o.salesman_id }, select: { name: true } }))?.name ?? null : null,
        lines: rows.map((l) => ({ id: l.id, item_id: l.item_id, unit_id: l.unit_id, description: l.description, unit: l.units?.symbol ?? '', quantity: l.quantity, unit_price: l.unit_price, line_total: l.line_total, sent: l.delivered_quantity, ready: ready.find((r) => r.sales_order_item_id === l.id)?._sum.quantity ?? '0' })),
        approval: a && { reason: a.reason, status: a.status, note: a.decision_note, decided_by: a.users_approvals_company_id_decided_byTousers?.name ?? null }, history: await history(tx, 'sales_order', id),
      });
    });
  }
  private async mine(tx: Tx, me: Ctx, id: string) {
    const o = await tx.sales_orders.findFirst({ where: { id, client_ref: { not: null }, AND: visible(me) as Prisma.sales_ordersWhereInput[] } });
    if (!o) throw new NotFoundException('Order not found');
    return o;
  }
  /** Only until the store starts on it. After that the goods are already in someone's hands. */
  async cancel(me: Ctx, id: string, reason: string | null) {
    await this.db.tenant(me.companyId, async (tx) => {
      const o = await this.mine(tx, me, id);
      const stage = await stageOf(tx, id);
      if (!['approval', 'sent_back', 'new'].includes(stage)) throw new ConflictException(stage === 'cancelled' ? 'This order is already cancelled' : `The store already works on ${o.number}. Ask the office to cancel it.`);
    });
    return this.sales.mark(me, 'sales_order', id, 'cancelled', reason);
  }
}

/** The order the person asked for, with columns from a fixed list only. */
export function order(sort: string | undefined, allowed: string[], normal: Prisma.Sql) {
  const down = sort?.startsWith('-');
  const key = sort?.replace(/^-/, '');
  return key && allowed.includes(key) ? Prisma.sql`${Prisma.raw(`"${key}"`)} ${Prisma.raw(down ? 'DESC' : 'ASC')} NULLS LAST, created_at DESC` : normal;
}

@Controller('take-orders')
export class TakeOrdersController {
  constructor(private readonly orders: TakeOrders) {}
  @Allow('take_orders', 'view') @Get() list(@Me() me: Ctx, @Query(new Zod(orderList)) q: z.infer<typeof orderList>) { return this.orders.list(me, q); }
  @Allow('take_orders', 'create') @Get('day') day(@Me() me: Ctx) { return this.orders.day(me); }
  @Allow('take_orders', 'create') @SavesNothing() @Post('check') @HttpCode(200) check(@Me() me: Ctx, @Body(new Zod(checkInput)) b: z.infer<typeof checkInput>) { return this.orders.check(me, b); }
  @Allow('take_orders', 'create') @Post() take(@Me() me: Ctx, @Body(new Zod(orderInput)) b: OrderInput) { return this.orders.take(me, b); }
  @Allow('take_orders', 'view') @Get(':id') one(@Me() me: Ctx, @Param('id', Id) id: string) { return this.orders.one(me, id); }
  @Allow('take_orders', 'create') @Post(':id/cancel') @HttpCode(200) cancel(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ reason: optionalText(500) }))) b: { reason?: string | null }) { return this.orders.cancel(me, id, b.reason ?? null); }
}
