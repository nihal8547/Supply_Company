import { Controller, ForbiddenException, Get, NotFoundException, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Me, Member, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { visible } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';

const LIMIT = 20_000;
type Rows = Record<string, unknown>[];
const documents = (rows: { customers: { name: string } }[]) => rows.map(({ customers, ...r }: any) => ({ number: r.number, date: r.doc_date, customer: customers.name, status: r.status, ...(r.due_date && { due_date: r.due_date }), currency: r.currency, subtotal: r.subtotal, discount: r.discount_total, tax: r.tax_total, total: r.total, ...(r.amount_paid !== undefined && { paid: r.amount_paid }) }));
const KINDS: Record<string, (tx: Tx, me: Ctx) => Promise<Rows>> = {
  // Same column names as the import, so an exported file can be changed and imported again.
  items: async (tx, me) =>
    (await tx.items.findMany({ where: { deleted_at: null }, orderBy: { name: 'asc' }, take: LIMIT, include: { categories: true, units: true, item_barcodes: true } })).map((i) => ({
      sku: i.sku, name: i.name, name_ar: i.name_ar, category: i.categories?.name, unit: i.units.name, selling_price: i.selling_price, ...(me.canSeeCost && { purchase_price: i.purchase_price }), barcode: i.item_barcodes[0]?.barcode, track_expiry: i.track_expiry ? 'yes' : 'no', reorder_level: i.reorder_level, active: i.is_active ? 'yes' : 'no',
    })),
  customers: async (tx, me) =>
    (await tx.customers.findMany({ where: { AND: visible(me) }, orderBy: { name: 'asc' }, take: LIMIT, include: { addresses: { where: { is_default: true }, take: 1 } } })).map((c) => ({
      code: c.code, name: c.name, name_ar: c.name_ar, phone: c.phone, whatsapp: c.whatsapp, email: c.email, cr_number: c.cr_number, tax_number: c.tax_number, payment_terms_days: c.payment_terms_days, credit_limit: c.credit_limit, address: c.addresses[0]?.line1, city: c.addresses[0]?.city,
    })),
  enquiries: async (tx, me) =>
    (await tx.enquiries.findMany({ where: { AND: visible(me, 'assigned_to', false) }, orderBy: { created_at: 'desc' }, take: LIMIT, include: { customers: true } })).map((e) => ({ number: e.number, date: e.created_at, subject: e.subject, customer: e.customers?.name ?? e.contact_name, phone: e.contact_phone, source: e.source, status: e.status, lost_reason: e.lost_reason })),
  quotations: async (tx, me) => documents(await tx.quotations.findMany({ where: { AND: visible(me) as Prisma.quotationsWhereInput[] }, orderBy: { doc_date: 'desc' }, take: LIMIT, include: { customers: { select: { name: true } } } })),
  sales_orders: async (tx, me) => documents(await tx.sales_orders.findMany({ where: { AND: visible(me) as Prisma.sales_ordersWhereInput[] }, orderBy: { doc_date: 'desc' }, take: LIMIT, include: { customers: { select: { name: true } } } })),
  invoices: async (tx, me) => documents(await tx.invoices.findMany({ where: { AND: visible(me) as Prisma.invoicesWhereInput[] }, orderBy: { doc_date: 'desc' }, take: LIMIT, include: { customers: { select: { name: true } } } })),
};

/** Text that a spreadsheet would run as a formula is made harmless with a leading quote. */
const cell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s()-]+$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
export const csv = (rows: Rows) => `\ufeff${[Object.keys(rows[0] ?? {}).join(','), ...rows.map((r) => Object.values(r).map(cell).join(','))].join('\r\n')}`;

@Controller('exports')
export class ExportsController {
  constructor(private readonly db: Db) {}
  @Member() @Get(':kind')
  async export(@Me() me: Ctx, @Param('kind') kind: string, @Res() res: Response) {
    const load = Object.hasOwn(KINDS, kind) ? KINDS[kind] : undefined;
    if (!load || !me.modules.has(kind)) throw new NotFoundException();
    if (!me.permissions.has(`${kind}:export`)) throw new ForbiddenException('You do not have permission to export this');
    const rows = await this.db.tenant(me.companyId, async (tx) => {
      const r = await load(tx, me);
      await audit(tx, me, 'export', kind, null, `Exported ${r.length} ${kind.replaceAll('_', ' ')}`);
      return r;
    });
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${kind}.csv"` }).send(csv(rows));
  }
}
