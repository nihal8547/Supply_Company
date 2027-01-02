import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { nextNumber } from '../common/numbers.js';
import { addDays, contains, day, inBranch, visible, visibleChats, visibleCustomers } from '../common/scope.js';
import { Db, Prisma } from '../db.js';
import { stockRows } from '../inventory/stock.controller.js';
import { expiring } from '../fleet/vehicles.controller.js';
import { quantity } from '../items/items.controller.js';

const STATUSES = ['new', 'in_progress', 'quoted', 'won', 'lost'] as const;
const enquiry = z.strictObject({
  customer_id: z.uuid().nullish(), contact_name: optionalText(120), contact_phone: optionalText(40), contact_email: z.union([z.email(), z.literal('').transform(() => null)]).nullish(), source: z.enum(['manual', 'whatsapp', 'email', 'website', 'phone', 'walk_in']).default('manual'),
  assigned_to: z.uuid().nullish(), subject: text(200), notes: optionalText(5000),
  items: z.array(z.strictObject({ item_id: z.uuid().nullish(), unit_id: z.uuid().nullish(), description: text(500), quantity: quantity.refine((v) => Number(v) > 0, 'Must be more than 0') })).max(200).default([]),
});
type EnquiryInput = z.infer<typeof enquiry>;
const enquiryList = page.extend({ status: z.enum(STATUSES).optional(), source: z.string().max(30).optional(), assigned_to: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
const setStatus = z.strictObject({ status: z.enum(STATUSES), lost_reason: optionalText(500) });

@Controller('enquiries')
export class EnquiriesController {
  constructor(private readonly db: Db) {}
  private where = (me: Ctx) => visible(me, 'assigned_to', false);
  private found = (me: Ctx, q: z.infer<typeof enquiryList>): Prisma.enquiriesWhereInput => ({ AND: this.where(me), status: q.status, source: q.source, assigned_to: q.assigned_to, created_at: { gte: q.from ? new Date(q.from) : undefined, lt: q.to ? addDays(new Date(q.to), 1) : undefined }, ...(q.q && { OR: [{ number: contains(q.q) }, { subject: contains(q.q) }, { contact_name: contains(q.q) }, { customers: { name: contains(q.q) } }] }) });

  /** The same enquiries as columns, one for each step, with the newest of each. */
  @Allow('enquiries', 'view') @Get('board')
  board(@Me() me: Ctx, @Query(new Zod(enquiryList)) q: z.infer<typeof enquiryList>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const counts = await tx.enquiries.groupBy({ by: ['status'], where: this.found(me, q), _count: true });
      const columns = [];
      for (const status of q.status ? [q.status] : STATUSES) {
        const rows = await tx.enquiries.findMany({ where: { AND: [this.found(me, q), { status }] }, orderBy: [{ created_at: 'desc' }, { id: 'asc' }], take: 50, select: { id: true, number: true, subject: true, contact_name: true, source: true, status: true, created_at: true, customers: { select: { name: true } }, users: { select: { name: true } }, _count: { select: { enquiry_items: true } } } });
        columns.push({ status, total: counts.find((c) => c.status === status)?._count ?? 0, rows: rows.map(({ customers, users, _count, ...e }) => ({ ...e, customer: customers?.name ?? null, assignee: users?.name ?? null, items: _count.enquiry_items })) });
      }
      return { columns };
    });
  }
  @Allow('enquiries', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(enquiryList)) q: z.infer<typeof enquiryList>) {
    const where = this.found(me, q);
    return this.db.tenant(me.companyId, async (tx) => ({
      total: await tx.enquiries.count({ where }),
      rows: (await tx.enquiries.findMany({ where, orderBy: sorted<Prisma.enquiriesOrderByWithRelationInput>(q.sort, { ...columns('number', 'subject', 'status', 'source', 'created_at'), assignee: (d) => ({ users: { name: d } }) }, [{ created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { customers: { select: { name: true } }, users: { select: { name: true } } } })).map(({ customers, users, ...e }) => ({ ...e, customer: customers?.name ?? null, assignee: users?.name ?? null })),
    }));
  }
  @Allow('enquiries', 'view') @Get('assignees')
  assignees(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, (tx) => tx.users.findMany({ where: { deleted_at: null, status: 'active', ...(me.ownRecordsOnly && { id: me.userId }) }, orderBy: { name: 'asc' }, select: { id: true, name: true } }));
  }
  @Allow('enquiries', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const e = await tx.enquiries.findFirst({ where: { id, AND: this.where(me) }, include: { customers: { select: { id: true, name: true } }, users: { select: { name: true } }, enquiry_items: { orderBy: { line_no: 'asc' }, include: { items: { select: { name: true, sku: true } }, units: { select: { symbol: true } } } } } });
      if (!e) throw new NotFoundException('Enquiry not found');
      const { customers, users, enquiry_items, ...rest } = e;
      const links = await tx.document_links.findMany({ where: { from_type: 'enquiry', from_id: id, to_type: 'quotation' } });
      const quotations = me.permissions.has('quotations:view') ? await tx.quotations.findMany({ where: { id: { in: links.map((l) => l.to_id) }, AND: visible(me) as Prisma.quotationsWhereInput[] }, select: { id: true, number: true, status: true } }) : [];
      const chat = me.permissions.has('inbox:view') ? await tx.conversations.findFirst({ where: { AND: [{ enquiry_id: id }, visibleChats(me)] }, select: { id: true } }) : null;
      return { ...rest, customer: customers, assignee: users?.name ?? null, chat_id: chat?.id ?? null, items: enquiry_items.map(({ items, units, ...i }) => ({ ...i, item: items, unit: units?.symbol ?? null })), quotations };
    });
  }
  @Allow('enquiries', 'create') @Post()
  create(@Me() me: Ctx, @Body(new Zod(enquiry)) b: EnquiryInput) { return this.save(me, null, b); }
  @Allow('enquiries', 'edit') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(enquiry)) b: EnquiryInput) { return this.save(me, id, b); }

  private save(me: Ctx, id: string | null, { items, ...data }: EnquiryInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (id && !(await tx.enquiries.findFirst({ where: { id, AND: this.where(me) } }))) throw new NotFoundException('Enquiry not found');
      if (data.customer_id && !(await tx.customers.findFirst({ where: { id: data.customer_id, AND: visibleCustomers(me) } }))) throw new BadRequestException('Unknown customer');
      if (!data.customer_id && !data.contact_name) throw new BadRequestException({ message: 'Choose a customer or write who asked', fields: [{ field: 'contact_name', message: 'Choose a customer or write who asked' }] });
      if (me.ownRecordsOnly || (!id && !data.assigned_to)) data.assigned_to = me.userId;
      const e = id ? await tx.enquiries.update({ where: { id }, data }) : await tx.enquiries.create({ data: { ...data, number: await nextNumber(tx, 'enquiry'), company_id: me.companyId, created_by: me.userId, ai_generated: !!me.ai } });
      await tx.enquiry_items.deleteMany({ where: { enquiry_id: e.id } });
      await tx.enquiry_items.createMany({ data: items.map((i, n) => ({ ...i, line_no: n + 1, enquiry_id: e.id, company_id: me.companyId })) });
      await audit(tx, me, id ? 'update' : 'create', 'enquiry', e.id, `${id ? 'Changed' : 'Added'} enquiry ${e.number}`);
      return e;
    });
  }
  @Allow('enquiries', 'edit') @Post(':id/status')
  status(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(setStatus)) b: z.infer<typeof setStatus>) {
    if (b.status === 'lost' && !b.lost_reason) throw new BadRequestException({ message: 'Say why it was lost', fields: [{ field: 'lost_reason', message: 'Say why it was lost' }] });
    return this.db.tenant(me.companyId, async (tx) => {
      const e = await tx.enquiries.findFirst({ where: { id, AND: this.where(me) } });
      if (!e) throw new NotFoundException('Enquiry not found');
      await tx.enquiries.update({ where: { id }, data: b });
      await audit(tx, me, 'status', 'enquiry', id, `Enquiry ${e.number}: ${e.status} → ${b.status}${b.lost_reason ? ` (${b.lost_reason})` : ''}`);
      return { ok: true };
    });
  }
  @Allow('enquiries', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const e = await tx.enquiries.findFirst({ where: { id, AND: this.where(me) } });
      if (!e) throw new NotFoundException('Enquiry not found');
      if (await tx.document_links.count({ where: { from_type: 'enquiry', from_id: id } })) throw new ConflictException('This enquiry has a quotation. Mark it lost instead.');
      await tx.enquiries.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'enquiry', id, `Deleted enquiry ${e.number}`);
      return { ok: true };
    });
  }
}

const followUp = z.strictObject({ customer_id: z.uuid(), quotation_id: z.uuid().nullish(), due_at: z.iso.datetime({ offset: true }), /** The day the customer said they would pay. */ promised_on: z.iso.date().nullish(), notes: optionalText(1000) });
const followList = page.extend({ state: z.enum(['open', 'done']).default('open') });
@Controller('follow-ups')
export class FollowUpsController {
  constructor(private readonly db: Db) {}
  private where = (me: Ctx): Prisma.follow_upsWhereInput => ({ deleted_at: null, ...(me.ownRecordsOnly && { OR: [{ created_by: me.userId }, { customers: { OR: [{ salesman_id: me.userId }, { created_by: me.userId }] } }] }) });
  @Allow('follow_ups', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(followList)) q: z.infer<typeof followList>) {
    const where: Prisma.follow_upsWhereInput = { AND: [this.where(me)], status: q.state === 'open' ? { in: ['scheduled', 'sent'] } : { in: ['stopped', 'done'] }, ...(q.q && { customers: { name: contains(q.q) } }) };
    return this.db.tenant(me.companyId, async (tx) => ({
      total: await tx.follow_ups.count({ where }),
      rows: (await tx.follow_ups.findMany({ where, orderBy: sorted<Prisma.follow_upsOrderByWithRelationInput>(q.sort, { ...columns('due_at', 'attempt', 'status'), customer: (d) => ({ customers: { name: d } }) }, [{ due_at: q.state === 'open' ? 'asc' : 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { customers: { select: { name: true, phone: true } }, quotations: { select: { number: true, status: true, total: true } } } })).map(({ customers, quotations, ...f }) => ({ ...f, customer: customers.name, phone: customers.phone, quotation: quotations })),
    }));
  }
  @Allow('follow_ups', 'create') @Post()
  create(@Me() me: Ctx, @Body(new Zod(followUp)) b: z.infer<typeof followUp>) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (!(await tx.customers.findFirst({ where: { id: b.customer_id, AND: visibleCustomers(me) } }))) throw new BadRequestException('Unknown customer');
      if (b.quotation_id && !(await tx.quotations.findFirst({ where: { id: b.quotation_id, customer_id: b.customer_id, AND: visible(me) as Prisma.quotationsWhereInput[] } }))) throw new BadRequestException('Unknown quotation');
      const attempt = b.quotation_id ? (await tx.follow_ups.count({ where: { quotation_id: b.quotation_id } })) + 1 : 1;
      const f = await tx.follow_ups.create({ data: { ...b, due_at: new Date(b.due_at), promised_on: b.promised_on ? day(b.promised_on) : null, attempt, company_id: me.companyId, created_by: me.userId } });
      await audit(tx, me, 'create', 'follow_up', f.id, 'Planned a follow-up');
      return f;
    });
  }
  @Allow('follow_ups', 'edit') @Post(':id/done')
  done(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ notes: optionalText(1000) }))) b: { notes: string | null }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const f = await tx.follow_ups.findFirst({ where: { id, AND: [this.where(me)] } });
      if (!f) throw new NotFoundException('Follow-up not found');
      await tx.follow_ups.update({ where: { id }, data: { status: 'done', notes: b.notes ?? f.notes } });
      await audit(tx, me, 'status', 'follow_up', id, 'Finished a follow-up');
      return { ok: true };
    });
  }
}

const task = z.strictObject({ title: text(200), notes: optionalText(2000), due_at: z.iso.datetime({ offset: true }).nullish(), assigned_to: z.uuid().nullish(), status: z.enum(['open', 'done', 'cancelled']).default('open') });
const taskList = page.extend({ status: z.enum(['open', 'done', 'cancelled']).default('open'), mine: z.enum(['true', 'false']).default('false') });
@Controller('tasks')
export class TasksController {
  constructor(private readonly db: Db) {}
  private where = (me: Ctx) => visible(me, 'assigned_to', false);
  @Allow('tasks', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(taskList)) q: z.infer<typeof taskList>) {
    const where: Prisma.tasksWhereInput = { AND: this.where(me), status: q.status, assigned_to: q.mine === 'true' ? me.userId : undefined, ...(q.q && { title: contains(q.q) }) };
    return this.db.tenant(me.companyId, async (tx) => ({
      total: await tx.tasks.count({ where }),
      rows: (await tx.tasks.findMany({ where, orderBy: sorted<Prisma.tasksOrderByWithRelationInput>(q.sort, { ...columns('title', 'created_at'), due_at: (d) => ({ due_at: { sort: d, nulls: 'last' } }), assignee: (d) => ({ users: { name: d } }) }, [{ due_at: { sort: 'asc', nulls: 'last' } }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { users: { select: { name: true } } } })).map(({ users, ...t }) => ({ ...t, assignee: users?.name ?? null })),
      assignees: await tx.users.findMany({ where: { deleted_at: null, status: 'active' }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    }));
  }
  @Allow('tasks', 'create') @Post()
  create(@Me() me: Ctx, @Body(new Zod(task)) b: z.infer<typeof task>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const t = await tx.tasks.create({ data: { ...b, assigned_to: b.assigned_to ?? me.userId, company_id: me.companyId, created_by: me.userId } });
      await audit(tx, me, 'create', 'task', t.id, `Added task ${t.title}`);
      return t;
    });
  }
  @Allow('tasks', 'edit') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(task.partial())) b: Partial<z.infer<typeof task>>) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (!(await tx.tasks.findFirst({ where: { id, AND: this.where(me) } }))) throw new NotFoundException('Task not found');
      const t = await tx.tasks.update({ where: { id }, data: b });
      await audit(tx, me, 'update', 'task', id, `Changed task ${t.title}`);
      return t;
    });
  }
  @Allow('tasks', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (!(await tx.tasks.findFirst({ where: { id, AND: this.where(me) } }))) throw new NotFoundException('Task not found');
      const t = await tx.tasks.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'task', id, `Deleted task ${t.title}`);
      return { ok: true };
    });
  }
}

/** Numbers for the dashboard. Each appears only when its module is on and the role may see it. */
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly db: Db) {}
  @Allow('dashboard', 'view') @Get()
  get(@Me() me: Ctx) {
    const can = (m: string) => me.permissions.has(`${m}:view`);
    return this.db.tenant(me.companyId, async (tx) => {
      const { timezone } = await tx.company_settings.findFirstOrThrow();
      const today = day(new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date()));
      const seen = visible(me);
      const result: Record<string, unknown> = {};
      if (can('invoices')) {
        const posted = { AND: seen as Prisma.invoicesWhereInput[], status: 'posted' };
        const sum = async (where: Prisma.invoicesWhereInput) => { const r = await tx.invoices.aggregate({ where, _sum: { total: true, amount_paid: true }, _count: true }); return { count: r._count, total: r._sum.total ?? '0', open: (r._sum.total ?? new Prisma.Decimal(0)).minus(r._sum.amount_paid ?? 0) }; };
        result.receivable = await sum({ ...posted, amount_paid: { lt: tx.invoices.fields.total } });
        result.overdue = await sum({ ...posted, due_date: { lt: today }, amount_paid: { lt: tx.invoices.fields.total } });
        const [all, late] = [result.receivable, result.overdue] as { open: Prisma.Decimal }[];
        result.current = { open: all!.open.minus(late!.open), late_percent: all!.open.gt(0) ? late!.open.div(all!.open).mul(100).toDecimalPlaces(1) : 0 };
        result.sales_today = await sum({ ...posted, is_opening: false, doc_date: today });
        result.sales_month = await sum({ ...posted, is_opening: false, doc_date: { gte: new Date(`${today.toISOString().slice(0, 7)}-01`) } });
      }
      if (can('enquiries')) result.enquiries = await tx.enquiries.count({ where: { AND: visible(me, 'assigned_to', false), status: { in: ['new', 'in_progress'] } } });
      if (can('quotations')) result.quotations = await tx.quotations.count({ where: { AND: seen as Prisma.quotationsWhereInput[], status: { in: ['approved', 'sent'] } } });
      if (can('sales_orders')) result.sales_orders = await tx.sales_orders.count({ where: { AND: seen as Prisma.sales_ordersWhereInput[], status: { in: ['approved', 'partially_delivered', 'delivered'] } } });
      const own = visible(me, null);
      if (can('purchase_orders')) result.purchase_orders = await tx.purchase_orders.count({ where: { AND: own, status: { in: ['approved', 'sent', 'partially_received'] } } });
      if (can('bills')) { const r = await tx.bills.aggregate({ where: { AND: own, status: 'posted', amount_paid: { lt: tx.bills.fields.total } }, _sum: { total: true, amount_paid: true } }); result.payable = (r._sum.total ?? new Prisma.Decimal(0)).minus(r._sum.amount_paid ?? 0); }
      if (can('payments_received')) result.to_confirm = await tx.payments_received.count({ where: { status: 'draft', deleted_at: null, ...(me.ownRecordsOnly && { OR: [{ created_by: me.userId }, { customers: { salesman_id: me.userId } }] }) } });
      if (can('cheques')) result.cheques_due = await tx.cheques.count({ where: { status: { in: ['pending', 'deposited'] }, due_on: { lte: addDays(today, 7) }, deleted_at: null, OR: [{ payments_received: { some: { status: 'posted' } } }, { payments_made: { some: { status: 'posted' } } }] } });
      if (can('banking')) { const [m] = await tx.$queryRaw<{ v: Prisma.Decimal }[]>`SELECT coalesce(sum(l.debit - l.credit), 0) AS v FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN bank_accounts b ON b.account_id = l.account_id AND b.deleted_at IS NULL WHERE j.status = 'posted'`; result.money = m!.v; }
      if (can('delivery_notes')) result.deliveries = await tx.delivery_notes.count({ where: { AND: visible(me, null, false), ...inBranch(me), status: { in: ['draft', 'dispatched'] } } });
      if (can('stock')) { const low = await stockRows(tx, me, { page: 1, size: 5, show: 'low' }); result.low_stock = { count: low.total, items: low.rows.map((r) => ({ id: r.id, name: r.name, unit: r.unit, on_hand: r.on_hand })) }; }
      if (can('batches')) result.expiring = await tx.batches.count({ where: { expires_on: { lte: addDays(today, 30) }, stock_balances: { some: { quantity: { gt: 0 }, ...inBranch(me) } } } });
      if (can('vehicles')) result.papers = (await expiring(tx, 30)).slice(0, 6);
      if (can('tasks')) result.tasks = await tx.tasks.findMany({ where: { assigned_to: me.userId, status: 'open', deleted_at: null }, orderBy: { due_at: { sort: 'asc', nulls: 'last' } }, take: 6, select: { id: true, title: true, due_at: true } });
      result.set_up = (await tx.items.count()) > 0 && (await tx.customers.count()) > 0;
      return result;
    });
  }
}
