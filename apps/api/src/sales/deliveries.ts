import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, optionalText, page, sorted, text } from '../common/http.js';
import { history, letterhead, link, related, settings } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { picture } from '../common/picture.js';
import { contains, day, inBranch, today, visible } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { base, issue, receive, undo, warehouseFor, type StockLine } from '../inventory/stock.js';
import { quantity } from '../items/items.controller.js';
import { notify } from '../messaging/notify.js';
import { openDay, post, reverse } from '../ledger/ledger.js';
import { SalesDocuments } from './documents.js';

const D = Prisma.Decimal;
export const deliveryInput = z.strictObject({
  customer_id: z.uuid('Choose a customer'), sales_order_id: z.uuid().nullish(), warehouse_id: z.uuid().nullish(), doc_date: z.iso.date().optional(), driver_name: optionalText(120), notes: optionalText(2000),
  lines: z.array(z.strictObject({ item_id: z.uuid(), unit_id: z.uuid(), quantity: quantity.refine((v) => Number(v) > 0, 'Must be more than 0'), batch_id: z.uuid().nullish(), sales_order_item_id: z.uuid().nullish() })).min(1, 'Add at least one item').max(300),
});
export type DeliveryInput = z.infer<typeof deliveryInput>;
export const deliveryList = page.extend({ status: z.string().max(30).optional(), customer_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });

export const signInput = z.strictObject({
  received_by: text(120), signature: picture(150), photo: picture(500).nullish(),
  /** Lines the customer did not take in full, with what they took. Every other line was taken. */
  accepted: z.array(z.strictObject({ line: z.uuid(), quantity })).max(300).default([]), refused_reason: optionalText(300),
  latitude: z.number().min(-90).max(90).nullish(), longitude: z.number().min(-180).max(180).nullish(),
});
type Sign = z.infer<typeof signInput>;

@Injectable()
export class DeliveryNotes {
  constructor(private readonly db: Db, private readonly sales: SalesDocuments) {}

  /** People limited to their own records see their own customers' deliveries and those they drive. */
  private seen(me: Ctx): Prisma.delivery_notesWhereInput {
    return { deleted_at: null, ...inBranch(me), ...(me.ownRecordsOnly && { OR: [{ created_by: me.userId }, { customers: { salesman_id: me.userId } }, { drivers: { user_id: me.userId } }] }) };
  }
  async load(tx: Tx, me: Ctx, id: string, lock = false) {
    if (lock) await tx.$queryRaw`SELECT 1 FROM delivery_notes WHERE id = ${id}::uuid FOR UPDATE`;
    const n = await tx.delivery_notes.findFirst({ where: { AND: [{ id }, this.seen(me)] } });
    if (!n) throw new NotFoundException('Delivery note not found');
    return n;
  }
  list(me: Ctx, q: z.infer<typeof deliveryList>) {
    const where: Prisma.delivery_notesWhereInput = {
      AND: [this.seen(me), ...(q.q ? [{ OR: [{ number: contains(q.q) }, { driver_name: contains(q.q) }, { customers: { name: contains(q.q) } }] }] : [])],
      status: q.status === 'open' ? { in: ['draft', 'dispatched'] } : q.status, customer_id: q.customer_id, doc_date: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined },
    };
    return this.db.tenant(me.companyId, async (tx) => ({
      total: await tx.delivery_notes.count({ where }),
      rows: (await tx.delivery_notes.findMany({ where, orderBy: sorted<Prisma.delivery_notesOrderByWithRelationInput>(q.sort, { ...columns('number', 'doc_date', 'status', 'driver_name'), customer: (d) => ({ customers: { name: d } }) }, [{ doc_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { customers: { select: { name: true } }, warehouses: { select: { name: true } }, sales_orders: { select: { number: true } } } }))
        .map(({ customers, warehouses, sales_orders, ...r }) => ({ ...r, customer: customers.name, warehouse: warehouses.name, sales_order: sales_orders?.number ?? null })),
    }));
  }
  one(me: Ctx, id: string) { return this.db.tenant(me.companyId, async (tx) => ({ ...(await this.full(tx, me, id)), company: await letterhead(tx, me) })); }
  async full(tx: Tx, me: Ctx, id: string) {
    const n = await this.load(tx, me, id);
    const lines = await tx.delivery_note_items.findMany({ where: { delivery_note_id: id }, orderBy: { line_no: 'asc' }, include: { units: { select: { symbol: true } }, items: { select: { name: true, name_ar: true, sku: true, part_number: true, warranty_months: true } }, batches: true } });
    // Which batches really left, per line.
    const left = await tx.stock_movements.findMany({ where: { source_type: 'delivery_note', source_id: id, batch_id: { not: null } }, orderBy: { batches: { expires_on: 'asc' } }, include: { batches: true } });
    const batchesOf = (line: string) => [...new Set(left.filter((m) => m.source_line === line).map((m) => m.batch_id))].map((b) => { const own = left.filter((m) => m.source_line === line && m.batch_id === b && (n.status !== 'void' || m.quantity.lt(0))); return { batch_number: own[0]?.batches!.batch_number ?? '', expires_on: own[0]?.batches!.expires_on ?? null, quantity: own.reduce((q, m) => q.minus(m.quantity), new D(0)) }; }).filter((b) => b.quantity.gt(0));
    const c = await tx.customers.findUniqueOrThrow({ where: { id: n.customer_id }, include: { addresses: { where: { is_default: true }, take: 1 } } });
    const w = await tx.warehouses.findUniqueOrThrow({ where: { id: n.warehouse_id }, select: { name: true } });
    const invoice = await tx.invoices.findFirst({ where: { delivery_note_id: id, status: { not: 'void' }, deleted_at: null }, select: { id: true, number: true, status: true } });
    const files = await tx.attachments.findMany({ where: { entity_type: 'delivery_note', entity_id: id, deleted_at: null }, select: { file_name: true } });
    return {
      ...n, customer: { id: c.id, name: c.name, name_ar: c.name_ar, phone: c.phone, email: c.email, tax_number: c.tax_number, address: c.addresses[0]?.line1 ?? null, document_language: c.document_language }, warehouse: w.name,
      invoice: me.permissions.has('invoices:view') ? invoice : null, invoiced: !!invoice, has_signature: files.some((f) => f.file_name === 'signature'), has_photo: files.some((f) => f.file_name === 'photo'),
      lines: lines.map(({ units, items, batches, ...l }) => ({
        ...l, unit: units?.symbol ?? '', description: items.name, name_ar: items.name_ar, sku: items.sku, part_number: items.part_number, warranty_months: items.warranty_months,
        batches: batchesOf(l.id).concat(n.status === 'draft' && batches ? [{ batch_number: batches.batch_number, expires_on: batches.expires_on, quantity: l.quantity.mul(l.unit_factor) }] : []),
      })),
      related: await related(tx, me, 'delivery_note', id), history: await history(tx, 'delivery_note', id),
    };
  }
  async file(me: Ctx, id: string, kind: 'signature' | 'photo') {
    return this.db.tenant(me.companyId, async (tx) => {
      await this.load(tx, me, id);
      const f = await this.picture(tx, id, kind);
      if (!f) throw new NotFoundException('No picture');
      return f;
    });
  }
  async picture(tx: Tx, id: string, kind: 'signature' | 'photo') {
    const f = await tx.attachments.findFirst({ where: { entity_type: 'delivery_note', entity_id: id, file_name: kind, deleted_at: null }, select: { mime_type: true, content: true } });
    return f?.content ? { mime: f.mime_type, content: Buffer.from(f.content) } : null;
  }

  /** What an order still has to deliver, as a filled-in form. Saves nothing. */
  template(me: Ctx, orderId: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const o = await tx.sales_orders.findFirst({ where: { id: orderId, AND: visible(me) as Prisma.sales_ordersWhereInput[] }, include: { customers: { select: { id: true, name: true } } } });
      if (!o) throw new NotFoundException('Sales order not found');
      if (!['approved', 'partially_delivered', 'invoiced'].includes(o.status)) throw new ConflictException(`This sales order is ${o.status.replaceAll('_', ' ')}`);
      const rows = await tx.sales_order_items.findMany({ where: { sales_order_id: orderId }, orderBy: { line_no: 'asc' }, include: { items: { select: { name: true, sku: true } }, units: { select: { symbol: true } } } });
      const lines = rows.filter((l) => l.item_id && l.quantity.gt(l.delivered_quantity)).map((l) => ({ item_id: l.item_id, unit_id: l.unit_id, unit: l.units?.symbol, description: l.items?.name, sku: l.items?.sku, quantity: l.quantity.minus(l.delivered_quantity), sales_order_item_id: l.id }));
      if (!lines.length) throw new ConflictException('Everything on this order was already delivered');
      return { customer: o.customers, sales_order_id: orderId, source: o.number, warehouse_id: o.warehouse_id, lines };
    });
  }

  save(me: Ctx, id: string | null, b: DeliveryInput) { return this.db.tenant(me.companyId, (tx) => this.saveIn(tx, me, id, b)); }
  async saveIn(tx: Tx, me: Ctx, id: string | null, b: DeliveryInput) {
    const before = id ? await this.load(tx, me, id, true) : null;
    if (before && before.status !== 'draft') throw new ConflictException('Only a draft can be changed');
    const s = await settings(tx);
    const customer = await tx.customers.findFirst({ where: { id: b.customer_id, deleted_at: null } });
    if (!customer) throw new BadRequestException('Choose a customer');
    const orderId = before ? before.sales_order_id : (b.sales_order_id ?? null);
    const order = orderId ? await tx.sales_orders.findFirst({ where: { id: orderId, customer_id: customer.id, deleted_at: null, ...(!before && { AND: visible(me) as Prisma.sales_ordersWhereInput[] }) } }) : null;
    if (orderId && !order) throw new BadRequestException('This order is from another customer');
    if (!order && !me.permissions.has('customers:view')) throw new BadRequestException('Choose a sales order');
    const warehouse_id = await warehouseFor(tx, me, b.warehouse_id ?? order?.warehouse_id, order?.branch_id ?? customer.branch_id);
    const items = new Map((await tx.items.findMany({ where: { id: { in: b.lines.map((l) => l.item_id) }, deleted_at: null }, include: { unit_conversions: true } })).map((i) => [i.id, i]));
    const ordered = new Map((order ? await tx.sales_order_items.findMany({ where: { sales_order_id: order.id } }) : []).map((l) => [l.id, l]));
    const lines = [];
    for (const [n, l] of b.lines.entries()) {
      const item = items.get(l.item_id);
      if (!item) throw new BadRequestException(`Line ${n + 1}: this item does not exist any more`);
      const factor = l.unit_id === item.base_unit_id ? new D(1) : item.unit_conversions.find((c) => c.unit_id === l.unit_id)?.factor;
      if (!factor) throw new BadRequestException(`${item.name} does not have this unit`);
      const o = l.sales_order_item_id ? ordered.get(l.sales_order_item_id) : undefined;
      if (l.sales_order_item_id && (!o || o.item_id !== l.item_id || o.unit_id !== l.unit_id)) throw new BadRequestException(`${item.name}: this line does not match the order`);
      if (l.batch_id && !(await tx.batches.findFirst({ where: { id: l.batch_id, item_id: item.id } }))) throw new BadRequestException(`${item.name}: unknown batch`);
      lines.push({ company_id: me.companyId, line_no: n + 1, item_id: item.id, unit_id: l.unit_id, unit_factor: factor, quantity: new D(l.quantity), batch_id: l.batch_id ?? null, sales_order_item_id: l.sales_order_item_id ?? null });
    }
    const data = { customer_id: customer.id, warehouse_id, doc_date: b.doc_date ? day(b.doc_date) : today(s.timezone), driver_name: b.driver_name, notes: b.notes };
    const n = before
      ? await tx.delivery_notes.update({ where: { id: before.id }, data })
      : await tx.delivery_notes.create({ data: { ...data, sales_order_id: orderId, number: await nextNumber(tx, 'delivery_note'), company_id: me.companyId, created_by: me.userId } });
    await tx.delivery_note_items.deleteMany({ where: { delivery_note_id: n.id } });
    await tx.delivery_note_items.createMany({ data: lines.map((l) => ({ ...l, delivery_note_id: n.id })) });
    if (!before && orderId) await link(tx, me, 'sales_order', orderId, 'delivery_note', n.id);
    await audit(tx, me, before ? 'update' : 'create', 'delivery_note', n.id, `${before ? 'Changed' : 'Created'} delivery note ${n.number}`, { before, after: n });
    return n;
  }

  /** The goods leave the warehouse: stock falls and their cost moves to cost of goods sold. */
  dispatch(me: Ctx, id: string) { return this.db.tenant(me.companyId, async (tx) => { await this.leave(tx, me, await this.load(tx, me, id, true)); return { ok: true }; }); }
  private async leave(tx: Tx, me: Ctx, n: { id: string; number: string; status: string; sales_order_id: string | null; warehouse_id: string; doc_date: Date }) {
    if (n.status !== 'draft') throw new ConflictException(`This delivery note is ${n.status}`);
    if (n.sales_order_id) {
      const [o] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM sales_orders WHERE id = ${n.sales_order_id}::uuid FOR UPDATE`;
      if (!o || !['approved', 'partially_delivered', 'invoiced'].includes(o.status)) throw new ConflictException(`The sales order is ${o?.status.replaceAll('_', ' ')}`);
    }
    const lines = await tx.delivery_note_items.findMany({ where: { delivery_note_id: n.id }, orderBy: { line_no: 'asc' }, include: { items: { select: { name: true } } } });
    for (const l of lines) {
      if (!l.sales_order_item_id) continue;
      const ok = await tx.$executeRaw`UPDATE sales_order_items SET delivered_quantity = delivered_quantity + ${l.quantity} WHERE id = ${l.sales_order_item_id}::uuid AND delivered_quantity + ${l.quantity} <= quantity`;
      if (!ok) throw new ConflictException(`${l.items.name}: this is more than the order has left to deliver`);
    }
    const { total } = await issue(tx, me, n.warehouse_id, lines.filter((l) => l.quantity.gt(0)).map((l): StockLine => ({ item_id: l.item_id, line: l.id, batch_id: l.batch_id, quantity: base(l.quantity, l.unit_factor) })), { type: 'delivery_note', id: n.id, reason: 'Delivery' });
    await post(tx, me, { date: n.doc_date, memo: `Delivery note ${n.number}`, type: 'delivery_note', id: n.id }, [{ account: 'cogs', debit: total }, { account: 'inventory', credit: total }]);
    await tx.delivery_notes.update({ where: { id: n.id }, data: { status: 'dispatched' } });
    if (n.sales_order_id) await this.sales.refreshOrder(tx, n.sales_order_id);
    await audit(tx, me, 'dispatch', 'delivery_note', n.id, `Dispatched delivery note ${n.number}`);
  }

  /** The customer signs. The invoice is made and posted at once, for exactly what was delivered. */
  sign(me: Ctx, id: string, b: Sign) {
    return this.db.tenant(me.companyId, async (tx) => {
      const n = await this.load(tx, me, id, true);
      if (!['draft', 'dispatched'].includes(n.status)) throw new ConflictException(`This delivery note is ${n.status}`);
      const refused = await this.refuse(tx, me, n, b.accepted);
      if (n.status === 'draft') await this.leave(tx, me, n);
      for (const [name, p] of [['signature', b.signature], ['photo', b.photo]] as const) {
        if (p) await tx.attachments.create({ data: { company_id: me.companyId, created_by: me.userId, entity_type: 'delivery_note', entity_id: id, file_name: name, mime_type: p.mime, size_bytes: p.content.length, storage_key: `db:${randomUUID()}`, content: new Uint8Array(p.content) } });
      }
      await tx.delivery_notes.update({ where: { id }, data: { status: 'delivered', delivered_at: new Date(), received_by: b.received_by, refused_reason: refused.length ? b.refused_reason : null, latitude: b.latitude, longitude: b.longitude } });
      await tx.trip_stops.updateMany({ where: { delivery_note_id: id, status: { in: ['pending', 'arrived'] }, trips: { status: { in: ['planned', 'in_progress'] } } }, data: { status: 'done', done_at: new Date() } });
      await tx.outbox_events.create({ data: { company_id: me.companyId, created_by: me.userId, event_type: 'delivery_note.delivered', payload: { id, number: n.number }, idempotency_key: `delivery_note:${id}:delivered` } });
      await audit(tx, me, 'deliver', 'delivery_note', id, `Delivery note ${n.number} signed by ${b.received_by}${refused.length ? `. Not taken: ${refused.join(', ')}${b.refused_reason ? ` (${b.refused_reason})` : ''}` : ''}`.slice(0, 1000));
      if (refused.length) await notify(tx, me.companyId, { kind: 'delivery', title: `${n.number}: the customer did not take everything`, body: `${refused.join(', ')}${b.refused_reason ? `. ${b.refused_reason}` : ''}`.slice(0, 500), link: `/delivery-notes/${id}`, needs: 'delivery_notes:edit' });
      return { ok: true, ...(me.modules.has('invoices') ? await this.autoInvoice(tx, me, id) : { invoice: null, invoice_problem: null }) };
    });
  }
  /** Takes off the note what the customer did not want. Goods that left already come back at the cost they left with. */
  private async refuse(tx: Tx, me: Ctx, n: { id: string; number: string; status: string; sales_order_id: string | null; warehouse_id: string; doc_date: Date }, accepted: Sign['accepted']) {
    if (!accepted.length) return [];
    const lines = await tx.delivery_note_items.findMany({ where: { delivery_note_id: n.id }, orderBy: { line_no: 'asc' }, include: { items: { select: { name: true } }, units: { select: { symbol: true } } } });
    const took = new Map(accepted.map((a) => [a.line, new D(a.quantity)]));
    if ([...took.keys()].some((k) => !lines.some((l) => l.id === k))) throw new BadRequestException('One of these lines is not on this delivery note. Reload the page.');
    const less = lines.flatMap((l) => { const q = took.get(l.id); if (!q || q.eq(l.quantity)) return []; if (q.gt(l.quantity)) throw new BadRequestException(`${l.items.name}: only ${l.quantity} were sent`); return [{ l, q, back: l.quantity.minus(q) }]; });
    if (lines.every((l) => (took.get(l.id) ?? l.quantity).isZero())) throw new ConflictException('The customer took nothing. Void the delivery note instead.');
    if (n.status === 'dispatched') {
      const moved = await tx.stock_movements.findMany({ where: { source_type: 'delivery_note', source_id: n.id, quantity: { lt: 0 } }, include: { batches: { select: { expires_on: true } } } });
      // Goods leave with the earliest expiry first, so those with the latest come back first.
      moved.sort((p, q) => (q.batches?.expires_on?.getTime() ?? Infinity) - (p.batches?.expires_on?.getTime() ?? Infinity) || 0);
      const back = less.flatMap(({ l, back }) => {
        let left = base(back, l.unit_factor);
        return moved.filter((m) => m.source_line === l.id).flatMap((m) => { const q = D.min(left, m.quantity.neg()); left = left.minus(q); return q.gt(0) ? [{ item_id: m.item_id, line: l.id, batch_id: m.batch_id, quantity: q, unit_cost: m.unit_cost }] : []; });
      });
      const total = await receive(tx, me, n.warehouse_id, back, { type: 'delivery_note', id: n.id, reason: 'Not taken by the customer' });
      const { timezone } = await settings(tx);
      const now = today(timezone);
      await post(tx, me, { date: await openDay(tx, now > n.doc_date ? now : n.doc_date), memo: `Delivery note ${n.number}: not taken`, type: 'delivery_note', id: n.id }, [{ account: 'inventory', debit: total }, { account: 'cogs', credit: total }]);
      for (const { l, back: q } of less) if (l.sales_order_item_id) await tx.sales_order_items.update({ where: { id: l.sales_order_item_id }, data: { delivered_quantity: { decrement: q } } });
    }
    for (const { l, q } of less) await tx.delivery_note_items.update({ where: { id: l.id }, data: { quantity: q, sent_quantity: l.quantity } });
    if (n.status === 'dispatched' && n.sales_order_id) await this.sales.refreshOrder(tx, n.sales_order_id);
    return less.map(({ l, back: q }) => `${q} ${l.units?.symbol ?? ''} ${l.items.name}`);
  }
  /** A problem with the invoice, such as an inactive customer, must not undo the signature. */
  private async autoInvoice(tx: Tx, me: Ctx, id: string) {
    await tx.$executeRaw`SAVEPOINT auto_invoice`;
    try {
      const invoice = await this.invoiceIn(tx, me, id);
      const { status } = await this.sales.submitIn(tx, asCompany(me), 'invoice', invoice.id);
      return { invoice: me.permissions.has('invoices:view') ? { ...invoice, status } : null, invoice_problem: null };
    } catch (e) {
      if (!(e instanceof HttpException)) throw e;
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT auto_invoice`;
      await audit(tx, me, 'invoice_skipped', 'delivery_note', id, `No invoice was made: ${e.message}`);
      return { invoice: null, invoice_problem: e.message };
    }
  }
  invoice(me: Ctx, id: string) { return this.db.tenant(me.companyId, async (tx) => { await this.load(tx, me, id, true); return this.invoiceIn(tx, me, id); }); }
  private async invoiceIn(tx: Tx, me: Ctx, id: string) {
    const n = await tx.delivery_notes.findUniqueOrThrow({ where: { id } });
    if (!['dispatched', 'delivered'].includes(n.status)) throw new ConflictException('Dispatch the goods first');
    if (await tx.invoices.count({ where: { delivery_note_id: id, status: { not: 'void' }, deleted_at: null } })) throw new ConflictException('This delivery note already has an invoice');
    const order = n.sales_order_id ? await tx.sales_orders.findUnique({ where: { id: n.sales_order_id } }) : null;
    const rows = await tx.delivery_note_items.findMany({ where: { delivery_note_id: id }, orderBy: { line_no: 'asc' }, include: { sales_order_items: true } });
    const room = new Map<string, Prisma.Decimal>();
    const lines = rows.flatMap((l) => {
      if (l.quantity.isZero()) return [];
      const o = l.sales_order_items;
      if (!o) return [{ item_id: l.item_id, unit_id: l.unit_id!, quantity: l.quantity.toString(), discount_percent: '0' }];
      // Part of the order may have been invoiced before the goods went out.
      const left = room.get(o.id) ?? o.quantity.minus(o.invoiced_quantity);
      const q = D.min(left, l.quantity);
      room.set(o.id, left.minus(q));
      return q.gt(0) ? [{ item_id: l.item_id, unit_id: l.unit_id!, description: o.description, quantity: q.toString(), unit_price: o.unit_price.toString(), discount_percent: o.discount_percent.toString(), tax_rate_id: o.tax_rate_id, sales_order_item_id: o.id }] : [];
    });
    if (!lines.length) throw new ConflictException('Everything on this delivery was already invoiced');
    const doc = await this.sales.create(tx, asCompany(me), 'invoice', { customer_id: n.customer_id, branch_id: order?.branch_id, salesman_id: order?.salesman_id, notes: null, terms: null, warehouse_id: n.warehouse_id, customer_reference: null, lines: lines.map((l) => ({ description: null, ...l })) }, { delivery_note_id: id, sales_order_id: n.sales_order_id, quotation_id: order?.quotation_id ?? null });
    await link(tx, me, 'delivery_note', id, 'invoice', doc.id);
    if (n.sales_order_id) await link(tx, me, 'sales_order', n.sales_order_id, 'invoice', doc.id);
    return { id: doc.id, number: doc.number };
  }

  /** The goods come back to the warehouse. */
  void(me: Ctx, id: string, reason: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const n = await this.load(tx, me, id, true);
      if (!['dispatched', 'delivered'].includes(n.status)) throw new ConflictException(n.status === 'draft' ? 'Delete the draft instead' : 'This delivery note is already void');
      const inv = await tx.invoices.findFirst({ where: { delivery_note_id: id, status: { not: 'void' }, deleted_at: null }, select: { number: true } });
      if (inv) throw new ConflictException(`Void invoice ${inv.number} first`);
      const difference = await undo(tx, me, 'delivery_note', id, 'Void delivery');
      await tx.trip_stops.updateMany({ where: { delivery_note_id: id, status: { in: ['pending', 'arrived'] } }, data: { status: 'failed', notes: 'The delivery note was voided' } });
      await reverse(tx, me, 'delivery_note', id, n.doc_date, `Void delivery note ${n.number}`);
      // Goods that the customer sent back at once came in at their old cost and leave at the average of today.
      await post(tx, me, { date: await openDay(tx, n.doc_date), memo: `Void delivery note ${n.number}: cost difference`, type: 'delivery_note_void', id }, [{ account: 'cogs', debit: difference }, { account: 'inventory', credit: difference }]);
      await tx.$executeRaw`UPDATE sales_order_items o SET delivered_quantity = o.delivered_quantity - d.q FROM (SELECT sales_order_item_id, sum(quantity) q FROM delivery_note_items WHERE delivery_note_id = ${id}::uuid GROUP BY 1) d WHERE o.id = d.sales_order_item_id`;
      await tx.delivery_notes.update({ where: { id }, data: { status: 'void', void_reason: reason } });
      if (n.sales_order_id) await this.sales.refreshOrder(tx, n.sales_order_id);
      await audit(tx, me, 'void', 'delivery_note', id, `Voided delivery note ${n.number}: ${reason}`);
      return { ok: true };
    });
  }
  remove(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const n = await this.load(tx, me, id, true);
      if (n.status !== 'draft') throw new ConflictException('Only a draft can be deleted. Void it instead.');
      await tx.delivery_notes.update({ where: { id }, data: { deleted_at: new Date() } });
      await tx.trip_stops.updateMany({ where: { delivery_note_id: id, status: { in: ['pending', 'arrived'] } }, data: { status: 'failed', notes: 'The delivery note was deleted' } });
      await audit(tx, me, 'delete', 'delivery_note', id, `Deleted draft delivery note ${n.number}`);
      return { ok: true };
    });
  }
}
/** The invoice after a delivery is the company's own step, so the driver's limits do not apply to it. */
const asCompany = (me: Ctx): Ctx => ({ ...me, ownRecordsOnly: false, branchIds: [] });
