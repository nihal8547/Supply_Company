import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, CHOOSES, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { nextNumber } from '../common/numbers.js';
import { contains, hideCost } from '../common/scope.js';
import { email, phone } from '../crm/customers.controller.js';
import { credits } from '../accounts/settle.js';
import { periodInput, statement, statementDoc } from '../accounts/statement.js';
import { sendPdf } from '../sales/pdf.js';
import { Db, Prisma, type Tx } from '../db.js';
import { keepRate, moneyOf, rate } from './fx.js';
import { settings } from '../common/links.js';
import { today } from '../common/scope.js';
import { price, quantity } from '../items/items.controller.js';

export const supplierFields = z.strictObject({
  code: z.string().trim().max(30).optional(), name: text(200), email, phone, whatsapp: phone, cr_number: optionalText(50), tax_number: optionalText(50), address: optionalText(500), group_name: optionalText(100),
  payment_terms_days: z.int().min(0).max(365).default(0), lead_time_days: z.int().min(0).max(365).default(0), notes: optionalText(2000), is_active: z.boolean().default(true),
  /** Empty: the company's own currency. The rate is what one unit is worth today. */
  currency: z.string().trim().toUpperCase().length(3, 'Choose a currency').nullish(), exchange_rate: rate.nullish(),
  contacts: z.array(z.strictObject({ name: text(120), designation: optionalText(80), email, phone, whatsapp: phone, is_primary: z.boolean().default(false) })).max(20).default([]),
  /** What this supplier sells, priced per base unit. One supplier per item can be the preferred one. */
  items: z.array(z.strictObject({ item_id: z.uuid(), supplier_code: optionalText(60), price: price.nullish(), min_quantity: quantity.refine((v) => Number(v) > 0, 'Must be more than 0').default('1'), is_preferred: z.boolean().default(false) })).max(2000).default([]),
});
type Input = z.infer<typeof supplierFields>;
const listQuery = page.extend({ active: z.enum(['true', 'false']).optional(), item_id: z.uuid().optional() });

export async function saveSupplier(tx: Tx, me: Ctx, id: string | null, { contacts, items, code, exchange_rate, currency, ...data }: Input) {
  const before = id ? await tx.suppliers.findFirst({ where: { id, deleted_at: null } }) : null;
  if (id && !before) throw new NotFoundException('Supplier not found');
  if (new Set(items.map((i) => i.item_id)).size !== items.length) throw new BadRequestException('An item is listed twice');
  const home = await settings(tx);
  // Left out, as in an import: it stays as it was.
  const own_currency = currency === undefined ? (before?.currency ?? null) : currency === home.currency ? null : currency;
  if (own_currency && !(await tx.currencies.count({ where: { code: own_currency } }))) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'currency', message: 'This currency is not known' }] });
  if (before && (before.currency ?? home.currency) !== (own_currency ?? home.currency) && (await supplierUsed(tx, before.id))) throw new ConflictException({ message: 'The currency cannot change once there are documents. Add the supplier again in the other currency.', fields: [{ field: 'currency', message: 'Already used' }] });
  if (own_currency && exchange_rate) await keepRate(tx, me, own_currency, today(home.timezone), exchange_rate);
  if (own_currency && !(await moneyOf(tx, { currency: own_currency }, home)).exchange_rate) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'exchange_rate', message: `Enter what 1 ${own_currency} is worth in ${home.currency}` }] });
  const s = id
    ? await tx.suppliers.update({ where: { id }, data: { ...data, currency: own_currency, ...(code && { code }) } })
    : await tx.suppliers.create({ data: { ...data, currency: own_currency, code: code || (await nextNumber(tx, 'supplier')), company_id: me.companyId, created_by: me.userId } });
  const own = { company_id: me.companyId, created_by: me.userId, supplier_id: s.id };
  await tx.contacts.deleteMany({ where: { supplier_id: s.id } });
  await tx.contacts.createMany({ data: contacts.map((c) => ({ ...own, ...c })) });
  await tx.supplier_items.deleteMany({ where: { supplier_id: s.id } });
  const preferred = items.filter((i) => i.is_preferred).map((i) => i.item_id);
  await tx.supplier_items.updateMany({ where: { item_id: { in: preferred } }, data: { is_preferred: false } });
  await tx.supplier_items.createMany({ data: items.map((i) => ({ ...own, ...i })) });
  return { before, supplier: s };
}
export async function supplierUsed(tx: Tx, id: string) {
  const where = { where: { supplier_id: id } };
  return !!((await tx.purchase_orders.count(where)) || (await tx.goods_receipts.count(where)) || (await tx.bills.count(where)) || (await tx.payments_made.count(where)) || (await tx.expenses.count(where)));
}

@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly db: Db) {}
  @Allow('suppliers', 'view', CHOOSES.supplier) @Get()
  list(@Me() me: Ctx, @Query(new Zod(listQuery)) q: z.infer<typeof listQuery>) {
    const where: Prisma.suppliersWhereInput = {
      deleted_at: null, is_active: q.active ? q.active === 'true' : undefined, ...(q.item_id && { supplier_items: { some: { item_id: q.item_id } } }),
      ...(q.q && { OR: [{ name: contains(q.q) }, { code: contains(q.q) }, ...(me.permissions.has('suppliers:view') ? [{ phone: contains(q.q) }, { email: contains(q.q) }] : [])] }),
    };
    return this.db.tenant(me.companyId, async (tx) => {
      if (!me.permissions.has('suppliers:view')) return { total: await tx.suppliers.count({ where }), rows: await tx.suppliers.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (q.page - 1) * q.size, take: q.size, select: { id: true, code: true, name: true } }) };
      const rows = await tx.suppliers.findMany({ where, orderBy: sorted<Prisma.suppliersOrderByWithRelationInput>(q.sort, columns('name', 'code', 'group_name', 'lead_time_days', 'payment_terms_days'), [{ name: 'asc' }]), skip: (q.page - 1) * q.size, take: q.size });
      const owed = await tx.bills.groupBy({ by: ['supplier_id'], where: { supplier_id: { in: rows.map((r) => r.id) }, status: 'posted' }, _sum: { total: true, amount_paid: true } });
      const balance = new Map(owed.map((o) => [o.supplier_id, (o._sum.total ?? new Prisma.Decimal(0)).minus(o._sum.amount_paid ?? 0)]));
      for (const c of await credits(tx, 'supplier', rows.map((r) => r.id))) balance.set(c.party, (balance.get(c.party) ?? new Prisma.Decimal(0)).minus(c.amount));
      return { total: await tx.suppliers.count({ where }), rows: rows.map((r) => ({ ...r, balance: balance.get(r.id) ?? '0' })) };
    });
  }
  @Allow('suppliers', 'view') @Get('currencies')
  currencies(@Me() me: Ctx) { return this.db.tenant(me.companyId, (tx) => tx.currencies.findMany({ orderBy: { code: 'asc' }, select: { code: true, name: true } })); }
  @Allow('suppliers', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await tx.suppliers.findFirst({ where: { id, deleted_at: null }, include: { contacts: { orderBy: { created_at: 'asc' } }, supplier_items: { orderBy: { items: { name: 'asc' } }, include: { items: { select: { name: true, sku: true, units: { select: { symbol: true } } } } } } } });
      if (!s) throw new NotFoundException('Supplier not found');
      const { supplier_items, ...rest } = s;
      const owed = await tx.bills.aggregate({ where: { supplier_id: id, status: 'posted' }, _sum: { total: true, amount_paid: true } });
      const unused = (await credits(tx, 'supplier', id))[0]?.amount ?? new Prisma.Decimal(0);
      return hideCost(me, {
        ...rest, ...(await moneyOf(tx, s, await settings(tx))), unused, balance: (owed._sum.total ?? new Prisma.Decimal(0)).minus(owed._sum.amount_paid ?? 0).minus(unused),
        items: supplier_items.map(({ items, price: p, ...i }) => ({ ...i, ...(me.canSeeCost && { price: p }), name: items.name, sku: items.sku, unit: items.units.symbol })),
      });
    });
  }
  /** Every bill and payment in date order, with what is owed after each. */
  @Allow('bills', 'view') @Get(':id/statement')
  statement(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(periodInput)) q: z.infer<typeof periodInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (!(await tx.suppliers.count({ where: { id, deleted_at: null } }))) throw new NotFoundException('Supplier not found');
      return statement(tx, 'supplier', id, q);
    });
  }
  @Allow('bills', 'view') @Get(':id/statement/pdf')
  statementPdf(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(periodInput.extend({ lang: z.enum(['en', 'ar']).optional() }))) q: z.infer<typeof periodInput> & { lang?: 'en' | 'ar' }, @Res() res: Response) {
    return sendPdf(this.db, me, res, 'statement', q.lang, (tx) => statementDoc(tx, me, 'supplier', id, q));
  }
  @Allow('suppliers', 'create') @Post()
  create(@Me() me: Ctx, @Body(new Zod(supplierFields)) b: Input) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { supplier: s } = await saveSupplier(tx, me, null, b);
      await audit(tx, me, 'create', 'supplier', s.id, `Added supplier ${s.name}`, { after: s });
      return s;
    });
  }
  @Allow('suppliers', 'edit') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(supplierFields)) b: Input) {
    if (!me.canSeeCost) throw new BadRequestException('Editing suppliers needs permission to see cost prices');
    return this.db.tenant(me.companyId, async (tx) => {
      const { before, supplier: s } = await saveSupplier(tx, me, id, b);
      await audit(tx, me, 'update', 'supplier', id, `Changed supplier ${s.name}`, { before, after: s });
      return s;
    });
  }
  @Allow('suppliers', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await tx.suppliers.findFirst({ where: { id, deleted_at: null } });
      if (!s) throw new NotFoundException('Supplier not found');
      if (await supplierUsed(tx, id)) throw new ConflictException('This supplier has documents. Make them inactive instead.');
      await tx.suppliers.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'supplier', id, `Deleted supplier ${s.name}`);
      return { ok: true };
    });
  }
}
