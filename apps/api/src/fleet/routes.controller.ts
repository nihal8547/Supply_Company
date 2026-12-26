import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { history } from '../common/links.js';
import { contains, salesperson, visibleCustomers } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';

/** 0 is Sunday. */
const routeInput = z.strictObject({ name: text(100), salesman_id: z.uuid().nullish(), weekdays: z.array(z.int().min(0).max(6)).max(7).default([]), is_active: z.boolean().default(true), customers: z.array(z.uuid()).max(300).default([]) });
type RouteInput = z.infer<typeof routeInput>;
const routeList = page.extend({ active: z.enum(['true', 'false']).optional(), salesman_id: z.uuid().optional(), weekday: z.coerce.number().int().min(0).max(6).optional() });
const visitInput = z.strictObject({ customer_id: z.uuid('Choose a customer'), outcome: z.enum(['sold', 'collected', 'no_order', 'closed', 'other']), notes: optionalText(500) });

@Controller('routes')
export class RoutesController {
  constructor(private readonly db: Db) {}
  private seen = (me: Ctx): Prisma.routesWhereInput => ({ deleted_at: null, ...(me.ownRecordsOnly && { OR: [{ salesman_id: me.userId }, { created_by: me.userId }] }) });
  private async load(tx: Tx, me: Ctx, id: string) {
    const r = await tx.routes.findFirst({ where: { AND: [{ id }, this.seen(me)] } });
    if (!r) throw new NotFoundException('Route not found');
    return r;
  }
  @Allow('routes', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(routeList)) q: z.infer<typeof routeList>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.routesWhereInput = { AND: [this.seen(me)], is_active: q.active ? q.active === 'true' : undefined, salesman_id: q.salesman_id, ...(q.weekday !== undefined && { weekdays: { has: q.weekday } }), ...(q.q && { OR: [{ name: contains(q.q) }, { users: { name: contains(q.q) } }, { route_stops: { some: { customers: { name: contains(q.q) } } } }] }) };
      const rows = await tx.routes.findMany({ where, orderBy: sorted<Prisma.routesOrderByWithRelationInput>(q.sort, { ...columns('name'), salesman: (d) => ({ users: { name: d } }), stops: (d) => ({ route_stops: { _count: d } }) }, [{ name: 'asc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { users: { select: { name: true } }, _count: { select: { route_stops: true } } } });
      const last = await tx.route_visits.groupBy({ by: ['route_id'], where: { route_id: { in: rows.map((r) => r.id) } }, _max: { visited_at: true } });
      return { total: await tx.routes.count({ where }), rows: rows.map(({ users, _count, ...r }) => ({ ...r, salesman: users?.name ?? null, stops: _count.route_stops, last_visit: last.find((l) => l.route_id === r.id)?._max.visited_at ?? null })) };
    });
  }
  @Allow('routes', 'view') @Get('options')
  options(@Me() me: Ctx) { return this.db.tenant(me.companyId, async (tx) => ({ users: await tx.users.findMany({ where: { deleted_at: null, status: 'active' }, orderBy: { name: 'asc' }, select: { id: true, name: true } }) })); }
  @Allow('routes', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const r = await this.load(tx, me, id);
      const stops = await tx.route_stops.findMany({ where: { route_id: id, deleted_at: null }, orderBy: { position: 'asc' }, include: { customers: { select: { id: true, name: true, phone: true, addresses: { where: { is_default: true }, take: 1, select: { line1: true, city: true } } } } } });
      const last = await tx.route_visits.findMany({ where: { route_id: id }, orderBy: { visited_at: 'desc' }, distinct: ['customer_id'], select: { customer_id: true, visited_at: true, outcome: true } });
      return {
        ...r, salesman: r.salesman_id ? (await tx.users.findUnique({ where: { id: r.salesman_id }, select: { name: true } }))?.name : null,
        stops: stops.map(({ customers: c, ...x }) => { const v = last.find((l) => l.customer_id === c.id); return { id: x.id, position: x.position, customer_id: c.id, customer: c.name, phone: c.phone, address: [c.addresses[0]?.line1, c.addresses[0]?.city].filter(Boolean).join(', ') || null, last_visit: v?.visited_at ?? null, last_outcome: v?.outcome ?? null }; }),
        history: await history(tx, 'route', id),
      };
    });
  }
  @Allow('routes', 'view') @Get(':id/visits')
  visits(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(page)) q: z.infer<typeof page>) {
    return this.db.tenant(me.companyId, async (tx) => {
      await this.load(tx, me, id);
      const where: Prisma.route_visitsWhereInput = { route_id: id, deleted_at: null, ...(q.q && { OR: [{ customers: { name: contains(q.q) } }, { notes: contains(q.q) }] }) };
      const rows = await tx.route_visits.findMany({ where, orderBy: sorted<Prisma.route_visitsOrderByWithRelationInput>(q.sort, { ...columns('visited_at', 'outcome'), customer: (d) => ({ customers: { name: d } }) }, [{ visited_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { customers: { select: { name: true } } } });
      const names = new Map((await tx.users.findMany({ where: { id: { in: rows.flatMap((r) => r.created_by ?? []) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      return { total: await tx.route_visits.count({ where }), rows: rows.map(({ customers, ...r }) => ({ ...r, customer: customers.name, by: names.get(r.created_by ?? '') ?? null })) };
    });
  }
  /** A visit without a sale. Sales and collections from a van write their own. */
  @Allow('routes', 'view') @Post(':id/visits')
  visit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(visitInput)) b: z.infer<typeof visitInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const r = await this.load(tx, me, id);
      if (r.salesman_id !== me.userId && !me.permissions.has('routes:edit')) throw new NotFoundException('Route not found');
      if (!(await tx.route_stops.count({ where: { route_id: id, customer_id: b.customer_id, deleted_at: null } }))) throw new BadRequestException('This customer is not on the route');
      return tx.route_visits.create({ data: { ...b, route_id: id, company_id: me.companyId, created_by: me.userId } });
    });
  }
  @Allow('routes', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(routeInput)) b: RouteInput) { return this.save(me, null, b); }
  @Allow('routes', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(routeInput)) b: RouteInput) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, { customers, ...b }: RouteInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.load(tx, me, id) : null;
      if (b.salesman_id && b.salesman_id !== before?.salesman_id) await salesperson(tx, b.salesman_id);
      if (new Set(customers).size !== customers.length) throw new BadRequestException('A customer is on this route twice');
      const kept = new Set(before ? (await tx.route_stops.findMany({ where: { route_id: before.id }, select: { customer_id: true } })).map((s) => s.customer_id) : []);
      const fresh = customers.filter((c) => !kept.has(c));
      if ((await tx.customers.count({ where: { id: { in: fresh }, AND: visibleCustomers(me) } })) !== fresh.length) throw new BadRequestException('Choose the customers again: one was deleted');
      const data = { ...b, salesman_id: b.salesman_id ?? null, weekdays: [...new Set(b.weekdays)].sort() };
      const r = before ? await tx.routes.update({ where: { id: before.id }, data }) : await tx.routes.create({ data: { ...data, company_id: me.companyId, created_by: me.userId } });
      await tx.route_stops.deleteMany({ where: { route_id: r.id } });
      await tx.route_stops.createMany({ data: customers.map((customer_id, i) => ({ company_id: me.companyId, created_by: me.userId, route_id: r.id, customer_id, position: i + 1 })) });
      await audit(tx, me, before ? 'update' : 'create', 'route', r.id, `${before ? 'Changed' : 'Added'} route ${r.name} (${customers.length} customers)`, { before, after: r });
      return r;
    });
  }
  @Allow('routes', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const r = await this.load(tx, me, id);
      if (await tx.trips.count({ where: { route_id: id, status: { in: ['planned', 'in_progress'] }, deleted_at: null } })) throw new ConflictException('A trip on this route is not finished');
      await tx.routes.update({ where: { id }, data: { deleted_at: new Date(), name: `${r.name}~${id.slice(0, 8)}` } });
      await audit(tx, me, 'delete', 'route', id, `Deleted route ${r.name}`);
      return { ok: true };
    });
  }
}
