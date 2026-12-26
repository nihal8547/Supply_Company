import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { alternatives } from '../items/alternatives.js';
import { z } from 'zod';
import { activeRules } from '../approvals/approvals.controller.js';
import { decide, mayApprove } from '../approvals/engine.js';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { arrange, columns, optionalText, page, sorted } from '../common/http.js';
import { history, letterhead, link, related } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { addDays, contains, day, hideCost, salesperson, today, visible, visibleCustomers } from '../common/scope.js';
import { allocate, detach, settlements, standing, toConfirm, unused } from '../accounts/settle.js';
import { creditPosition } from '../crm/customers.controller.js';
import { Db, Prisma, type Tx } from '../db.js';
import { base, issue, levels, undo, warehouseFor } from '../inventory/stock.js';
import { quantity } from '../items/items.controller.js';
import { openDay, post, reverse, type Entry } from '../ledger/ledger.js';
import { decideSettlement } from '../fleet/settlements.js';
import { decideMessage } from '../messaging/decide.js';
import { notify } from '../messaging/notify.js';
import { PURPOSES, type Purpose } from '../messaging/text.js';
import { PurchaseOrders } from '../purchases/orders.js';
import { priceLines, type LineInput, type Priced } from './pricing.js';
import { orderFiles } from './order-files.js';

export type SalesDoc = 'quotation' | 'sales_order' | 'invoice';
export const SALES = {
  quotation: { module: 'quotations', table: 'quotations', items: 'quotation_items', parent: 'quotation_id', name: 'Quotation', setting: 'auto_approval_quotation' },
  sales_order: { module: 'sales_orders', table: 'sales_orders', items: 'sales_order_items', parent: 'sales_order_id', name: 'Sales order', setting: 'auto_approval_sales_order' },
  invoice: { module: 'invoices', table: 'invoices', items: 'invoice_items', parent: 'invoice_id', name: 'Invoice', setting: null },
} as const;

const money = z.string().trim().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Enter a price').nullish();
const line = z.strictObject({ item_id: z.uuid(), unit_id: z.uuid(), description: optionalText(500), quantity, unit_price: money, discount_percent: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/, 'Enter a percentage').refine((v) => Number(v) <= 100, 'At most 100').default('0'), tax_rate_id: z.uuid().nullish(), sales_order_item_id: z.uuid().optional() });
export const docInput = z.strictObject({
  customer_id: z.uuid('Choose a customer'), doc_date: z.iso.date().optional(), branch_id: z.uuid().nullish(), salesman_id: z.uuid().nullish(), notes: optionalText(2000), terms: optionalText(5000),
  lines: z.array(line).min(1, 'Add at least one item').max(300),
  valid_until: z.iso.date().nullish(), enquiry_id: z.uuid().nullish(), customer_reference: optionalText(100), delivery_date: z.iso.date().nullish(), due_date: z.iso.date().nullish(), warehouse_id: z.uuid().nullish(),
});
export type DocInput = z.infer<typeof docInput>;
export const calcInput = z.strictObject({ customer_id: z.uuid().nullish(), doc_date: z.iso.date().optional(), lines: z.array(line).max(300) });
export const listDocs = page.extend({ status: z.string().max(30).optional(), customer_id: z.uuid().optional(), salesman_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });

/** The columns every sales document has. The three Prisma models differ only outside these. */
interface Doc {
  id: string; number: string; status: string; doc_date: Date; customer_id: string; branch_id: string | null; salesman_id: string | null; currency: string; total: Prisma.Decimal; tax_total: Prisma.Decimal;
  created_by: string | null; margin_percent?: Prisma.Decimal | null; valid_until?: Date | null; version?: number; quotation_id?: string | null; sales_order_id?: string | null; enquiry_id?: string | null;
  notes: string | null; terms: string | null; customer_reference?: string | null; due_date?: Date; amount_paid?: Prisma.Decimal; warehouse_id?: string | null; delivery_note_id?: string | null; deleted_at: Date | null; ai_generated: boolean; [key: string]: unknown;
}
interface Model {
  findFirst(a: object): Promise<Doc | null>; findMany(a: object): Promise<Doc[]>; count(a: object): Promise<number>; create(a: object): Promise<Doc>; update(a: object): Promise<Doc>; deleteMany(a: object): Promise<unknown>; createMany(a: object): Promise<unknown>;
}
const model = (tx: Tx, name: string) => (tx as unknown as Record<string, Model>)[name]!;

@Injectable()
export class SalesDocuments {
  constructor(private readonly db: Db, private readonly purchases: PurchaseOrders) {}

  private async settings(tx: Tx) {
    const s = await tx.company_settings.findFirstOrThrow({ include: { currencies: true } });
    return { ...s, decimals: s.currencies.decimals, today: today(s.timezone) };
  }

  /** Loads a document this person may see. `lock` holds it, so two people cannot convert it at once. */
  async load(tx: Tx, me: Ctx, type: SalesDoc, id: string, lock = false): Promise<Doc> {
    const d = SALES[type];
    if (lock) await tx.$queryRaw`SELECT 1 FROM ${Prisma.raw(d.table)} WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await model(tx, d.table).findFirst({ where: { id, AND: visible(me) } });
    if (!doc) throw new NotFoundException(`${d.name} not found`);
    return doc;
  }

  calculate(me: Ctx, b: z.infer<typeof calcInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await this.settings(tx);
      return hideCost(me, await priceLines(tx, b.customer_id ?? null, b.doc_date ? day(b.doc_date) : s.today, b.lines, s.decimals));
    });
  }

  list(me: Ctx, type: SalesDoc, q: z.infer<typeof listDocs>) {
    const d = SALES[type];
    const overdue = q.status === 'overdue' && type === 'invoice';
    const paid = type === 'invoice' && ['paid', 'unpaid', 'partly_paid'].includes(q.status ?? '');
    const where = (tx: Tx, now: Date) => ({
      AND: visible(me), customer_id: q.customer_id, salesman_id: q.salesman_id, status: overdue || paid ? 'posted' : q.status,
      doc_date: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined }, ...(overdue && { due_date: { lt: now }, amount_paid: { lt: tx.invoices.fields.total } }),
      ...(paid && { amount_paid: q.status === 'paid' ? { gte: tx.invoices.fields.total } : { lt: tx.invoices.fields.total, ...(q.status === 'partly_paid' && { gt: 0 }) } }),
      ...(q.q && { OR: [{ number: contains(q.q) }, { customers: { name: contains(q.q) } }] }),
    });
    return this.db.tenant(me.companyId, async (tx) => {
      const now = (await this.settings(tx)).today;
      const filter = where(tx, now);
      const rows = await model(tx, d.table).findMany({ where: filter, orderBy: sorted<object>(q.sort, { ...columns('number', 'doc_date', 'status', 'total', ...(type === 'invoice' ? ['due_date', 'amount_paid'] : type === 'quotation' ? ['valid_until'] : ['delivery_date'])), customer: (x) => ({ customers: { name: x } }) }, [{ doc_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { customers: { select: { name: true } } } });
      return hideCost(me, { total: await model(tx, d.table).count({ where: filter }), rows: rows.map(({ customers, ...r }) => ({ ...r, customer: (customers as { name: string }).name, ...(type === 'invoice' && standing(r as unknown as Parameters<typeof standing>[0], now)) })) });
    });
  }

  one(me: Ctx, type: SalesDoc, id: string) {
    return this.db.tenant(me.companyId, async (tx) => hideCost(me, {
      ...(await this.full(tx, me, type, id)),
      company: await letterhead(tx, me),
    }));
  }

  async full(tx: Tx, me: Ctx, type: SalesDoc, id: string) {
    const d = SALES[type];
    const doc = await this.load(tx, me, type, id);
    const lines = await (tx as any)[d.items].findMany({ where: { [d.parent]: id }, orderBy: { line_no: 'asc' }, include: { units: { select: { symbol: true } }, items: { select: { sku: true, name_ar: true, track_stock: true, part_number: true, warranty_months: true } } } });
    const customer = await tx.customers.findUniqueOrThrow({ where: { id: doc.customer_id }, include: { addresses: { where: { is_default: true }, take: 1 } } });
    const warehouse = doc.warehouse_id ? await tx.warehouses.findUnique({ where: { id: doc.warehouse_id }, select: { name: true } }) : null;
    // What an open order can be served from: everything in stock that other orders did not claim.
    const open = type === 'sales_order' && me.modules.has('stock') && ['approved', 'partially_delivered', 'invoiced'].includes(doc.status);
    const have = open ? await levels(tx, lines.flatMap((l: any) => l.item_id ?? [])) : null;
    const missing = (l: any) => { const h = have?.get(l.item_id); const need = l.quantity.minus(l.delivered_quantity).mul(l.unit_factor); return h && l.items?.track_stock ? Prisma.Decimal.max(0, Prisma.Decimal.min(need, h.reserved.minus(h.on_hand))) : null; };
    const short = have ? lines.filter((l: any) => l.item_id && Number(missing(l)) > 0).map((l: any) => l.item_id as string) : [];
    const instead = short.length ? await alternatives(tx, me, short) : null;
    const invoices = type === 'invoice' ? [id] : (await tx.invoices.findMany({ where: { deleted_at: null, status: 'posted', ...(type === 'quotation' ? { OR: [{ quotation_id: id }, { sales_orders: { quotation_id: id } }] } : { sales_order_id: id }) }, select: { id: true } })).map((i) => i.id);
    const approval = await tx.approvals.findFirst({ where: { document_type: type, document_id: id }, orderBy: { created_at: 'desc' }, include: { users_approvals_company_id_decided_byTousers: { select: { name: true } }, approval_rules: { select: { name: true } } } });
    let canDecide = approval?.status === 'pending' && me.permissions.has('approvals:approve');
    if (approval && canDecide) try { mayApprove(me, SALES[type].module, approval); } catch { canDecide = false; }
    return {
      ...doc, customer: { id: customer.id, name: customer.name, name_ar: customer.name_ar, phone: customer.phone, email: customer.email, tax_number: customer.tax_number, address: customer.addresses[0]?.line1 ?? null, document_language: customer.document_language },
      lines: lines.map(({ units, items, ...l }: any) => ({ ...l, unit: units?.symbol ?? '', sku: items?.sku ?? '', name_ar: items?.name_ar ?? null, part_number: items?.part_number ?? null, warranty_months: items?.warranty_months ?? null, ...(have && { missing: missing({ ...l, items }), instead: instead?.get(l.item_id)?.filter((x) => x.is_active && Number(x.free) > 0) }) })), warehouse: warehouse?.name ?? null, salesman: doc.salesman_id ? ((await tx.users.findUnique({ where: { id: doc.salesman_id }, select: { name: true } }))?.name ?? null) : null, to_confirm: await toConfirm(tx, me, invoices), ...(type === 'invoice' && { ...standing(doc as Parameters<typeof standing>[0], (await this.settings(tx)).today), settlements: await settlements(tx, me, 'customer', id) }), ...(type === 'sales_order' && { files: await orderFiles(tx, id) }), related: await related(tx, me, type, id), history: await history(tx, type, id),
      approval: approval && { id: approval.id, can_decide: canDecide, status: approval.status, reason: approval.reason, note: approval.decision_note, decided_by: approval.users_approvals_company_id_decided_byTousers?.name ?? null, rule: approval.approval_rules?.name ?? null },
    };
  }

  save(me: Ctx, type: SalesDoc, id: string | null, b: DocInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (!id) return hideCost(me, await this.create(tx, me, type, b));
      const doc = await this.load(tx, me, type, id, true);
      const d = SALES[type];
      if (doc.status !== 'draft') throw new ConflictException(`Only a draft can be changed. This ${d.name.toLowerCase()} is ${doc.status.replaceAll('_', ' ')}.`);
      if (doc.quotation_id || doc.sales_order_id) await this.checkSource(tx, type, doc, b);
      const { data, priced } = await this.prepare(tx, me, type, b, doc);
      if (type === 'invoice') await this.returnInvoiced(tx, id);
      const after = await model(tx, d.table).update({ where: { id }, data });
      await model(tx, d.items).deleteMany({ where: { [d.parent]: id } });
      await this.writeLines(tx, me, type, after, priced);
      await audit(tx, me, 'update', type, id, `Changed ${d.name.toLowerCase()} ${doc.number}`, { before: doc, after });
      return hideCost(me, after);
    });
  }

  /** An order's lines are billed against that order, so its invoice must stay with the same customer. */
  private async checkSource(tx: Tx, type: SalesDoc, doc: Doc, b: DocInput) {
    if (b.customer_id !== doc.customer_id) throw new BadRequestException('The customer cannot change, because this document was made from another one');
    if (type !== 'invoice') return;
    const allowed = new Set((await tx.sales_order_items.findMany({ where: { sales_order_id: doc.sales_order_id ?? '00000000-0000-0000-0000-000000000000' }, select: { id: true } })).map((x) => x.id));
    if (b.lines.some((l) => l.sales_order_item_id && !allowed.has(l.sales_order_item_id))) throw new BadRequestException('A line belongs to another order');
  }

  private async prepare(tx: Tx, me: Ctx, type: SalesDoc, b: DocInput, before?: Doc) {
    const s = await this.settings(tx);
    const customer = await tx.customers.findFirst({ where: { id: b.customer_id, AND: visibleCustomers(me) } });
    if (!customer) throw new BadRequestException('Choose a customer');
    if (!customer.is_active) throw new BadRequestException(`${customer.name} is inactive`);
    const doc_date = b.doc_date ? day(b.doc_date) : type === 'invoice' ? await openDay(tx, s.today) : s.today;
    const priced = await priceLines(tx, customer.id, doc_date, b.lines, s.decimals);
    const salesman_id = me.ownRecordsOnly ? me.userId : (b.salesman_id ?? customer.salesman_id ?? me.userId);
    if (!me.ownRecordsOnly && b.salesman_id && b.salesman_id !== before?.salesman_id) await salesperson(tx, b.salesman_id);
    const branch_id = b.branch_id ?? customer.branch_id ?? null;
    if (me.branchIds.length && branch_id && !me.branchIds.includes(branch_id)) throw new ForbiddenException('You do not work in this branch');
    const { lines: _, max_discount: __, below_cost: ___, margin_percent, ...totals } = priced;
    const warehouse_id = type !== 'quotation' && me.modules.has('stock') ? await warehouseFor(tx, me, b.warehouse_id ?? before?.warehouse_id, branch_id) : null;
    const shared = { customer_id: customer.id, doc_date, branch_id, salesman_id, currency: s.currency, exchange_rate: 1, notes: b.notes, ...totals };
    const due = b.due_date ? day(b.due_date) : addDays(doc_date, customer.payment_terms_days);
    const valid = b.valid_until ? day(b.valid_until) : addDays(doc_date, s.quotation_valid_days);
    if (type === 'invoice' && due < doc_date) throw new BadRequestException('The due date is before the invoice date');
    if (type === 'quotation' && valid < doc_date) throw new BadRequestException('The valid-until date is before the quotation date');
    const data =
      type === 'quotation' ? { ...shared, margin_percent, valid_until: valid, enquiry_id: b.enquiry_id, terms: b.terms ?? s.quotation_terms }
      : type === 'sales_order' ? { ...shared, warehouse_id, margin_percent, customer_reference: b.customer_reference, delivery_date: b.delivery_date ? day(b.delivery_date) : null, terms: b.terms }
      : { ...shared, warehouse_id, due_date: due, terms: b.terms ?? s.invoice_terms };
    return { data, priced, customer };
  }

  async create(tx: Tx, me: Ctx, type: SalesDoc, b: DocInput, extra: object = {}) {
    const d = SALES[type];
    const { data, priced } = await this.prepare(tx, me, type, b);
    if (b.lines.some((l) => l.sales_order_item_id) && !('sales_order_id' in extra)) throw new BadRequestException('Make this invoice from the sales order');
    const doc = await model(tx, d.table).create({ data: { ...data, number: await nextNumber(tx, type), company_id: me.companyId, created_by: me.userId, ai_generated: !!me.ai, ...extra } });
    await this.writeLines(tx, me, type, doc, priced);
    if (type === 'quotation' && b.enquiry_id) {
      const e = await tx.enquiries.findFirst({ where: { id: b.enquiry_id, AND: visible(me, 'assigned_to', false) } });
      if (!e) throw new BadRequestException('Enquiry not found');
      await tx.enquiries.update({ where: { id: e.id }, data: { status: 'quoted', customer_id: doc.customer_id } });
      await link(tx, me, 'enquiry', e.id, type, doc.id);
    }
    await audit(tx, me, 'create', type, doc.id, `Created ${d.name.toLowerCase()} ${doc.number}`);
    return doc;
  }

  private async writeLines(tx: Tx, me: Ctx, type: SalesDoc, doc: Doc, p: Priced) {
    const d = SALES[type];
    await model(tx, d.items).createMany({
      data: p.lines.map(({ sales_order_item_id, ...l }, i) => ({ ...l, line_no: i + 1, company_id: me.companyId, [d.parent]: doc.id, ...(type === 'invoice' && { sales_order_item_id }) })),
    });
    if (type !== 'invoice') return;
    for (const l of p.lines) {
      if (!l.sales_order_item_id) continue;
      const n = await tx.$executeRaw`UPDATE sales_order_items SET invoiced_quantity = invoiced_quantity + ${l.quantity} WHERE id = ${l.sales_order_item_id}::uuid AND item_id = ${l.item_id}::uuid AND unit_id = ${l.unit_id}::uuid AND invoiced_quantity + ${l.quantity} <= quantity`;
      if (!n) throw new ConflictException(`${l.description}: this is more than the order has left to invoice`);
    }
    if (doc.sales_order_id) await this.refreshOrder(tx, doc.sales_order_id);
  }

  /** Gives quantities back to the order when its invoice is changed, deleted or voided. */
  private async returnInvoiced(tx: Tx, invoiceId: string) {
    await tx.$executeRaw`UPDATE sales_order_items o SET invoiced_quantity = o.invoiced_quantity - i.q FROM (SELECT sales_order_item_id, sum(quantity) q FROM invoice_items WHERE invoice_id = ${invoiceId}::uuid GROUP BY 1) i WHERE o.id = i.sales_order_item_id`;
    const inv = await tx.invoices.findUnique({ where: { id: invoiceId }, select: { sales_order_id: true } });
    if (inv?.sales_order_id) await this.refreshOrder(tx, inv.sales_order_id);
  }
  async refreshOrder(tx: Tx, id: string) {
    await tx.$executeRaw`UPDATE sales_orders o SET status = CASE
        WHEN NOT EXISTS (SELECT 1 FROM sales_order_items WHERE sales_order_id = o.id AND invoiced_quantity < quantity) THEN 'invoiced'
        WHEN NOT EXISTS (SELECT 1 FROM sales_order_items WHERE sales_order_id = o.id AND delivered_quantity < quantity) THEN 'delivered'
        WHEN EXISTS (SELECT 1 FROM sales_order_items WHERE sales_order_id = o.id AND delivered_quantity > 0) THEN 'partially_delivered' ELSE 'approved' END
      WHERE id = ${id}::uuid AND status IN ('approved','partially_delivered','delivered','invoiced')`;
  }

  /** Approve by rule, or send to a person. An invoice within the credit limit is posted at once. */
  submit(me: Ctx, type: SalesDoc, id: string) { return this.db.tenant(me.companyId, (tx) => this.submitIn(tx, me, type, id)); }
  async submitIn(tx: Tx, me: Ctx, type: SalesDoc, id: string, o: { /** A reason to ask a person. */ review?: string | null; /** Money taken together with this sale. */ paid?: Prisma.Decimal; /** An order from the field needs a person only when something is special about it. */ direct?: boolean } = {}) {
    const d = SALES[type];
    const review = o.review ?? me.ai?.review;
    const doc = await this.load(tx, me, type, id, true);
    if (doc.status !== 'draft') throw new ConflictException(`This ${d.name.toLowerCase()} was already submitted`);
    const s = await this.settings(tx);
    const customer = await tx.customers.findUniqueOrThrow({ where: { id: doc.customer_id } });
    // Locks the customer, so two documents at the same moment cannot both use the last of the credit.
    await tx.$queryRaw`SELECT 1 FROM customers WHERE id = ${customer.id}::uuid FOR UPDATE`;
    const credit = await creditPosition(tx, customer.id);
    const fromOrder = type === 'invoice' && !!doc.sales_order_id; // already checked, and already counted, with its order
    const exposure = type === 'quotation' ? credit.net : credit.net.plus(credit.ordered).plus(fromOrder ? 0 : doc.total);
    const lines: { line_total: Prisma.Decimal; unit_cost: Prisma.Decimal; quantity: Prisma.Decimal; discount_percent: Prisma.Decimal; unit_price: Prisma.Decimal }[] = await (tx as any)[d.items].findMany({ where: { [d.parent]: id } });
    const roles = await tx.user_roles.findMany({ where: { user_id: doc.created_by ?? undefined }, select: { role_id: true } });
    const facts = {
      amount: doc.total.toString(), marginPercent: doc.margin_percent?.toString() ?? null, discountPercent: Prisma.Decimal.max(0, ...lines.map((l) => l.discount_percent)).toString(),
      partyId: customer.id, partyGroup: customer.group_id, createdByKind: doc.ai_generated ? ('agent' as const) : ('user' as const), createdBy: doc.created_by, creatorRoles: roles.map((r) => r.role_id),
      overCreditLimit: exposure.gt(customer.credit_limit) && (type !== 'invoice' || !fromOrder) && !o.paid?.gte(doc.total), belowCost: lines.some((l) => l.line_total.lt(l.unit_cost.mul(l.quantity))), aiUnsure: false,
    };
    const changed = type === 'invoice' ? await this.priceChanged(tx, doc) : false;
    let decision =
      type === 'invoice'
        ? facts.overCreditLimit ? { approve: false as const, approverId: null, ruleId: null, reason: 'Over the credit limit' }
          : review ? { approve: false as const, approverId: null, ruleId: null, reason: review }
          : changed ? { approve: false as const, approverId: null, ruleId: null, reason: 'Prices differ from the approved document' }
          : !doc.quotation_id && !fromOrder && facts.belowCost ? { approve: false as const, approverId: null, ruleId: null, reason: 'Priced below cost' }
          : { approve: true as const, ruleId: null, reason: 'Within the credit limit' }
        : review && !facts.overCreditLimit ? { approve: false as const, approverId: null, ruleId: null, reason: review }
        : decide(s[d.setting as 'auto_approval_quotation'], await activeRules(tx, type), facts);
    if (o.direct && !decision.approve && !decision.ruleId && !review && !facts.overCreditLimit && !facts.belowCost) decision = { approve: true, ruleId: null, reason: 'Field order at the normal price, within the credit limit' };

    await tx.approvals.create({
      data: {
        company_id: me.companyId, created_by: me.userId, document_type: type, document_id: id, amount: doc.total, reason: decision.reason, rule_id: decision.ruleId,
        requested_by_kind: facts.createdByKind, status: decision.approve ? 'approved' : 'pending', approver_id: decision.approve ? null : decision.approverId, decided_at: decision.approve ? new Date() : null,
      },
    });
    if (decision.approve) {
      await this.approved(tx, me, type, doc);
      await audit(tx, me, 'approve', type, id, `${d.name} ${doc.number} ${type === 'invoice' ? 'posted' : 'approved automatically'}: ${decision.reason}`);
    } else {
      await model(tx, d.table).update({ where: { id }, data: { status: 'pending_approval' } });
      await audit(tx, me, 'submit', type, id, `${d.name} ${doc.number} is waiting for approval: ${decision.reason}`);
    }
    return { status: decision.approve ? (type === 'invoice' ? 'posted' : 'approved') : 'pending_approval', reason: decision.reason };
  }

  private async priceChanged(tx: Tx, invoice: Doc) {
    const [r] = invoice.sales_order_id
      ? await tx.$queryRaw<{ changed: boolean }[]>`SELECT EXISTS (SELECT 1 FROM invoice_items i LEFT JOIN sales_order_items o ON o.id = i.sales_order_item_id WHERE i.invoice_id = ${invoice.id}::uuid AND (o.id IS NULL OR i.unit_price < o.unit_price OR i.discount_percent > o.discount_percent)) AS changed`
      : invoice.quotation_id
        ? await tx.$queryRaw<{ changed: boolean }[]>`SELECT EXISTS (SELECT 1 FROM invoice_items i WHERE i.invoice_id = ${invoice.id}::uuid AND NOT EXISTS (SELECT 1 FROM quotation_items q WHERE q.quotation_id = ${invoice.quotation_id}::uuid AND q.item_id = i.item_id AND q.unit_id = i.unit_id AND i.unit_price >= q.unit_price AND i.discount_percent <= q.discount_percent AND i.quantity <= q.quantity)) AS changed`
        : [{ changed: false }];
    return !!r?.changed;
  }

  /** The effect of an approval, whoever or whatever gave it. */
  private async approved(tx: Tx, me: Ctx, type: SalesDoc, doc: Doc) {
    await model(tx, SALES[type].table).update({ where: { id: doc.id }, data: type === 'invoice' ? { status: 'posted', posted_at: new Date() } : { status: 'approved' } });
    if (type === 'invoice') {
      await post(tx, me, { date: doc.doc_date, memo: `Invoice ${doc.number}`, type, id: doc.id }, [
        { account: 'receivable', debit: doc.total, customer_id: doc.customer_id }, { account: 'sales', credit: doc.total.minus(doc.tax_total) }, { account: 'tax_payable', credit: doc.tax_total }, ...(await this.handOver(tx, me, doc)),
      ]);
      // A van sale and the money taken with it share one reference: the money pays this invoice as soon as it counts.
      if (doc.is_van_sale && doc.client_ref) {
        const p = await tx.payments_received.findFirst({ where: { client_ref: doc.client_ref, customer_id: doc.customer_id, status: 'posted' } });
        const source = p && { kind: 'payment' as const, id: p.id, number: p.number, party: p.customer_id, amount: p.amount, posted: true, date: p.payment_date, foreign: null };
        const free = source ? Prisma.Decimal.min(await unused(tx, 'customer', source), doc.total) : null;
        if (source && free?.gt(0) && !(await tx.payment_allocations.count({ where: { payment_id: source.id } }))) await allocate(tx, me, 'customer', source, [{ id: doc.id, amount: free.toString() }]);
      }
    }
    if (type === 'sales_order' && me.modules.has('store_orders')) {
      const c = await tx.customers.findUniqueOrThrow({ where: { id: doc.customer_id }, select: { name: true } });
      const lines = await tx.sales_order_items.count({ where: { sales_order_id: doc.id, item_id: { not: null } } });
      if (lines) await notify(tx, me.companyId, { kind: 'store_order', title: `${doc.number} for ${c.name} is ready to prepare`, body: `${lines === 1 ? '1 item' : `${lines} items`}${doc.delivery_date ? `. Deliver on ${(doc.delivery_date as Date).toISOString().slice(0, 10)}` : ''}`, link: `/store-orders/${doc.id}`, needs: 'store_orders:edit' });
    }
    // Same transaction as the change itself: a message can be neither lost nor sent for something that was not saved.
    // An order that was changed is approved again, and that is a new event.
    const times = await tx.approvals.count({ where: { document_type: type, document_id: doc.id, status: 'approved' } });
    await tx.outbox_events.create({ data: { company_id: me.companyId, created_by: me.userId, event_type: `${type}.${type === 'invoice' ? 'posted' : 'approved'}`, payload: { id: doc.id, number: doc.number }, idempotency_key: `${type}:${doc.id}:approved:${times}` } });
  }

  /**
   * Goods sold without a delivery note leave stock when the invoice is posted. An order's goods wait for its delivery
   * notes, unless that page is switched off.
   */
  private async handOver(tx: Tx, me: Ctx, doc: Doc): Promise<Entry[]> {
    if (doc.delivery_note_id) return [];
    const notes = me.modules.has('delivery_notes');
    const out = [];
    for (const l of await tx.invoice_items.findMany({ where: { invoice_id: doc.id }, orderBy: { line_no: 'asc' } })) {
      let q = l.quantity;
      if (l.sales_order_item_id) {
        if (notes) continue;
        const o = await tx.sales_order_items.findUniqueOrThrow({ where: { id: l.sales_order_item_id } });
        q = Prisma.Decimal.max(0, Prisma.Decimal.min(q, o.invoiced_quantity.minus(o.delivered_quantity)));
        if (q.gt(0)) await tx.sales_order_items.update({ where: { id: o.id }, data: { delivered_quantity: { increment: q } } });
      }
      if (l.item_id) out.push({ item_id: l.item_id, line: l.id, quantity: base(q, l.unit_factor) });
    }
    if (doc.sales_order_id) await this.refreshOrder(tx, doc.sales_order_id);
    if (!me.modules.has('stock') || !doc.warehouse_id) return [];
    const { total } = await issue(tx, me, doc.warehouse_id, out, { type: 'invoice', id: doc.id, reason: 'Sale' });
    return [{ account: 'cogs', debit: total }, { account: 'inventory', credit: total }];
  }
  /** The opposite, when the invoice is voided. */
  private async takeBack(tx: Tx, me: Ctx, doc: Doc) {
    if (doc.delivery_note_id) return;
    const moved = await tx.stock_movements.findMany({ where: { source_type: 'invoice', source_id: doc.id, quantity: { lt: 0 } } });
    for (const l of await tx.invoice_items.findMany({ where: { invoice_id: doc.id, sales_order_item_id: { not: null } } })) {
      const o = await tx.sales_order_items.findUniqueOrThrow({ where: { id: l.sales_order_item_id! } });
      const noted = await tx.delivery_note_items.aggregate({ where: { sales_order_item_id: o.id, delivery_notes: { status: { in: ['dispatched', 'delivered'] } } }, _sum: { quantity: true } });
      const byInvoice = o.delivered_quantity.minus(noted._sum.quantity ?? 0);
      const mine = moved.length ? moved.filter((m) => m.source_line === l.id).reduce((n, m) => n.minus(m.quantity), new Prisma.Decimal(0)).div(l.unit_factor).toDecimalPlaces(4) : l.quantity;
      const q = Prisma.Decimal.max(0, Prisma.Decimal.min(byInvoice, mine));
      if (q.gt(0)) await tx.sales_order_items.update({ where: { id: o.id }, data: { delivered_quantity: { decrement: q } } });
    }
    if (moved.length) await undo(tx, me, 'invoice', doc.id, 'Void sale');
  }

  decide(me: Ctx, approvalId: string, approve: boolean, note: string | null) {
    return this.db.tenant(me.companyId, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM approvals WHERE id = ${approvalId}::uuid FOR UPDATE`;
      const a = await tx.approvals.findUnique({ where: { id: approvalId } });
      if (!a) throw new NotFoundException('Approval not found');
      if (!approve && !note) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'note', message: 'Say why, so it can be corrected' }] });
      if (a.document_type === 'purchase_order') {
        if (a.status !== 'pending') throw new ConflictException('Someone already decided this');
        mayApprove(me, 'purchase_orders', a);
        await tx.approvals.update({ where: { id: a.id }, data: { status: approve ? 'approved' : 'rejected', decided_by: me.userId, decided_at: new Date(), decision_note: note } });
        const number = await this.purchases.decided(tx, me, a.document_id, approve);
        await audit(tx, me, approve ? 'approve' : 'reject', 'purchase_order', a.document_id, `${approve ? 'Approved' : 'Sent back'} purchase order ${number}${note ? `: ${note}` : ''}`);
        return { ok: true };
      }
      if (a.document_type === 'message') {
        await decideMessage(tx, me, a, approve, note);
        return { ok: true };
      }
      if (a.document_type === 'van_settlement') {
        await decideSettlement(tx, me, a.document_id, approve, note);
        return { ok: true };
      }
      if (!(a.document_type in SALES)) throw new NotFoundException('Approval not found');
      const type = a.document_type as SalesDoc;
      const d = SALES[type];
      if (a.status !== 'pending') throw new ConflictException('Someone already decided this');
      mayApprove(me, d.module, a);
      const doc = await this.load(tx, me, type, a.document_id, true);
      if (doc.status !== 'pending_approval') throw new ConflictException('This document is no longer waiting for approval');
      await tx.approvals.update({ where: { id: a.id }, data: { status: approve ? 'approved' : 'rejected', decided_by: me.userId, decided_at: new Date(), decision_note: note } });
      if (approve) await this.approved(tx, me, type, doc);
      else await model(tx, d.table).update({ where: { id: doc.id }, data: { status: 'draft' } });
      await audit(tx, me, approve ? 'approve' : 'reject', type, doc.id, `${approve ? 'Approved' : 'Sent back'} ${d.name.toLowerCase()} ${doc.number}${note ? `: ${note}` : ''}`);
      return { ok: true };
    });
  }

  approvals(me: Ctx, q: { q?: string; type?: string; mine?: 'true'; sort?: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const waiting = await tx.approvals.findMany({ where: { status: 'pending', document_type: q.type }, orderBy: { created_at: 'asc' }, take: 1000, include: { users_approvals_company_id_approver_idTousers: { select: { name: true } } } });
      const docs = new Map<string, { doc: Doc; module: string; party: string }>();
      for (const type of new Set(waiting.map((a) => a.document_type))) {
        if (type === 'van_settlement') {
          if (!me.permissions.has('van_settlement:view')) continue;
          for (const s of await tx.van_settlements.findMany({ where: { id: { in: waiting.filter((a) => a.document_type === type).map((a) => a.document_id) }, deleted_at: null, ...(me.ownRecordsOnly && { salesman_id: me.userId }), ...(q.q && { OR: [{ number: contains(q.q) }, { vehicles: { name: contains(q.q) } }] }) }, include: { vehicles: { select: { name: true } } } })) docs.set(s.id, { doc: s as unknown as Doc, module: 'van_settlement', party: s.vehicles.name });
          continue;
        }
        if (type === 'message') {
          if (!me.permissions.has('message_log:view')) continue;
          for (const m of await tx.message_queue.findMany({ where: { id: { in: waiting.filter((a) => a.document_type === type).map((a) => a.document_id) }, status: 'draft', deleted_at: null, ...(me.ownRecordsOnly && { customers: { AND: visibleCustomers(me) } }), ...(q.q && { OR: [{ party_name: contains(q.q) }, { document_number: contains(q.q) }, { recipient: contains(q.q) }] }) } })) docs.set(m.id, { doc: { ...m, number: PURPOSES[m.purpose as Purpose].name + (m.document_number ? ` ${m.document_number}` : '') } as unknown as Doc, module: 'message_log', party: m.party_name ?? m.recipient });
          continue;
        }
        const purchase = type === 'purchase_order';
        const module = purchase ? 'purchase_orders' : SALES[type as SalesDoc]?.module;
        if (!module || !me.permissions.has(`${module}:view`)) continue;
        const party = purchase ? 'suppliers' : 'customers';
        const search = q.q && { OR: [{ number: contains(q.q) }, { [party]: { name: contains(q.q) } }] };
        for (const doc of await model(tx, module).findMany({ where: { id: { in: waiting.filter((a) => a.document_type === type).map((a) => a.document_id) }, AND: visible(me, purchase ? null : 'salesman_id'), ...search }, include: { [party]: { select: { name: true } } } })) docs.set(doc.id, { doc, module, party: (doc[party] as { name: string }).name });
      }
      const people = new Map((await tx.users.findMany({ where: { id: { in: [...docs.values()].flatMap(({ doc }) => doc.created_by ?? []) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const rows = waiting.flatMap((a) => {
        const d = docs.get(a.document_id);
        if (!d) return [];
        let can = true;
        try { mayApprove(me, d.module, a); } catch { can = false; }
        if (d.module === 'van_settlement' && (d.doc as { salesman_id?: string }).salesman_id === me.userId && !me.isOwner) can = false;
        if (q.mine && !can) return [];
        return [{
          id: a.id, type: a.document_type, module: d.module, document_id: d.doc.id, number: d.doc.number, party: d.party, amount: a.amount, margin_percent: d.doc.margin_percent ?? null,
          reason: a.reason, ...(a.document_type === 'message' && { message: String((d.doc as any).body) }), requested_at: a.created_at, requested_by: people.get(d.doc.created_by ?? '') ?? null, by_ai: a.requested_by_kind === 'agent', approver: a.users_approvals_company_id_approver_idTousers?.name ?? null, can_decide: can,
        }];
      });
      return hideCost(me, arrange(rows, q.sort, { number: 'number', party: 'party', amount: 'amount', requested_at: 'requested_at', ...(me.canSeeCost && { margin: 'margin_percent' as const }) }));
    });
  }

  /** Status changes that a person records by hand. */
  mark(me: Ctx, type: SalesDoc, id: string, status: 'sent' | 'accepted' | 'rejected' | 'cancelled' | 'draft', reason: string | null) {
    const from: Record<string, string[]> =
      type === 'quotation' ? { sent: ['approved'], accepted: ['approved', 'sent'], rejected: ['approved', 'sent'], cancelled: ['draft', 'approved', 'sent', 'pending_approval'], draft: ['pending_approval'] }
      : type === 'sales_order' ? { cancelled: ['draft', 'approved', 'pending_approval'], draft: ['pending_approval', 'approved'] } : { draft: ['pending_approval'] };
    return this.db.tenant(me.companyId, async (tx) => {
      const d = SALES[type];
      const doc = await this.load(tx, me, type, id, true);
      if (!from[status]?.includes(doc.status)) throw new ConflictException(`This ${d.name.toLowerCase()} is ${doc.status.replaceAll('_', ' ')}`);
      if (status === 'cancelled' && type === 'sales_order' && (await tx.sales_order_items.count({ where: { sales_order_id: id, OR: [{ invoiced_quantity: { gt: 0 } }, { delivered_quantity: { gt: 0 } }] } }))) throw new ConflictException('Part of this order is already delivered or invoiced');
      // An approved order goes back to draft to be changed, and then needs approval again.
      if (type === 'sales_order' && status === 'draft' && doc.status === 'approved' && ((await tx.sales_order_items.count({ where: { sales_order_id: id, OR: [{ invoiced_quantity: { gt: 0 } }, { delivered_quantity: { gt: 0 } }] } })) || (await tx.delivery_notes.count({ where: { sales_order_id: id, deleted_at: null, status: { not: 'void' } } })))) throw new ConflictException('This order already has a delivery note or an invoice. Remove those first.');
      await model(tx, d.table).update({ where: { id }, data: { status, ...(status === 'cancelled' && { void_reason: reason, voided_at: new Date() }) } });
      if (type === 'sales_order') await this.stopStore(tx, me, doc);
      if (doc.status === 'pending_approval') await tx.approvals.updateMany({ where: { document_type: type, document_id: id, status: 'pending' }, data: { status: 'cancelled' } });
      await audit(tx, me, 'status', type, id, `${d.name} ${doc.number} marked ${status}${reason ? `: ${reason}` : ''}`);
      return { ok: true };
    });
  }

  /** Someone may be taking the goods from the shelves at this moment, or has them ready. */
  private async stopStore(tx: Tx, me: Ctx, doc: Doc) {
    const { count } = await tx.order_picks.updateMany({ where: { sales_order_id: doc.id, status: 'picking' }, data: { status: 'cancelled', finished_at: new Date() } });
    const ready = await tx.delivery_notes.count({ where: { sales_order_id: doc.id, status: 'draft', deleted_at: null } });
    if ((count || ready) && me.modules.has('store_orders')) await notify(tx, me.companyId, { kind: 'store_order', title: `Stop: ${doc.number} is not wanted any more`, body: 'Put the goods back on the shelf.', link: `/store-orders/${doc.id}`, needs: 'store_orders:edit' });
  }

  /** A sent quotation is never rewritten: the change becomes a new version and the old one is cancelled. */
  revise(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const q = await this.load(tx, me, 'quotation', id, true);
      if (!['approved', 'sent', 'rejected', 'expired'].includes(q.status)) throw new ConflictException(`This quotation is ${q.status.replaceAll('_', ' ')}`);
      const version = (q.version ?? 1) + 1;
      const { id: _, created_at: __, updated_at: ___, ...copy } = q as Doc & { created_at: Date; updated_at: Date };
      const next = await model(tx, 'quotations').create({ data: { ...copy, status: 'draft', version, previous_version_id: id, number: `${q.number.replace(/-R\d+$/, '')}-R${version}`, created_by: me.userId, ai_generated: !!me.ai } });
      const lines = await tx.quotation_items.findMany({ where: { quotation_id: id } });
      await tx.quotation_items.createMany({ data: lines.map(({ id: _i, created_at: _c, updated_at: _u, ...l }) => ({ ...l, quotation_id: next.id })) });
      await tx.quotations.update({ where: { id }, data: { status: 'cancelled', void_reason: `Replaced by ${next.number}` } });
      await link(tx, me, 'quotation', id, 'quotation', next.id);
      await audit(tx, me, 'create', 'quotation', next.id, `Created ${next.number} from ${q.number}`);
      return { id: next.id, number: next.number };
    });
  }

  convert(me: Ctx, from: 'quotation' | 'sales_order', id: string, to: 'sales_order' | 'invoice') {
    return this.db.tenant(me.companyId, async (tx) => {
      const src = await this.load(tx, me, from, id, true);
      const open = from === 'quotation' ? ['approved', 'sent', 'accepted'] : ['approved', 'partially_delivered', 'delivered'];
      if (!open.includes(src.status)) throw new ConflictException(`This ${SALES[from].name.toLowerCase()} is ${src.status.replaceAll('_', ' ')}`);
      if (from === 'sales_order' && to !== 'invoice') throw new BadRequestException('A sales order can only become an invoice');
      const s = await this.settings(tx);
      if (from === 'quotation' && src.valid_until && src.valid_until < s.today) throw new ConflictException('This quotation has expired. Make a new version first.');
      const rows = from === 'quotation' ? await tx.quotation_items.findMany({ where: { quotation_id: id }, orderBy: { line_no: 'asc' } }) : await tx.sales_order_items.findMany({ where: { sales_order_id: id }, orderBy: { line_no: 'asc' } });
      const lines: LineInput[] = rows.flatMap((l) => {
        const left = 'invoiced_quantity' in l ? l.quantity.minus(l.invoiced_quantity as Prisma.Decimal) : l.quantity;
        return left.gt(0) && l.item_id && l.unit_id ? [{ item_id: l.item_id, unit_id: l.unit_id, description: l.description, quantity: left.toString(), unit_price: l.unit_price.toString(), discount_percent: l.discount_percent.toString(), tax_rate_id: l.tax_rate_id, ...(from === 'sales_order' && { sales_order_item_id: l.id }) }] : [];
      });
      if (!lines.length) throw new ConflictException('Everything on this order is already invoiced');
      const input: DocInput = { customer_id: src.customer_id, branch_id: src.branch_id, salesman_id: src.salesman_id, notes: src.notes, terms: null, lines: lines as DocInput['lines'], customer_reference: src.customer_reference ?? null, warehouse_id: src.warehouse_id ?? null };
      const doc = await this.create(tx, me, to, input, from === 'quotation' ? { quotation_id: id } : { sales_order_id: id, quotation_id: src.quotation_id });
      await link(tx, me, from, id, to, doc.id);
      if (from === 'quotation') {
        await tx.quotations.update({ where: { id }, data: { status: 'converted' } });
        if (src.enquiry_id) await tx.enquiries.update({ where: { id: src.enquiry_id }, data: { status: 'won' } });
      }
      return { id: doc.id, number: doc.number };
    });
  }

  /** Drafts go to Trash. A posted invoice is never deleted, only voided. */
  remove(me: Ctx, type: SalesDoc, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const d = SALES[type];
      const doc = await this.load(tx, me, type, id, true);
      if (doc.status !== 'draft') throw new ConflictException(type === 'invoice' ? 'Only a draft can be deleted. Void this invoice instead.' : 'Only a draft can be deleted. Cancel it instead.');
      if (type === 'invoice') await this.returnInvoiced(tx, id);
      await model(tx, d.table).update({ where: { id }, data: { deleted_at: new Date() } });
      if (type !== 'quotation' && doc.quotation_id && !doc.sales_order_id) await tx.quotations.updateMany({ where: { id: doc.quotation_id, status: 'converted' }, data: { status: 'accepted' } });
      await audit(tx, me, 'delete', type, id, `Deleted draft ${d.name.toLowerCase()} ${doc.number}`);
      return { ok: true };
    });
  }

  voidInvoice(me: Ctx, id: string, reason: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const inv = await this.load(tx, me, 'invoice', id, true);
      if (inv.status !== 'posted') throw new ConflictException('Only a posted invoice can be voided');
      if (inv.amount_paid?.gt(0)) throw new ConflictException('This invoice has payments. Void those first, or make a credit note.');
      await detach(tx, 'customer', id);
      await this.takeBack(tx, me, inv);
      await this.returnInvoiced(tx, id);
      await tx.invoices.update({ where: { id }, data: { status: 'void', void_reason: reason, voided_at: new Date() } });
      await reverse(tx, me, 'invoice', id, inv.doc_date, `Void invoice ${inv.number}`);
      await audit(tx, me, 'void', 'invoice', id, `Voided invoice ${inv.number}: ${reason}`);
      return { ok: true };
    });
  }

  /** The only changes a posted invoice allows. */
  editPosted(me: Ctx, id: string, b: { due_date?: string; notes?: string | null; is_disputed?: boolean; salesman_id?: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await this.load(tx, me, 'invoice', id, true);
      if (before.status !== 'posted') throw new ConflictException('This invoice is not posted');
      if (b.due_date && day(b.due_date) < before.doc_date) throw new BadRequestException('The due date is before the invoice date');
      if (b.salesman_id && b.salesman_id !== before.salesman_id) {
        if (me.ownRecordsOnly) throw new ForbiddenException('You cannot change the salesperson');
        await salesperson(tx, b.salesman_id);
      }
      const after = await tx.invoices.update({ where: { id }, data: { salesman_id: b.salesman_id, due_date: b.due_date ? day(b.due_date) : undefined, notes: b.notes, is_disputed: b.is_disputed } });
      if (b.salesman_id && b.salesman_id !== before.salesman_id) await tx.credit_notes.updateMany({ where: { invoice_id: id }, data: { salesman_id: b.salesman_id } }); // returns count for the same person as the sale
      await audit(tx, me, 'update', 'invoice', id, `Changed due date, salesperson or notes of invoice ${before.number}`, { before, after });
      return { ok: true };
    });
  }
}
