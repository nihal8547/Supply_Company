import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Injectable, NotFoundException, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { Id, page, Zod } from '../common/http.js';
import { settings } from '../common/links.js';
import { today, visible } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { base, lockItems, warehouseFor } from '../inventory/stock.js';
import { quantity } from '../items/items.controller.js';
import { notify } from '../messaging/notify.js';
import { DeliveryNotes } from './deliveries.js';
import { sendPdf } from './pdf.js';
import { onShelf, REST, STAGE, stageOf, type Stage } from './stages.js';
import { order } from './take-orders.js';

const D = Prisma.Decimal;
const SHOWN = ['new', 'picking', 'ready', 'rest', 'on_the_way', 'delivered'] as const;
const OPEN = ['approved', 'partially_delivered', 'invoiced'];
const storeList = page.extend({ stage: z.enum(['open', 'all', ...SHOWN]).default('open'), customer_id: z.uuid().optional(), salesman_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
const where = z.strictObject({ warehouse_id: z.uuid().nullish() });
const picked = z.strictObject({ /** 0 when it was not found, null when nobody looked yet. */ quantity: quantity.nullable() });

/** What the store has to prepare. Prices never appear here. */
@Injectable()
export class StoreOrders {
  constructor(private readonly db: Db, private readonly notes: DeliveryNotes) {}

  list(me: Ctx, q: z.infer<typeof storeList>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const like = `%${(q.q ?? '').replace(/[\\%_]/g, '\\$&')}%`;
      const own = me.ownRecordsOnly ? Prisma.sql`AND (o.salesman_id = ${me.userId}::uuid OR o.created_by = ${me.userId}::uuid)` : Prisma.empty;
      const branch = me.branchIds.length ? Prisma.sql`AND (o.branch_id IS NULL OR o.branch_id = ANY (${me.branchIds}::uuid[]))` : Prisma.empty;
      const rows = await tx.$queryRaw<{ id: string; number: string; doc_date: Date; delivery_date: Date | null; created_at: Date; notes: string | null; customer: string; salesman: string | null; stage: Stage; items: number; picker: string | null; looked: number | null; count: number }[]>`
        SELECT *, count(*) OVER ()::int AS count FROM (
          SELECT o.id, o.number, o.doc_date, o.delivery_date, o.created_at, o.notes, c.name AS customer, u.name AS salesman, ${STAGE} AS stage,
            (SELECT count(*)::int FROM sales_order_items l WHERE l.sales_order_id = o.id AND l.item_id IS NOT NULL) AS items, p.name AS picker, p.looked
          FROM sales_orders o JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = o.salesman_id
            LEFT JOIN LATERAL (SELECT x.name, (SELECT count(*)::int FROM order_pick_items i WHERE i.pick_id = k.id AND i.quantity IS NOT NULL) AS looked FROM order_picks k JOIN users x ON x.id = k.created_by WHERE k.sales_order_id = o.id AND k.status = 'picking') p ON true
          WHERE o.deleted_at IS NULL AND o.status IN ('approved','partially_delivered','delivered','invoiced') ${own} ${branch}
            AND EXISTS (SELECT 1 FROM sales_order_items l WHERE l.sales_order_id = o.id AND l.item_id IS NOT NULL)
            ${q.customer_id ? Prisma.sql`AND o.customer_id = ${q.customer_id}::uuid` : Prisma.empty} ${q.salesman_id ? Prisma.sql`AND o.salesman_id = ${q.salesman_id}::uuid` : Prisma.empty}
            ${q.from ? Prisma.sql`AND o.delivery_date >= ${q.from}::date` : Prisma.empty} ${q.to ? Prisma.sql`AND o.delivery_date <= ${q.to}::date` : Prisma.empty}
            ${q.q ? Prisma.sql`AND (o.number ILIKE ${like} OR c.name ILIKE ${like})` : Prisma.empty}) x
        ${q.stage === 'all' ? Prisma.empty : q.stage === 'open' ? Prisma.sql`WHERE stage IN ('new','picking','ready','rest')` : Prisma.sql`WHERE stage = ${q.stage}`}
        ORDER BY ${order(q.sort, ['number', 'doc_date', 'delivery_date', 'customer', 'salesman', 'stage', 'items'], q.stage === 'open' || q.stage === 'new' ? Prisma.sql`delivery_date ASC NULLS LAST, created_at ASC` : Prisma.sql`created_at DESC`)} LIMIT ${q.size} OFFSET ${(q.page - 1) * q.size}`;
      const rest = rows.length ? await tx.$queryRaw<{ order: string; item_id: string; q: Prisma.Decimal }[]>`SELECT l.sales_order_id AS "order", l.item_id, sum(${REST} * l.unit_factor) AS q FROM sales_order_items l WHERE l.sales_order_id = ANY (${rows.map((r) => r.id)}::uuid[]) AND l.item_id IS NOT NULL AND ${REST} > 0 GROUP BY 1, 2` : [];
      const shelf = rest.length ? await onShelf(tx, today((await settings(tx)).timezone), rest.map((r) => r.item_id)) : new Map<string, Prisma.Decimal>();
      return { total: rows[0]?.count ?? 0, rows: rows.map(({ count: _, ...r }) => ({ ...r, short: rest.filter((x) => x.order === r.id && shelf.get(x.item_id)?.lt(x.q)).length })) };
    });
  }

  one(me: Ctx, id: string, warehouse?: string | null) { return this.db.tenant(me.companyId, (tx) => this.full(tx, me, id, warehouse)); }
  async full(tx: Tx, me: Ctx, id: string, warehouse?: string | null) {
    const o = await this.load(tx, me, id);
    const { timezone } = await settings(tx);
    const c = await tx.customers.findUniqueOrThrow({ where: { id: o.customer_id }, include: { addresses: { where: { is_default: true }, take: 1 } } });
    const warehouse_id = await warehouseFor(tx, me, warehouse ?? o.warehouse_id, o.branch_id ?? c.branch_id);
    const warehouses = (await tx.warehouses.findMany({ where: { deleted_at: null, is_active: true, vehicle_id: null }, orderBy: { created_at: 'asc' }, select: { id: true, name: true, branch_id: true } })).filter((w) => !me.branchIds.length || !w.branch_id || me.branchIds.includes(w.branch_id));
    const pick = await tx.order_picks.findFirst({ where: { sales_order_id: id, status: 'picking' }, include: { users: { select: { name: true } }, order_pick_items: true } });
    const rows = await this.lines(tx, id);
    const ids = rows.map((l) => l.item_id);
    const shelf = await onShelf(tx, today(timezone), ids, warehouse_id);
    const barcodes = await tx.item_barcodes.findMany({ where: { item_id: { in: ids } }, select: { item_id: true, barcode: true } });
    const first = new Map((await tx.$queryRaw<{ item_id: string; batch_number: string; expires_on: Date | null }[]>`SELECT DISTINCT ON (s.item_id) s.item_id, b.batch_number, b.expires_on FROM stock_balances s JOIN batches b ON b.id = s.batch_id WHERE s.item_id = ANY (${ids}::uuid[]) AND s.warehouse_id = ${warehouse_id}::uuid AND s.quantity > 0 AND (b.expires_on IS NULL OR b.expires_on >= ${today(timezone)}::date) ORDER BY s.item_id, b.expires_on NULLS LAST`).map((b) => [b.item_id, b]));
    return {
      id, number: o.number, stage: await stageOf(tx, id), doc_date: o.doc_date, delivery_date: o.delivery_date, created_at: o.created_at, notes: o.notes, field: !!o.client_ref,
      customer: { id: c.id, name: c.name, name_ar: c.name_ar, phone: c.phone, address: c.addresses[0]?.line1 ?? null, tax_number: null, document_language: c.document_language },
      salesman: o.salesman_id ? await tx.users.findUnique({ where: { id: o.salesman_id }, select: { name: true, phone: true } }) : null, warehouse_id, warehouses,
      pick: pick && { by: pick.users.name, mine: pick.created_by === me.userId, since: pick.created_at },
      lines: rows.map((l) => {
        const got = pick?.order_pick_items.find((p) => p.sales_order_item_id === l.id)?.quantity ?? null;
        const have = shelf.get(l.item_id);
        const b = first.get(l.item_id);
        return {
          id: l.id, item_id: l.item_id, description: l.name, name_ar: l.name_ar, sku: l.sku, part_number: l.part_number, photo_url: l.photo_url, unit: l.unit, barcodes: barcodes.filter((x) => x.item_id === l.item_id).map((x) => x.barcode),
          quantity: l.quantity, sent: l.sent, ready: l.quantity.minus(l.sent).minus(l.rest), rest: l.rest, picked: got, batch: b ? { batch_number: b.batch_number, expires_on: b.expires_on } : null,
          /** On the shelf of this warehouse, in the unit of the order. Null when this item is not counted. */
          shelf: have ? D.max(0, have).div(l.unit_factor).toDecimalPlaces(4, D.ROUND_DOWN) : null, short: !!have && l.rest.gt(0) && have.lt(base(l.rest, l.unit_factor)),
        };
      }),
      deliveries: await tx.delivery_notes.findMany({ where: { sales_order_id: id, deleted_at: null, status: { not: 'void' } }, orderBy: { created_at: 'asc' }, select: { id: true, number: true, status: true } }),
    };
  }
  private lines(tx: Tx, id: string) {
    return tx.$queryRaw<{ id: string; item_id: string; unit_id: string; unit_factor: Prisma.Decimal; quantity: Prisma.Decimal; sent: Prisma.Decimal; rest: Prisma.Decimal; name: string; name_ar: string | null; sku: string | null; part_number: string | null; photo_url: string | null; unit: string }[]>`
      SELECT l.id, l.item_id, l.unit_id, l.unit_factor, l.quantity, l.delivered_quantity AS sent, greatest(${REST}, 0) AS rest, i.name, i.name_ar, i.sku, i.part_number, i.photo_url, u.symbol AS unit
      FROM sales_order_items l JOIN items i ON i.id = l.item_id JOIN units u ON u.id = l.unit_id WHERE l.sales_order_id = ${id}::uuid ORDER BY l.line_no`;
  }
  private async load(tx: Tx, me: Ctx, id: string, lock = false) {
    if (lock) await tx.$queryRaw`SELECT 1 FROM sales_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const o = await tx.sales_orders.findFirst({ where: { id, status: { in: [...OPEN, 'delivered', 'cancelled'] }, AND: visible(me) as Prisma.sales_ordersWhereInput[] } });
    if (!o) throw new NotFoundException('Order not found');
    return o;
  }
  private async open(tx: Tx, me: Ctx, id: string) {
    const o = await this.load(tx, me, id, true);
    const pick = await tx.order_picks.findFirst({ where: { sales_order_id: id, status: 'picking' }, include: { order_pick_items: true } });
    if (!pick) throw new ConflictException(o.status === 'cancelled' ? `${o.number} was cancelled. Put the goods back on the shelf.` : `Nobody is preparing ${o.number}. Start again.`);
    return { o, pick };
  }

  start(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const o = await this.load(tx, me, id, true);
      if (!OPEN.includes(o.status)) throw new ConflictException(`${o.number} is ${o.status}`);
      const other = await tx.order_picks.findFirst({ where: { sales_order_id: id, status: 'picking' }, include: { users: { select: { name: true } } } });
      if (other?.created_by === me.userId) return { ok: true };
      if (other) throw new ConflictException(`${other.users.name} is already preparing ${o.number}`);
      const rest = (await this.lines(tx, id)).filter((l) => l.rest.gt(0));
      if (!rest.length) throw new ConflictException(`Nothing is left to prepare for ${o.number}`);
      const pick = await tx.order_picks.create({ data: { company_id: me.companyId, sales_order_id: id, created_by: me.userId } });
      await tx.order_pick_items.createMany({ data: rest.map((l) => ({ company_id: me.companyId, pick_id: pick.id, sales_order_item_id: l.id })) });
      await audit(tx, me, 'pick', 'sales_order', id, `Started to prepare ${o.number}`);
      return { ok: true };
    });
  }
  /** Saved line by line, so nothing is lost when the phone goes to sleep between two shelves. */
  put(me: Ctx, id: string, line: string, q: string | null) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { pick } = await this.open(tx, me, id);
      const l = (await this.lines(tx, id)).find((x) => x.id === line);
      const mine = pick.order_pick_items.find((p) => p.sales_order_item_id === line);
      if (!l || !mine) throw new NotFoundException('This item is not on the order any more');
      if (q !== null && new D(q).gt(l.rest)) throw new BadRequestException(`${l.name}: the order needs only ${l.rest} ${l.unit}`);
      await tx.order_pick_items.update({ where: { id: mine.id }, data: { quantity: q } });
      return { ok: true };
    });
  }
  /** The goods stand ready: a delivery note is made for exactly what was found. What is missing stays on the order. */
  ready(me: Ctx, id: string, warehouse?: string | null) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { o, pick } = await this.open(tx, me, id);
      const lines = (await this.lines(tx, id)).flatMap((l) => { const p = pick.order_pick_items.find((x) => x.sales_order_item_id === l.id); return p ? [{ ...l, got: p.quantity }] : []; });
      const missed = lines.filter((l) => l.got === null);
      if (missed.length) throw new BadRequestException(`Not looked for yet: ${missed.slice(0, 3).map((l) => l.name).join(', ')}${missed.length > 3 ? ` and ${missed.length - 3} more` : ''}`);
      const found = lines.filter((l) => l.got!.gt(0));
      if (!found.length) throw new ConflictException('Nothing was found. Put the order back instead.');
      const more = found.find((l) => l.got!.gt(l.rest));
      if (more) throw new ConflictException(`${more.name}: the order needs only ${more.rest} ${more.unit}`);
      const c = await tx.customers.findUniqueOrThrow({ where: { id: o.customer_id }, select: { name: true, branch_id: true } });
      const warehouse_id = await warehouseFor(tx, me, warehouse ?? o.warehouse_id, o.branch_id ?? c.branch_id);
      // Held until the note is saved, so the same carton is not set aside for two customers.
      await lockItems(tx, found.map((l) => l.item_id));
      const shelf = await onShelf(tx, today((await settings(tx)).timezone), found.map((l) => l.item_id), warehouse_id);
      for (const item of new Set(found.map((l) => l.item_id))) {
        const have = shelf.get(item);
        const mine = found.filter((l) => l.item_id === item);
        if (have && have.lt(mine.reduce((n, l) => n.plus(base(l.got!, l.unit_factor)), new D(0)))) throw new ConflictException(`${mine[0]!.name}: only ${D.max(0, have).div(mine[0]!.unit_factor).toDecimalPlaces(4, D.ROUND_DOWN)} ${mine[0]!.unit} in this warehouse. If there is more on the shelf, correct the stock with a stock count first.`);
      }
      const n = await this.notes.saveIn(tx, me, null, { customer_id: o.customer_id, sales_order_id: id, warehouse_id, driver_name: null, notes: null, lines: found.map((l) => ({ item_id: l.item_id, unit_id: l.unit_id, quantity: l.got!.toString(), sales_order_item_id: l.id })) });
      await tx.order_picks.update({ where: { id: pick.id }, data: { status: 'done', finished_at: new Date(), delivery_note_id: n.id } });
      const short = lines.filter((l) => l.got!.lt(l.rest)).map((l) => `${l.rest.minus(l.got!)} ${l.unit} ${l.name}`);
      await audit(tx, me, 'ready', 'sales_order', id, `${o.number} is ready on ${n.number}${short.length ? `. Missing: ${short.join(', ')}` : ''}`.slice(0, 1000));
      const users = [o.salesman_id, o.created_by].filter((u) => u && u !== me.userId);
      if (users.length) await notify(tx, me.companyId, { kind: 'store_order', title: `${o.number} for ${c.name} is ready${short.length ? ', but not complete' : ''}`, body: short.length ? `Missing: ${short.join(', ')}` : null, link: o.client_ref ? `/take-orders/${id}` : `/sales-orders/${id}`, users });
      return { delivery_note: { id: n.id, number: n.number }, short };
    });
  }
  putBack(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { o, pick } = await this.open(tx, me, id);
      await tx.order_picks.update({ where: { id: pick.id }, data: { status: 'cancelled', finished_at: new Date() } });
      await audit(tx, me, 'put_back', 'sales_order', id, `Stopped preparing ${o.number}`);
      return { ok: true };
    });
  }
}

@Controller('store-orders')
export class StoreOrdersController {
  constructor(private readonly orders: StoreOrders, private readonly db: Db) {}
  @Allow('store_orders', 'view') @Get() list(@Me() me: Ctx, @Query(new Zod(storeList)) q: z.infer<typeof storeList>) { return this.orders.list(me, q); }
  @Allow('store_orders', 'view') @Get(':id') one(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(where)) q: z.infer<typeof where>) { return this.orders.one(me, id, q.warehouse_id); }
  @Allow('store_orders', 'view') @Get(':id/pdf')
  pdf(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(where.extend({ lang: z.enum(['en', 'ar']).optional() }))) q: { lang?: 'en' | 'ar'; warehouse_id?: string | null }, @Res() res: Response) {
    return sendPdf(this.db, me, res, 'pick_list', q.lang ?? 'en', async (tx) => {
      const o = await this.orders.full(tx, me, id, q.warehouse_id);
      return { ...o, status: 'approved', salesman: o.salesman?.name ?? null, lines: o.lines.filter((l) => l.rest.gt(0)).map((l) => ({ ...l, quantity: l.rest, batches: l.batch ? [l.batch] : [] })) };
    });
  }
  @Allow('store_orders', 'edit') @Post(':id/start') @HttpCode(200) start(@Me() me: Ctx, @Param('id', Id) id: string) { return this.orders.start(me, id); }
  @Allow('store_orders', 'edit') @Put(':id/lines/:line') put(@Me() me: Ctx, @Param('id', Id) id: string, @Param('line', Id) line: string, @Body(new Zod(picked)) b: { quantity: string | null }) { return this.orders.put(me, id, line, b.quantity); }
  @Allow('store_orders', 'edit') @Post(':id/ready') @HttpCode(200) ready(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(where)) b: z.infer<typeof where>) { return this.orders.ready(me, id, b.warehouse_id); }
  @Allow('store_orders', 'edit') @Post(':id/put-back') @HttpCode(200) putBack(@Me() me: Ctx, @Param('id', Id) id: string) { return this.orders.putBack(me, id); }
}
