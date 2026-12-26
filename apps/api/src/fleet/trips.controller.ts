import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Allow, Me, Public, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, Zod } from '../common/http.js';
import { history, settings } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { RateLimiter } from '../common/rate-limit.js';
import { contains, day, inBranch, today } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { costFields } from './vehicles.controller.js';

const place = { latitude: z.number().min(-90).max(90).nullish(), longitude: z.number().min(-180).max(180).nullish() };
const tripInput = z.strictObject({
  trip_date: z.iso.date().optional(), vehicle_id: z.uuid('Choose a vehicle'), driver_id: z.uuid('Choose a driver'), route_id: z.uuid().nullish(), notes: optionalText(1000),
  stops: z.array(z.strictObject({ id: z.uuid().optional(), customer_id: z.uuid(), delivery_note_id: z.uuid().nullish(), notes: optionalText(500) })).min(1, 'Add at least one stop').max(200),
});
type TripInput = z.infer<typeof tripInput>;
const tripList = page.extend({ status: z.string().max(30).optional(), vehicle_id: z.uuid().optional(), driver_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
const stopInput = z.strictObject({ status: z.enum(['arrived', 'done', 'failed', 'pending']), notes: optionalText(500) });
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

@Controller('trips')
export class TripsController {
  constructor(private readonly db: Db, private readonly limiter: RateLimiter) {}
  private seen = (me: Ctx): Prisma.tripsWhereInput => ({ deleted_at: null, ...(me.ownRecordsOnly && { OR: [{ drivers: { user_id: me.userId } }, { created_by: me.userId }] }) });
  private async load(tx: Tx, me: Ctx, id: string, lock = false) {
    if (lock) await tx.$queryRaw`SELECT 1 FROM trips WHERE id = ${id}::uuid FOR UPDATE`;
    const t = await tx.trips.findFirst({ where: { AND: [{ id }, this.seen(me)] }, include: { drivers: true } });
    if (!t) throw new NotFoundException('Trip not found');
    return t;
  }
  @Allow('trips', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(tripList)) q: z.infer<typeof tripList>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.tripsWhereInput = { AND: [this.seen(me)], status: q.status, vehicle_id: q.vehicle_id, driver_id: q.driver_id, trip_date: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined }, ...(q.q && { OR: [{ number: contains(q.q) }, { vehicles: { name: contains(q.q) } }, { drivers: { name: contains(q.q) } }, { trip_stops: { some: { customers: { name: contains(q.q) } } } }] }) };
      const rows = await tx.trips.findMany({ where, orderBy: sorted<Prisma.tripsOrderByWithRelationInput>(q.sort, { ...columns('number', 'trip_date', 'status'), vehicle: (d) => ({ vehicles: { name: d } }), driver: (d) => ({ drivers: { name: d } }) }, [{ trip_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { vehicles: { select: { name: true } }, drivers: { select: { name: true } }, routes: { select: { name: true } }, trip_stops: { select: { status: true } } } });
      return { total: await tx.trips.count({ where }), rows: rows.map(({ vehicles, drivers, routes, trip_stops, tracking_key_hash: _k, ...r }) => ({ ...r, vehicle: vehicles.name, driver: drivers.name, route: routes?.name ?? null, stops: trip_stops.length, done: trip_stops.filter((s) => s.status === 'done').length, failed: trip_stops.filter((s) => s.status === 'failed').length })) };
    });
  }
  @Allow('trips', 'view') @Get('options')
  options(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => ({
      vehicles: await tx.vehicles.findMany({ where: { deleted_at: null, is_active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, registration: true } }),
      drivers: await tx.drivers.findMany({ where: { deleted_at: null, is_active: true, ...(me.ownRecordsOnly && { user_id: me.userId }) }, orderBy: { name: 'asc' }, select: { id: true, name: true, phone: true } }),
      routes: me.modules.has('routes') ? await tx.routes.findMany({ where: { deleted_at: null, is_active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } }) : [],
    }));
  }
  /** Deliveries that nobody drives yet, and the customers of a route. */
  @Allow('trips', 'create') @Get('candidates')
  candidates(@Me() me: Ctx, @Query(new Zod(z.strictObject({ route_id: z.uuid().optional(), trip_id: z.uuid().optional() }))) q: { route_id?: string; trip_id?: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const notes = me.modules.has('delivery_notes') ? await tx.delivery_notes.findMany({ where: { deleted_at: null, ...inBranch(me), status: { in: ['draft', 'dispatched'] }, trip_stops: { none: { status: { in: ['pending', 'arrived'] }, trip_id: q.trip_id ? { not: q.trip_id } : undefined, trips: { status: { in: ['planned', 'in_progress'] }, deleted_at: null } } } }, orderBy: [{ doc_date: 'asc' }, { created_at: 'asc' }], take: 300, select: { id: true, number: true, doc_date: true, status: true, customer_id: true, customers: { select: { name: true, addresses: { where: { is_default: true }, take: 1, select: { line1: true } } } } } }) : [];
      const stops = q.route_id ? await tx.route_stops.findMany({ where: { route_id: q.route_id, deleted_at: null, customers: { deleted_at: null, is_active: true } }, orderBy: { position: 'asc' }, include: { customers: { select: { name: true, addresses: { where: { is_default: true }, take: 1, select: { line1: true } } } } } }) : [];
      return {
        notes: notes.map(({ customers: c, ...n }) => ({ ...n, customer: c.name, address: c.addresses[0]?.line1 ?? null })),
        customers: stops.map((s) => ({ customer_id: s.customer_id, customer: s.customers.name, address: s.customers.addresses[0]?.line1 ?? null })),
      };
    });
  }
  /** The driver's own page: today's trips and the one that runs. */
  @Allow('trips', 'view') @Get('mine')
  mine(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const driver = await tx.drivers.findFirst({ where: { user_id: me.userId, deleted_at: null, is_active: true } });
      const s = await settings(tx);
      const now = today(s.timezone);
      const trips = driver ? await tx.trips.findMany({ where: { driver_id: driver.id, deleted_at: null, OR: [{ status: 'in_progress' }, { status: 'planned', trip_date: { lte: now } }, { trip_date: now }] }, orderBy: [{ trip_date: 'asc' }, { created_at: 'asc' }], select: { id: true } }) : [];
      return { driver: driver && { id: driver.id, name: driver.name, consent_at: driver.tracking_consent_at }, retention_days: s.location_retention_days, interval_seconds: s.location_interval_seconds, trips: await Promise.all(trips.map((t) => this.full(tx, me, t.id))) };
    });
  }
  /** The driver agrees, or takes that back, to being on the map while a trip runs. */
  @Allow('trips', 'view') @Post('consent') @HttpCode(200)
  consent(@Me() me: Ctx, @Body(new Zod(z.strictObject({ agree: z.boolean() }))) b: { agree: boolean }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const d = await tx.drivers.findFirst({ where: { user_id: me.userId, deleted_at: null, is_active: true } });
      if (!d) throw new ForbiddenException('Your login is not linked to a driver');
      await tx.drivers.update({ where: { id: d.id }, data: { tracking_consent_at: b.agree ? new Date() : null } });
      if (!b.agree) await tx.trips.updateMany({ where: { driver_id: d.id }, data: { tracking_key_hash: null } });
      await audit(tx, me, 'update', 'driver', d.id, b.agree ? `${d.name} agreed to share the location during trips` : `${d.name} stopped sharing the location`);
      return { ok: true };
    });
  }
  @Allow('trips', 'view') @Get(':id') one(@Me() me: Ctx, @Param('id', Id) id: string) { return this.db.tenant(me.companyId, async (tx) => ({ ...(await this.full(tx, me, id)), history: await history(tx, 'trip', id) })); }
  private async full(tx: Tx, me: Ctx, id: string) {
    const { drivers, tracking_key_hash: _k, ...t } = await this.load(tx, me, id);
    const v = await tx.vehicles.findUniqueOrThrow({ where: { id: t.vehicle_id }, select: { name: true, registration: true } });
    const stops = await tx.trip_stops.findMany({ where: { trip_id: id, deleted_at: null }, orderBy: { position: 'asc' }, include: { customers: { select: { name: true, phone: true, addresses: { where: { is_default: true }, take: 1 } } }, delivery_notes: { select: { number: true, status: true, _count: { select: { delivery_note_items: true } } } } } });
    return {
      ...t, vehicle: v.name, registration: v.registration, driver: drivers.name, driver_phone: drivers.phone, route: t.route_id ? (await tx.routes.findUnique({ where: { id: t.route_id }, select: { name: true } }))?.name : null, is_mine: drivers.user_id === me.userId,
      stops: stops.map(({ customers: c, delivery_notes: n, ...s }) => ({ ...s, customer: c.name, phone: c.phone, address: [c.addresses[0]?.line1, c.addresses[0]?.city].filter(Boolean).join(', ') || null, latitude: c.addresses[0]?.latitude ?? null, longitude: c.addresses[0]?.longitude ?? null, delivery_note: n?.number ?? null, delivery_status: n?.status ?? null, item_count: n?._count.delivery_note_items ?? 0 })),
    };
  }

  @Allow('trips', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(tripInput)) b: TripInput) { return this.save(me, null, b); }
  @Allow('trips', 'create') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(tripInput)) b: TripInput) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, { stops, trip_date, ...b }: TripInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.load(tx, me, id, true) : null;
      if (before && !['planned', 'in_progress'].includes(before.status)) throw new ConflictException(`This trip is ${before.status}`);
      if (!(await tx.vehicles.count({ where: { id: b.vehicle_id, deleted_at: null, is_active: true } }))) throw new BadRequestException('Choose a vehicle');
      const driver = await tx.drivers.findFirst({ where: { id: b.driver_id, deleted_at: null, is_active: true } });
      if (!driver) throw new BadRequestException('Choose a driver');
      if (before?.status === 'in_progress' && (before.driver_id !== b.driver_id || before.vehicle_id !== b.vehicle_id)) throw new ConflictException('The trip is running. End it before changing the driver or vehicle.');
      if (b.route_id && !(await tx.routes.count({ where: { id: b.route_id, deleted_at: null } }))) throw new BadRequestException('Choose a route');
      const old = before ? await tx.trip_stops.findMany({ where: { trip_id: before.id } }) : [];
      const lost = old.find((o) => ['done', 'failed'].includes(o.status) && !stops.some((s) => s.id === o.id));
      if (lost) throw new ConflictException('A finished stop cannot be removed');
      const notes = stops.flatMap((s) => s.delivery_note_id ?? []);
      if (new Set(notes).size !== notes.length) throw new BadRequestException('A delivery note is on this trip twice');
      const found = new Map((await tx.delivery_notes.findMany({ where: { id: { in: notes }, deleted_at: null, ...inBranch(me) } })).map((n) => [n.id, n]));
      const taken = await tx.trip_stops.findFirst({ where: { delivery_note_id: { in: notes }, trip_id: before ? { not: before.id } : undefined, status: { in: ['pending', 'arrived'] }, trips: { status: { in: ['planned', 'in_progress'] }, deleted_at: null } }, include: { delivery_notes: { select: { number: true } }, trips: { select: { number: true } } } });
      if (taken) throw new ConflictException(`${taken.delivery_notes?.number} is already on trip ${taken.trips.number}`);
      if ((await tx.customers.count({ where: { id: { in: stops.map((s) => s.customer_id) }, deleted_at: null } })) !== new Set(stops.map((s) => s.customer_id)).size) throw new BadRequestException('Choose the customers again: one was deleted');
      for (const s of stops) {
        if (!s.delivery_note_id) continue;
        const n = found.get(s.delivery_note_id);
        if (!n || n.customer_id !== s.customer_id) throw new BadRequestException('A delivery note belongs to another customer or was deleted');
        if (!['draft', 'dispatched'].includes(n.status) && !old.some((o) => o.id === s.id && o.delivery_note_id === n.id)) throw new ConflictException(`${n.number} is ${n.status}`);
      }
      const data = { ...b, route_id: b.route_id ?? null, trip_date: trip_date ? day(trip_date) : (before?.trip_date ?? today((await settings(tx)).timezone)) };
      const t = before ? await tx.trips.update({ where: { id: before.id }, data }) : await tx.trips.create({ data: { ...data, number: await nextNumber(tx, 'trip'), company_id: me.companyId, created_by: me.userId } });
      await tx.trip_stops.deleteMany({ where: { trip_id: t.id } });
      await tx.trip_stops.createMany({ data: stops.map((s, i) => { const o = old.find((x) => x.id === s.id); return { company_id: me.companyId, created_by: me.userId, ...(o && { id: o.id, status: o.status, arrived_at: o.arrived_at, done_at: o.done_at }), trip_id: t.id, position: i + 1, customer_id: s.customer_id, delivery_note_id: s.delivery_note_id ?? null, notes: s.notes ?? null }; }) });
      // The driver sees the delivery notes of the trip; notes taken off it are free again.
      const gone = old.flatMap((o) => (o.delivery_note_id && !notes.includes(o.delivery_note_id) ? [o.delivery_note_id] : []));
      if (gone.length) await tx.delivery_notes.updateMany({ where: { id: { in: gone }, status: { in: ['draft', 'dispatched'] } }, data: { driver_id: null, driver_name: null } });
      await tx.delivery_notes.updateMany({ where: { id: { in: notes }, status: { in: ['draft', 'dispatched'] } }, data: { driver_id: driver.id, driver_name: driver.name } });
      await audit(tx, me, before ? 'update' : 'create', 'trip', t.id, `${before ? 'Changed' : 'Planned'} trip ${t.number} with ${stops.length} stops`, { before: before && { ...before, drivers: undefined, tracking_key_hash: undefined }, after: { ...t, tracking_key_hash: undefined } });
      return { id: t.id, number: t.number };
    });
  }
  @Allow('trips', 'edit') @Post(':id/start') @HttpCode(200)
  start(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const t = await this.load(tx, me, id, true);
      if (t.status !== 'planned') throw new ConflictException(`This trip is ${t.status.replace('_', ' ')}`);
      const other = await tx.trips.findFirst({ where: { driver_id: t.driver_id, status: 'in_progress', deleted_at: null }, select: { number: true } });
      if (other) throw new ConflictException(`End trip ${other.number} first`);
      await tx.trips.update({ where: { id }, data: { status: 'in_progress', started_at: new Date() } });
      await audit(tx, me, 'start', 'trip', id, `Started trip ${t.number}`);
      return { ok: true };
    });
  }
  @Allow('trips', 'edit') @Post(':id/finish') @HttpCode(200)
  finish(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ leave: z.boolean().default(false) }))) b: { leave: boolean }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const t = await this.load(tx, me, id, true);
      if (t.status !== 'in_progress') throw new ConflictException('This trip is not running');
      const open = { trip_id: id, status: { in: ['pending', 'arrived'] } };
      const left = await tx.trip_stops.count({ where: open });
      if (left && !b.leave) throw new ConflictException({ message: `${left} ${left === 1 ? 'stop is' : 'stops are'} not finished`, code: 'STOPS_LEFT' });
      await tx.trip_stops.updateMany({ where: open, data: { status: 'failed', notes: 'Not visited' } });
      await tx.trips.update({ where: { id }, data: { status: 'completed', ended_at: new Date(), tracking_key_hash: null } });
      await audit(tx, me, 'finish', 'trip', id, `Ended trip ${t.number}${left ? `; ${left} not visited` : ''}`);
      return { ok: true };
    });
  }
  /** A trip that will not happen. Its deliveries can go on another trip. */
  @Allow('trips', 'create') @Post(':id/cancel') @HttpCode(200)
  cancel(@Me() me: Ctx, @Param('id', Id) id: string) { return this.drop(me, id, false); }
  @Allow('trips', 'delete') @Delete(':id') remove(@Me() me: Ctx, @Param('id', Id) id: string) { return this.drop(me, id, true); }
  private drop(me: Ctx, id: string, gone: boolean) {
    return this.db.tenant(me.companyId, async (tx) => {
      const t = await this.load(tx, me, id, true);
      if (t.status !== 'planned' && !(gone && t.status === 'cancelled')) throw new ConflictException(t.status === 'in_progress' ? 'End the trip instead' : `This trip is ${t.status}`);
      const notes = (await tx.trip_stops.findMany({ where: { trip_id: id }, select: { delivery_note_id: true } })).flatMap((s) => s.delivery_note_id ?? []);
      if (t.status === 'planned') await tx.delivery_notes.updateMany({ where: { id: { in: notes }, status: { in: ['draft', 'dispatched'] }, driver_id: t.driver_id }, data: { driver_id: null, driver_name: null } });
      await tx.trips.update({ where: { id }, data: gone ? { deleted_at: new Date() } : { status: 'cancelled' } });
      await audit(tx, me, gone ? 'delete' : 'cancel', 'trip', id, `${gone ? 'Deleted' : 'Cancelled'} trip ${t.number}`);
      return { ok: true };
    });
  }
  @Allow('trips', 'edit') @Post(':id/stops/:stop') @HttpCode(200)
  stop(@Me() me: Ctx, @Param('id', Id) id: string, @Param('stop', Id) stop: string, @Body(new Zod(stopInput)) b: z.infer<typeof stopInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const t = await this.load(tx, me, id, true);
      if (t.status !== 'in_progress') throw new ConflictException('Start the trip first');
      const s = await tx.trip_stops.findFirst({ where: { id: stop, trip_id: id }, include: { delivery_notes: { select: { number: true, status: true } } } });
      if (!s) throw new NotFoundException('Stop not found');
      if (b.status === 'done' && s.delivery_notes && s.delivery_notes.status !== 'delivered') throw new ConflictException(`The customer has to sign ${s.delivery_notes.number}`);
      if (b.status !== 'done' && s.delivery_notes?.status === 'delivered') throw new ConflictException(`${s.delivery_notes.number} was delivered`);
      if (b.status === 'failed' && !b.notes) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'notes', message: 'Say why it was not delivered' }] });
      const now = new Date();
      await tx.trip_stops.update({ where: { id: stop }, data: { status: b.status, notes: b.notes === undefined ? undefined : b.notes, arrived_at: b.status === 'pending' ? null : (s.arrived_at ?? now), done_at: ['done', 'failed'].includes(b.status) ? now : null } });
      return { ok: true };
    });
  }
  /** Fuel paid on the road. It waits in Vehicles until the office says how it was paid. */
  @Allow('trips', 'edit') @Post(':id/costs')
  cost(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject(costFields))) b: z.infer<z.ZodObject<typeof costFields>>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const t = await this.load(tx, me, id);
      if (t.status === 'cancelled') throw new ConflictException('This trip was cancelled');
      const s = await settings(tx);
      if (new Prisma.Decimal(b.amount).decimalPlaces() > s.decimals) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'amount', message: `At most ${s.decimals} decimals` }] });
      const c = await tx.vehicle_expenses.create({ data: { ...b, spent_on: b.spent_on ? day(b.spent_on) : today(s.timezone), vehicle_id: t.vehicle_id, company_id: me.companyId, created_by: me.userId } });
      await audit(tx, me, 'create', 'vehicle_expense', c.id, `${t.drivers.name} entered ${b.kind} of ${b.amount} on trip ${t.number}`);
      return c;
    });
  }

  /** Gives the driver's phone a key that can only send positions, only for this trip, and only while it runs. */
  @Allow('trips', 'edit') @Post(':id/tracking-key') @HttpCode(200)
  trackingKey(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const t = await this.load(tx, me, id, true);
      if (t.drivers.user_id !== me.userId) throw new ForbiddenException('Only the driver of this trip shares the location');
      if (t.status !== 'in_progress') throw new ConflictException('Start the trip first');
      if (!t.drivers.tracking_consent_at) throw new ConflictException({ message: 'Agree to share your location first', code: 'CONSENT_NEEDED' });
      const s = await settings(tx);
      const secret = randomBytes(32).toString('base64url');
      await tx.trips.update({ where: { id }, data: { tracking_key_hash: hash(secret) } });
      // Old paths are removed here, so nothing is kept longer than the company promised its drivers.
      await tx.driver_positions.deleteMany({ where: { recorded_at: { lt: new Date(Date.now() - s.location_retention_days * 86_400_000) } } });
      return { key: `${me.companyId}.${id}.${secret}`, interval_seconds: s.location_interval_seconds };
    });
  }
  @Public() @Post('positions') @HttpCode(200)
  async positions(@Body(new Zod(z.strictObject({ key: z.string().max(200), points: z.array(z.strictObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), accuracy_m: z.number().min(0).max(100_000).nullish(), speed_kmh: z.number().min(0).max(400).nullish(), battery_percent: z.int().min(0).max(100).nullish(), recorded_at: z.iso.datetime({ offset: true }) })).min(1).max(200) }))) b: { key: string; points: { latitude: number; longitude: number; accuracy_m?: number | null; speed_kmh?: number | null; battery_percent?: number | null; recorded_at: string }[] }) {
    const stop = new ForbiddenException({ message: 'This trip is not tracked any more', code: 'TRACKING_ENDED' });
    const [company, trip, secret] = b.key.split('.');
    if (!z.uuid().safeParse(company).success || !z.uuid().safeParse(trip).success || !secret) throw stop;
    await this.limiter.hit(`track:${trip}`, 30, 60);
    return this.db.tenant(company!, async (tx) => {
      const t = await tx.trips.findFirst({ where: { id: trip, status: 'in_progress', deleted_at: null }, select: { id: true, driver_id: true, started_at: true, tracking_key_hash: true } });
      if (!t?.tracking_key_hash || !timingSafeEqual(Buffer.from(t.tracking_key_hash), Buffer.from(hash(secret)))) throw stop;
      const from = +t.started_at! - 60_000, to = Date.now() + 5 * 60_000;
      const good = b.points.filter((p) => +new Date(p.recorded_at) >= from && +new Date(p.recorded_at) <= to);
      const { count } = await tx.driver_positions.createMany({ data: good.map((p) => ({ ...p, recorded_at: new Date(p.recorded_at), company_id: company!, trip_id: t.id, driver_id: t.driver_id })), skipDuplicates: true });
      return { saved: count };
    });
  }
}

const EARTH = 6_371_000;
const rad = (x: number) => (x * Math.PI) / 180;
export const metres = (a: [number, number], b: [number, number]) => 2 * EARTH * Math.asin(Math.sqrt(Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2));

/** Where every driver on a trip is, for people with their own permission for it. */
@Controller('live-tracking')
export class LiveTrackingController {
  constructor(private readonly db: Db) {}
  @Allow('live_tracking', 'view') @Get()
  live(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const trips = await tx.trips.findMany({ where: { status: 'in_progress', deleted_at: null }, orderBy: { started_at: 'asc' }, take: 300, include: { vehicles: { select: { name: true, registration: true } }, drivers: { select: { name: true, phone: true, tracking_consent_at: true } }, trip_stops: { orderBy: { position: 'asc' }, select: { status: true, customers: { select: { name: true } } } } } });
      const last = trips.length ? await tx.$queryRaw<{ trip_id: string; latitude: Prisma.Decimal; longitude: Prisma.Decimal; speed_kmh: Prisma.Decimal | null; battery_percent: number | null; recorded_at: Date }[]>`SELECT DISTINCT ON (trip_id) trip_id, latitude, longitude, speed_kmh, battery_percent, recorded_at FROM driver_positions WHERE trip_id = ANY (${trips.map((t) => t.id)}::uuid[]) ORDER BY trip_id, recorded_at DESC` : [];
      return trips.map((t) => {
        const p = last.find((l) => l.trip_id === t.id);
        return { id: t.id, number: t.number, started_at: t.started_at, vehicle: t.vehicles.name, registration: t.vehicles.registration, driver: t.drivers.name, driver_phone: t.drivers.phone, shares: !!t.drivers.tracking_consent_at, stops: t.trip_stops.length, done: t.trip_stops.filter((s) => ['done', 'failed'].includes(s.status)).length, next: t.trip_stops.find((s) => ['arrived', 'pending'].includes(s.status))?.customers.name ?? null, position: p ? { latitude: Number(p.latitude), longitude: Number(p.longitude), speed_kmh: p.speed_kmh, battery_percent: p.battery_percent, recorded_at: p.recorded_at } : null };
      });
    });
  }
  /** The path of one trip, its stops, and where the vehicle stood for five minutes or longer. */
  @Allow('live_tracking', 'view') @Get(':id')
  path(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const t = await tx.trips.findFirst({ where: { id, deleted_at: null }, include: { vehicles: { select: { name: true, registration: true } }, drivers: { select: { name: true } } } });
      if (!t) throw new NotFoundException('Trip not found');
      const rows = await tx.driver_positions.findMany({ where: { trip_id: id }, orderBy: { recorded_at: 'asc' }, take: 20_000, select: { latitude: true, longitude: true, accuracy_m: true, recorded_at: true } });
      // A position that may be more than 200 m wrong only makes the line jump.
      const points = rows.filter((r) => !r.accuracy_m || r.accuracy_m.lte(200)).map((r) => ({ at: r.recorded_at, p: [Number(r.latitude), Number(r.longitude)] as [number, number] }));
      let distance = 0;
      const halts: { latitude: number; longitude: number; from: Date; to: Date; minutes: number }[] = [];
      for (let i = 0; i < points.length;) {
        let j = i;
        while (j + 1 < points.length && metres(points[i]!.p, points[j + 1]!.p) < 80) j++;
        const minutes = Math.round((+points[j]!.at - +points[i]!.at) / 60_000);
        if (minutes >= 5) halts.push({ latitude: points[i]!.p[0], longitude: points[i]!.p[1], from: points[i]!.at, to: points[j]!.at, minutes });
        i = j + 1;
      }
      // Small movements while standing are noise of the GPS, not a way driven.
      let anchor = points[0];
      for (const x of points) { const m = metres(anchor!.p, x.p); if (m >= 30) { distance += m; anchor = x; } }
      const stops = await tx.trip_stops.findMany({ where: { trip_id: id }, orderBy: { position: 'asc' }, include: { customers: { select: { name: true, addresses: { where: { is_default: true }, take: 1 } } }, delivery_notes: { select: { number: true, latitude: true, longitude: true } } } });
      const step = Math.max(1, Math.ceil(points.length / 2000));
      return {
        id: t.id, number: t.number, status: t.status, trip_date: t.trip_date, started_at: t.started_at, ended_at: t.ended_at, vehicle: t.vehicles.name, registration: t.vehicles.registration, driver: t.drivers.name, distance_km: Math.round(distance / 100) / 10, halts,
        path: points.filter((_, i) => i % step === 0 || i === points.length - 1).map((x) => [...x.p, x.at] as const),
        stops: stops.map((s) => ({ id: s.id, position: s.position, customer: s.customers.name, delivery_note: s.delivery_notes?.number ?? null, status: s.status, arrived_at: s.arrived_at, done_at: s.done_at, latitude: Number(s.delivery_notes?.latitude ?? s.customers.addresses[0]?.latitude ?? NaN) || null, longitude: Number(s.delivery_notes?.longitude ?? s.customers.addresses[0]?.longitude ?? NaN) || null })),
      };
    });
  }
}
