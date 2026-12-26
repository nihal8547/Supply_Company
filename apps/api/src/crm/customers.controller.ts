import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, CHOOSES, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { nextNumber } from '../common/numbers.js';
import { contains, visible, visibleCustomers } from '../common/scope.js';
import { credits } from '../accounts/settle.js';
import { Db, Prisma, type Tx } from '../db.js';

export const email = z.union([z.email().max(200), z.literal('').transform(() => null)]).nullish();
export const phone = z.union([z.string().trim().regex(/^\+?[\d\s()-]{6,20}$/, 'Enter a phone number'), z.literal('').transform(() => null)]).nullish();
export const customerFields = z.strictObject({
  code: z.string().trim().max(30).optional(), name: text(200), name_ar: optionalText(200), email, phone, whatsapp: phone, cr_number: optionalText(50), tax_number: optionalText(50),
  group_id: z.uuid().nullish(), price_list_id: z.uuid().nullish(), salesman_id: z.uuid().nullish(), branch_id: z.uuid().nullish(),
  payment_terms_days: z.int().min(0).max(365).default(0), credit_limit: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Enter an amount').default('0'),
  document_language: z.enum(['en', 'ar']).nullish(), notes: optionalText(2000), is_active: z.boolean().default(true),
  contacts: z.array(z.strictObject({ name: text(120), designation: optionalText(80), email, phone, whatsapp: phone, is_primary: z.boolean().default(false) })).max(20).default([]),
  addresses: z.array(z.strictObject({ label: text(60), line1: text(300), city: optionalText(80), latitude: z.number().min(-90).max(90).nullish(), longitude: z.number().min(-180).max(180).nullish(), is_default: z.boolean().default(false) })).max(20).default([]),
});
export type CustomerInput = z.infer<typeof customerFields>;

export async function saveCustomer(tx: Tx, me: Ctx, id: string | null, b: CustomerInput) {
  const { contacts, addresses, code, ...data } = b;
  if (data.salesman_id && !(await tx.users.findFirst({ where: { id: data.salesman_id, deleted_at: null } }))) throw new BadRequestException('Unknown salesman');
  let before = null;
  if (id) {
    before = await tx.customers.findFirst({ where: { id, AND: visibleCustomers(me) } });
    if (!before) throw new NotFoundException('Customer not found');
  }
  // Credit and prices are the manager's decision: people limited to their own customers cannot set them.
  if (me.ownRecordsOnly) {
    data.salesman_id = me.userId;
    data.credit_limit = before?.credit_limit.toString() ?? '0';
    data.payment_terms_days = before?.payment_terms_days ?? 0;
    data.price_list_id = before?.price_list_id ?? null;
    data.group_id = before?.group_id ?? null;
  }
  const c = id
    ? await tx.customers.update({ where: { id }, data: { ...data, ...(code && { code }) } })
    : await tx.customers.create({ data: { ...data, code: code || (await nextNumber(tx, 'customer')), company_id: me.companyId, created_by: me.userId } });
  const own = { company_id: me.companyId, customer_id: c.id };
  await tx.contacts.deleteMany({ where: { customer_id: c.id } });
  await tx.addresses.deleteMany({ where: { customer_id: c.id } });
  await tx.contacts.createMany({ data: contacts.map((x) => ({ ...own, ...x })) });
  await tx.addresses.createMany({ data: addresses.map((x) => ({ ...own, ...x })) });
  return { before, customer: c };
}

/** What the customer owes now, and what approved orders will add. */
export async function creditPosition(tx: Tx, customerId: string) {
  const [r] = await tx.$queryRaw<{ owed: Prisma.Decimal; ordered: Prisma.Decimal; overdue: Prisma.Decimal }[]>`
    SELECT (SELECT coalesce(sum((total - amount_paid) * exchange_rate), 0) FROM invoices WHERE customer_id = ${customerId}::uuid AND status = 'posted') AS owed,
      (SELECT coalesce(sum((total - amount_paid) * exchange_rate), 0) FROM invoices WHERE customer_id = ${customerId}::uuid AND status = 'posted' AND due_date < (now() AT TIME ZONE (SELECT timezone FROM company_settings))::date) AS overdue,
      (SELECT coalesce(sum(o.exchange_rate * i.line_total * (i.quantity - i.invoiced_quantity) / i.quantity), 0) FROM sales_orders o JOIN sales_order_items i ON i.sales_order_id = o.id
        WHERE o.customer_id = ${customerId}::uuid AND o.status IN ('approved','partially_delivered','delivered') AND o.deleted_at IS NULL) AS ordered`;
  // Advances and credit notes that were not used yet belong to the customer.
  const [left] = await credits(tx, 'customer', customerId);
  const unused = left?.amount ?? new Prisma.Decimal(0);
  return { ...r!, credits: unused, net: r!.owed.minus(unused) };
}

const customerList = page.extend({ active: z.enum(['true', 'false']).optional(), group_id: z.uuid().optional(), salesman_id: z.uuid().optional(), owing: z.enum(['true']).optional() });
@Controller('customers')
export class CustomersController {
  constructor(private readonly db: Db) {}

  @Allow('customers', 'view', CHOOSES.customer) @Get()
  list(@Me() me: Ctx, @Query(new Zod(customerList)) q: z.infer<typeof customerList>) {
    const filter = (tx: Tx): Prisma.customersWhereInput => ({
      AND: visibleCustomers(me), is_active: q.active ? q.active === 'true' : undefined, group_id: q.group_id, salesman_id: q.salesman_id,
      ...(q.q && { OR: [{ name: contains(q.q) }, { name_ar: contains(q.q) }, { code: contains(q.q) }, ...(me.permissions.has('customers:view') ? [{ phone: contains(q.q) }, { email: contains(q.q) }] : [])] }),
      ...(q.owing && { invoices: { some: { status: 'posted', amount_paid: { lt: tx.invoices.fields.total } } } }),
    });
    return this.db.tenant(me.companyId, async (tx) => {
      const where = filter(tx);
      if (!me.permissions.has('customers:view')) return { total: await tx.customers.count({ where }), rows: await tx.customers.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (q.page - 1) * q.size, take: q.size, select: { id: true, code: true, name: true, name_ar: true } }) };
      const rows = await tx.customers.findMany({ where, orderBy: sorted<Prisma.customersOrderByWithRelationInput>(q.sort, { ...columns('name', 'code', 'credit_limit', 'created_at'), salesman: (d) => ({ users: { name: d } }) }, [{ name: 'asc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { users: { select: { name: true } } } });
      const owed = await tx.invoices.groupBy({ by: ['customer_id'], where: { customer_id: { in: rows.map((r) => r.id) }, status: 'posted' }, _sum: { total: true, amount_paid: true } });
      const balance = new Map(owed.map((o) => [o.customer_id, (o._sum.total ?? new Prisma.Decimal(0)).minus(o._sum.amount_paid ?? 0)]));
      for (const c of await credits(tx, 'customer', rows.map((r) => r.id))) balance.set(c.party, (balance.get(c.party) ?? new Prisma.Decimal(0)).minus(c.amount));
      return { total: await tx.customers.count({ where }), rows: rows.map(({ users, ...c }) => ({ ...c, salesman: users?.name ?? null, balance: balance.get(c.id) ?? '0' })) };
    });
  }

  @Allow('customers', 'view', CHOOSES.customer) @Get('options')
  options(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => ({
      groups: await tx.customer_groups.findMany({ where: { deleted_at: null }, orderBy: { name: 'asc' }, select: { id: true, name: true, price_list_id: true } }),
      price_lists: await tx.price_lists.findMany({ where: { deleted_at: null }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      salesmen: await tx.users.findMany({ where: { deleted_at: null, status: 'active' }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      branches: await tx.branches.findMany({ where: { deleted_at: null }, select: { id: true, name: true } }),
      /** People limited to their own customers cannot set these. */
      locked: me.ownRecordsOnly,
    }));
  }

  @Allow('customers', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await tx.customers.findFirst({
        where: { id, AND: visibleCustomers(me) },
        include: { contacts: { orderBy: { created_at: 'asc' } }, addresses: { orderBy: { created_at: 'asc' } }, users: { select: { name: true } }, customer_groups: { select: { name: true } }, price_lists: { select: { name: true } } },
      });
      if (!c) throw new NotFoundException('Customer not found');
      const { users, customer_groups, price_lists, ...rest } = c;
      const credit = await creditPosition(tx, id);
      return { ...rest, salesman: users?.name ?? null, group: customer_groups?.name ?? null, price_list: price_lists?.name ?? null, credit: { ...credit, left: c.credit_limit.gt(0) ? c.credit_limit.minus(credit.net).minus(credit.ordered) : null } };
    });
  }

  /** Every invoice and payment in date order, with a running balance. */
  @Allow('invoices', 'view') @Get(':id/statement')
  statement(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(z.strictObject({ from: z.iso.date().optional(), to: z.iso.date().optional() }))) q: { from?: string; to?: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (!(await tx.customers.findFirst({ where: { id, AND: visibleCustomers(me) } }))) throw new NotFoundException('Customer not found');
      const from = q.from ?? '1900-01-01';
      const to = q.to ?? '2999-12-31';
      const rows = await tx.$queryRaw<{ date: Date; kind: string; number: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[]>`
        SELECT * FROM (
          SELECT doc_date AS date, 'invoice' AS kind, number, total AS debit, 0::numeric AS credit FROM invoices WHERE customer_id = ${id}::uuid AND status = 'posted'
          UNION ALL SELECT payment_date, 'payment', number, 0, amount FROM payments_received WHERE customer_id = ${id}::uuid AND status = 'posted'
          UNION ALL SELECT doc_date, 'credit_note', number, 0, total FROM credit_notes WHERE customer_id = ${id}::uuid AND status = 'posted'
          UNION ALL SELECT refund_date, 'refund', number, amount, 0 FROM refunds WHERE customer_id = ${id}::uuid AND status = 'posted') t
        WHERE date <= ${to}::date ORDER BY date, kind, number`;
      let balance = new Prisma.Decimal(0);
      let opening = balance;
      const lines = [];
      for (const r of rows) {
        balance = balance.plus(r.debit).minus(r.credit);
        if (r.date < new Date(from)) opening = balance;
        else lines.push({ ...r, balance });
      }
      return { opening, closing: balance, lines };
    });
  }

  @Allow('customers', 'create') @Post()
  create(@Me() me: Ctx, @Body(new Zod(customerFields)) b: CustomerInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { customer } = await saveCustomer(tx, me, null, b);
      await audit(tx, me, 'create', 'customer', customer.id, `Added customer ${customer.name}`, { after: customer });
      return customer;
    });
  }
  @Allow('customers', 'edit') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(customerFields)) b: CustomerInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { before, customer } = await saveCustomer(tx, me, id, b);
      await audit(tx, me, 'update', 'customer', id, `Changed customer ${customer.name}`, { before, after: customer });
      return customer;
    });
  }
  @Allow('customers', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await tx.customers.findFirst({ where: { id, AND: visibleCustomers(me) } });
      if (!c) throw new NotFoundException('Customer not found');
      if (await customerUsed(tx, id)) throw new ConflictException('This customer has documents. Make them inactive instead.');
      await tx.customers.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'customer', id, `Deleted customer ${c.name}`);
      return { ok: true };
    });
  }
  @Allow('customers', 'create') @Post('groups')
  addGroup(@Me() me: Ctx, @Body(new Zod(z.strictObject({ name: text(100), price_list_id: z.uuid().nullish() }))) b: { name: string; price_list_id?: string | null }) {
    if (me.ownRecordsOnly) throw new BadRequestException('Only a manager can add groups');
    return this.db.tenant(me.companyId, (tx) => tx.customer_groups.create({ data: { ...b, company_id: me.companyId, created_by: me.userId } }));
  }
}
export async function customerUsed(tx: Tx, id: string) {
  const [r] = await tx.$queryRaw<{ used: boolean }[]>`SELECT EXISTS (SELECT 1 FROM quotations WHERE customer_id = ${id}::uuid) OR EXISTS (SELECT 1 FROM sales_orders WHERE customer_id = ${id}::uuid)
    OR EXISTS (SELECT 1 FROM invoices WHERE customer_id = ${id}::uuid) OR EXISTS (SELECT 1 FROM enquiries WHERE customer_id = ${id}::uuid) OR EXISTS (SELECT 1 FROM payments_received WHERE customer_id = ${id}::uuid) OR EXISTS (SELECT 1 FROM credit_notes WHERE customer_id = ${id}::uuid) OR EXISTS (SELECT 1 FROM delivery_notes WHERE customer_id = ${id}::uuid) AS used`;
  return !!r?.used;
}
