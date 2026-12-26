import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, Member, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { arrange, columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { history, settings } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { addDays, contains, day, hideCost, today, visible } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { quantity } from '../items/items.controller.js';
import { openDay, post, reverse } from '../ledger/ledger.js';
import { amount } from '../purchases/costing.js';
import { batchFor, issue, levels, lockItems, move, receive, undo, value, warehouseFor, type Source } from './stock.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
const stockList = page.extend({ warehouse_id: z.uuid().optional(), category_id: z.uuid().optional(), show: z.enum(['all', 'in', 'low', 'out']).default('all') });
const movementList = page.extend({ item_id: z.uuid().optional(), warehouse_id: z.uuid().optional(), batch_id: z.uuid().optional() });
const warehouse = z.strictObject({ name: text(100), code: text(20).toUpperCase(), branch_id: z.uuid().nullish(), is_active: z.boolean().default(true) });

/** Which stock numbers a person working in some branches may see. */
const mine = (me: Ctx) => (me.branchIds.length ? { OR: [{ branch_id: { in: me.branchIds } }, { branch_id: null }] } : {});

@Controller('warehouses')
export class WarehousesController {
  constructor(private readonly db: Db) {}
  /** Every page that moves goods needs the names. */
  @Member() @Get()
  list(@Me() me: Ctx, @Query(new Zod(page)) q: z.infer<typeof page>) {
    return this.db.tenant(me.companyId, async (tx) =>
      arrange((await tx.warehouses.findMany({ where: { deleted_at: null, ...mine(me) }, orderBy: [{ vehicle_id: { sort: 'asc', nulls: 'first' } }, { created_at: 'asc' }], include: { branches: { select: { name: true } } } })).map(({ branches, ...w }) => ({ ...w, branch: branches?.name ?? null, is_van: !!w.vehicle_id })), q.sort, { name: 'name', code: 'code', branch: 'branch', active: 'is_active' }));
  }
  @Allow('company', 'edit') @Post()
  add(@Me() me: Ctx, @Body(new Zod(warehouse)) b: z.infer<typeof warehouse>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const w = await tx.warehouses.create({ data: { ...b, company_id: me.companyId, created_by: me.userId } });
      await audit(tx, me, 'create', 'warehouse', w.id, `Added warehouse ${w.name}`);
      return w;
    });
  }
  @Allow('company', 'edit') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(warehouse)) b: z.infer<typeof warehouse>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await tx.warehouses.findFirst({ where: { id, deleted_at: null } });
      if (!before) throw new NotFoundException('Warehouse not found');
      if (before.vehicle_id) throw new ConflictException('This is a van. Change it in Vehicles & Drivers.');
      if (!b.is_active) await this.mayClose(tx, id);
      const after = await tx.warehouses.update({ where: { id }, data: b });
      await audit(tx, me, 'update', 'warehouse', id, `Changed warehouse ${after.name}`, { before, after });
      return after;
    });
  }
  private async mayClose(tx: Tx, id: string) {
    if (await tx.stock_balances.count({ where: { warehouse_id: id, quantity: { gt: 0 } } })) throw new ConflictException('This warehouse still has stock. Transfer it first.');
    if (!(await tx.warehouses.count({ where: { id: { not: id }, deleted_at: null, is_active: true, vehicle_id: null } }))) throw new ConflictException('A company needs at least one warehouse');
  }
  @Allow('company', 'edit') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const w = await tx.warehouses.findFirst({ where: { id, deleted_at: null } });
      if (!w) throw new NotFoundException('Warehouse not found');
      if (w.vehicle_id) throw new ConflictException('This is a van. Change it in Vehicles & Drivers.');
      await this.mayClose(tx, id);
      if (await tx.stock_movements.count({ where: { warehouse_id: id } })) throw new ConflictException('This warehouse has history. Make it inactive instead.');
      await tx.warehouses.update({ where: { id }, data: { deleted_at: new Date(), code: `${w.code}~${id.slice(0, 8)}` } });
      await audit(tx, me, 'delete', 'warehouse', id, `Deleted warehouse ${w.name}`);
      return { ok: true };
    });
  }
}

/** One row per item with what is in stock, promised, on its way and free to sell. */
/** Time to order more: what is free, with what is on its way, reached the reorder level. */
const low = (r: { on_hand: Dec; reserved: Dec; incoming: Dec; reorder_level: Dec }) => r.reorder_level.gt(0) && r.on_hand.minus(r.reserved).plus(r.incoming).lte(r.reorder_level);
export async function stockRows(tx: Tx, me: Ctx, q: z.infer<typeof stockList>, limit = q.size, offset = (q.page - 1) * q.size) {
  const branches = me.branchIds.length ? Prisma.sql`AND s.warehouse_id IN (SELECT id FROM warehouses WHERE branch_id = ANY (${me.branchIds}::uuid[]) OR branch_id IS NULL)` : Prisma.empty;
  const here = q.warehouse_id ? Prisma.sql`AND s.warehouse_id = ${q.warehouse_id}::uuid` : branches;
  const orders = q.warehouse_id ? Prisma.sql`AND o.warehouse_id = ${q.warehouse_id}::uuid` : Prisma.empty;
  const find = q.q ? Prisma.sql`AND (i.name ILIKE ${`%${q.q.replace(/[\\%_]/g, '\\$&')}%`} OR i.sku ILIKE ${`%${q.q.replace(/[\\%_]/g, '\\$&')}%`} OR EXISTS (SELECT 1 FROM item_barcodes b WHERE b.item_id = i.id AND b.barcode = ${q.q}))` : Prisma.empty;
  const category = q.category_id ? Prisma.sql`AND i.category_id = ${q.category_id}::uuid` : Prisma.empty;
  const show = { all: Prisma.sql`true`, in: Prisma.sql`on_hand > 0`, out: Prisma.sql`on_hand = 0`, low: Prisma.sql`reorder_level > 0 AND on_hand - reserved + incoming <= reorder_level` }[q.show];
  const sorts: Record<string, Prisma.Sql> = { name: Prisma.sql`name`, sku: Prisma.sql`sku`, on_hand: Prisma.sql`on_hand`, reserved: Prisma.sql`reserved`, incoming: Prisma.sql`incoming`, available: Prisma.sql`available`, ...(me.canSeeCost && { stock_value: Prisma.sql`stock_value` }) };
  const key = q.sort?.replace('-', '') ?? '';
  const by = Object.hasOwn(sorts, key) ? sorts[key]! : Prisma.sql`name`;
  const dir = q.sort?.startsWith('-') ? Prisma.sql`DESC` : Prisma.sql`ASC`;
  const rows = await tx.$queryRaw<{ id: string; name: string; sku: string; unit: string; on_hand: Dec; reserved: Dec; incoming: Dec; available: Dec; reorder_level: Dec; average_cost: Dec; stock_value: Dec; total: number; total_value: Dec }[]>`
    WITH base AS (
      SELECT i.id, i.name, i.sku, u.symbol AS unit, i.reorder_level, i.average_cost,
        coalesce((SELECT sum(quantity) FROM stock_balances s WHERE s.item_id = i.id ${here}), 0) AS on_hand,
        coalesce((SELECT sum((l.quantity - l.delivered_quantity) * l.unit_factor) FROM sales_order_items l JOIN sales_orders o ON o.id = l.sales_order_id WHERE l.item_id = i.id ${orders} AND o.deleted_at IS NULL AND o.status IN ('approved','partially_delivered','invoiced') AND l.delivered_quantity < l.quantity), 0) AS reserved,
        coalesce((SELECT sum((l.quantity - l.received_quantity) * l.unit_factor) FROM purchase_order_items l JOIN purchase_orders o ON o.id = l.purchase_order_id WHERE l.item_id = i.id ${orders} AND o.deleted_at IS NULL AND o.status IN ('approved','sent','partially_received') AND l.received_quantity < l.quantity), 0) AS incoming
      FROM items i JOIN units u ON u.id = i.base_unit_id WHERE i.deleted_at IS NULL AND i.track_stock AND (i.is_active OR EXISTS (SELECT 1 FROM stock_balances s WHERE s.item_id = i.id AND s.quantity > 0)) ${find} ${category}),
    calc AS (SELECT *, on_hand - reserved AS available, round(on_hand * average_cost, 4) AS stock_value FROM base)
    SELECT *, count(*) OVER ()::int AS total, sum(stock_value) OVER () AS total_value FROM calc WHERE ${show} ORDER BY ${by} ${dir}, name, id LIMIT ${limit} OFFSET ${offset}`;
  return { total: rows[0]?.total ?? 0, stock_value: rows[0]?.total_value ?? '0', rows: rows.map(({ total: _, total_value: _v, ...r }) => ({ ...r, is_low: low(r) })) };
}
/** The document behind a movement, for showing and opening it. */
const SOURCES: Record<string, { table: string; module: string }> = {
  goods_receipt: { table: 'goods_receipts', module: 'goods_receipts' }, bill: { table: 'bills', module: 'bills' }, delivery_note: { table: 'delivery_notes', module: 'delivery_notes' }, invoice: { table: 'invoices', module: 'invoices' },
  stock_transfer: { table: 'stock_transfers', module: 'transfers' }, stock_count: { table: 'stock_counts', module: 'stock_counts' },
  van_load: { table: 'van_loads', module: 'van_loading' }, van_settlement: { table: 'van_settlements', module: 'van_settlement' },
};
async function named<T extends { source_type: string; source_id: string }>(tx: Tx, rows: T[]) {
  const names = new Map<string, string>();
  for (const [type, d] of Object.entries(SOURCES)) {
    const ids = [...new Set(rows.filter((r) => r.source_type === type).map((r) => r.source_id))];
    if (ids.length) for (const x of await (tx as any)[d.table].findMany({ where: { id: { in: ids } }, select: { id: true, number: true } })) names.set(x.id, x.number);
  }
  return rows.map((r) => ({ ...r, source_number: names.get(r.source_id) ?? '' }));
}

@Controller('stock')
export class StockController {
  constructor(private readonly db: Db) {}
  @Allow('stock', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(stockList)) q: z.infer<typeof stockList>) { return this.db.tenant(me.companyId, async (tx) => hideCost(me, await stockRows(tx, me, q))); }

  @Allow('stock', 'view') @Get('movements')
  movements(@Me() me: Ctx, @Query(new Zod(movementList)) q: z.infer<typeof movementList>) {
    const where: Prisma.stock_movementsWhereInput = { item_id: q.item_id, warehouse_id: q.warehouse_id, batch_id: q.batch_id, warehouses: mine(me) };
    return this.db.tenant(me.companyId, async (tx) => {
      const rows = await tx.stock_movements.findMany({ where, orderBy: [{ created_at: 'desc' }, { id: 'asc' }], skip: (q.page - 1) * q.size, take: q.size, include: { items: { select: { name: true, units: { select: { symbol: true } } } }, warehouses: { select: { name: true } }, batches: { select: { batch_number: true } } } });
      return hideCost(me, { total: await tx.stock_movements.count({ where }), rows: (await named(tx, rows)).map(({ items, warehouses, batches, ...m }) => ({ ...m, item: items.name, unit: items.units.symbol, warehouse: warehouses.name, batch_number: batches?.batch_number ?? null })) });
    });
  }

  /** One item: every warehouse and batch, with the totals. */
  @Allow('stock', 'view') @Get('items/:id')
  item(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const i = await tx.items.findFirst({ where: { id, deleted_at: null }, select: { id: true, name: true, sku: true, average_cost: true, reorder_level: true, reorder_quantity: true, track_stock: true, track_expiry: true, units: { select: { symbol: true } } } });
      if (!i) throw new NotFoundException('Item not found');
      const held = await tx.stock_balances.findMany({ where: { item_id: id, quantity: { gt: 0 }, warehouses: mine(me) }, include: { warehouses: { select: { name: true } }, batches: true }, orderBy: [{ warehouses: { name: 'asc' } }, { batches: { expires_on: 'asc' } }] });
      const level = (await levels(tx, [id])).get(id)!;
      const { units, ...rest } = i;
      return hideCost(me, { ...rest, ...level, available: level.on_hand.minus(level.reserved), is_low: low({ ...level, reorder_level: i.reorder_level }), unit: units.symbol, places: held.map((h) => ({ warehouse_id: h.warehouse_id, warehouse: h.warehouses.name, batch_id: h.batch_id, batch_number: h.batches?.batch_number ?? null, expires_on: h.batches?.expires_on ?? null, quantity: h.quantity })) });
    });
  }
  /** What a warehouse should hold, line by line, to count against. */
  @Allow('stock_counts', 'view') @Get('sheet/:warehouse')
  sheet(@Me() me: Ctx, @Param('warehouse', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const w = await warehouseFor(tx, me, id);
      const rows = await tx.stock_balances.findMany({ where: { warehouse_id: w, quantity: { gt: 0 } }, take: 1000, orderBy: [{ items: { name: 'asc' } }, { batches: { expires_on: 'asc' } }], include: { batches: true, items: { select: { name: true, sku: true, base_unit_id: true, units: { select: { symbol: true } } } } } });
      return rows.map((r) => ({ item_id: r.item_id, description: r.items.name, sku: r.items.sku, unit: r.items.units.symbol, batch_id: r.batch_id, batch_number: r.batches?.batch_number ?? null, expires_on: r.batches?.expires_on ?? null, system_quantity: r.quantity }));
    });
  }
}

const batchList = page.extend({ item_id: z.uuid().optional(), warehouse_id: z.uuid().optional(), show: z.enum(['in_stock', 'expiring', 'expired', 'all']).default('in_stock'), days: z.coerce.number().int().min(1).max(730).default(60) });
const batchFields = z.strictObject({ batch_number: text(60), manufactured_on: z.iso.date().nullish(), expires_on: z.iso.date().nullish() });
@Controller('batches')
export class BatchesController {
  constructor(private readonly db: Db) {}
  @Allow('batches', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(batchList)) q: z.infer<typeof batchList>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const now = today((await settings(tx)).timezone);
      const held = { some: { quantity: { gt: 0 }, warehouse_id: q.warehouse_id, warehouses: mine(me) } };
      const where: Prisma.batchesWhereInput = {
        deleted_at: null, item_id: q.item_id, ...(q.show !== 'all' && { stock_balances: held }),
        ...(q.show === 'expired' && { expires_on: { lt: now } }), ...(q.show === 'expiring' && { expires_on: { gte: now, lte: addDays(now, q.days) } }),
        ...(q.q && { OR: [{ batch_number: contains(q.q) }, { items: { name: contains(q.q) } }, { items: { sku: contains(q.q) } }] }),
      };
      const rows = await tx.batches.findMany({
        where, skip: (q.page - 1) * q.size, take: q.size, include: { items: { select: { name: true, sku: true, average_cost: true, units: { select: { symbol: true } } } }, stock_balances: { where: held.some } },
        orderBy: sorted<Prisma.batchesOrderByWithRelationInput>(q.sort, { ...columns('batch_number', 'manufactured_on'), expires_on: (d) => ({ expires_on: { sort: d, nulls: 'last' } }), item: (d) => ({ items: { name: d } }) }, [{ expires_on: { sort: 'asc', nulls: 'last' } }]),
      });
      return hideCost(me, {
        total: await tx.batches.count({ where }),
        rows: rows.map(({ items, stock_balances, ...b }) => {
          const on_hand = stock_balances.reduce((n, s) => n.plus(s.quantity), new D(0));
          return { ...b, item: items.name, sku: items.sku, unit: items.units.symbol, on_hand, stock_value: value(on_hand, items.average_cost), days_left: b.expires_on ? Math.round((+b.expires_on - +now) / 86_400_000) : null };
        }),
      });
    });
  }
  /** Where a batch came from, where it is now, and which customers got it: the list to call for a recall. */
  @Allow('batches', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const b = await tx.batches.findFirst({ where: { id, deleted_at: null }, include: { items: { select: { name: true, sku: true, units: { select: { symbol: true } } } }, stock_balances: { where: { quantity: { gt: 0 }, warehouses: mine(me) }, include: { warehouses: { select: { name: true } } } } } });
      if (!b) throw new NotFoundException('Batch not found');
      const customers = await tx.$queryRaw`
        SELECT c.id, c.name, c.phone, -sum(m.quantity) AS quantity, max(d.doc_date) AS last_on FROM stock_movements m
          JOIN (SELECT id, customer_id, doc_date, 'delivery_note' AS t FROM delivery_notes UNION ALL SELECT id, customer_id, doc_date, 'invoice' FROM invoices) d ON d.id = m.source_id AND d.t = m.source_type
          JOIN customers c ON c.id = d.customer_id WHERE m.batch_id = ${id}::uuid GROUP BY 1, 2, 3 HAVING sum(m.quantity) < 0 ORDER BY 2`;
      const suppliers = await tx.$queryRaw`
        SELECT s.id, s.name, s.phone, g.id AS goods_receipt_id, g.number, g.doc_date, sum(m.quantity) AS quantity FROM stock_movements m JOIN goods_receipts g ON g.id = m.source_id AND m.source_type = 'goods_receipt'
          JOIN suppliers s ON s.id = g.supplier_id WHERE m.batch_id = ${id}::uuid GROUP BY 1, 2, 3, 4, 5, 6 HAVING sum(m.quantity) > 0 ORDER BY 6`;
      const { items, stock_balances, ...rest } = b;
      const now = today((await settings(tx)).timezone);
      return { ...rest, item: items.name, sku: items.sku, unit: items.units.symbol, days_left: b.expires_on ? Math.round((+b.expires_on - +now) / 86_400_000) : null, on_hand: stock_balances.reduce((n, s) => n.plus(s.quantity), new D(0)), places: stock_balances.map((s) => ({ warehouse: s.warehouses.name, quantity: s.quantity })), customers, suppliers, history: await history(tx, 'batch', id) };
    });
  }
  @Allow('batches', 'edit') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(batchFields)) b: z.infer<typeof batchFields>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await tx.batches.findFirst({ where: { id, deleted_at: null }, include: { items: { select: { name: true, track_expiry: true } } } });
      if (!before) throw new NotFoundException('Batch not found');
      if (before.items.track_expiry && !b.expires_on) throw new BadRequestException('This item needs an expiry date');
      if (b.manufactured_on && b.expires_on && b.expires_on < b.manufactured_on) throw new BadRequestException('The expiry date is before the production date');
      const after = await tx.batches.update({ where: { id }, data: { batch_number: b.batch_number, manufactured_on: b.manufactured_on ? day(b.manufactured_on) : null, expires_on: b.expires_on ? day(b.expires_on) : null } });
      await audit(tx, me, 'update', 'batch', id, `Changed batch ${after.batch_number} of ${before.items.name}`, { before, after });
      return after;
    });
  }
  @Allow('batches', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const b = await tx.batches.findFirst({ where: { id } });
      if (!b) throw new NotFoundException('Batch not found');
      if ((await tx.stock_movements.count({ where: { batch_id: id } })) || (await tx.goods_receipt_items.count({ where: { batch_id: id } })) || (await tx.stock_count_items.count({ where: { batch_id: id } }))) throw new ConflictException('This batch is used in documents and cannot be deleted');
      await tx.batches.delete({ where: { id } });
      await audit(tx, me, 'delete', 'batch', id, `Deleted batch ${b.batch_number}`);
      return { ok: true };
    });
  }
}

const docList = page.extend({ status: z.string().max(30).optional(), warehouse_id: z.uuid().optional(), kind: z.enum(['count', 'adjustment', 'opening']).optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
const between = (q: { from?: string; to?: string }) => ({ gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined });
const reason = z.strictObject({ reason: text(500) });
const positive = quantity.refine((v) => Number(v) > 0, 'Must be more than 0');
const transfer = z.strictObject({
  from_warehouse_id: z.uuid('Choose a warehouse'), to_warehouse_id: z.uuid('Choose a warehouse'), transfer_date: z.iso.date().optional(), notes: optionalText(2000),
  lines: z.array(z.strictObject({ item_id: z.uuid(), batch_id: z.uuid().nullish(), quantity: positive })).min(1, 'Add at least one item').max(300),
}).refine((t) => t.from_warehouse_id !== t.to_warehouse_id, { message: 'Choose two different warehouses', path: ['to_warehouse_id'] });

@Controller('transfers')
export class TransfersController {
  constructor(private readonly db: Db) {}
  private seen(me: Ctx): Prisma.stock_transfersWhereInput {
    const w = mine(me);
    return { AND: [...visible(me, null, false), ...(me.branchIds.length ? [{ OR: [{ warehouses_stock_transfers_company_id_from_warehouse_idTowarehouses: w }, { warehouses_stock_transfers_company_id_to_warehouse_idTowarehouses: w }] }] : [])] };
  }
  private async load(tx: Tx, me: Ctx, id: string, lock = false) {
    if (lock) await tx.$queryRaw`SELECT 1 FROM stock_transfers WHERE id = ${id}::uuid FOR UPDATE`;
    const t = await tx.stock_transfers.findFirst({ where: { id, ...this.seen(me) } });
    if (!t) throw new NotFoundException('Transfer not found');
    return t;
  }
  @Allow('transfers', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(docList)) q: z.infer<typeof docList>) {
    const where: Prisma.stock_transfersWhereInput = { AND: [this.seen(me), ...(q.warehouse_id ? [{ OR: [{ from_warehouse_id: q.warehouse_id }, { to_warehouse_id: q.warehouse_id }] }] : [])], status: q.status, transfer_date: between(q), ...(q.q && { number: contains(q.q) }) };
    return this.db.tenant(me.companyId, async (tx) => ({
      total: await tx.stock_transfers.count({ where }),
      rows: (await tx.stock_transfers.findMany({
        where, orderBy: sorted<Prisma.stock_transfersOrderByWithRelationInput>(q.sort, columns('number', 'transfer_date', 'status'), [{ transfer_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size,
        include: { _count: { select: { stock_transfer_items: true } }, warehouses_stock_transfers_company_id_from_warehouse_idTowarehouses: { select: { name: true } }, warehouses_stock_transfers_company_id_to_warehouse_idTowarehouses: { select: { name: true } } },
      })).map(({ _count, warehouses_stock_transfers_company_id_from_warehouse_idTowarehouses: f, warehouses_stock_transfers_company_id_to_warehouse_idTowarehouses: t, ...r }) => ({ ...r, from_warehouse: f.name, to_warehouse: t.name, item_count: _count.stock_transfer_items })),
    }));
  }
  @Allow('transfers', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const t = await this.load(tx, me, id);
      const names = new Map((await tx.warehouses.findMany({ where: { id: { in: [t.from_warehouse_id, t.to_warehouse_id] } } })).map((w) => [w.id, w.name]));
      const lines = await tx.stock_transfer_items.findMany({ where: { transfer_id: id }, orderBy: { line_no: 'asc' }, include: { items: { select: { name: true, sku: true, units: { select: { symbol: true } } } }, batches: true } });
      return { ...t, from_warehouse: names.get(t.from_warehouse_id), to_warehouse: names.get(t.to_warehouse_id), lines: lines.map(({ items, batches, ...l }) => ({ ...l, description: items.name, sku: items.sku, unit: items.units.symbol, batch_number: batches?.batch_number ?? null, expires_on: batches?.expires_on ?? null })), history: await history(tx, 'stock_transfer', id) };
    });
  }
  @Allow('transfers', 'create') @Post()
  create(@Me() me: Ctx, @Body(new Zod(transfer)) b: z.infer<typeof transfer>) { return this.save(me, null, b); }
  @Allow('transfers', 'edit') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(transfer)) b: z.infer<typeof transfer>) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, { lines, transfer_date, ...b }: z.infer<typeof transfer>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.load(tx, me, id, true) : null;
      if (before && before.status !== 'draft') throw new ConflictException('Only a draft can be changed');
      await warehouseFor(tx, me, b.from_warehouse_id);
      if (!(await tx.warehouses.count({ where: { id: b.to_warehouse_id, deleted_at: null, is_active: true } }))) throw new BadRequestException('Choose a warehouse');
      await checkLines(tx, lines);
      const data = { ...b, transfer_date: transfer_date ? day(transfer_date) : today((await settings(tx)).timezone) };
      const t = before ? await tx.stock_transfers.update({ where: { id: before.id }, data }) : await tx.stock_transfers.create({ data: { ...data, number: await nextNumber(tx, 'stock_transfer'), company_id: me.companyId, created_by: me.userId } });
      await tx.stock_transfer_items.deleteMany({ where: { transfer_id: t.id } });
      await tx.stock_transfer_items.createMany({ data: lines.map((l, i) => ({ ...l, line_no: i + 1, transfer_id: t.id, company_id: me.companyId })) });
      await audit(tx, me, before ? 'update' : 'create', 'stock_transfer', t.id, `${before ? 'Changed' : 'Created'} transfer ${t.number}`, { before, after: t });
      return t;
    });
  }
  @Allow('transfers', 'edit') @Post(':id/complete')
  complete(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const t = await this.load(tx, me, id, true);
      if (t.status !== 'draft') throw new ConflictException(`This transfer is ${t.status}`);
      const lines = await tx.stock_transfer_items.findMany({ where: { transfer_id: id }, orderBy: { line_no: 'asc' } });
      await move(tx, me, t.from_warehouse_id, t.to_warehouse_id, lines.map((l) => ({ item_id: l.item_id, batch_id: l.batch_id, quantity: l.quantity, line: l.id })), { type: 'stock_transfer', id, reason: 'Transfer' });
      await tx.stock_transfers.update({ where: { id }, data: { status: 'completed' } });
      await audit(tx, me, 'complete', 'stock_transfer', id, `Completed transfer ${t.number}`);
      return { ok: true };
    });
  }
  /** Sends the same batches back. */
  @Allow('transfers', 'delete') @Post(':id/void')
  void(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(reason)) b: { reason: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const t = await this.load(tx, me, id, true);
      if (t.status !== 'completed') throw new ConflictException('Only a completed transfer can be voided');
      const arrived = await tx.stock_movements.findMany({ where: { source_type: 'stock_transfer', source_id: id, quantity: { gt: 0 } } });
      await move(tx, me, t.to_warehouse_id, t.from_warehouse_id, arrived.map((m) => ({ item_id: m.item_id, batch_id: m.batch_id, quantity: m.quantity, line: m.source_line })), { type: 'stock_transfer', id, reason: 'Void transfer' });
      await tx.stock_transfers.update({ where: { id }, data: { status: 'void', notes: [t.notes, `Void: ${b.reason}`].filter(Boolean).join('\n') } });
      await audit(tx, me, 'void', 'stock_transfer', id, `Voided transfer ${t.number}: ${b.reason}`);
      return { ok: true };
    });
  }
  @Allow('transfers', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const t = await this.load(tx, me, id, true);
      if (t.status !== 'draft') throw new ConflictException('Only a draft can be deleted. Void it instead.');
      await tx.stock_transfers.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'stock_transfer', id, `Deleted draft transfer ${t.number}`);
      return { ok: true };
    });
  }
}
export async function checkLines(tx: Tx, lines: { item_id: string; batch_id?: string | null }[]) {
  const items = new Map((await tx.items.findMany({ where: { id: { in: lines.map((l) => l.item_id) }, deleted_at: null } })).map((i) => [i.id, i]));
  const batches = new Map((await tx.batches.findMany({ where: { id: { in: lines.flatMap((l) => l.batch_id ?? []) } } })).map((b) => [b.id, b]));
  for (const [n, l] of lines.entries()) {
    const i = items.get(l.item_id);
    if (!i) throw new BadRequestException(`Line ${n + 1}: this item does not exist any more`);
    if (!i.track_stock) throw new BadRequestException(`${i.name} is not kept in stock`);
    if (l.batch_id && batches.get(l.batch_id)?.item_id !== i.id) throw new BadRequestException(`${i.name}: unknown batch`);
  }
  return items;
}

const count = z.strictObject({
  kind: z.enum(['count', 'adjustment', 'opening']), warehouse_id: z.uuid().nullish(), count_date: z.iso.date().optional(), reason: optionalText(500),
  lines: z.array(z.strictObject({ item_id: z.uuid(), batch_id: z.uuid().nullish(), counted_quantity: quantity, unit_cost: amount.nullish(), batch_number: optionalText(60), manufactured_on: z.iso.date().nullish(), expires_on: z.iso.date().nullish() })).min(1, 'Add at least one item').max(1000),
}).refine((c) => c.kind !== 'adjustment' || !!c.reason, { message: 'Say why the stock changes', path: ['reason'] });
export type CountInput = z.input<typeof count>;

/** Saves a count, an adjustment or opening stock. Stock changes only when it is posted. */
export async function saveCount(tx: Tx, me: Ctx, before: { id: string; number: string } | null, b: CountInput) {
  const warehouse_id = await warehouseFor(tx, me, b.warehouse_id);
  const items = await checkLines(tx, b.lines);
  const held = await tx.stock_balances.findMany({ where: { warehouse_id, item_id: { in: [...items.keys()] } } });
  const lines = [];
  const seen = new Set<string>();
  for (const [n, l] of b.lines.entries()) {
    const item = items.get(l.item_id)!;
    // Stock found without a known batch still needs its expiry date before it can be added.
    const nothing = !Number(l.counted_quantity);
    const batch_id = l.batch_id ?? (nothing || (b.kind !== 'opening' && !l.batch_number && !l.expires_on && held.some((h) => h.item_id === item.id && !h.batch_id)) ? null : await batchFor(tx, me, item, l, `lines.${n}`));
    const key = `${item.id}:${batch_id ?? ''}`;
    if (seen.has(key)) throw new BadRequestException(`${item.name} is listed twice`);
    seen.add(key);
    lines.push({
      company_id: me.companyId, line_no: n + 1, item_id: item.id, batch_id, counted_quantity: l.counted_quantity, system_quantity: b.kind === 'opening' ? new D(0) : (held.find((h) => h.item_id === item.id && h.batch_id === batch_id)?.quantity ?? new D(0)),
      unit_cost: me.canSeeCost && l.unit_cost ? l.unit_cost : null,
    });
  }
  const data = { kind: b.kind, warehouse_id, count_date: b.count_date ? day(b.count_date) : today((await settings(tx)).timezone), reason: b.reason || null };
  const c = before ? await tx.stock_counts.update({ where: { id: before.id }, data }) : await tx.stock_counts.create({ data: { ...data, number: await nextNumber(tx, 'stock_count'), company_id: me.companyId, created_by: me.userId } });
  await tx.stock_count_items.deleteMany({ where: { count_id: c.id } });
  await tx.stock_count_items.createMany({ data: lines.map((l) => ({ ...l, count_id: c.id })) });
  return c;
}
/** Makes stock equal to the count. Gains and losses go to Stock Loss; opening stock goes to Opening Balance Equity. */
export async function postCount(tx: Tx, me: Ctx, c: { id: string; number: string; kind: string; warehouse_id: string; count_date: Date; reason: string | null }) {
  const lines = await tx.stock_count_items.findMany({ where: { count_id: c.id }, orderBy: { line_no: 'asc' } });
  const items = await lockItems(tx, lines.map((l) => l.item_id));
  const held = await tx.stock_balances.findMany({ where: { warehouse_id: c.warehouse_id, item_id: { in: [...items.keys()] } } });
  const src: Source = { type: 'stock_count', id: c.id, reason: { count: 'Stock count', adjustment: 'Adjustment', opening: 'Opening stock' }[c.kind]! };
  const more = [], less = [];
  for (const l of lines) {
    const i = items.get(l.item_id)!;
    const now = c.kind === 'opening' ? new D(0) : (held.find((h) => h.item_id === l.item_id && h.batch_id === l.batch_id)?.quantity ?? new D(0));
    if (c.kind !== 'opening' && !now.eq(l.system_quantity)) await tx.stock_count_items.update({ where: { id: l.id }, data: { system_quantity: now } });
    const difference = l.counted_quantity.minus(now);
    const cost = l.unit_cost ?? (i.average_cost.gt(0) ? i.average_cost : i.purchase_price);
    if (difference.gt(0)) more.push({ item_id: l.item_id, line: l.id, batch_id: l.batch_id, quantity: difference, unit_cost: cost });
    if (difference.lt(0)) less.push({ item_id: l.item_id, line: l.id, batch_id: l.batch_id, quantity: difference.neg() });
  }
  const lost = less.length ? (await issue(tx, me, c.warehouse_id, less, src, { anyBatch: true })).total : new D(0);
  const gained = more.length ? await receive(tx, me, c.warehouse_id, more, src) : new D(0);
  const other = c.kind === 'opening' ? 'opening_equity' : 'stock_loss';
  await post(tx, me, { date: c.count_date, memo: `${src.reason} ${c.number}${c.reason ? `: ${c.reason}` : ''}`, type: 'stock_count', id: c.id }, [{ account: 'inventory', debit: gained, credit: lost }, { account: other, debit: lost, credit: gained }]);
  await tx.stock_counts.update({ where: { id: c.id }, data: { status: 'posted' } });
}

@Controller('stock-counts')
export class StockCountsController {
  constructor(private readonly db: Db) {}
  private async load(tx: Tx, me: Ctx, id: string, lock = false) {
    if (lock) await tx.$queryRaw`SELECT 1 FROM stock_counts WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.stock_counts.findFirst({ where: { id, AND: visible(me, null, false), warehouses: mine(me) } });
    if (!c) throw new NotFoundException('Stock count not found');
    return c;
  }
  @Allow('stock_counts', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(docList)) q: z.infer<typeof docList>) {
    const where: Prisma.stock_countsWhereInput = { AND: visible(me, null, false), warehouses: mine(me), status: q.status, kind: q.kind, warehouse_id: q.warehouse_id, count_date: between(q), ...(q.q && { OR: [{ number: contains(q.q) }, { reason: contains(q.q) }] }) };
    return this.db.tenant(me.companyId, async (tx) => ({
      total: await tx.stock_counts.count({ where }),
      rows: (await tx.stock_counts.findMany({ where, orderBy: sorted<Prisma.stock_countsOrderByWithRelationInput>(q.sort, columns('number', 'count_date', 'kind', 'status'), [{ count_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { warehouses: { select: { name: true } }, _count: { select: { stock_count_items: true } } } })).map(({ warehouses, _count, ...r }) => ({ ...r, warehouse: warehouses.name, item_count: _count.stock_count_items })),
    }));
  }
  @Allow('stock_counts', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.load(tx, me, id);
      const w = await tx.warehouses.findUniqueOrThrow({ where: { id: c.warehouse_id }, select: { name: true } });
      const lines = await tx.stock_count_items.findMany({ where: { count_id: id }, orderBy: { line_no: 'asc' }, include: { items: { select: { name: true, sku: true, track_expiry: true, units: { select: { symbol: true } } } }, batches: true } });
      return hideCost(me, { ...c, warehouse: w.name, lines: lines.map(({ items, batches, ...l }) => ({ ...l, difference: l.counted_quantity.minus(l.system_quantity), description: items.name, sku: items.sku, track_expiry: items.track_expiry, unit: items.units.symbol, batch_number: batches?.batch_number ?? null, expires_on: batches?.expires_on ?? null, manufactured_on: batches?.manufactured_on ?? null })), history: await history(tx, 'stock_count', id) });
    });
  }
  @Allow('stock_counts', 'create') @Post()
  create(@Me() me: Ctx, @Body(new Zod(count)) b: z.infer<typeof count>) { return this.save(me, null, b); }
  @Allow('stock_counts', 'edit') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(count)) b: z.infer<typeof count>) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, b: z.infer<typeof count>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.load(tx, me, id, true) : null;
      if (before && before.status !== 'draft') throw new ConflictException('Only a draft can be changed');
      const c = await saveCount(tx, me, before, b);
      await audit(tx, me, before ? 'update' : 'create', 'stock_count', c.id, `${before ? 'Changed' : 'Created'} ${c.kind === 'opening' ? 'opening stock' : c.kind} ${c.number}`, { before, after: c });
      return c;
    });
  }
  /** Changing stock without a purchase or a sale needs approval rights, so the person who counts cannot hide a loss. */
  @Allow('stock_counts', 'approve') @Post(':id/post')
  post(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.load(tx, me, id, true);
      if (c.status !== 'draft') throw new ConflictException(`This count is ${c.status}`);
      await postCount(tx, me, c);
      await audit(tx, me, 'post', 'stock_count', id, `Posted ${c.kind === 'opening' ? 'opening stock' : c.kind} ${c.number}`);
      return { ok: true };
    }, 60_000);
  }
  @Allow('stock_counts', 'delete') @Post(':id/void')
  void(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(reason)) b: { reason: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.load(tx, me, id, true);
      if (c.status !== 'posted') throw new ConflictException('Only a posted count can be voided');
      const difference = await undo(tx, me, 'stock_count', id, 'Void stock count');
      await reverse(tx, me, 'stock_count', id, c.count_date, `Void stock count ${c.number}`);
      await post(tx, me, { date: await openDay(tx, c.count_date), memo: `Void stock count ${c.number}: cost difference`, type: 'stock_count_void', id }, [{ account: 'cogs', debit: difference }, { account: 'inventory', credit: difference }]);
      await tx.stock_counts.update({ where: { id }, data: { status: 'void', reason: [c.reason, `Void: ${b.reason}`].filter(Boolean).join('. ') } });
      await audit(tx, me, 'void', 'stock_count', id, `Voided stock count ${c.number}: ${b.reason}`);
      return { ok: true };
    }, 60_000);
  }
  @Allow('stock_counts', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.load(tx, me, id, true);
      if (c.status !== 'draft') throw new ConflictException('Only a draft can be deleted. Void it instead.');
      await tx.stock_counts.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'stock_count', id, `Deleted draft count ${c.number}`);
      return { ok: true };
    });
  }
}
export const StockControllers = [WarehousesController, StockController, BatchesController, TransfersController, StockCountsController];
