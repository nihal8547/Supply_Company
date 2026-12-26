import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { history, settings } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { contains, day, inBranch, today } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { checkLines } from '../inventory/stock.controller.js';
import { move, warehouseFor } from '../inventory/stock.js';
import { quantity } from '../items/items.controller.js';
import { suggestLoad } from './suggest.js';
import { notSettling, ownVans, vanFor } from './vans.js';

const D = Prisma.Decimal;
const loadInput = z.strictObject({
  /** `load` fills the van from the warehouse, `unload` brings goods back. */
  direction: z.enum(['load', 'unload']).default('load'), vehicle_id: z.uuid().nullish(), from_warehouse_id: z.uuid().nullish(), load_date: z.iso.date().optional(), notes: optionalText(1000),
  lines: z.array(z.strictObject({ item_id: z.uuid(), batch_id: z.uuid().nullish(), quantity: quantity.refine((v) => Number(v) > 0, 'Must be more than 0') })).min(1, 'Add at least one item').max(300),
});
type LoadInput = z.infer<typeof loadInput>;
const loadList = page.extend({ status: z.string().max(30).optional(), vehicle_id: z.uuid().optional(), direction: z.enum(['load', 'unload']).optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
const suggestFor = z.object({ vehicle_id: z.uuid().optional(), warehouse_id: z.uuid().optional(), date: z.iso.date().optional() });

@Controller('van-loading')
export class VanLoadsController {
  constructor(private readonly db: Db) {}
  private seen = (me: Ctx): Prisma.van_loadsWhereInput => ({ deleted_at: null, ...inBranch(me), ...(me.ownRecordsOnly && { OR: [{ salesman_id: me.userId }, { created_by: me.userId }] }) });
  private async load(tx: Tx, me: Ctx, id: string, lock = false) {
    if (lock) await tx.$queryRaw`SELECT 1 FROM van_loads WHERE id = ${id}::uuid FOR UPDATE`;
    const l = await tx.van_loads.findFirst({ where: { AND: [{ id }, this.seen(me)] } });
    if (!l) throw new NotFoundException('Load not found');
    return l;
  }
  @Allow('van_loading', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(loadList)) q: z.infer<typeof loadList>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.van_loadsWhereInput = { AND: [this.seen(me)], status: q.status, vehicle_id: q.vehicle_id, direction: q.direction, load_date: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined }, ...(q.q && { OR: [{ number: contains(q.q) }, { vehicles: { name: contains(q.q) } }, { vehicles: { registration: contains(q.q) } }, { users: { name: contains(q.q) } }] }) };
      const rows = await tx.van_loads.findMany({ where, orderBy: sorted<Prisma.van_loadsOrderByWithRelationInput>(q.sort, { ...columns('number', 'load_date', 'status', 'direction'), vehicle: (d) => ({ vehicles: { name: d } }), salesman: (d) => ({ users: { name: d } }) }, [{ load_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { vehicles: { select: { name: true } }, users: { select: { name: true } }, warehouses: { select: { name: true } }, _count: { select: { van_load_items: true } } } });
      return { total: await tx.van_loads.count({ where }), rows: rows.map(({ vehicles, users, warehouses, _count, ...r }) => ({ ...r, vehicle: vehicles.name, salesman: users.name, warehouse: warehouses.name, item_count: _count.van_load_items })) };
    });
  }
  /** Vans and warehouses to choose from. */
  @Allow('van_loading', 'view') @Get('options')
  options(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => ({
      vans: (await tx.vehicles.findMany({ where: { deleted_at: null, is_active: true, ...ownVans(me), warehouses: { deleted_at: null, is_active: true, ...(me.branchIds.length && { OR: [{ branch_id: { in: me.branchIds } }, { branch_id: null }] }) } }, orderBy: { name: 'asc' }, include: { users: { select: { name: true } }, warehouses: { select: { id: true } } } })).map(({ users, warehouses, ...v }) => ({ id: v.id, name: v.name, registration: v.registration, salesman: users?.name ?? null, warehouse_id: warehouses!.id })),
      warehouses: await tx.warehouses.findMany({ where: { deleted_at: null, is_active: true, vehicle_id: null, ...(me.branchIds.length && { OR: [{ branch_id: { in: me.branchIds } }, { branch_id: null }] }) }, orderBy: { created_at: 'asc' }, select: { id: true, name: true } }),
    }));
  }
  /** What this van will probably sell that day. A person looks at it and changes it before it is saved. */
  @Allow('van_loading', 'create') @Get('suggestion')
  suggestion(@Me() me: Ctx, @Query(new Zod(suggestFor)) q: z.infer<typeof suggestFor>) {
    return this.db.tenant(me.companyId, async (tx) => suggestLoad(tx, await vanFor(tx, me, q.vehicle_id), await warehouseFor(tx, me, q.warehouse_id), q.date ?? today((await settings(tx)).timezone).toISOString().slice(0, 10)));
  }
  @Allow('van_loading', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const l = await this.load(tx, me, id);
      const v = await tx.vehicles.findUniqueOrThrow({ where: { id: l.vehicle_id }, select: { name: true, registration: true, warehouses: { select: { id: true } } } });
      const from = l.direction === 'load' ? l.from_warehouse_id : v.warehouses!.id;
      const lines = await tx.van_load_items.findMany({ where: { van_load_id: id }, orderBy: { line_no: 'asc' }, include: { items: { select: { name: true, sku: true, units: { select: { symbol: true } } } }, batches: { select: { batch_number: true, expires_on: true } } } });
      const held = l.status === 'loaded' || l.status === 'void' ? [] : await tx.stock_balances.groupBy({ by: ['item_id'], where: { warehouse_id: from, item_id: { in: lines.map((x) => x.item_id) } }, _sum: { quantity: true } });
      // Which batches really moved, when nobody chose them.
      const moved = await tx.stock_movements.findMany({ where: { source_type: 'van_load', source_id: id, reason: { not: 'Void' }, quantity: { gt: 0 }, batch_id: { not: null } }, include: { batches: { select: { batch_number: true, expires_on: true } } } });
      const names = new Map((await tx.users.findMany({ where: { id: { in: [l.salesman_id, l.store_confirmed_by].filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      return {
        ...l, vehicle: v.name, registration: v.registration, salesman: names.get(l.salesman_id), store_confirmed_by_name: names.get(l.store_confirmed_by ?? '') ?? null, warehouse: (await tx.warehouses.findUniqueOrThrow({ where: { id: l.from_warehouse_id }, select: { name: true } })).name,
        can_confirm_store: l.status === 'draft' && me.permissions.has('van_loading:edit') && (l.salesman_id !== me.userId || me.isOwner), can_confirm_salesman: l.status === 'store_confirmed' && me.permissions.has('van_loading:edit') && (l.salesman_id === me.userId || me.isOwner),
        lines: lines.map(({ items, batches, ...x }) => ({ ...x, description: items.name, sku: items.sku, unit: items.units.symbol, batch_number: batches?.batch_number ?? null, expires_on: batches?.expires_on ?? null, in_stock: held.find((h) => h.item_id === x.item_id)?._sum.quantity ?? null, batches: moved.filter((m) => m.source_line === x.id).map((m) => ({ ...m.batches, quantity: m.quantity })) })),
        history: await history(tx, 'van_load', id),
      };
    });
  }
  @Allow('van_loading', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(loadInput)) b: LoadInput) { return this.save(me, null, b); }
  @Allow('van_loading', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(loadInput)) b: LoadInput) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, b: LoadInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.load(tx, me, id, true) : null;
      if (before && !['draft', 'store_confirmed'].includes(before.status)) throw new ConflictException('This load is finished. Void it instead.');
      const van = await vanFor(tx, me, b.vehicle_id);
      if (!van.salesman_id) throw new BadRequestException(`${van.name} has no salesperson. Choose one in Vehicles.`);
      const from_warehouse_id = await warehouseFor(tx, me, b.from_warehouse_id);
      if (from_warehouse_id === van.warehouse_id || (await tx.warehouses.count({ where: { id: from_warehouse_id, vehicle_id: { not: null } } }))) throw new BadRequestException({ message: 'Choose a warehouse, not a van', fields: [{ field: 'from_warehouse_id', message: 'Choose a warehouse, not a van' }] });
      await checkLines(tx, b.lines);
      // A change after the storekeeper confirmed needs a new confirmation.
      const data = { direction: b.direction, notes: b.notes, vehicle_id: van.id, salesman_id: van.salesman_id, from_warehouse_id, load_date: b.load_date ? day(b.load_date) : (before?.load_date ?? today((await settings(tx)).timezone)), status: 'draft', store_confirmed_by: null };
      const l = before ? await tx.van_loads.update({ where: { id: before.id }, data }) : await tx.van_loads.create({ data: { ...data, number: await nextNumber(tx, 'van_load'), company_id: me.companyId, created_by: me.userId } });
      await tx.van_load_items.deleteMany({ where: { van_load_id: l.id } });
      await tx.van_load_items.createMany({ data: b.lines.map((x, i) => ({ ...x, line_no: i + 1, van_load_id: l.id, company_id: me.companyId })) });
      await audit(tx, me, before ? 'update' : 'create', 'van_load', l.id, `${before ? 'Changed' : 'Created'} van ${l.direction} ${l.number}`, { before, after: l });
      return l;
    });
  }
  /** The storekeeper counted the goods out (or in). */
  @Allow('van_loading', 'edit') @Post(':id/confirm-store') @HttpCode(200)
  confirmStore(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const l = await this.load(tx, me, id, true);
      if (l.status !== 'draft') throw new ConflictException('This load was already confirmed');
      if (l.salesman_id === me.userId && !me.isOwner) throw new ForbiddenException('The storekeeper confirms first. The salesperson confirms after that.');
      const van = await vanFor(tx, { ...me, ownRecordsOnly: false } as Ctx, l.vehicle_id);
      const from = l.direction === 'load' ? l.from_warehouse_id : van.warehouse_id;
      const wanted = await tx.van_load_items.groupBy({ by: ['item_id'], where: { van_load_id: id }, _sum: { quantity: true } });
      const held = await tx.stock_balances.groupBy({ by: ['item_id'], where: { warehouse_id: from, item_id: { in: wanted.map((w) => w.item_id) } }, _sum: { quantity: true } });
      for (const w of wanted) {
        const have = held.find((h) => h.item_id === w.item_id)?._sum.quantity ?? new D(0);
        if (have.lt(w._sum.quantity!)) throw new ConflictException(`${(await tx.items.findUniqueOrThrow({ where: { id: w.item_id } })).name}: only ${have} of ${w._sum.quantity} is there`);
      }
      await tx.van_loads.update({ where: { id }, data: { status: 'store_confirmed', store_confirmed_by: me.userId } });
      await audit(tx, me, 'confirm', 'van_load', id, `Storekeeper confirmed ${l.number}`);
      return { ok: true };
    });
  }
  /** The salesperson counted the same. Now the stock moves. */
  @Allow('van_loading', 'edit') @Post(':id/confirm-salesman') @HttpCode(200)
  confirmSalesman(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const l = await this.load(tx, me, id, true);
      if (l.status !== 'store_confirmed') throw new ConflictException(l.status === 'draft' ? 'The storekeeper has not confirmed this load yet' : 'This load is finished');
      if (l.salesman_id !== me.userId && !me.isOwner) throw new ForbiddenException('Only the salesperson of this van can confirm');
      const van = await vanFor(tx, me, l.vehicle_id, true);
      await notSettling(tx, van);
      const lines = await tx.van_load_items.findMany({ where: { van_load_id: id }, orderBy: { line_no: 'asc' } });
      const [from, to] = l.direction === 'load' ? [l.from_warehouse_id, van.warehouse_id] : [van.warehouse_id, l.from_warehouse_id];
      await move(tx, me, from, to, lines.map((x) => ({ item_id: x.item_id, batch_id: x.batch_id, quantity: x.quantity, line: x.id })), { type: 'van_load', id, reason: l.direction === 'load' ? 'Van loading' : 'Van unloading' });
      await tx.van_loads.update({ where: { id }, data: { status: 'loaded', salesman_confirmed_at: new Date() } });
      await audit(tx, me, 'confirm', 'van_load', id, `Salesperson confirmed ${l.number}; the stock moved`);
      return { ok: true };
    });
  }
  @Allow('van_loading', 'delete') @Post(':id/void') @HttpCode(200)
  void(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ reason: text(500) }))) b: { reason: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const l = await this.load(tx, me, id, true);
      if (l.status !== 'loaded') throw new ConflictException('Only a finished load can be voided');
      const van = await vanFor(tx, me, l.vehicle_id, true);
      await notSettling(tx, van);
      const arrived = await tx.stock_movements.findMany({ where: { source_type: 'van_load', source_id: id, quantity: { gt: 0 } } });
      const [from, to] = l.direction === 'load' ? [van.warehouse_id, l.from_warehouse_id] : [l.from_warehouse_id, van.warehouse_id];
      await move(tx, me, from, to, arrived.map((m) => ({ item_id: m.item_id, batch_id: m.batch_id, quantity: m.quantity, line: m.source_line })), { type: 'van_load', id, reason: 'Void' });
      await tx.van_loads.update({ where: { id }, data: { status: 'void', void_reason: b.reason } });
      await audit(tx, me, 'void', 'van_load', id, `Voided ${l.number}: ${b.reason}`);
      return { ok: true };
    });
  }
  @Allow('van_loading', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const l = await this.load(tx, me, id, true);
      if (!['draft', 'store_confirmed'].includes(l.status)) throw new ConflictException('This load is finished. Void it instead.');
      await tx.van_loads.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'van_load', id, `Deleted ${l.number}`);
      return { ok: true };
    });
  }
}
