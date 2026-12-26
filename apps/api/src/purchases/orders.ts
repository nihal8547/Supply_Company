import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { activeRules } from '../approvals/approvals.controller.js';
import { decide, type Decision, mayApprove } from '../approvals/engine.js';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, optionalText, page, sorted } from '../common/http.js';
import { history, letterhead, link, related, settings } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { addDays, contains, day, today, visible } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { levels, warehouseFor } from '../inventory/stock.js';
import { costLines, purchaseLine, type PurchaseLine } from './costing.js';
import { fxFor, keepRate, rate } from './fx.js';

const D = Prisma.Decimal;
export const orderInput = z.strictObject({
  supplier_id: z.uuid('Choose a supplier'), doc_date: z.iso.date().optional(), expected_on: z.iso.date().nullish(), warehouse_id: z.uuid().nullish(), branch_id: z.uuid().nullish(), notes: optionalText(2000), terms: optionalText(5000), exchange_rate: rate.nullish(),
  lines: z.array(purchaseLine.omit({ account_id: true, goods_receipt_item_id: true, purchase_order_item_id: true }).extend({ item_id: z.uuid(), unit_id: z.uuid() })).min(1, 'Add at least one item').max(300),
});
export type OrderInput = z.input<typeof orderInput>;
export const calcInput = z.strictObject({ supplier_id: z.uuid().nullish(), exchange_rate: rate.nullish(), lines: z.array(purchaseLine).max(300) });
export const purchaseList = page.extend({ status: z.string().max(30).optional(), supplier_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
export type PurchaseList = z.infer<typeof purchaseList>;
export const dates = (q: PurchaseList) => ({ gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined });

export async function supplierFor(tx: Tx, id: string) {
  const s = await tx.suppliers.findFirst({ where: { id, deleted_at: null } });
  if (!s) throw new BadRequestException('Choose a supplier');
  if (!s.is_active) throw new BadRequestException(`${s.name} is inactive`);
  return s;
}
/** Where an order stands, from what was received and billed. */
export async function refreshOrder(tx: Tx, me: Ctx, id: string) {
  const stock = me.modules.has('stock') && me.modules.has('goods_receipts');
  await tx.$executeRaw`UPDATE purchase_orders o SET status = CASE
      WHEN x.received AND x.billed THEN 'billed' WHEN x.received AND ${stock} THEN 'received' WHEN x.some THEN 'partially_received'
      WHEN o.status IN ('approved','sent') THEN o.status ELSE 'sent' END
    FROM (SELECT bool_and(l.billed_quantity >= l.quantity) AS billed, bool_and(l.received_quantity >= l.quantity OR NOT i.track_stock OR NOT ${stock}) AS received, bool_or(l.received_quantity > 0) AS some
      FROM purchase_order_items l JOIN items i ON i.id = l.item_id WHERE l.purchase_order_id = ${id}::uuid) x
    WHERE o.id = ${id}::uuid AND o.status IN ('approved','sent','partially_received','received','billed')`;
}

@Injectable()
export class PurchaseOrders {
  constructor(private readonly db: Db) {}

  async load(tx: Tx, me: Ctx, id: string, lock = false) {
    if (lock) await tx.$queryRaw`SELECT 1 FROM purchase_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const o = await tx.purchase_orders.findFirst({ where: { id, AND: visible(me, null) } });
    if (!o) throw new NotFoundException('Purchase order not found');
    return o;
  }
  calculate(me: Ctx, b: z.infer<typeof calcInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await settings(tx);
      const supplier = b.supplier_id ? await tx.suppliers.findFirst({ where: { id: b.supplier_id, deleted_at: null } }) : null;
      const fx = await fxFor(tx, supplier, s, b.exchange_rate);
      const r = await costLines(tx, b.supplier_id ?? null, b.lines, s.decimals, fx);
      return { lines: r.lines, ...r.totals, currency: fx?.currency ?? s.currency, exchange_rate: fx?.rate ?? '1' };
    });
  }
  list(me: Ctx, q: PurchaseList) {
    return this.db.tenant(me.companyId, async (tx) => {
      const now = today((await settings(tx)).timezone);
      const open = ['approved', 'sent', 'partially_received'];
      const where: Prisma.purchase_ordersWhereInput = {
        AND: visible(me, null), supplier_id: q.supplier_id, doc_date: dates(q), status: q.status === 'late' || q.status === 'open' ? { in: open } : q.status, ...(q.status === 'late' && { expected_on: { lt: now } }),
        ...(q.q && { OR: [{ number: contains(q.q) }, { suppliers: { name: contains(q.q) } }] }),
      };
      const rows = await tx.purchase_orders.findMany({ where, orderBy: sorted<Prisma.purchase_ordersOrderByWithRelationInput>(q.sort, { ...columns('number', 'doc_date', 'status', 'total', 'expected_on'), supplier: (d) => ({ suppliers: { name: d } }) }, [{ doc_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { suppliers: { select: { name: true } } } });
      return { total: await tx.purchase_orders.count({ where }), rows: rows.map(({ suppliers, ...r }) => ({ ...r, supplier: suppliers.name, late: open.includes(r.status) && !!r.expected_on && r.expected_on < now })) };
    });
  }
  one(me: Ctx, id: string) { return this.db.tenant(me.companyId, async (tx) => ({ ...(await this.full(tx, me, id)), company: await letterhead(tx, me) })); }
  async full(tx: Tx, me: Ctx, id: string) {
    const o = await this.load(tx, me, id);
    const lines = await tx.purchase_order_items.findMany({ where: { purchase_order_id: id }, orderBy: { line_no: 'asc' }, include: { units: { select: { symbol: true } }, items: { select: { sku: true, name_ar: true, track_stock: true } } } });
    const s = await tx.suppliers.findUniqueOrThrow({ where: { id: o.supplier_id } });
    const w = o.warehouse_id ? await tx.warehouses.findUnique({ where: { id: o.warehouse_id }, select: { name: true } }) : null;
    const approval = await tx.approvals.findFirst({ where: { document_type: 'purchase_order', document_id: id }, orderBy: { created_at: 'desc' }, include: { users_approvals_company_id_decided_byTousers: { select: { name: true } }, approval_rules: { select: { name: true } } } });
    let can = approval?.status === 'pending' && me.permissions.has('approvals:approve');
    if (approval && can) try { mayApprove(me, 'purchase_orders', approval); } catch { can = false; }
    return {
      ...o, late: ['approved', 'sent', 'partially_received'].includes(o.status) && !!o.expected_on && o.expected_on < today((await settings(tx)).timezone), warehouse: w?.name ?? null, supplier: { id: s.id, name: s.name, phone: s.phone, email: s.email, tax_number: s.tax_number, address: s.address },
      lines: lines.map(({ units, items, ...l }) => ({ ...l, unit: units?.symbol ?? '', sku: items?.sku ?? '', name_ar: items?.name_ar ?? null, track_stock: items?.track_stock ?? false })),
      related: await related(tx, me, 'purchase_order', id), history: await history(tx, 'purchase_order', id),
      approval: approval && { id: approval.id, can_decide: can, status: approval.status, reason: approval.reason, note: approval.decision_note, decided_by: approval.users_approvals_company_id_decided_byTousers?.name ?? null, rule: approval.approval_rules?.name ?? null },
    };
  }

  save(me: Ctx, id: string | null, b: OrderInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (!id) return this.create(tx, me, b);
      const before = await this.load(tx, me, id, true);
      if (before.status !== 'draft') throw new ConflictException(`Only a draft can be changed. This purchase order is ${before.status.replaceAll('_', ' ')}.`);
      const { data, lines } = await this.prepare(tx, me, b);
      const after = await tx.purchase_orders.update({ where: { id }, data });
      await tx.purchase_order_items.deleteMany({ where: { purchase_order_id: id } });
      await this.write(tx, me, id, lines);
      await audit(tx, me, 'update', 'purchase_order', id, `Changed purchase order ${before.number}`, { before, after });
      return after;
    });
  }
  private async prepare(tx: Tx, me: Ctx, b: OrderInput) {
    const s = await settings(tx);
    const supplier = await supplierFor(tx, b.supplier_id);
    const doc_date = b.doc_date ? day(b.doc_date) : today(s.timezone);
    const expected_on = b.expected_on ? day(b.expected_on) : supplier.lead_time_days ? addDays(doc_date, supplier.lead_time_days) : null;
    if (expected_on && expected_on < doc_date) throw new BadRequestException('The expected date is before the order date');
    const branch_id = b.branch_id ?? me.branchIds[0] ?? null;
    if (me.branchIds.length && branch_id && !me.branchIds.includes(branch_id)) throw new ForbiddenException('You do not work in this branch');
    const fx = await fxFor(tx, supplier, s, b.exchange_rate, doc_date);
    const { lines, totals } = await costLines(tx, supplier.id, b.lines as PurchaseLine[], s.decimals, fx);
    if (fx && b.exchange_rate) await keepRate(tx, me, fx.currency, doc_date, fx.rate);
    const warehouse_id = me.modules.has('stock') ? await warehouseFor(tx, me, b.warehouse_id, branch_id) : null;
    return { data: { supplier_id: supplier.id, doc_date, expected_on, branch_id, warehouse_id, currency: fx?.currency ?? s.currency, exchange_rate: fx?.rate ?? 1, notes: b.notes || null, terms: b.terms || null, ...totals }, lines };
  }
  private async create(tx: Tx, me: Ctx, b: OrderInput, extra: { sales_order_id?: string } = {}) {
    const { data, lines } = await this.prepare(tx, me, b);
    const o = await tx.purchase_orders.create({ data: { ...data, ...extra, number: await nextNumber(tx, 'purchase_order'), company_id: me.companyId, created_by: me.userId, ai_generated: !!me.ai } });
    await this.write(tx, me, o.id, lines);
    await audit(tx, me, 'create', 'purchase_order', o.id, `Created purchase order ${o.number}`);
    return o;
  }
  private write(tx: Tx, me: Ctx, id: string, lines: Awaited<ReturnType<typeof costLines>>['lines']) {
    return tx.purchase_order_items.createMany({ data: lines.map(({ account_id: _a, purchase_order_item_id: _p, goods_receipt_item_id: _g, ...l }, i) => ({ ...l, line_no: i + 1, company_id: me.companyId, purchase_order_id: id })) });
  }

  submit(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const o = await this.load(tx, me, id, true);
      if (o.status !== 'draft') throw new ConflictException('This purchase order was already submitted');
      const s = await settings(tx);
      const supplier = await supplierFor(tx, o.supplier_id);
      const lines = await tx.purchase_order_items.findMany({ where: { purchase_order_id: id }, select: { discount_percent: true } });
      const roles = await tx.user_roles.findMany({ where: { user_id: o.created_by ?? undefined }, select: { role_id: true } });
      const by = o.ai_generated ? ('agent' as const) : ('user' as const);
      const decision: Decision = me.ai?.review ? { approve: false, approverId: null, ruleId: null, reason: me.ai.review } : decide(s.auto_approval_purchase_order, await activeRules(tx, 'purchase_order'), {
        amount: o.total.toString(), marginPercent: null, discountPercent: D.max(0, ...lines.map((l) => l.discount_percent)).toString(), partyId: supplier.id, partyGroup: supplier.group_name,
        createdByKind: by, createdBy: o.created_by, creatorRoles: roles.map((r) => r.role_id), overCreditLimit: false, belowCost: false, aiUnsure: false,
      });
      await tx.approvals.create({
        data: {
          company_id: me.companyId, created_by: me.userId, document_type: 'purchase_order', document_id: id, amount: o.total, reason: decision.reason, rule_id: decision.ruleId, requested_by_kind: by,
          status: decision.approve ? 'approved' : 'pending', approver_id: decision.approve ? null : decision.approverId, decided_at: decision.approve ? new Date() : null,
        },
      });
      if (decision.approve) await this.approved(tx, me, o);
      else await tx.purchase_orders.update({ where: { id }, data: { status: 'pending_approval' } });
      await audit(tx, me, decision.approve ? 'approve' : 'submit', 'purchase_order', id, `Purchase order ${o.number} ${decision.approve ? 'approved automatically' : 'is waiting for approval'}: ${decision.reason}`);
      return { status: decision.approve ? 'approved' : 'pending_approval', reason: decision.reason };
    });
  }
  private async approved(tx: Tx, me: Ctx, o: { id: string; number: string }) {
    await tx.purchase_orders.update({ where: { id: o.id }, data: { status: 'approved' } });
    await tx.outbox_events.create({ data: { company_id: me.companyId, created_by: me.userId, event_type: 'purchase_order.approved', payload: { id: o.id, number: o.number }, idempotency_key: `purchase_order:${o.id}:approved` } });
  }
  /** Runs inside the shared approval, which has already locked and checked it. */
  async decided(tx: Tx, me: Ctx, id: string, approve: boolean) {
    const o = await this.load(tx, me, id, true);
    if (o.status !== 'pending_approval') throw new ConflictException('This document is no longer waiting for approval');
    if (approve) await this.approved(tx, me, o);
    else await tx.purchase_orders.update({ where: { id }, data: { status: 'draft' } });
    return o.number;
  }

  mark(me: Ctx, id: string, status: 'sent' | 'cancelled' | 'draft', reason: string | null) {
    const from = { sent: ['approved'], cancelled: ['draft', 'pending_approval', 'approved', 'sent'], draft: ['pending_approval'] }[status];
    return this.db.tenant(me.companyId, async (tx) => {
      const o = await this.load(tx, me, id, true);
      if (!from.includes(o.status)) throw new ConflictException(`This purchase order is ${o.status.replaceAll('_', ' ')}`);
      if (status === 'cancelled' && (await this.used(tx, id))) throw new ConflictException('Goods or a bill were already recorded for this order');
      await tx.purchase_orders.update({ where: { id }, data: { status, ...(status === 'cancelled' && { void_reason: reason, voided_at: new Date() }) } });
      if (o.status === 'pending_approval') await tx.approvals.updateMany({ where: { document_type: 'purchase_order', document_id: id, status: 'pending' }, data: { status: 'cancelled' } });
      await audit(tx, me, 'status', 'purchase_order', id, `Purchase order ${o.number} marked ${status}${reason ? `: ${reason}` : ''}`);
      return { ok: true };
    });
  }
  private async used(tx: Tx, id: string) {
    const live = { purchase_order_id: id, status: { not: 'void' }, deleted_at: null };
    return !!((await tx.goods_receipts.count({ where: live })) || (await tx.bills.count({ where: live })));
  }
  /** An approved or sent order is never rewritten: the change becomes a new version and the old one is cancelled. */
  revise(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const o = await this.load(tx, me, id, true);
      if (!['approved', 'sent'].includes(o.status)) throw new ConflictException(`This purchase order is ${o.status.replaceAll('_', ' ')}`);
      if (await this.used(tx, id)) throw new ConflictException('Goods or a bill were already recorded for this order');
      const { id: _, created_at: _c, updated_at: _u, ...copy } = o;
      const version = Number(/-R(\d+)$/.exec(o.number)?.[1] ?? 1) + 1;
      const next = await tx.purchase_orders.create({ data: { ...copy, status: 'draft', number: `${o.number.replace(/-R\d+$/, '')}-R${version}`, created_by: me.userId } });
      const lines = await tx.purchase_order_items.findMany({ where: { purchase_order_id: id } });
      await tx.purchase_order_items.createMany({ data: lines.map(({ id: _i, created_at: _x, updated_at: _y, ...l }) => ({ ...l, purchase_order_id: next.id })) });
      await tx.purchase_orders.update({ where: { id }, data: { status: 'cancelled', void_reason: `Replaced by ${next.number}`, voided_at: new Date() } });
      await link(tx, me, 'purchase_order', id, 'purchase_order', next.id);
      if (o.sales_order_id) await link(tx, me, 'sales_order', o.sales_order_id, 'purchase_order', next.id);
      await audit(tx, me, 'create', 'purchase_order', next.id, `Created ${next.number} from ${o.number}`);
      return { id: next.id, number: next.number };
    });
  }
  remove(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const o = await this.load(tx, me, id, true);
      if (o.status !== 'draft') throw new ConflictException('Only a draft can be deleted. Cancel it instead.');
      await tx.purchase_orders.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'purchase_order', id, `Deleted draft purchase order ${o.number}`);
      return { ok: true };
    });
  }

  /** Drafts from a quotation or an order: one per supplier, for everything or only for what stock cannot cover. */
  fromSales(me: Ctx, type: 'quotation' | 'sales_order', id: string, b: { supplier_id?: string | null; only_missing: boolean }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const module = type === 'quotation' ? 'quotations' : 'sales_orders';
      if (!me.permissions.has(`${module}:view`)) throw new NotFoundException('Not found');
      const src = await (tx as any)[module].findFirst({ where: { id, AND: visible(me) } });
      if (!src) throw new NotFoundException('Not found');
      if (['draft', 'cancelled', 'rejected', 'pending_approval'].includes(src.status)) throw new ConflictException(`This ${type.replace('_', ' ')} is ${src.status.replaceAll('_', ' ')}`);
      const rows = type === 'quotation' ? await tx.quotation_items.findMany({ where: { quotation_id: id }, orderBy: { line_no: 'asc' } }) : await tx.sales_order_items.findMany({ where: { sales_order_id: id }, orderBy: { line_no: 'asc' } });
      const need = new Map<string, Prisma.Decimal>();
      for (const l of rows) if (l.item_id) need.set(l.item_id, (need.get(l.item_id) ?? new D(0)).plus(l.quantity.minus('delivered_quantity' in l ? (l.delivered_quantity as Prisma.Decimal) : 0).mul(l.unit_factor)));
      if (b.only_missing && me.modules.has('stock')) {
        const have = await levels(tx, [...need.keys()]);
        for (const [item, q] of need) {
          const h = have.get(item)!;
          // An approved order is already inside "reserved"; a quotation is not.
          const free = h.on_hand.plus(h.incoming).minus(h.reserved).plus(type === 'sales_order' ? q : 0);
          need.set(item, D.min(q, D.max(0, q.minus(free))));
        }
      }
      const made = await this.bySupplier(tx, me, [...need].filter(([, q]) => q.gt(0)), b.supplier_id ?? null, type === 'sales_order' ? { sales_order_id: id } : {});
      if (!made.length) throw new ConflictException('Stock and open orders already cover everything');
      for (const o of made) await link(tx, me, type, id, 'purchase_order', o.id);
      return made;
    });
  }
  /** Drafts for items at or below their reorder level. */
  reorder(me: Ctx, items: string[], supplier_id: string | null) {
    return this.db.tenant(me.companyId, async (tx) => {
      const rows = await tx.items.findMany({ where: { id: { in: items }, deleted_at: null, is_active: true, track_stock: true } });
      const have = await levels(tx, rows.map((r) => r.id));
      const need = rows.map((i): [string, Prisma.Decimal] => { const h = have.get(i.id)!; return [i.id, D.max(i.reorder_quantity, i.reorder_level.minus(h.on_hand).minus(h.incoming).plus(h.reserved))]; });
      const made = await this.bySupplier(tx, me, need.filter(([, q]) => q.gt(0)), supplier_id, {});
      if (!made.length) throw new ConflictException('Nothing to order');
      return made;
    });
  }
  private async bySupplier(tx: Tx, me: Ctx, need: [string, Prisma.Decimal][], fallback: string | null, extra: { sales_order_id?: string }) {
    const items = new Map((await tx.items.findMany({ where: { id: { in: need.map(([i]) => i) }, deleted_at: null } })).map((i) => [i.id, i]));
    const sells = await tx.supplier_items.findMany({ where: { item_id: { in: [...items.keys()] }, suppliers: { is_active: true, deleted_at: null } }, orderBy: [{ is_preferred: 'desc' }, { price: { sort: 'asc', nulls: 'last' } }] });
    const groups = new Map<string, OrderInput['lines']>();
    const without: string[] = [];
    for (const [id, q] of need) {
      const item = items.get(id);
      if (!item) continue;
      const offer = sells.find((s) => s.item_id === id);
      const supplier = offer?.supplier_id ?? fallback;
      if (!supplier) { without.push(item.name); continue; }
      groups.set(supplier, [...(groups.get(supplier) ?? []), { item_id: id, unit_id: item.base_unit_id, quantity: D.max(q, offer?.min_quantity ?? 0).toDecimalPlaces(4).toString() }]);
    }
    if (without.length) throw new BadRequestException({ message: `No supplier is set for ${without.slice(0, 5).join(', ')}${without.length > 5 ? ` and ${without.length - 5} more` : ''}. Choose one.`, fields: [{ field: 'supplier_id', message: 'Choose a supplier for these items' }] });
    const made = [];
    for (const [supplier_id, lines] of groups) { const o = await this.create(tx, me, { supplier_id, lines }, extra); made.push({ id: o.id, number: o.number }); }
    return made;
  }
}
