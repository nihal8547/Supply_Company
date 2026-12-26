import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, optionalText, sorted, text } from '../common/http.js';
import { history, link, related, settings } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { addDays, contains, day, today, visible } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { base, receive, revalue, undo, value, warehouseFor } from '../inventory/stock.js';
import { detach, settlements, standing } from '../accounts/settle.js';
import { openDay, post, reverse, type Entry } from '../ledger/ledger.js';
import { costLines, LINE_ACCOUNTS, purchaseLine } from './costing.js';
import { fxFor, keepRate, lastRate, rate } from './fx.js';
import { dates, refreshOrder, supplierFor, type PurchaseList } from './orders.js';
import { perBase } from './receipts.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
export const billInput = z.strictObject({
  supplier_id: z.uuid('Choose a supplier'), supplier_invoice_number: text(60), doc_date: z.iso.date().optional(), due_date: z.iso.date().nullish(), branch_id: z.uuid().nullish(), notes: optionalText(2000),
  purchase_order_id: z.uuid().nullish(), goods_receipt_id: z.uuid().nullish(), exchange_rate: rate.nullish(), lines: z.array(purchaseLine).min(1, 'Add at least one line').max(300),
});
export type BillInput = z.infer<typeof billInput>;

@Injectable()
export class Bills {
  constructor(private readonly db: Db) {}

  async load(tx: Tx, me: Ctx, id: string, lock = false) {
    if (lock) await tx.$queryRaw`SELECT 1 FROM bills WHERE id = ${id}::uuid FOR UPDATE`;
    const b = await tx.bills.findFirst({ where: { id, AND: visible(me, null) } });
    if (!b) throw new NotFoundException('Bill not found');
    return b;
  }
  list(me: Ctx, q: PurchaseList) {
    return this.db.tenant(me.companyId, async (tx) => {
      const now = today((await settings(tx)).timezone);
      const unpaid = q.status === 'unpaid' || q.status === 'overdue';
      const where: Prisma.billsWhereInput = {
        AND: visible(me, null), supplier_id: q.supplier_id, doc_date: dates(q), status: unpaid || q.status === 'paid' ? 'posted' : q.status, ...(q.status === 'paid' && { amount_paid: { gte: tx.bills.fields.total } }), ...(unpaid && { amount_paid: { lt: tx.bills.fields.total } }), ...(q.status === 'overdue' && { due_date: { lt: now } }),
        ...(q.q && { OR: [{ number: contains(q.q) }, { supplier_invoice_number: contains(q.q) }, { suppliers: { name: contains(q.q) } }] }),
      };
      const rows = await tx.bills.findMany({ where, orderBy: sorted<Prisma.billsOrderByWithRelationInput>(q.sort, { ...columns('number', 'doc_date', 'status', 'total', 'due_date', 'supplier_invoice_number'), supplier: (d) => ({ suppliers: { name: d } }) }, [{ doc_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { suppliers: { select: { name: true } } } });
      return { total: await tx.bills.count({ where }), rows: rows.map(({ suppliers, ...r }) => ({ ...r, supplier: suppliers.name, ...standing(r, now) })) };
    });
  }
  one(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const b = await this.load(tx, me, id);
      const lines = await tx.bill_items.findMany({ where: { bill_id: id }, orderBy: { line_no: 'asc' }, include: { units: { select: { symbol: true } }, items: { select: { sku: true, track_stock: true } }, accounts: { select: { name: true } } } });
      const s = await tx.suppliers.findUniqueOrThrow({ where: { id: b.supplier_id }, select: { id: true, name: true, phone: true, email: true, address: true, tax_number: true } });
      const waits = b.status === 'posted' && !b.goods_receipt_id && me.modules.has('goods_receipts') && lines.some((l) => l.items?.track_stock && !l.goods_receipt_item_id);
      return {
        ...b, supplier: s, awaiting_goods: waits, problems: b.status === 'void' ? [] : await this.check(tx, me, b),
        lines: lines.map(({ units, items, accounts, ...l }) => ({ ...l, unit: units?.symbol ?? '', sku: items?.sku ?? '', account: accounts?.name ?? null })),
        ...standing(b, today((await settings(tx)).timezone)), settlements: await settlements(tx, me, 'supplier', id), related: await related(tx, me, 'bill', id), history: await history(tx, 'bill', id),
      };
    });
  }
  /** Accounts for lines that are not items. */
  options(me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => ({
      accounts: await tx.accounts.findMany({ where: LINE_ACCOUNTS, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, system_key: true } }),
    }));
  }

  /** A filled-in bill for what was received, or ordered, and not billed yet. Saves nothing. */
  template(me: Ctx, from: 'purchase_order' | 'goods_receipt', id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const order = from === 'purchase_order';
      const src = order ? await tx.purchase_orders.findFirst({ where: { id, AND: visible(me, null) }, include: { suppliers: true } }) : await tx.goods_receipts.findFirst({ where: { id, AND: visible(me, null, false) }, include: { suppliers: true } });
      if (!src) throw new NotFoundException(order ? 'Purchase order not found' : 'Goods receipt not found');
      if (order ? !['approved', 'sent', 'partially_received', 'received'].includes(src.status) : src.status !== 'posted') throw new ConflictException(`This ${from.replaceAll('_', ' ')} is ${src.status.replaceAll('_', ' ')}`);
      const include = { items: { select: { name: true, sku: true, track_stock: true } }, units: { select: { symbol: true } }, purchase_order_items: true } as const;
      const received = await tx.goods_receipt_items.findMany({ where: order ? { goods_receipts: { purchase_order_id: id, status: 'posted' }, purchase_order_item_id: { not: null } } : { goods_receipt_id: id }, orderBy: [{ created_at: 'asc' }, { line_no: 'asc' }], include });
      const done = await this.billed(tx, received.map((r) => r.id));
      const s = await settings(tx);
      const currency = src.suppliers.currency && src.suppliers.currency !== s.currency ? src.suppliers.currency : null;
      const per = (currency && (await lastRate(tx, currency))) || new D(1);
      const lines = received.flatMap((r) => {
        const left = r.quantity.minus(done.get(r.id) ?? 0);
        const po = r.purchase_order_items;
        return left.gt(0) ? [{ item_id: r.item_id, unit_id: r.unit_id, unit: r.units?.symbol, description: r.items.name, sku: r.items.sku, quantity: left, unit_price: po?.foreign_price ?? po?.unit_price ?? r.unit_cost.div(per).toDecimalPlaces(4), discount_percent: po?.discount_percent ?? '0', tax_rate_id: po?.tax_rate_id ?? null, purchase_order_item_id: r.purchase_order_item_id, goods_receipt_item_id: r.id }] : [];
      });
      if (order) {
        // Goods that have not come yet are offered only when nothing was received at all; services always are.
        const rest = await tx.purchase_order_items.findMany({ where: { purchase_order_id: id }, orderBy: { line_no: 'asc' }, include: { items: { select: { name: true, sku: true, track_stock: true } }, units: { select: { symbol: true } } } });
        for (const l of rest) {
          const left = l.quantity.minus(l.billed_quantity);
          const goods = l.items?.track_stock && me.modules.has('goods_receipts');
          if (left.lte(0) || (goods && received.length)) continue;
          lines.push({ item_id: l.item_id!, unit_id: l.unit_id, unit: l.units?.symbol, description: l.description, sku: l.items?.sku ?? '', quantity: left, unit_price: l.foreign_price ?? l.unit_price, discount_percent: l.discount_percent, tax_rate_id: l.tax_rate_id, purchase_order_item_id: l.id, goods_receipt_item_id: null as unknown as string });
        }
      }
      if (!lines.length) throw new ConflictException('Everything was already billed');
      return { supplier: { id: src.supplier_id, name: src.suppliers.name }, purchase_order_id: order ? id : (src as { purchase_order_id: string | null }).purchase_order_id, goods_receipt_id: order ? null : id, supplier_invoice_number: 'supplier_reference' in src ? (src.supplier_reference ?? '') : '', source: src.number, currency, exchange_rate: currency ? await lastRate(tx, currency) : null, lines };
    });
  }
  private async billed(tx: Tx, ids: string[], except?: string) {
    const rows = await tx.bill_items.groupBy({ by: ['goods_receipt_item_id'], where: { goods_receipt_item_id: { in: ids }, bill_id: { not: except }, bills: { status: { not: 'void' }, deleted_at: null } }, _sum: { quantity: true } });
    return new Map(rows.map((r) => [r.goods_receipt_item_id!, r._sum.quantity ?? new D(0)]));
  }

  save(me: Ctx, id: string | null, b: BillInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.load(tx, me, id, true) : null;
      if (before && before.status !== 'draft') throw new ConflictException('Only a draft can be changed');
      const s = await settings(tx);
      const supplier = await supplierFor(tx, b.supplier_id);
      const order = before ? before.purchase_order_id : (b.purchase_order_id ?? null);
      const receipt = before ? before.goods_receipt_id : (b.goods_receipt_id ?? null);
      if (order && !(await tx.purchase_orders.findFirst({ where: { id: order, supplier_id: supplier.id, AND: visible(me, null) } }))) throw new BadRequestException('This order is from another supplier');
      if (receipt && !(await tx.goods_receipts.findFirst({ where: { id: receipt, supplier_id: supplier.id, status: 'posted', deleted_at: null } }))) throw new BadRequestException('These goods came from another supplier');
      if (await tx.bills.findFirst({ where: { supplier_id: supplier.id, supplier_invoice_number: { equals: b.supplier_invoice_number, mode: 'insensitive' }, status: { not: 'void' }, deleted_at: null, id: { not: id ?? undefined } } })) throw new ConflictException({ message: `Invoice ${b.supplier_invoice_number} of ${supplier.name} was already entered`, fields: [{ field: 'supplier_invoice_number', message: 'Already entered' }] });
      const doc_date = b.doc_date ? day(b.doc_date) : today(s.timezone);
      const due_date = b.due_date ? day(b.due_date) : addDays(doc_date, supplier.payment_terms_days);
      if (due_date < doc_date) throw new BadRequestException('The due date is before the bill date');
      const branch_id = b.branch_id ?? me.branchIds[0] ?? null;
      if (me.branchIds.length && branch_id && !me.branchIds.includes(branch_id)) throw new ForbiddenException('You do not work in this branch');
      const fx = await fxFor(tx, supplier, s, b.exchange_rate, doc_date);
      const { lines, totals } = await costLines(tx, supplier.id, b.lines, s.decimals, fx);
      if (fx && b.exchange_rate) await keepRate(tx, me, fx.currency, doc_date, fx.rate);
      // Each line may only point at goods and orders of this supplier.
      const goods = new Map((await tx.goods_receipt_items.findMany({ where: { id: { in: lines.flatMap((l) => l.goods_receipt_item_id ?? []) }, goods_receipts: { supplier_id: supplier.id, status: 'posted' } } })).map((g) => [g.id, g]));
      const orders = new Map((await tx.purchase_order_items.findMany({ where: { id: { in: lines.flatMap((l) => l.purchase_order_item_id ?? []) }, purchase_orders: { supplier_id: supplier.id, id: order ?? undefined } } })).map((o) => [o.id, o]));
      for (const l of lines) {
        const g = l.goods_receipt_item_id ? goods.get(l.goods_receipt_item_id) : null;
        if (l.goods_receipt_item_id && (!g || g.item_id !== l.item_id || g.unit_id !== l.unit_id)) throw new BadRequestException(`${l.description}: this line does not match the goods received`);
        if (g) l.purchase_order_item_id = g.purchase_order_item_id;
        const o = l.purchase_order_item_id && !g ? orders.get(l.purchase_order_item_id) : null;
        if (l.purchase_order_item_id && !g && (!o || o.item_id !== l.item_id || o.unit_id !== l.unit_id)) throw new BadRequestException(`${l.description}: this line does not match the purchase order`);
      }
      const data = { supplier_id: supplier.id, supplier_invoice_number: b.supplier_invoice_number, doc_date, due_date, branch_id, currency: fx?.currency ?? s.currency, exchange_rate: fx?.rate ?? 1, notes: b.notes, ...totals };
      const bill = before
        ? await tx.bills.update({ where: { id: before.id }, data })
        : await tx.bills.create({ data: { ...data, purchase_order_id: order, goods_receipt_id: receipt, number: await nextNumber(tx, 'bill'), company_id: me.companyId, created_by: me.userId, ai_generated: !!me.ai } });
      await tx.bill_items.deleteMany({ where: { bill_id: bill.id } });
      await tx.bill_items.createMany({ data: lines.map((l, i) => ({ ...l, line_no: i + 1, company_id: me.companyId, bill_id: bill.id })) });
      if (!before && receipt) await link(tx, me, 'goods_receipt', receipt, 'bill', bill.id);
      if (!before && order) await link(tx, me, 'purchase_order', order, 'bill', bill.id);
      const problems = await this.check(tx, me, bill);
      const compared = lines.some((l) => l.purchase_order_item_id || l.goods_receipt_item_id);
      await tx.bills.update({ where: { id: bill.id }, data: { match_status: compared ? (problems.length ? 'mismatch' : 'matched') : null } });
      await audit(tx, me, before ? 'update' : 'create', 'bill', bill.id, `${before ? 'Changed' : 'Entered'} bill ${bill.number}`, { before, after: bill });
      return { ...bill, problems };
    });
  }

  /** Compares the bill with the order and with the goods that arrived. */
  private async check(tx: Tx, me: Ctx, bill: { id: string; currency: string; exchange_rate: Dec; foreign_total: Dec | null }) {
    const { decimals } = await tx.currencies.findUniqueOrThrow({ where: { code: bill.currency } });
    const cent = new D(10).pow(-decimals);
    const lines = await tx.bill_items.findMany({ where: { bill_id: bill.id }, orderBy: { line_no: 'asc' }, include: { goods_receipt_items: true, purchase_order_items: true, items: { select: { track_stock: true } }, units: { select: { symbol: true } } } });
    const others = await this.billed(tx, lines.flatMap((l) => l.goods_receipt_item_id ?? []), bill.id);
    const problems: { line_no: number; message: string }[] = [];
    for (const l of lines) {
      const g = l.goods_receipt_items;
      const o = l.purchase_order_items;
      const add = (m: string) => problems.push({ line_no: l.line_no, message: `${l.description}: ${m}` });
      if (g) {
        const left = g.quantity.minus(others.get(g.id) ?? 0);
        if (l.quantity.gt(left)) add(`billed ${l.quantity} ${l.units?.symbol ?? ''}, but only ${D.max(left, 0)} received and not billed yet`);
      } else if (o && l.items?.track_stock && me.modules.has('goods_receipts')) add('the goods have not been received yet');
      // With a supplier in another currency the agreed amounts are compared. Goods without an order were given a cost by hand, at some day's rate, so a few percent are normal there.
      const billed = l.foreign_total ?? l.line_total;
      const expected = o ? (l.foreign_total ? o.foreign_total! : o.line_total).mul(l.quantity).div(o.quantity) : g ? g.unit_cost.mul(l.quantity).div(l.foreign_total ? bill.exchange_rate : 1) : null;
      const allowed = l.foreign_total && !o && expected ? expected.mul('0.05') : cent;
      if (expected && billed.minus(expected).abs().gt(allowed)) add(`${billed.gt(expected) ? 'more' : 'less'} than ${o ? 'ordered' : 'received'}: ${billed.toFixed(decimals)} instead of ${expected.toFixed(decimals)}`);
    }
    return problems;
  }

  post(me: Ctx, id: string, accept: boolean) {
    return this.db.tenant(me.companyId, async (tx) => {
      const b = await this.load(tx, me, id, true);
      if (b.status !== 'draft') throw new ConflictException('This bill was already posted');
      const problems = await this.check(tx, me, b);
      if (problems.length) {
        if (!accept) throw new ConflictException({ message: 'The bill does not match the order or the goods received', problems });
        if (!me.permissions.has('bills:approve')) throw new ForbiddenException('Someone with approval rights must accept the difference');
        if (me.approveLimit !== null && b.total.gt(me.approveLimit)) throw new ForbiddenException(`You can approve up to ${me.approveLimit}`);
      }
      const lines = await tx.bill_items.findMany({ where: { bill_id: id }, orderBy: { line_no: 'asc' }, include: { items: true, goods_receipt_items: true } });
      const stock = me.modules.has('stock');
      const direct: { item_id: string; line: string; quantity: Dec; unit_cost: Dec }[] = [];
      const entries: Entry[] = [{ account: 'payable', credit: b.total, supplier_id: b.supplier_id }, { account: 'tax_payable', debit: b.tax_total, supplier_id: b.supplier_id }];
      for (const l of lines) {
        const q = base(l.quantity, l.unit_factor);
        if (l.goods_receipt_items) {
          // Clears what the receipt put aside. A different price on the bill corrects the cost of the goods.
          const cleared = value(q, perBase(l.goods_receipt_items));
          const { inventory, cogs } = await revalue(tx, l.item_id!, l.line_total.minus(cleared), q);
          entries.push({ account: 'grn_clearing', debit: cleared, supplier_id: b.supplier_id }, { account: 'inventory', debit: inventory }, { account: 'cogs', debit: cogs });
        } else if (stock && l.items?.track_stock) {
          // Without a goods receipt page the bill itself brings the goods in.
          if (me.modules.has('goods_receipts')) entries.push({ account: 'grn_clearing', debit: l.line_total, supplier_id: b.supplier_id });
          else direct.push({ item_id: l.item_id!, line: l.id, quantity: q, unit_cost: l.line_total.div(q).toDecimalPlaces(6) });
        } else entries.push({ account: l.account_id ?? l.items?.purchase_account_id ?? 'cogs', debit: l.line_total, description: l.description });
      }
      if (direct.length) {
        const total = await receive(tx, me, await warehouseFor(tx, me, null, b.branch_id), direct, { type: 'bill', id, reason: 'Bill' });
        const billed = direct.reduce((n, d) => n.plus(lines.find((l) => l.id === d.line)!.line_total), new D(0));
        entries.push({ account: 'inventory', debit: total }, { account: 'cogs', debit: billed.minus(total) }); // only fractions of a cent
      }
      await post(tx, me, { date: b.doc_date, memo: `Bill ${b.number} (${b.supplier_invoice_number})`, type: 'bill', id }, entries);
      await tx.bills.update({ where: { id }, data: { status: 'posted', posted_at: new Date(), ...(lines.some((l) => l.purchase_order_item_id || l.goods_receipt_item_id) && { match_status: problems.length ? 'mismatch' : 'matched' }) } });
      await this.count(tx, me, id, 1);
      await audit(tx, me, 'post', 'bill', id, `Posted bill ${b.number}${problems.length ? `, accepting ${problems.length} difference${problems.length > 1 ? 's' : ''}` : ''}`);
      return { ok: true };
    });
  }
  private async count(tx: Tx, me: Ctx, id: string, sign: 1 | -1) {
    const orders = await tx.$queryRaw<{ purchase_order_id: string }[]>`UPDATE purchase_order_items o SET billed_quantity = o.billed_quantity + ${sign}::int * x.q
      FROM (SELECT purchase_order_item_id, sum(quantity) q FROM bill_items WHERE bill_id = ${id}::uuid GROUP BY 1) x WHERE o.id = x.purchase_order_item_id RETURNING o.purchase_order_id`;
    for (const o of new Set(orders.map((x) => x.purchase_order_id))) await refreshOrder(tx, me, o);
  }

  void(me: Ctx, id: string, reason: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const b = await this.load(tx, me, id, true);
      if (b.status !== 'posted') throw new ConflictException('Only a posted bill can be voided');
      if (b.amount_paid.gt(0)) throw new ConflictException('This bill has payments. Void those first.');
      await detach(tx, 'supplier', id);
      const lines = await tx.bill_items.findMany({ where: { bill_id: id, goods_receipt_item_id: { not: null } }, include: { goods_receipt_items: true } });
      // Goods that came after the bill were received at its price, so there was nothing to correct for them.
      const after = new Set((await tx.document_links.findMany({ where: { from_type: 'bill', from_id: id, to_type: 'goods_receipt' } })).map((l) => l.to_id));
      const [was] = await tx.$queryRaw<{ v: Dec }[]>`SELECT coalesce(sum(l.debit - l.credit), 0) AS v FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id WHERE j.source_type = 'bill' AND j.source_id = ${id}::uuid AND a.system_key = 'inventory'`;
      const moved = await tx.stock_movements.findMany({ where: { source_type: 'bill', source_id: id } });
      let change = was!.v.minus(moved.reduce((n, m) => n.plus(value(m.quantity, m.unit_cost)), new D(0)));
      // Some of the goods may have been sold since, so the part that is still in stock is worked out again.
      for (const l of lines) {
        const g = l.goods_receipt_items!;
        if (after.has(g.goods_receipt_id)) continue;
        const q = base(l.quantity, l.unit_factor);
        change = change.plus((await revalue(tx, l.item_id!, value(q, perBase(g)).minus(l.line_total), q)).inventory);
      }
      if (moved.length) change = change.minus(await undo(tx, me, 'bill', id, 'Void bill'));
      await reverse(tx, me, 'bill', id, b.doc_date, `Void bill ${b.number}`);
      await post(tx, me, { date: await openDay(tx, b.doc_date), memo: `Void bill ${b.number}: cost difference`, type: 'bill_void', id }, [{ account: 'inventory', debit: change }, { account: 'cogs', credit: change }]);
      await this.count(tx, me, id, -1);
      await tx.bills.update({ where: { id }, data: { status: 'void', void_reason: reason, voided_at: new Date() } });
      await audit(tx, me, 'void', 'bill', id, `Voided bill ${b.number}: ${reason}`);
      return { ok: true };
    });
  }
  remove(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const b = await this.load(tx, me, id, true);
      if (b.status !== 'draft') throw new ConflictException('Only a draft can be deleted. Void it instead.');
      await tx.bills.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'bill', id, `Deleted draft bill ${b.number}`);
      return { ok: true };
    });
  }
  /** Only the due date and notes of a posted bill can change. */
  editPosted(me: Ctx, id: string, b: { due_date?: string; notes?: string | null }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await this.load(tx, me, id, true);
      if (before.status !== 'posted') throw new ConflictException('This bill is not posted');
      if (b.due_date && day(b.due_date) < before.doc_date) throw new BadRequestException('The due date is before the bill date');
      const after = await tx.bills.update({ where: { id }, data: { due_date: b.due_date ? day(b.due_date) : undefined, notes: b.notes } });
      await audit(tx, me, 'update', 'bill', id, `Changed due date or notes of bill ${before.number}`, { before, after });
      return { ok: true };
    });
  }
}
