import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Credits } from '../accounts/credits.js';
import { Payments, positive } from '../accounts/payments.js';
import { standing } from '../accounts/settle.js';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, optionalText, page, sorted, text } from '../common/http.js';
import { letterhead, settings } from '../common/links.js';
import { contains, day, hideCost, today, visible, visibleCustomers } from '../common/scope.js';
import { creditPosition } from '../crm/customers.controller.js';
import { Db, Prisma, type Tx } from '../db.js';
import { quantity } from '../items/items.controller.js';
import { openDay } from '../ledger/ledger.js';
import { picture } from '../sales/deliveries.js';
import { SalesDocuments } from '../sales/documents.js';
import { priceLines } from '../sales/pricing.js';
import { notSettling, vanFor, vanStock, type Van } from './vans.js';

const D = Prisma.Decimal;
/** Made on the phone, once for each sale or payment. A repeated send with the same reference changes nothing. */
const client_ref = z.string().regex(/^[\w-]{8,64}$/);
const money = z.string().trim().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Enter an amount');
const cheque = z.strictObject({ number: text(40), bank_name: text(100), due_on: z.iso.date() }).nullish();
const method = z.enum(['cash', 'cheque', 'bank', 'card']);
/** When it happened, for a phone that was offline. */
const happened = z.iso.datetime({ offset: true }).optional();
const saleLine = z.strictObject({ item_id: z.uuid(), unit_id: z.uuid(), quantity: quantity.refine((v) => Number(v) > 0, 'Must be more than 0'), /** The price the customer saw. */ unit_price: money.nullish() });
export const saleInput = z.strictObject({
  client_ref, vehicle_id: z.uuid().nullish(), customer_id: z.uuid('Choose a customer'), sold_at: happened, notes: optionalText(1000), lines: z.array(saleLine).min(1, 'Add at least one item').max(200),
  payment: z.strictObject({ method, amount: positive, reference: optionalText(100), cheque }).nullish(),
  received_by: optionalText(120), signature: picture(150).nullish(),
});
export type SaleInput = z.infer<typeof saleInput>;
export const checkInput = z.strictObject({ vehicle_id: z.uuid().nullish(), customer_id: z.uuid().nullish(), lines: z.array(saleLine).max(200) });
export const collectInput = z.strictObject({ client_ref, vehicle_id: z.uuid().nullish(), customer_id: z.uuid('Choose a customer'), paid_at: happened, method, amount: positive, reference: optionalText(100), notes: optionalText(500), cheque });
export const returnInput = z.strictObject({ invoice_id: z.uuid(), vehicle_id: z.uuid().nullish(), reason: text(500), lines: z.array(z.strictObject({ source_line_id: z.uuid(), quantity: quantity.refine((v) => Number(v) > 0, 'Must be more than 0') })).min(1, 'Choose what came back').max(200) });
export const saleList = page.extend({ status: z.string().max(30).optional(), vehicle_id: z.uuid().optional(), customer_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });

@Injectable()
export class VanSales {
  constructor(private readonly db: Db, private readonly sales: SalesDocuments, private readonly payments: Payments, private readonly credits: Credits) {}

  list(me: Ctx, q: z.infer<typeof saleList>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const paid = ['paid', 'unpaid', 'partly_paid'].includes(q.status ?? '');
      const where: Prisma.invoicesWhereInput = {
        AND: visible(me) as Prisma.invoicesWhereInput[], is_van_sale: true, customer_id: q.customer_id, status: paid ? 'posted' : q.status, ...(q.vehicle_id && { warehouses: { vehicle_id: q.vehicle_id } }), doc_date: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined },
        ...(paid && { amount_paid: q.status === 'paid' ? { gte: tx.invoices.fields.total } : { lt: tx.invoices.fields.total, ...(q.status === 'partly_paid' && { gt: 0 }) } }),
        ...(q.q && { OR: [{ number: contains(q.q) }, { customers: { name: contains(q.q) } }, { warehouses: { name: contains(q.q) } }] }),
      };
      const now = day(new Intl.DateTimeFormat('en-CA', { timeZone: (await settings(tx)).timezone }).format(new Date()));
      const rows = await tx.invoices.findMany({ where, orderBy: sorted<Prisma.invoicesOrderByWithRelationInput>(q.sort, { ...columns('number', 'doc_date', 'status', 'total', 'amount_paid'), customer: (d) => ({ customers: { name: d } }), vehicle: (d) => ({ warehouses: { name: d } }) }, [{ doc_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { customers: { select: { name: true } }, warehouses: { select: { name: true } } } });
      const names = new Map((await tx.users.findMany({ where: { id: { in: rows.flatMap((r) => r.salesman_id ?? []) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      return { total: await tx.invoices.count({ where }), rows: rows.map(({ customers, warehouses, ...r }) => ({ id: r.id, number: r.number, doc_date: r.doc_date, status: r.status, total: r.total, amount_paid: r.amount_paid, customer: customers.name, vehicle: warehouses?.name ?? null, salesman: names.get(r.salesman_id ?? '') ?? null, ...standing(r as Parameters<typeof standing>[0], now) })) };
    });
  }
  private async sale(tx: Tx, me: Ctx, id: string) {
    const i = await this.sales.load(tx, me, 'invoice', id);
    if (!i.is_van_sale) throw new NotFoundException('Sale not found');
    return i;
  }
  async full(tx: Tx, me: Ctx, id: string) {
    await this.sale(tx, me, id);
    const f = await tx.attachments.findFirst({ where: { entity_type: 'invoice', entity_id: id, file_name: 'signature', deleted_at: null }, select: { mime_type: true, content: true } });
    return { ...(await this.sales.full(tx, me, 'invoice', id)), signature: f?.content ? { mime: f.mime_type, content: Buffer.from(f.content) } : null };
  }
  one(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => { const { signature, ...doc } = await this.full(tx, me, id); return hideCost(me, { ...doc, company: await letterhead(tx, me), has_signature: !!signature }); });
  }
  async signature(me: Ctx, id: string) {
    const f = await this.db.tenant(me.companyId, async (tx) => (await this.full(tx, me, id)).signature);
    if (!f) throw new NotFoundException('No signature');
    return f;
  }

  /** Everything a phone needs to sell for a day, also without a connection. No cost prices. */
  day(me: Ctx, vehicle_id?: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const van = await vanFor(tx, me, vehicle_id);
      const s = await settings(tx);
      const now = day(new Intl.DateTimeFormat('en-CA', { timeZone: s.timezone }).format(new Date()));
      const weekday = now.getUTCDay();
      const seller = { ...me, ownRecordsOnly: true, userId: van.salesman_id ?? me.userId } as Ctx;
      const customers = await tx.customers.findMany({ where: { AND: [...visibleCustomers(me), ...visibleCustomers(seller)], is_active: true }, orderBy: { name: 'asc' }, take: 1500, include: { customer_groups: { select: { price_list_id: true } }, addresses: { where: { is_default: true }, take: 1 } } });
      const money = await tx.$queryRaw<{ id: string; owed: Prisma.Decimal; free: Prisma.Decimal; ordered: Prisma.Decimal }[]>`
        SELECT c.id, coalesce((SELECT sum(total - amount_paid) FROM invoices WHERE customer_id = c.id AND status = 'posted'), 0) AS owed,
          coalesce((SELECT sum(p.amount - coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id), 0) - coalesce((SELECT sum(r.amount) FROM refunds r WHERE r.payment_received_id = p.id AND r.status = 'posted'), 0)) FROM payments_received p WHERE p.customer_id = c.id AND p.status = 'posted'), 0)
            + coalesce((SELECT sum(total - amount_applied) FROM credit_notes WHERE customer_id = c.id AND status = 'posted'), 0) AS free,
          coalesce((SELECT sum(i.line_total * (i.quantity - i.invoiced_quantity) / i.quantity) FROM sales_orders o JOIN sales_order_items i ON i.sales_order_id = o.id WHERE o.customer_id = c.id AND o.status IN ('approved','partially_delivered','delivered') AND o.deleted_at IS NULL), 0) AS ordered
        FROM customers c WHERE c.id = ANY (${customers.map((c) => c.id)}::uuid[])`;
      const stops = van.salesman_id && me.modules.has('routes') ? await tx.route_stops.findMany({ where: { deleted_at: null, routes: { salesman_id: van.salesman_id, is_active: true, deleted_at: null, weekdays: { has: weekday } } }, orderBy: [{ routes: { name: 'asc' } }, { position: 'asc' }], include: { routes: { select: { name: true } } } }) : [];
      const visits = await tx.route_visits.findMany({ where: { customer_id: { in: stops.map((x) => x.customer_id) }, visited_at: { gte: new Date(Date.now() - 86_400_000) } }, orderBy: { visited_at: 'asc' } });
      const here = (t: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: s.timezone }).format(t) === now.toISOString().slice(0, 10);
      const stock = await vanStock(tx, van.warehouse_id);
      const held = [...new Set(stock.map((x) => x.item_id))];
      const items = await tx.items.findMany({ where: { id: { in: held }, deleted_at: null, is_active: true }, orderBy: { name: 'asc' }, include: { units: true, unit_conversions: { include: { units: true } }, item_unit_prices: true, tax_rates: true, item_barcodes: { select: { barcode: true, unit_id: true } } } });
      const rate = await tx.tax_rates.findFirst({ where: { is_default: true, deleted_at: null, is_active: true } });
      const lists = [...new Set(customers.flatMap((c) => [c.price_list_id, c.customer_groups?.price_list_id]).filter((x): x is string => !!x))];
      const prices = lists.length ? await tx.price_list_items.findMany({ where: { item_id: { in: held }, price_lists: { id: { in: lists }, is_active: true, deleted_at: null, AND: [{ OR: [{ valid_from: null }, { valid_from: { lte: now } }] }, { OR: [{ valid_to: null }, { valid_to: { gte: now } }] }] } }, orderBy: { min_quantity: 'desc' }, select: { price_list_id: true, item_id: true, unit_id: true, min_quantity: true, price: true } }) : [];
      const settling = await tx.van_settlements.findFirst({ where: { vehicle_id: van.id, status: 'pending_approval', deleted_at: null }, select: { id: true, number: true } });
      const round = (d: Prisma.Decimal) => d.toDecimalPlaces(s.decimals, D.ROUND_HALF_UP);
      return {
        at: new Date().toISOString(), date: now, van: { id: van.id, name: van.name, registration: van.registration }, settling, currency: s.currency, decimals: s.decimals, offline_credit_limit: s.van_offline_credit_limit, cheques: me.modules.has('cheques'),
        customers: customers.map((c) => {
          const m = money.find((x) => x.id === c.id)!;
          const net = m.owed.minus(m.free);
          return { id: c.id, name: c.name, name_ar: c.name_ar, phone: c.phone, code: c.code, address: c.addresses[0]?.line1 ?? null, latitude: c.addresses[0]?.latitude ?? null, longitude: c.addresses[0]?.longitude ?? null, lists: [c.price_list_id, c.customer_groups?.price_list_id].filter(Boolean), owes: net, credit_limit: c.credit_limit, credit_left: D.max(0, c.credit_limit.minus(net).minus(m.ordered)) };
        }),
        route: stops.map((x) => ({ customer_id: x.customer_id, route_id: x.route_id, route: x.routes.name, position: x.position, visit: visits.filter((v) => v.customer_id === x.customer_id && here(v.visited_at)).at(-1)?.outcome ?? null })),
        items: items.map((i) => {
          const rows = stock.filter((x) => x.item_id === i.id);
          const usable = rows.filter((x) => !x.expires_on || x.expires_on >= now).reduce((n, x) => n.plus(x.quantity), new D(0));
          return {
            id: i.id, name: i.name, name_ar: i.name_ar, sku: i.sku, barcodes: i.item_barcodes, in_van: usable, expired: rows.reduce((n, x) => n.plus(x.quantity), new D(0)).minus(usable), next_expiry: rows.find((x) => x.expires_on)?.expires_on ?? null, tax_percent: (i.tax_rates ?? rate)?.percent ?? '0', selling_price: i.selling_price, base_unit_id: i.base_unit_id,
            units: [{ id: i.base_unit_id, symbol: i.units.symbol, factor: '1' as unknown }, ...i.unit_conversions.map((u) => ({ id: u.unit_id, symbol: u.units.symbol, factor: u.factor }))].map((u) => ({ ...u, price: i.item_unit_prices.find((p) => p.unit_id === u.id)?.selling_price ?? round(i.selling_price.mul(u.factor as string)) })),
          };
        }),
        prices,
      };
    });
  }

  /** Prices and credit while someone fills in a sale. Saves nothing. */
  check(me: Ctx, b: z.infer<typeof checkInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await settings(tx);
      const van = await vanFor(tx, me, b.vehicle_id);
      const customer = b.customer_id ? await tx.customers.findFirst({ where: { id: b.customer_id, AND: visibleCustomers(me) } }) : null;
      const now = day(new Intl.DateTimeFormat('en-CA', { timeZone: s.timezone }).format(new Date()));
      const priced = await priceLines(tx, customer?.id ?? null, now, b.lines.map(({ unit_price: _p, ...l }) => l), s.decimals);
      const credit = customer ? await creditPosition(tx, customer.id) : null;
      const stock = await vanStock(tx, van.warehouse_id);
      return {
        lines: priced.lines.map((l) => ({ item_id: l.item_id, unit_id: l.unit_id, unit_price: l.unit_price, line_total: l.line_total, tax_amount: l.tax_amount, in_van: stock.filter((x) => x.item_id === l.item_id && (!x.expires_on || x.expires_on >= now)).reduce((n, x) => n.plus(x.quantity), new D(0)) })),
        subtotal: priced.subtotal, tax_total: priced.tax_total, total: priced.total, credit_left: customer && credit ? D.max(0, customer.credit_limit.minus(credit.net).minus(credit.ordered)) : null,
      };
    });
  }

  private async when(tx: Tx, at: string | undefined, timezone: string) {
    const t = at ? new Date(at) : new Date();
    if (+t > Date.now() + 10 * 60_000) throw new BadRequestException('The clock of this phone is wrong: this has not happened yet');
    if (+t < Date.now() - 14 * 86_400_000) throw new BadRequestException('This is more than 14 days old. Enter it in the office.');
    return openDay(tx, day(new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(t)));
  }

  /**
   * One sale from the van: the invoice, the money and the signature in one step. The server works out the prices
   * again. Above the credit limit, or below the price list, it waits for approval and the goods are not taken from the van.
   */
  sell(me: Ctx, b: SaleInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const van = await vanFor(tx, me, b.vehicle_id, true);
      const again = await tx.invoices.findFirst({ where: { client_ref: b.client_ref } });
      if (again) {
        const mine = await this.sale(tx, me, again.id);
        return { id: mine.id, number: mine.number, status: mine.status, total: mine.total, amount_paid: mine.amount_paid, repeated: true };
      }
      await notSettling(tx, van);
      const s = await settings(tx);
      const date = await this.when(tx, b.sold_at, s.timezone);
      const customer = await tx.customers.findFirst({ where: { id: b.customer_id, AND: visibleCustomers(me) } });
      if (!customer) throw new BadRequestException('Choose a customer');
      const list = await priceLines(tx, customer.id, date, b.lines.map(({ unit_price: _p, ...l }) => l), s.decimals);
      // The customer keeps the price they saw. If the phone had an older, lower price, a person decides.
      const cheaper = b.lines.some((l, i) => l.unit_price != null && new D(l.unit_price).lt(list.lines[i]!.unit_price));
      const iso = date.toISOString().slice(0, 10);
      const doc = await this.sales.create(tx, me, 'invoice', { customer_id: customer.id, doc_date: iso, warehouse_id: van.warehouse_id, salesman_id: van.salesman_id, notes: b.notes ?? null, terms: null, lines: b.lines.map((l) => ({ ...l, description: null, discount_percent: '0' })) } as never, { is_van_sale: true, client_ref: b.client_ref, received_by: b.received_by ?? null });
      if (b.payment) {
        if (new D(b.payment.amount).gt(doc.total)) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'payment.amount', message: `At most ${doc.total}. Collect money for older invoices separately.` }] });
        // The money first, so the credit limit sees only what stays unpaid.
        await this.take(tx, me, van, { client_ref: b.client_ref, customer_id: customer.id, notes: null, ...b.payment }, iso, []);
      }
      if (b.signature) await tx.attachments.create({ data: { company_id: me.companyId, created_by: me.userId, entity_type: 'invoice', entity_id: doc.id, file_name: 'signature', mime_type: b.signature.mime, size_bytes: b.signature.content.length, storage_key: `db:${randomUUID()}`, content: new Uint8Array(b.signature.content) } });
      const r = await this.sales.submitIn(tx, me, 'invoice', doc.id, { review: cheaper ? 'The phone sold at an older, lower price' : undefined, paid: new D(b.payment?.amount ?? 0) });
      await this.visited(tx, me, van, customer.id, 'sold', b.sold_at);
      const after = await tx.invoices.findUniqueOrThrow({ where: { id: doc.id } });
      return { id: doc.id, number: doc.number, status: r.status, reason: r.status === 'posted' ? null : r.reason, total: after.total, amount_paid: after.amount_paid };
    });
  }
  private async take(tx: Tx, me: Ctx, van: Van, b: Omit<z.infer<typeof collectInput>, 'vehicle_id' | 'paid_at'>, date: string, allocations: 'oldest' | []) {
    const p = await this.payments.saveIn(tx, me, 'customer', null, { party_id: b.customer_id, payment_date: date, method: b.method, amount: b.amount, bank_account_id: b.method === 'cash' ? van.bank_account_id : null, reference: b.reference ?? null, notes: b.notes ?? null, cheque: b.cheque ?? null, client_ref: b.client_ref, allocations, draft: false } as never);
    await tx.payments_received.update({ where: { id: p.id }, data: { vehicle_id: van.id } });
    return p;
  }
  /** The visit of a route customer is known from what happened there. */
  async visited(tx: Tx, me: Ctx, van: Van, customer_id: string, outcome: string, at?: string) {
    if (!van.salesman_id) return;
    const stop = await tx.route_stops.findFirst({ where: { customer_id, deleted_at: null, routes: { salesman_id: van.salesman_id, is_active: true, deleted_at: null } }, select: { route_id: true } });
    if (stop) await tx.route_visits.create({ data: { company_id: me.companyId, created_by: me.userId, route_id: stop.route_id, customer_id, outcome, visited_at: at ? new Date(at) : new Date() } });
  }

  /** Money for older invoices. The oldest are paid first. */
  collect(me: Ctx, { vehicle_id, paid_at, ...b }: z.infer<typeof collectInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const van = await vanFor(tx, me, vehicle_id, true);
      const again = await tx.payments_received.findFirst({ where: { client_ref: b.client_ref } });
      if (again) return { id: again.id, number: again.number, repeated: true };
      await notSettling(tx, van);
      const date = await this.when(tx, paid_at, (await settings(tx)).timezone);
      const p = await this.take(tx, me, van, b, date.toISOString().slice(0, 10), 'oldest');
      await this.visited(tx, me, van, b.customer_id, 'collected', paid_at);
      return p;
    });
  }
  /** Goods a customer gives back at the van. Their value is taken off that invoice; what is left stays as the customer's credit. */
  giveBack(me: Ctx, b: z.infer<typeof returnInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const van = await vanFor(tx, me, b.vehicle_id, true);
      await notSettling(tx, van);
      const inv = await this.sales.load(tx, me, 'invoice', b.invoice_id);
      const c = await this.credits.saveIn(tx, me, 'customer', null, { party_id: inv.customer_id, document_id: inv.id, reason: b.reason, notes: null, goods: true, warehouse_id: van.warehouse_id, lines: b.lines } as never);
      // The goods are counted at the settlement, so a return needs no approval of its own.
      await this.credits.postIn(tx, { ...me, approveLimit: null } as Ctx, 'customer', c.id);
      await this.visited(tx, me, van, inv.customer_id, 'returned');
      return c;
    });
  }
  returnable(me: Ctx, id: string) { return this.credits.template(me, 'customer', id); }
  /** A sale that was sent back: submit it again as it is, or delete it. */
  async submit(me: Ctx, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const i = await this.sale(tx, me, id);
      if (i.status !== 'draft') throw new ConflictException('This sale was already submitted');
      return this.sales.submitIn(tx, me, 'invoice', id);
    });
  }
  async remove(me: Ctx, id: string) {
    await this.db.tenant(me.companyId, (tx) => this.sale(tx, me, id));
    return this.sales.remove(me, 'invoice', id);
  }
  /** What was sold and collected today: from one van, or from every van for the office. */
  summary(me: Ctx, vehicle_id?: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const van = vehicle_id || me.ownRecordsOnly ? await vanFor(tx, me, vehicle_id) : null;
      const warehouses = { ...(van ? { id: van.warehouse_id } : { vehicle_id: { not: null } }), ...(me.branchIds.length && { OR: [{ branch_id: { in: me.branchIds } }, { branch_id: null }] }) };
      const now = today((await settings(tx)).timezone);
      const sold = await tx.invoices.aggregate({ where: { warehouses, is_van_sale: true, status: 'posted', doc_date: now }, _sum: { total: true }, _count: true });
      const waiting = await tx.invoices.count({ where: { warehouses, is_van_sale: true, status: { in: ['draft', 'pending_approval'] }, deleted_at: null } });
      const money = await tx.payments_received.groupBy({ by: ['method'], where: { ...(van ? { vehicle_id: van.id } : { vehicles: { warehouses } }), status: 'posted', payment_date: now }, _sum: { amount: true } });
      return { date: now, sales: sold._sum.total ?? '0', invoices: sold._count, waiting, collected: Object.fromEntries(['cash', 'cheque', 'bank', 'card'].map((m) => [m, money.find((x) => x.method === m)?._sum.amount ?? '0'])) };
    });
  }
}
