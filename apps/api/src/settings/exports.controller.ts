import { Controller, ForbiddenException, Get, NotFoundException, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Me, Member, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { Zod } from '../common/http.js';
import { model, SIDES, type Side } from '../accounts/settle.js';
import { sheet } from '../items/import-columns.js';
import { XLSX } from '../items/imports.controller.js';
import { inBranch, visible, visibleCustomers } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { seenMessages } from '../messaging/send.controller.js';
import { PURPOSES, type Purpose } from '../messaging/text.js';
import { stockRows } from '../inventory/stock.controller.js';

const LIMIT = 20_000;
type Rows = Record<string, unknown>[];
const documents = (rows: { customers?: { name: string }; suppliers?: { name: string } }[]) => rows.map(({ customers, suppliers, ...r }: any) => ({ number: r.number, date: r.doc_date, ...(customers ? { customer: customers.name } : { supplier: suppliers.name, ...(r.supplier_invoice_number && { supplier_invoice: r.supplier_invoice_number }) }), status: r.status, ...(r.due_date && { due_date: r.due_date }), currency: r.currency, subtotal: r.subtotal, discount: r.discount_total, tax: r.tax_total, total: r.total, ...(r.amount_paid !== undefined && { paid: r.amount_paid }), /* the amounts are in the company's currency; this is what the supplier's paper says */ ...(suppliers && { exchange_rate: r.exchange_rate, total_in_currency: r.foreign_total ?? r.total }) }));
const KINDS: Record<string, (tx: Tx, me: Ctx) => Promise<Rows>> = {
  // Same column names as the import, so an exported file can be changed and imported again.
  items: async (tx, me) =>
    (await tx.items.findMany({ where: { deleted_at: null }, orderBy: { name: 'asc' }, take: LIMIT, include: { categories: true, units: true, item_barcodes: true } })).map((i) => ({
      sku: i.sku, name: i.name, name_ar: i.name_ar, category: i.categories?.name, unit: i.units.name, selling_price: i.selling_price, ...(me.canSeeCost && { purchase_price: i.purchase_price }), barcode: i.item_barcodes[0]?.barcode, track_expiry: i.track_expiry ? 'yes' : 'no', reorder_level: i.reorder_level, variant_of: i.variant_base, ...Object.fromEntries(['Size', 'Colour', 'Thickness'].map((k) => [k.toLowerCase(), (i.variant_options as Record<string, string> | null)?.[k] ?? null])), active: i.is_active ? 'yes' : 'no',
    })),
  customers: async (tx, me) =>
    (await tx.customers.findMany({ where: { AND: visibleCustomers(me) }, orderBy: { name: 'asc' }, take: LIMIT, include: { addresses: { where: { is_default: true }, take: 1 } } })).map((c) => ({
      code: c.code, name: c.name, name_ar: c.name_ar, phone: c.phone, whatsapp: c.whatsapp, email: c.email, cr_number: c.cr_number, tax_number: c.tax_number, payment_terms_days: c.payment_terms_days, credit_limit: c.credit_limit, address: c.addresses[0]?.line1, city: c.addresses[0]?.city,
    })),
  enquiries: async (tx, me) =>
    (await tx.enquiries.findMany({ where: { AND: visible(me, 'assigned_to', false) }, orderBy: { created_at: 'desc' }, take: LIMIT, include: { customers: true } })).map((e) => ({ number: e.number, date: e.created_at, subject: e.subject, customer: e.customers?.name ?? e.contact_name, phone: e.contact_phone, source: e.source, status: e.status, lost_reason: e.lost_reason })),
  quotations: async (tx, me) => documents(await tx.quotations.findMany({ where: { AND: visible(me) as Prisma.quotationsWhereInput[] }, orderBy: { doc_date: 'desc' }, take: LIMIT, include: { customers: { select: { name: true } } } })),
  sales_orders: async (tx, me) => documents(await tx.sales_orders.findMany({ where: { AND: visible(me) as Prisma.sales_ordersWhereInput[] }, orderBy: { doc_date: 'desc' }, take: LIMIT, include: { customers: { select: { name: true } } } })),
  invoices: async (tx, me) => documents(await tx.invoices.findMany({ where: { AND: visible(me) as Prisma.invoicesWhereInput[] }, orderBy: { doc_date: 'desc' }, take: LIMIT, include: { customers: { select: { name: true } } } })),
};

const party = { suppliers: { select: { name: true } } } as const;
const list = { orderBy: { doc_date: 'desc' }, take: LIMIT } as const;
Object.assign(KINDS, {
  suppliers: async (tx, me) => (await tx.suppliers.findMany({ where: { deleted_at: null }, orderBy: { name: 'asc' }, take: LIMIT })).map((s) => ({ code: s.code, name: s.name, group: s.group_name, phone: s.phone, whatsapp: s.whatsapp, email: s.email, cr_number: s.cr_number, tax_number: s.tax_number, address: s.address, payment_terms_days: s.payment_terms_days, lead_time_days: s.lead_time_days, currency: s.currency, active: s.is_active ? 'yes' : 'no' })),
  purchase_orders: async (tx, me) => documents(await tx.purchase_orders.findMany({ where: { AND: visible(me, null) }, ...list, include: party })),
  bills: async (tx, me) => documents(await tx.bills.findMany({ where: { AND: visible(me, null) }, ...list, include: party })),
  goods_receipts: async (tx, me) => (await tx.goods_receipts.findMany({ where: { AND: visible(me, null, false), ...inBranch(me) }, ...list, include: { ...party, warehouses: { select: { name: true } }, purchase_orders: { select: { number: true } } } })).map((r) => ({ number: r.number, date: r.doc_date, supplier: r.suppliers.name, purchase_order: r.purchase_orders?.number, warehouse: r.warehouses.name, supplier_reference: r.supplier_reference, status: r.status })),
  delivery_notes: async (tx, me) => (await tx.delivery_notes.findMany({ where: { AND: visible(me, null, false), ...inBranch(me) }, ...list, include: { customers: { select: { name: true } }, sales_orders: { select: { number: true } }, warehouses: { select: { name: true } } } })).map((r) => ({ number: r.number, date: r.doc_date, customer: r.customers.name, sales_order: r.sales_orders?.number, warehouse: r.warehouses.name, driver: r.driver_name, status: r.status, received_by: r.received_by, delivered_at: r.delivered_at })),
  stock: async (tx, me) => (await stockRows(tx, me, { page: 1, size: 100, show: 'all' }, LIMIT, 0)).rows.map((r) => ({ sku: r.sku, name: r.name, unit: r.unit, in_stock: r.on_hand, reserved: r.reserved, incoming: r.incoming, available: r.available, reorder_level: r.reorder_level, ...(me.canSeeCost && { average_cost: r.average_cost, stock_value: r.stock_value }) })),
  batches: async (tx, me) => (await tx.stock_balances.findMany({ where: { quantity: { gt: 0 }, batch_id: { not: null }, ...inBranch(me) }, orderBy: { batches: { expires_on: 'asc' } }, take: LIMIT, include: { items: { select: { name: true, sku: true } }, batches: true, warehouses: { select: { name: true } } } })).map((b) => ({ sku: b.items.sku, item: b.items.name, batch: b.batches!.batch_number, made_on: b.batches!.manufactured_on, expires_on: b.batches!.expires_on, warehouse: b.warehouses.name, quantity: b.quantity })),
  payments_received: (tx, me) => payments(tx, me, 'customer'), payments_made: (tx, me) => payments(tx, me, 'supplier'),
  credit_notes: async (tx, me) => documents(await tx.credit_notes.findMany({ where: { AND: visible(me) as Prisma.credit_notesWhereInput[] }, ...list, include: { customers: { select: { name: true } } } })),
  supplier_credits: async (tx, me) => documents(await tx.supplier_credits.findMany({ where: { AND: visible({ ...me, ownRecordsOnly: false }, null) }, ...list, include: party })),
  expenses: async (tx, me) => (await tx.expenses.findMany({ where: { deleted_at: null, ...(me.ownRecordsOnly && { created_by: me.userId }) }, orderBy: { expense_date: 'desc' }, take: LIMIT, include: { accounts: true, bank_accounts: true, suppliers: { select: { name: true } } } })).map((e) => ({ number: e.number, date: e.expense_date, account: e.accounts.name, description: e.description, paid_from: e.bank_accounts?.name, supplier: e.suppliers?.name, tax: e.tax_amount, amount: e.amount, status: e.status })),
  cheques: async (tx) => (await tx.cheques.findMany({ where: { OR: [{ payments_received: { some: { status: { not: 'draft' } } } }, { payments_made: { some: { status: { not: 'draft' } } } }] }, orderBy: { due_on: 'asc' }, take: LIMIT, include: { customers: { select: { name: true } }, suppliers: { select: { name: true } } } })).map((c) => ({ cheque_number: c.cheque_number, bank: c.bank_name, direction: c.direction, party: c.customers?.name ?? c.suppliers?.name, date: c.due_on, amount: c.amount, status: c.status, cleared_on: c.cleared_on })),
  journals: async (tx) => (await tx.journal_lines.findMany({ where: { journals: { status: 'posted', deleted_at: null } }, orderBy: [{ journals: { journal_date: 'desc' } }, { journal_id: 'asc' }], take: LIMIT, include: { journals: true, accounts: true } })).map((l) => ({ number: l.journals.number, date: l.journals.journal_date, memo: l.journals.memo, code: l.accounts.code, account: l.accounts.name, description: l.description, debit: l.debit, credit: l.credit })),
  chart_of_accounts: async (tx) => (await tx.accounts.findMany({ where: { deleted_at: null }, orderBy: { code: 'asc' } })).map((a) => ({ code: a.code, name: a.name, name_ar: a.name_ar, type: a.type, active: a.is_active ? 'yes' : 'no' })),
  message_log: async (tx, me) => (await tx.message_queue.findMany({ where: seenMessages(me), orderBy: { created_at: 'desc' }, take: LIMIT })).map((m) => ({ created_at: m.created_at.toISOString(), to: m.party_name, address: m.recipient, via: m.via, kind: PURPOSES[m.purpose as Purpose].name, document: m.document_number, status: m.status, reason: m.blocked_reason, sent_at: m.sent_at?.toISOString(), text: m.body })),
  recurring_invoices: async (tx, me) => (await tx.recurring_invoices.findMany({ where: { deleted_at: null, invoices: { AND: visible(me) as Prisma.invoicesWhereInput[] } }, orderBy: { next_run_on: 'asc' }, take: LIMIT, include: { invoices: { include: { customers: { select: { name: true } } } } } })).map((r) => ({ name: r.name, customer: r.invoices.customers.name, copy_of: r.invoices.number, amount: r.invoices.total, every: `${r.every_n} ${r.period}`, starts_on: r.starts_on, next_on: r.next_run_on, ends_on: r.ends_on, active: r.is_active ? 'yes' : 'no', problem: r.last_error })),
  recurring_journals: async (tx) => (await tx.recurring_journals.findMany({ where: { deleted_at: null }, orderBy: { next_run_on: 'asc' }, take: LIMIT, include: { journals: true } })).map((r) => ({ name: r.name, copy_of: r.journals.number, memo: r.journals.memo, every: `${r.every_n} ${r.period}`, starts_on: r.starts_on, next_on: r.next_run_on, ends_on: r.ends_on, active: r.is_active ? 'yes' : 'no', problem: r.last_error })),
} satisfies typeof KINDS);
async function payments(tx: Tx, me: Ctx, side: Side) {
  const x = SIDES[side];
  const own = me.ownRecordsOnly ? { OR: [{ created_by: me.userId }, ...(side === 'customer' ? [{ collected_by: me.userId }, { customers: { salesman_id: me.userId } }] : [])] } : {};
  const rows: any[] = await model(tx, x.payments).findMany({ where: { deleted_at: null, ...own }, orderBy: { payment_date: 'desc' }, take: LIMIT, include: { [x.parties]: { select: { name: true } }, bank_accounts: { select: { name: true } }, cheques: { select: { cheque_number: true } } } });
  return rows.map((p) => ({ number: p.number, date: p.payment_date, [side]: p[x.parties].name, method: p.method, account: p.bank_accounts?.name, cheque: p.cheques?.cheque_number, reference: p.reference, amount: p.amount, status: p.status }));
}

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
  async export(@Me() me: Ctx, @Param('kind') kind: string, @Query(new Zod(z.strictObject({ format: z.enum(['csv', 'xlsx']).default('csv') }))) q: { format: 'csv' | 'xlsx' }, @Res() res: Response) {
    const load = Object.hasOwn(KINDS, kind) ? KINDS[kind] : undefined;
    if (!load || !me.modules.has(kind)) throw new NotFoundException();
    if (!me.permissions.has(`${kind}:export`)) throw new ForbiddenException('You do not have permission to export this');
    const rows = await this.db.tenant(me.companyId, async (tx) => {
      const r = await load(tx, me);
      await audit(tx, me, 'export', kind, null, `Exported ${r.length} ${kind.replaceAll('_', ' ')}`);
      return r;
    });
    if (q.format === 'xlsx') return void res.set({ 'Content-Type': XLSX, 'Content-Disposition': `attachment; filename="${kind}.xlsx"` }).send(await sheet(kind, rows));
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${kind}.csv"` }).send(csv(rows));
  }
}
