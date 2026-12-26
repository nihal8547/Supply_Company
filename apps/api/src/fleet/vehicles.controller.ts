import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { postExpense, voidExpense } from '../accounts/books.controller.js';
import { positive } from '../accounts/payments.js';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { history, settings } from '../common/links.js';
import { addDays, contains, day, salesperson, today } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { amount } from '../purchases/costing.js';
import { setSelling } from './vans.js';

const active = { active: z.enum(['true', 'false']).optional() };
const vehicleInput = z.strictObject({
  registration: text(30).toUpperCase(), name: text(80), kind: z.enum(['van', 'truck', 'pickup', 'car', 'bike', 'other']).default('van'), capacity_kg: amount.nullish(), is_active: z.boolean().default(true),
  /** Sells from its own stock. */
  sells: z.boolean().default(false), salesman_id: z.uuid().nullish(), branch_id: z.uuid().nullish(),
});
const vehicleList = page.extend({ ...active, kind: z.string().max(20).optional(), sells: z.enum(['true', 'false']).optional() });
const documentInput = z.strictObject({ kind: z.enum(['registration', 'insurance', 'permit', 'other']), reference: optionalText(100), expires_on: z.iso.date() });
const selling = { deleted_at: null, is_active: true };

export async function expiring(tx: Tx, days: number) {
  const until = addDays(today((await settings(tx)).timezone), days);
  return tx.$queryRaw<{ id: string; type: string; kind: string; name: string; reference: string | null; expires_on: Date; days_left: number }[]>`
    SELECT v.id, 'vehicle' AS type, d.kind, v.name || ' (' || v.registration || ')' AS name, d.reference, d.expires_on, d.expires_on - (${until}::date - ${days}::int) AS days_left
      FROM vehicle_documents d JOIN vehicles v ON v.id = d.vehicle_id WHERE d.deleted_at IS NULL AND v.deleted_at IS NULL AND v.is_active AND d.expires_on <= ${until}::date
        AND NOT EXISTS (SELECT 1 FROM vehicle_documents n WHERE n.vehicle_id = d.vehicle_id AND n.kind = d.kind AND n.kind <> 'other' AND n.deleted_at IS NULL AND n.expires_on > d.expires_on)
    UNION ALL SELECT id, 'driver', 'licence', name, licence_number, licence_expires_on, licence_expires_on - (${until}::date - ${days}::int) FROM drivers WHERE deleted_at IS NULL AND is_active AND licence_expires_on <= ${until}::date
    ORDER BY 6, 4`;
}

@Controller('vehicles')
export class VehiclesController {
  constructor(private readonly db: Db) {}
  @Allow('vehicles', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(vehicleList)) q: z.infer<typeof vehicleList>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.vehiclesWhereInput = { deleted_at: null, is_active: q.active ? q.active === 'true' : undefined, kind: q.kind, ...(q.sells && { ...(q.sells === 'true' ? { warehouses: selling } : { NOT: { warehouses: selling } }) }), ...(q.q && { OR: [{ name: contains(q.q) }, { registration: contains(q.q) }] }) };
      const rows = await tx.vehicles.findMany({
        where, orderBy: sorted<Prisma.vehiclesOrderByWithRelationInput>(q.sort, { ...columns('name', 'registration', 'kind'), salesman: (d) => ({ users: { name: d } }) }, [{ name: 'asc' }]), skip: (q.page - 1) * q.size, take: q.size,
        include: { users: { select: { name: true } }, warehouses: { select: { id: true, is_active: true } }, vehicle_documents: { where: { deleted_at: null }, orderBy: { expires_on: 'asc' }, take: 1, select: { kind: true, expires_on: true } } },
      });
      return { total: await tx.vehicles.count({ where }), rows: rows.map(({ users, warehouses, vehicle_documents: [next], ...v }) => ({ ...v, salesman: users?.name ?? null, sells: !!warehouses?.is_active, warehouse_id: warehouses?.id ?? null, next_expiry: next?.expires_on ?? null, next_expiry_kind: next?.kind ?? null })) };
    });
  }
  @Allow('vehicles', 'view') @Get('options')
  options(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => ({
      users: await tx.users.findMany({ where: { deleted_at: null, status: 'active' }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      branches: await tx.branches.findMany({ where: { deleted_at: null }, orderBy: { created_at: 'asc' }, select: { id: true, name: true } }),
      paid_from: await tx.bank_accounts.findMany({ where: { deleted_at: null, is_active: true, kind: { not: 'van_cash' } }, orderBy: { created_at: 'asc' }, select: { id: true, name: true, kind: true } }),
      vehicles: await tx.vehicles.findMany({ where: { deleted_at: null, is_active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, registration: true } }),
    }));
  }
  @Allow('vehicles', 'view') @Get('expiring')
  expiring(@Me() me: Ctx, @Query(new Zod(z.strictObject({ days: z.coerce.number().int().min(0).max(365).default(30) }))) q: { days: number }) { return this.db.tenant(me.companyId, (tx) => expiring(tx, q.days)); }

  private async load(tx: Tx, id: string) {
    const v = await tx.vehicles.findFirst({ where: { id, deleted_at: null } });
    if (!v) throw new NotFoundException('Vehicle not found');
    return v;
  }
  @Allow('vehicles', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const v = await this.load(tx, id);
      const w = await tx.warehouses.findFirst({ where: { vehicle_id: id, deleted_at: null }, select: { id: true, is_active: true, branch_id: true } });
      const costs = await tx.$queryRaw<{ kind: string; total: Prisma.Decimal }[]>`SELECT kind, sum(amount) AS total FROM vehicle_expenses WHERE vehicle_id = ${id}::uuid AND deleted_at IS NULL AND spent_on > current_date - 365 GROUP BY 1 ORDER BY 2 DESC`;
      return {
        ...v, sells: !!w?.is_active, warehouse_id: w?.id ?? null, branch_id: w?.branch_id ?? null, salesman: v.salesman_id ? (await tx.users.findUnique({ where: { id: v.salesman_id }, select: { name: true } }))?.name : null,
        documents: await tx.vehicle_documents.findMany({ where: { vehicle_id: id, deleted_at: null }, orderBy: { expires_on: 'desc' } }), costs, history: await history(tx, 'vehicle', id),
      };
    });
  }
  @Allow('vehicles', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(vehicleInput)) b: z.infer<typeof vehicleInput>) { return this.save(me, null, b); }
  @Allow('vehicles', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(vehicleInput)) b: z.infer<typeof vehicleInput>) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, { sells, branch_id, ...b }: z.infer<typeof vehicleInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.load(tx, id) : null;
      if (id) await tx.$queryRaw`SELECT 1 FROM vehicles WHERE id = ${id}::uuid FOR UPDATE`;
      if (sells && b.is_active && !b.salesman_id) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'salesman_id', message: 'Choose who sells from this van' }] });
      if (b.salesman_id && b.salesman_id !== before?.salesman_id) await salesperson(tx, b.salesman_id);
      const wrong = (message: string) => new ConflictException({ message, fields: [{ field: 'salesman_id', message }] });
      if (sells && b.salesman_id) {
        const other = await tx.vehicles.findFirst({ where: { id: id ? { not: id } : undefined, salesman_id: b.salesman_id, deleted_at: null, is_active: true, warehouses: selling } });
        if (other) throw wrong(`This person already sells from ${other.name}`);
      }
      const branch = branch_id ? await tx.branches.findFirst({ where: { id: branch_id, deleted_at: null } }) : null;
      if (branch_id && !branch) throw new BadRequestException('Choose a branch');
      const data = { ...b, capacity_kg: b.capacity_kg || null, salesman_id: b.salesman_id ?? null };
      const v = before ? await tx.vehicles.update({ where: { id: before.id }, data }) : await tx.vehicles.create({ data: { ...data, company_id: me.companyId, created_by: me.userId } });
      if (!b.is_active && (await tx.trips.count({ where: { vehicle_id: v.id, status: { in: ['planned', 'in_progress'] }, deleted_at: null } }))) throw new ConflictException('This vehicle still has a trip that is not finished');
      await setSelling(tx, me, v, sells && b.is_active, branch?.id ?? null);
      await audit(tx, me, before ? 'update' : 'create', 'vehicle', v.id, `${before ? 'Changed' : 'Added'} vehicle ${v.name}`, { before, after: v });
      return v;
    });
  }
  @Allow('vehicles', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const v = await this.load(tx, id);
      const w = await tx.warehouses.findFirst({ where: { vehicle_id: id, deleted_at: null } });
      const used = (await tx.trips.count({ where: { vehicle_id: id, deleted_at: null } })) + (await tx.van_loads.count({ where: { vehicle_id: id, deleted_at: null } })) + (await tx.vehicle_expenses.count({ where: { vehicle_id: id, deleted_at: null } })) + (await tx.payments_received.count({ where: { vehicle_id: id } })) + (w ? await tx.stock_movements.count({ where: { warehouse_id: w.id } }) : 0);
      if (used) throw new ConflictException('This vehicle has history. Make it inactive instead.');
      await setSelling(tx, me, v, false, null);
      const gone = { deleted_at: new Date() };
      if (w) await tx.warehouses.update({ where: { id: w.id }, data: { ...gone, code: `${w.code}~${id.slice(0, 8)}` } });
      const cash = await tx.bank_accounts.findFirst({ where: { vehicle_id: id, deleted_at: null } });
      if (cash && !(await tx.journal_lines.count({ where: { account_id: cash.account_id } }))) {
        const a = await tx.accounts.findUniqueOrThrow({ where: { id: cash.account_id } });
        await tx.bank_accounts.update({ where: { id: cash.id }, data: { ...gone, name: `${cash.name} (deleted ${cash.id.slice(0, 8)})` } });
        await tx.accounts.update({ where: { id: a.id }, data: { ...gone, code: `${a.code}-${cash.id.slice(0, 8)}` } });
      }
      await tx.vehicles.update({ where: { id }, data: { ...gone, registration: `${v.registration}~${id.slice(0, 8)}` } });
      await audit(tx, me, 'delete', 'vehicle', id, `Deleted vehicle ${v.name}`);
      return { ok: true };
    });
  }

  @Allow('vehicles', 'edit') @Post(':id/documents')
  addDocument(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(documentInput)) b: z.infer<typeof documentInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const v = await this.load(tx, id);
      const d = await tx.vehicle_documents.create({ data: { ...b, expires_on: day(b.expires_on), vehicle_id: id, company_id: me.companyId, created_by: me.userId } });
      await audit(tx, me, 'update', 'vehicle', id, `Added ${b.kind} of ${v.name}, valid until ${b.expires_on}`);
      return d;
    });
  }
  @Allow('vehicles', 'edit') @Patch(':id/documents/:doc')
  editDocument(@Me() me: Ctx, @Param('id', Id) id: string, @Param('doc', Id) doc: string, @Body(new Zod(documentInput)) b: z.infer<typeof documentInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { count } = await tx.vehicle_documents.updateMany({ where: { id: doc, vehicle_id: id, deleted_at: null }, data: { ...b, expires_on: day(b.expires_on) } });
      if (!count) throw new NotFoundException('Document not found');
      await audit(tx, me, 'update', 'vehicle', id, `Changed ${b.kind}, valid until ${b.expires_on}`);
      return { ok: true };
    });
  }
  @Allow('vehicles', 'edit') @Delete(':id/documents/:doc')
  removeDocument(@Me() me: Ctx, @Param('id', Id) id: string, @Param('doc', Id) doc: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { count } = await tx.vehicle_documents.updateMany({ where: { id: doc, vehicle_id: id, deleted_at: null }, data: { deleted_at: new Date() } });
      if (!count) throw new NotFoundException('Document not found');
      await audit(tx, me, 'update', 'vehicle', id, 'Removed a document');
      return { ok: true };
    });
  }
}

const driverInput = z.strictObject({ name: text(120), phone: optionalText(40), user_id: z.uuid().nullish(), licence_number: optionalText(60), licence_expires_on: z.iso.date().nullish(), is_active: z.boolean().default(true) });
@Controller('drivers')
export class DriversController {
  constructor(private readonly db: Db) {}
  @Allow('vehicles', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(page.extend(active))) q: z.infer<typeof page> & { active?: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.driversWhereInput = { deleted_at: null, is_active: q.active ? q.active === 'true' : undefined, ...(q.q && { OR: [{ name: contains(q.q) }, { phone: contains(q.q) }, { licence_number: contains(q.q) }] }) };
      const rows = await tx.drivers.findMany({ where, orderBy: sorted<Prisma.driversOrderByWithRelationInput>(q.sort, columns('name', 'phone', 'licence_number', 'licence_expires_on'), [{ name: 'asc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { users: { select: { email: true } } } });
      return { total: await tx.drivers.count({ where }), rows: rows.map(({ users, ...d }) => ({ ...d, login: users?.email ?? null })) };
    });
  }
  private async load(tx: Tx, id: string) {
    const d = await tx.drivers.findFirst({ where: { id, deleted_at: null } });
    if (!d) throw new NotFoundException('Driver not found');
    return d;
  }
  @Allow('vehicles', 'view') @Get(':id') one(@Me() me: Ctx, @Param('id', Id) id: string) { return this.db.tenant(me.companyId, async (tx) => ({ ...(await this.load(tx, id)), history: await history(tx, 'driver', id) })); }
  @Allow('vehicles', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(driverInput)) b: z.infer<typeof driverInput>) { return this.save(me, null, b); }
  @Allow('vehicles', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(driverInput)) b: z.infer<typeof driverInput>) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, b: z.infer<typeof driverInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.load(tx, id) : null;
      if (b.user_id) {
        if (!(await tx.users.count({ where: { id: b.user_id, deleted_at: null, status: 'active' } }))) throw new BadRequestException('Choose a login');
        if (await tx.drivers.count({ where: { user_id: b.user_id, deleted_at: null, id: id ? { not: id } : undefined } })) throw new ConflictException({ message: 'Another driver uses this login', fields: [{ field: 'user_id', message: 'Another driver uses this login' }] });
      }
      if (!b.is_active && id && (await tx.trips.count({ where: { driver_id: id, status: { in: ['planned', 'in_progress'] }, deleted_at: null } }))) throw new ConflictException('This driver still has a trip that is not finished');
      // Consent belongs to the person who gave it, so another login starts without it.
      const data = { ...b, user_id: b.user_id ?? null, licence_expires_on: b.licence_expires_on ? day(b.licence_expires_on) : null, ...(before && (b.user_id ?? null) !== before.user_id && { tracking_consent_at: null }) };
      const d = before ? await tx.drivers.update({ where: { id: before.id }, data }) : await tx.drivers.create({ data: { ...data, company_id: me.companyId, created_by: me.userId } });
      await audit(tx, me, before ? 'update' : 'create', 'driver', d.id, `${before ? 'Changed' : 'Added'} driver ${d.name}`, { before, after: d });
      return d;
    });
  }
  @Allow('vehicles', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const d = await this.load(tx, id);
      if ((await tx.trips.count({ where: { driver_id: id, deleted_at: null } })) || (await tx.delivery_notes.count({ where: { driver_id: id } }))) throw new ConflictException('This driver has history. Make the driver inactive instead.');
      await tx.drivers.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'driver', id, `Deleted driver ${d.name}`);
      return { ok: true };
    });
  }
}

export const costFields = { kind: z.enum(['fuel', 'service', 'fine', 'other']), amount: positive, odometer_km: z.int().min(0).max(5_000_000).nullish(), litres: z.string().regex(/^\d{1,6}(\.\d{1,3})?$/, 'Enter the litres').nullish(), spent_on: z.iso.date().optional(), notes: optionalText(300) };
const costInput = z.strictObject({ vehicle_id: z.uuid('Choose a vehicle'), ...costFields, tax_amount: amount.default('0'), bank_account_id: z.uuid('Choose how it was paid') });
const costList = page.extend({ vehicle_id: z.uuid().optional(), kind: z.string().max(20).optional(), status: z.enum(['waiting', 'posted']).optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
type Cost = z.infer<typeof costInput>;
const KIND = { fuel: 'Fuel', service: 'Service', fine: 'Fine', other: 'Other cost' };

/** Fuel, service and fines. What a driver enters waits here until the office says how it was paid; then it is an expense in the books. */
@Controller('vehicle-expenses')
export class VehicleExpensesController {
  constructor(private readonly db: Db) {}
  @Allow('vehicles', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(costList)) q: z.infer<typeof costList>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.vehicle_expensesWhereInput = { deleted_at: null, vehicle_id: q.vehicle_id, kind: q.kind, spent_on: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined }, ...(q.status && { expense_id: q.status === 'waiting' ? null : { not: null } }), ...(q.q && { OR: [{ notes: contains(q.q) }, { vehicles: { name: contains(q.q) } }, { vehicles: { registration: contains(q.q) } }, { expenses: { number: contains(q.q) } }] }) };
      const rows = await tx.vehicle_expenses.findMany({ where, orderBy: sorted<Prisma.vehicle_expensesOrderByWithRelationInput>(q.sort, { ...columns('spent_on', 'kind', 'amount', 'odometer_km', 'litres'), vehicle: (d) => ({ vehicles: { name: d } }) }, [{ spent_on: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { vehicles: { select: { name: true, registration: true } }, expenses: { select: { number: true, bank_account_id: true, tax_amount: true } } } });
      const sum = await tx.vehicle_expenses.aggregate({ where, _sum: { amount: true } });
      return { total: await tx.vehicle_expenses.count({ where }), sum: sum._sum.amount ?? '0', rows: rows.map(({ vehicles, expenses, ...r }) => ({ ...r, vehicle: vehicles.name, registration: vehicles.registration, expense: expenses?.number ?? null, status: r.expense_id ? 'posted' : 'waiting', bank_account_id: expenses?.bank_account_id ?? null, tax_amount: expenses?.tax_amount ?? '0' })) };
    });
  }
  private async load(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT 1 FROM vehicle_expenses WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.vehicle_expenses.findFirst({ where: { id, deleted_at: null } });
    if (!c) throw new NotFoundException('Cost not found');
    return c;
  }
  @Allow('vehicles', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => { const c = await this.load(tx, id); const e = c.expense_id ? await tx.expenses.findUnique({ where: { id: c.expense_id }, select: { bank_account_id: true, tax_amount: true, number: true } }) : null; return { ...c, bank_account_id: e?.bank_account_id ?? null, tax_amount: e?.tax_amount ?? '0', expense: e?.number ?? null }; });
  }
  @Allow('vehicles', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(costInput)) b: Cost) { return this.save(me, null, b); }
  /** Also how a driver's entry is accepted. */
  @Allow('vehicles', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(costInput)) b: Cost) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, { tax_amount, bank_account_id, ...b }: Cost) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.load(tx, id) : null;
      const v = await tx.vehicles.findFirst({ where: { id: b.vehicle_id, deleted_at: null } });
      if (!v) throw new BadRequestException('Choose a vehicle');
      const spent_on = b.spent_on ? day(b.spent_on) : today((await settings(tx)).timezone);
      const account = (await tx.accounts.findFirstOrThrow({ where: { system_key: 'vehicle_expense' } })).id;
      const e = await postExpense(tx, me, before?.expense_id ?? null, { account_id: account, bank_account_id, amount: b.amount, tax_amount, expense_date: spent_on.toISOString().slice(0, 10), description: `${KIND[b.kind]}: ${v.name} (${v.registration})${b.notes ? `, ${b.notes}` : ''}`.slice(0, 500), vehicle_id: v.id });
      const data = { ...b, odometer_km: b.odometer_km ?? null, litres: b.litres ?? null, spent_on, expense_id: e.id };
      const c = before ? await tx.vehicle_expenses.update({ where: { id: before.id }, data }) : await tx.vehicle_expenses.create({ data: { ...data, company_id: me.companyId, created_by: me.userId } });
      await audit(tx, me, before ? 'update' : 'create', 'vehicle_expense', c.id, `${before ? (before.expense_id ? 'Changed' : 'Accepted') : 'Added'} ${b.kind} cost of ${v.name}`, { before, after: c });
      return { ...c, expense: e.number };
    });
  }
  @Allow('vehicles', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.load(tx, id);
      if (c.expense_id && (await tx.expenses.findUniqueOrThrow({ where: { id: c.expense_id } })).status === 'posted') await voidExpense(tx, me, c.expense_id, 'Vehicle cost deleted');
      await tx.vehicle_expenses.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'vehicle_expense', id, `Deleted a ${c.kind} cost`);
      return { ok: true };
    });
  }
}
