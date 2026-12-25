import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, optionalText, sorted } from '../common/http.js';
import { history, link, related, settings } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { contains, day, hideCost, inBranch, today, visible } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { base, batchFor, receive, sum, undo, value, warehouseFor } from '../inventory/stock.js';
import { quantity } from '../items/items.controller.js';
import { openDay, post, reverse } from '../ledger/ledger.js';
import { amount } from './costing.js';
import { dates, refreshOrder, supplierFor, type PurchaseList } from './orders.js';

const D = Prisma.Decimal;
export const receiptInput = z.strictObject({
  supplier_id: z.uuid('Choose a supplier'), warehouse_id: z.uuid().nullish(), doc_date: z.iso.date().optional(), supplier_reference: optionalText(100), landed_cost: amount.default('0'), notes: optionalText(2000),
  purchase_order_id: z.uuid().nullish(), bill_id: z.uuid().nullish(),
  lines: z.array(z.strictObject({
    item_id: z.uuid(), unit_id: z.uuid(), quantity, damaged_quantity: quantity.default('0'), unit_cost: amount.nullish(), purchase_order_item_id: z.uuid().nullish(),
    batch_number: optionalText(60), manufactured_on: z.iso.date().nullish(), expires_on: z.iso.date().nullish(),
  })).min(1, 'Add at least one item').max(300),
});
export type ReceiptInput = z.infer<typeof receiptInput>;
/** Cost of one base unit, as the supplier charges it. */
export const perBase = (l: { unit_cost: Prisma.Decimal; unit_factor: Prisma.Decimal }) => l.unit_cost.div(l.unit_factor).toDecimalPlaces(6);

@Injectable()
export class GoodsReceipts {
  constructor(private readonly db: Db) {}

  async load(tx: Tx, me: Ctx, id: string, lock = false) {
    if (lock) await tx.$queryRaw`SELECT 1 FROM goods_receipts WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.goods_receipts.findFirst({ where: { id, AND: visible(me, null, false), ...inBranch(me) } });
    if (!r) throw new NotFoundException('Goods receipt not found');
    return r;
  }
  list(me: Ctx, q: PurchaseList) {
    const where: Prisma.goods_receiptsWhereInput = {
      AND: visible(me, null, false), ...inBranch(me), status: q.status, supplier_id: q.supplier_id, doc_date: dates(q),
      ...(q.q && { OR: [{ number: contains(q.q) }, { supplier_reference: contains(q.q) }, { suppliers: { name: contains(q.q) } }] }),
    };
    return this.db.tenant(me.companyId, async (tx) => ({
      total: await tx.goods_receipts.count({ where }),
      rows: hideCost(me, (await tx.goods_receipts.findMany({ where, orderBy: sorted<Prisma.goods_receiptsOrderByWithRelationInput>(q.sort, { ...columns('number', 'doc_date', 'status', 'supplier_reference'), supplier: (d) => ({ suppliers: { name: d } }) }, [{ doc_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { suppliers: { select: { name: true } }, warehouses: { select: { name: true } }, purchase_orders: { select: { number: true } } } }))
        .map(({ suppliers, warehouses, purchase_orders, ...r }) => ({ ...r, supplier: suppliers.name, warehouse: warehouses.name, purchase_order: purchase_orders?.number ?? null }))),
    }));
  }
  one(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const r = await this.load(tx, me, id);
      const lines = await tx.goods_receipt_items.findMany({ where: { goods_receipt_id: id }, orderBy: { line_no: 'asc' }, include: { units: { select: { symbol: true } }, items: { select: { name: true, sku: true, track_expiry: true } }, batches: true } });
      const s = await tx.suppliers.findUniqueOrThrow({ where: { id: r.supplier_id }, select: { id: true, name: true, phone: true, address: true } });
      const w = await tx.warehouses.findUniqueOrThrow({ where: { id: r.warehouse_id }, select: { name: true } });
      return hideCost(me, {
        ...r, supplier: s, warehouse: w.name, goods_value: me.canSeeCost ? sum(lines.map((l) => l.quantity.mul(l.unit_cost))) : undefined,
        lines: lines.map(({ units, items, batches, ...l }) => ({ ...l, unit: units?.symbol ?? '', description: items.name, sku: items.sku, track_expiry: items.track_expiry, batch_number: batches?.batch_number ?? null, expires_on: batches?.expires_on ?? null, manufactured_on: batches?.manufactured_on ?? null })),
        billed: !!(await tx.bills.count({ where: { goods_receipt_id: id, status: { not: 'void' }, deleted_at: null } })) || !!(await tx.bill_items.count({ where: { goods_receipt_items: { goods_receipt_id: id }, bills: { status: { not: 'void' }, deleted_at: null } } })),
        related: await related(tx, me, 'goods_receipt', id), history: await history(tx, 'goods_receipt', id),
      });
    });
  }

  /** A filled-in form for the goods still to come, so the receiver only corrects quantities and adds batches. Saves nothing. */
  template(me: Ctx, from: 'purchase_order' | 'bill', id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const isOrder = from === 'purchase_order';
      const src = isOrder ? await tx.purchase_orders.findFirst({ where: { id, AND: visible(me, null) }, include: { suppliers: true } }) : await tx.bills.findFirst({ where: { id, AND: visible(me, null) }, include: { suppliers: true } });
      if (!src) throw new NotFoundException(isOrder ? 'Purchase order not found' : 'Bill not found');
      if (isOrder ? !['approved', 'sent', 'partially_received'].includes(src.status) : src.status !== 'posted') throw new ConflictException(`This ${isOrder ? 'purchase order' : 'bill'} is ${src.status.replaceAll('_', ' ')}`);
      if ('goods_receipt_id' in src && src.goods_receipt_id) throw new ConflictException('The goods of this bill were already received');
      const include = { items: true, units: { select: { symbol: true } } } as const;
      const rows = isOrder ? await tx.purchase_order_items.findMany({ where: { purchase_order_id: id }, orderBy: { line_no: 'asc' }, include }) : await tx.bill_items.findMany({ where: { bill_id: id, goods_receipt_item_id: null }, orderBy: { line_no: 'asc' }, include });
      // What the supplier already credited is not coming any more.
      const credited = isOrder ? [] : await tx.supplier_credit_items.groupBy({ by: ['bill_item_id'], where: { bill_item_id: { in: rows.map((l) => l.id) }, supplier_credits: { status: 'posted' } }, _sum: { quantity: true } });
      const lines = rows.flatMap((l) => {
        const left = 'received_quantity' in l ? l.quantity.minus(l.received_quantity as Prisma.Decimal) : l.quantity.minus(credited.find((c) => c.bill_item_id === l.id)?._sum.quantity ?? 0);
        if (!l.items?.track_stock || left.lte(0)) return [];
        return [{ item_id: l.item_id, unit_id: l.unit_id, unit: l.units?.symbol, description: l.items.name, sku: l.items.sku, track_expiry: l.items.track_expiry, quantity: left, unit_cost: l.line_total.div(l.quantity).toDecimalPlaces(4), purchase_order_item_id: isOrder ? l.id : (l as { purchase_order_item_id: string | null }).purchase_order_item_id }];
      });
      if (!lines.length) throw new ConflictException('Everything was already received');
      return hideCost(me, { supplier: { id: src.supplier_id, name: src.suppliers.name }, warehouse_id: 'warehouse_id' in src ? src.warehouse_id : null, purchase_order_id: isOrder ? id : (src as { purchase_order_id: string | null }).purchase_order_id, bill_id: isOrder ? null : id, source: src.number, lines });
    });
  }

  save(me: Ctx, id: string | null, b: ReceiptInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.load(tx, me, id, true) : null;
      if (before && before.status !== 'draft') throw new ConflictException('Only a draft can be changed');
      if (before) { b.purchase_order_id = before.purchase_order_id; b.bill_id = null; }
      const supplier = await supplierFor(tx, b.supplier_id);
      const warehouse_id = await warehouseFor(tx, me, b.warehouse_id);
      const s = await settings(tx);
      if (b.purchase_order_id) {
        const o = await tx.purchase_orders.findFirst({ where: { id: b.purchase_order_id, AND: visible(me, null) } });
        if (!o || o.supplier_id !== supplier.id) throw new BadRequestException('This order is from another supplier');
      }
      if (b.bill_id && !(await tx.bills.findFirst({ where: { id: b.bill_id, supplier_id: supplier.id, status: 'posted', goods_receipt_id: null, deleted_at: null } }))) throw new BadRequestException('This bill cannot be received');
      const items = new Map((await tx.items.findMany({ where: { id: { in: b.lines.map((l) => l.item_id) }, deleted_at: null }, include: { unit_conversions: true, supplier_items: { where: { supplier_id: supplier.id } } } })).map((i) => [i.id, i]));
      const ordered = new Map((await tx.purchase_order_items.findMany({ where: { purchase_order_id: b.purchase_order_id ?? '00000000-0000-0000-0000-000000000000' } })).map((l) => [l.id, l]));
      const billed = b.bill_id ? await tx.bill_items.findMany({ where: { bill_id: b.bill_id } }) : [];
      const old = before ? await tx.goods_receipt_items.findMany({ where: { goods_receipt_id: before.id } }) : [];
      const lines = [];
      for (const [n, l] of b.lines.entries()) {
        const item = items.get(l.item_id);
        if (!item) throw new BadRequestException(`Line ${n + 1}: this item does not exist any more`);
        if (!item.track_stock) throw new BadRequestException(`${item.name} is not kept in stock`);
        const factor = l.unit_id === item.base_unit_id ? new D(1) : item.unit_conversions.find((c) => c.unit_id === l.unit_id)?.factor;
        if (!factor) throw new BadRequestException(`${item.name} does not have this unit`);
        if (!Number(l.quantity) && !Number(l.damaged_quantity)) throw new BadRequestException(`${item.name}: enter how many arrived`);
        const po = l.purchase_order_item_id ? ordered.get(l.purchase_order_item_id) : undefined;
        if (l.purchase_order_item_id && (!po || po.item_id !== l.item_id || po.unit_id !== l.unit_id)) throw new BadRequestException(`${item.name}: this line does not match the purchase order`);
        const bill = billed.find((x) => x.item_id === l.item_id && x.unit_id === l.unit_id);
        const known = bill ?? po;
        // Someone who cannot see costs receives at the ordered price, never at a price they typed.
        const typed = me.canSeeCost && l.unit_cost ? new D(l.unit_cost) : null;
        const kept = me.canSeeCost ? null : old.find((x) => x.item_id === l.item_id && x.unit_id === l.unit_id)?.unit_cost;
        const unit_cost = typed ?? kept ?? (known ? known.line_total.div(known.quantity).toDecimalPlaces(6) : (item.supplier_items[0]?.price ?? item.purchase_price).mul(factor));
        lines.push({
          company_id: me.companyId, line_no: n + 1, item_id: item.id, unit_id: l.unit_id, unit_factor: factor, quantity: new D(l.quantity), damaged_quantity: new D(l.damaged_quantity), unit_cost, purchase_order_item_id: l.purchase_order_item_id ?? null,
          batch_id: Number(l.quantity) ? await batchFor(tx, me, item, l, `lines.${n}`) : null,
        });
      }
      const data = { supplier_id: supplier.id, warehouse_id, doc_date: b.doc_date ? day(b.doc_date) : today(s.timezone), supplier_reference: b.supplier_reference, landed_cost: me.canSeeCost ? b.landed_cost : (before?.landed_cost ?? '0'), notes: b.notes };
      const r = before
        ? await tx.goods_receipts.update({ where: { id: before.id }, data })
        : await tx.goods_receipts.create({ data: { ...data, purchase_order_id: b.purchase_order_id, number: await nextNumber(tx, 'goods_receipt'), company_id: me.companyId, created_by: me.userId } });
      await tx.goods_receipt_items.deleteMany({ where: { goods_receipt_id: r.id } });
      await tx.goods_receipt_items.createMany({ data: lines.map((l) => ({ ...l, goods_receipt_id: r.id })) });
      if (!before && b.purchase_order_id) await link(tx, me, 'purchase_order', b.purchase_order_id, 'goods_receipt', r.id);
      if (!before && b.bill_id) {
        await link(tx, me, 'bill', b.bill_id, 'goods_receipt', r.id);
        await tx.bills.update({ where: { id: b.bill_id }, data: { goods_receipt_id: r.id } });
      }
      await audit(tx, me, before ? 'update' : 'create', 'goods_receipt', r.id, `${before ? 'Changed' : 'Created'} goods receipt ${r.number}`, { before, after: r });
      return hideCost(me, r);
    });
  }

  /** Puts the goods into stock. */
  post(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const r = await this.load(tx, me, id, true);
      if (r.status !== 'draft') throw new ConflictException('These goods were already received');
      if (r.purchase_order_id) {
        const [o] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM purchase_orders WHERE id = ${r.purchase_order_id}::uuid FOR UPDATE`;
        if (!o || !['approved', 'sent', 'partially_received'].includes(o.status)) throw new ConflictException(`The purchase order is ${o?.status.replaceAll('_', ' ')}`);
      }
      const lines = await tx.goods_receipt_items.findMany({ where: { goods_receipt_id: id }, orderBy: { line_no: 'asc' }, include: { items: { select: { name: true, track_expiry: true } } } });
      const good = lines.filter((l) => l.quantity.gt(0));
      for (const l of good) if (l.items.track_expiry && me.modules.has('batches') && !l.batch_id) throw new BadRequestException(`${l.items.name}: enter the expiry date`);
      for (const l of lines) {
        if (!l.purchase_order_item_id) continue;
        const n = await tx.$executeRaw`UPDATE purchase_order_items SET received_quantity = received_quantity + ${l.quantity} WHERE id = ${l.purchase_order_item_id}::uuid AND received_quantity + ${l.quantity} <= quantity`;
        if (!n) throw new ConflictException(`${l.items.name}: this is more than the order has left. Put the extra on a line of its own, without the order.`);
      }
      // Freight and customs are spread over the goods by value, or by quantity when the goods were free.
      const worth = good.map((l) => value(base(l.quantity, l.unit_factor), perBase(l)));
      const shares = sum(worth).gt(0) ? worth : good.map((l) => base(l.quantity, l.unit_factor));
      const whole = sum(shares);
      if (r.landed_cost.gt(0) && whole.isZero()) throw new BadRequestException('There are no goods to carry the extra cost');
      const total = await receive(tx, me, r.warehouse_id, good.map((l, i) => {
        const q = base(l.quantity, l.unit_factor);
        return { item_id: l.item_id, line: l.id, batch_id: l.batch_id, quantity: q, unit_cost: worth[i]!.plus(r.landed_cost.mul(shares[i]!).div(whole)).div(q).toDecimalPlaces(6) };
      }), { type: 'goods_receipt', id, reason: 'Goods receipt' });
      await post(tx, me, { date: r.doc_date, memo: `Goods receipt ${r.number}`, type: 'goods_receipt', id }, [{ account: 'inventory', debit: total }, { account: 'grn_clearing', credit: total, supplier_id: r.supplier_id }]);
      for (const l of good) {
        // Remembers what this supplier charges, for the next order.
        const price = l.unit_cost.div(l.unit_factor).toDecimalPlaces(4);
        if (price.gt(0)) await tx.supplier_items.upsert({ where: { company_id_supplier_id_item_id: { company_id: me.companyId, supplier_id: r.supplier_id, item_id: l.item_id } }, update: { price }, create: { company_id: me.companyId, created_by: me.userId, supplier_id: r.supplier_id, item_id: l.item_id, price } });
        // A bill that came before the goods now knows which goods it pays for.
        await tx.bill_items.updateMany({ where: { item_id: l.item_id, unit_id: l.unit_id, goods_receipt_item_id: null, bills: { goods_receipt_id: id, status: 'posted' } }, data: { goods_receipt_item_id: l.id } });
      }
      await tx.goods_receipts.update({ where: { id }, data: { status: 'posted' } });
      if (r.purchase_order_id) await refreshOrder(tx, me, r.purchase_order_id);
      await audit(tx, me, 'post', 'goods_receipt', id, `Received goods ${r.number}`);
      return { ok: true };
    });
  }

  void(me: Ctx, id: string, reason: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const r = await this.load(tx, me, id, true);
      if (r.status !== 'posted') throw new ConflictException('Only received goods can be voided');
      if (await tx.bill_items.count({ where: { goods_receipt_items: { goods_receipt_id: id }, bills: { status: { not: 'void' }, deleted_at: null } } })) throw new ConflictException('These goods are on a bill. Void or delete the bill first.');
      const difference = await undo(tx, me, 'goods_receipt', id, 'Void goods receipt');
      await reverse(tx, me, 'goods_receipt', id, r.doc_date, `Void goods receipt ${r.number}`);
      await post(tx, me, { date: await openDay(tx, r.doc_date), memo: `Void goods receipt ${r.number}: cost difference`, type: 'goods_receipt_void', id }, [{ account: 'cogs', debit: difference }, { account: 'inventory', credit: difference }]);
      await tx.$executeRaw`UPDATE purchase_order_items o SET received_quantity = o.received_quantity - g.q FROM (SELECT purchase_order_item_id, sum(quantity) q FROM goods_receipt_items WHERE goods_receipt_id = ${id}::uuid GROUP BY 1) g WHERE o.id = g.purchase_order_item_id`;
      await tx.goods_receipts.update({ where: { id }, data: { status: 'void', void_reason: reason } });
      if (r.purchase_order_id) await refreshOrder(tx, me, r.purchase_order_id);
      await audit(tx, me, 'void', 'goods_receipt', id, `Voided goods receipt ${r.number}: ${reason}`);
      return { ok: true };
    });
  }
  remove(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const r = await this.load(tx, me, id, true);
      if (r.status !== 'draft') throw new ConflictException('Only a draft can be deleted. Void it instead.');
      await tx.goods_receipts.update({ where: { id }, data: { deleted_at: new Date() } });
      await tx.bills.updateMany({ where: { goods_receipt_id: id, status: 'posted' }, data: { goods_receipt_id: null } });
      await audit(tx, me, 'delete', 'goods_receipt', id, `Deleted draft goods receipt ${r.number}`);
      return { ok: true };
    });
  }
}
