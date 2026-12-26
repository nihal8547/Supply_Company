import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, optionalText, page, sorted, text } from '../common/http.js';
import { history, letterhead, link, related, settings } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { contains, day, hideCost, today, visible, visibleCustomers } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { base, issue, receive, revalue, undo, value, warehouseFor } from '../inventory/stock.js';
import { quantity } from '../items/items.controller.js';
import { openDay, post, reverse, type Entry } from '../ledger/ledger.js';
import { amount, costLines, type CostedLine } from '../purchases/costing.js';
import { fxFor, keepRate, rate } from '../purchases/fx.js';
import { priceLines } from '../sales/pricing.js';
import { allocate, lockParty, model, notReconciled, release, SIDES, unused, unusedForeign, type Side, type Source } from './settle.js';
import { Payments, type refundInput, type shares } from './payments.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
/** A line returns part of an invoice or bill line at the price it was sold for, or stands alone with a typed price. */
const line = z.strictObject({ source_line_id: z.uuid().nullish(), item_id: z.uuid().nullish(), unit_id: z.uuid().nullish(), account_id: z.uuid().nullish(), batch_id: z.uuid().nullish(), description: optionalText(500), quantity, unit_price: amount.nullish(), tax_rate_id: z.uuid().nullish() });
export const creditInput = z.strictObject({
  party_id: z.uuid('Choose a name'), document_id: z.uuid().nullish(), doc_date: z.iso.date().optional(), reason: text(500), notes: optionalText(2000), warehouse_id: z.uuid().nullish(),
  /** For a supplier in another currency, when it does not come from a bill. */
  exchange_rate: rate.nullish(),
  /** Whether the goods come back into stock (from a customer) or leave it (to a supplier). */
  goods: z.boolean().default(true),
  lines: z.array(line).min(1, 'Add at least one line').max(300),
});
export type CreditInput = z.infer<typeof creditInput>;
export const creditList = page.extend({ status: z.enum(['draft', 'posted', 'void', 'unused']).optional(), party_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });

const LINES = {
  customer: { items: 'credit_note_items', parent: 'credit_note_id', source: 'invoice_item_id', docItems: 'invoice_items', docParent: 'invoice_id', docType: 'invoice', goods: 'restock' },
  supplier: { items: 'supplier_credit_items', parent: 'supplier_credit_id', source: 'bill_item_id', docItems: 'bill_items', docParent: 'bill_id', docType: 'bill', goods: 'goods_returned' },
} as const;
interface Row { id: string; number: string; status: string; total: Dec; tax_total: Dec; doc_date: Date; branch_id: string | null; warehouse_id: string | null; amount_applied: Dec; [k: string]: any }

@Injectable()
export class Credits {
  constructor(private readonly db: Db, private readonly payments: Payments) {}

  private seen(me: Ctx, side: Side) {
    const own = side === 'customer' && me.ownRecordsOnly ? [{ OR: [{ created_by: me.userId }, { salesman_id: me.userId }, { customers: { salesman_id: me.userId } }] }] : [];
    return [...visible(own.length ? { ...me, ownRecordsOnly: false } : me, null), ...own];
  }
  async load(tx: Tx, me: Ctx, side: Side, id: string, lock = false): Promise<Row> {
    if (lock) await tx.$queryRaw`SELECT 1 FROM ${Prisma.raw(SIDES[side].credits)} WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await model(tx, SIDES[side].credits).findFirst({ where: { id, AND: this.seen(me, side) } });
    if (!c) throw new NotFoundException(`${SIDES[side].creditName} not found`);
    return c;
  }
  find = (me: Ctx, side: Side, id?: string) => (id ? async (tx: Tx) => this.source(side, await this.load(tx, me, side, id)) : undefined);
  private source = (side: Side, c: Row): Source => ({ kind: 'credit', id: c.id, number: c.number, party: c[SIDES[side].party], amount: c.total, posted: c.status === 'posted', date: c.doc_date, foreign: c.foreign_total ?? null });

  list(me: Ctx, side: Side, q: z.infer<typeof creditList>) {
    const x = SIDES[side];
    return this.db.tenant(me.companyId, async (tx) => {
      const where = {
        AND: this.seen(me, side), ...(q.status === 'unused' ? { status: 'posted', amount_applied: { lt: (tx as any)[x.credits].fields.total } } : { status: q.status }), [x.party]: q.party_id, doc_date: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined },
        ...(q.q && { OR: [{ number: contains(q.q) }, { reason: contains(q.q) }, { [x.parties]: { name: contains(q.q) } }] }),
      };
      const rows: Row[] = await model(tx, x.credits).findMany({
        where, orderBy: sorted<object>(q.sort, { ...columns('number', 'doc_date', 'status', 'total'), party: (d) => ({ [x.parties]: { name: d } }) }, [{ doc_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { [x.parties]: { select: { name: true } }, [x.docs]: { select: { number: true } } },
      });
      return { total: await model(tx, x.credits).count({ where }), rows: rows.map((r) => ({ id: r.id, number: r.number, doc_date: r.doc_date, status: r.status, reason: r.reason, total: r.total, currency: r.currency, exchange_rate: r.exchange_rate, foreign_total: r.foreign_total ?? null, party: r[x.parties].name, document: r[x.docs]?.number ?? null, unused: r.status === 'posted' ? r.total.minus(r.amount_applied) : '0' })) };
    });
  }

  one(me: Ctx, side: Side, id: string) { return this.db.tenant(me.companyId, async (tx) => hideCost(me, { ...(await this.full(tx, me, side, id)), company: await letterhead(tx, me) })); }
  async full(tx: Tx, me: Ctx, side: Side, id: string) {
    const x = SIDES[side];
    const l = LINES[side];
    const c = await this.load(tx, me, side, id);
    const { addresses, ...party } = await model(tx, x.parties).findUniqueOrThrow({ where: { id: c[x.party] }, select: { id: true, name: true, phone: true, email: true, tax_number: true, ...(side === 'customer' ? { name_ar: true, document_language: true, addresses: { where: { is_default: true }, take: 1 } } : { address: true }) } });
    const rows: any[] = await model(tx, l.items).findMany({ where: { [l.parent]: id }, orderBy: { line_no: 'asc' }, include: { units: { select: { symbol: true } }, items: { select: { sku: true, name_ar: true, track_stock: true } }, batches: { select: { batch_number: true, expires_on: true } }, ...(side === 'supplier' && { accounts: { select: { name: true } } }) } });
    const used: any[] = await model(tx, x.alloc).findMany({ where: { [x.credit]: id }, include: { [x.docs]: { select: { number: true, total: true, ...(side === 'supplier' && { foreign_total: true }) } } } });
    return {
      ...c, party: { ...party, ...(addresses && { address: addresses[0]?.line1 ?? null }) }, goods: c[l.goods], document_id: c[x.doc], document: c[x.doc] ? (await model(tx, x.docs).findUnique({ where: { id: c[x.doc] }, select: { number: true } }))?.number : null, unused: c.status === 'posted' ? await unused(tx, side, this.source(side, c)) : '0', foreign_unused: c.status === 'posted' ? await unusedForeign(tx, this.source(side, c)) : null,
      warehouse: c.warehouse_id ? (await tx.warehouses.findUnique({ where: { id: c.warehouse_id }, select: { name: true } }))?.name : null,
      lines: rows.map(({ units, items, batches, accounts, ...r }) => ({ ...r, source_line_id: r[l.source], unit: units?.symbol ?? '', sku: items?.sku ?? '', name_ar: items?.name_ar ?? null, batch_number: batches?.batch_number ?? null, expires_on: batches?.expires_on ?? null, account: accounts?.name ?? null })),
      allocations: used.map((a) => ({ id: a[x.doc], amount: a.amount, foreign_amount: a.foreign_amount ?? null, ...a[x.docs] })), refunds: await tx.refunds.findMany({ where: { [x.refundCredit]: id }, orderBy: { created_at: 'asc' }, select: { id: true, number: true, refund_date: true, method: true, amount: true, foreign_amount: true, bank_amount: true, status: true } }),
      related: await related(tx, me, x.creditType, id), history: await history(tx, x.creditType, id),
    };
  }

  /** How much of each line of an invoice or bill was already credited. */
  private async credited(tx: Tx, side: Side, ids: string[], except?: string) {
    const l = LINES[side];
    const rows: any[] = await model(tx, l.items).groupBy({ by: [l.source], where: { [l.source]: { in: ids }, [l.parent]: { not: except }, [SIDES[side].credits]: { status: { not: 'void' }, deleted_at: null } }, _sum: { quantity: true, line_total: true, tax_amount: true, ...(side === 'supplier' && { foreign_total: true, foreign_tax: true }) } });
    return new Map(rows.map((r) => [r[l.source] as string, { quantity: r._sum.quantity as Dec, line_total: r._sum.line_total as Dec, tax_amount: r._sum.tax_amount as Dec, foreign_total: r._sum.foreign_total as Dec | null, foreign_tax: r._sum.foreign_tax as Dec | null }]));
  }
  /** What can still be returned of an invoice or bill. Saves nothing. */
  template(me: Ctx, side: Side, id: string, except?: string) {
    const x = SIDES[side];
    const l = LINES[side];
    return this.db.tenant(me.companyId, async (tx) => {
      const doc = await this.document(tx, me, side, id);
      const rows: any[] = await model(tx, l.docItems).findMany({ where: { [l.docParent]: id }, orderBy: { line_no: 'asc' }, include: { units: { select: { symbol: true } }, items: { select: { sku: true, track_expiry: true, track_stock: true } } } });
      const done = await this.credited(tx, side, rows.map((r) => r.id), except);
      const party = await model(tx, x.parties).findUniqueOrThrow({ where: { id: doc[x.party] }, select: { id: true, name: true } });
      const lines = rows.flatMap((r) => { const left = r.quantity.minus(done.get(r.id)?.quantity ?? 0); return left.gt(0) ? [{ source_line_id: r.id, item_id: r.item_id, unit_id: r.unit_id, unit: r.units?.symbol ?? '', sku: r.items?.sku ?? '', description: r.description, quantity: left, unit_price: r.foreign_price ?? r.unit_price, discount_percent: r.discount_percent, track_expiry: !!r.items?.track_expiry }] : []; });
      if (!lines.length) throw new ConflictException(`Everything on ${doc.number} was already credited`);
      return { party, document_id: id, source: doc.number, warehouse_id: doc.warehouse_id ?? null, currency: doc.foreign_total ? doc.currency : null, exchange_rate: doc.foreign_total ? doc.exchange_rate : null, lines };
    });
  }
  private async document(tx: Tx, me: Ctx, side: Side, id: string): Promise<Row> {
    const x = SIDES[side];
    const doc = await model(tx, x.docs).findFirst({ where: { id, AND: visible(me, side === 'customer' ? 'salesman_id' : null) } });
    if (!doc) throw new NotFoundException(`${x.docName} not found`);
    if (doc.status !== 'posted') throw new ConflictException(`${doc.number} is ${doc.status}`);
    return doc;
  }

  /** The value of the returned part of a line. The last part takes what is left, so rounding never leaves a cent behind. */
  private async fromDocument(tx: Tx, side: Side, doc: Row, input: CreditInput['lines'], decimals: number, except?: string) {
    const l = LINES[side];
    if (input.some((i) => !i.source_line_id)) throw new BadRequestException(`Every line must come from ${doc.number}`);
    const rows = new Map(((await model(tx, l.docItems).findMany({ where: { [l.docParent]: doc.id } })) as any[]).map((r) => [r.id, r]));
    const done = await this.credited(tx, side, [...rows.keys()], except);
    const round = (d: Dec) => d.toDecimalPlaces(decimals, D.ROUND_HALF_UP);
    const seen = new Set<string>();
    return input.map((i, n) => {
      const r = rows.get(i.source_line_id!);
      if (!r || seen.has(r.id)) throw new BadRequestException(`Line ${n + 1} is not on ${doc.number}, or is there twice`);
      seen.add(r.id);
      const was = done.get(r.id);
      const left = r.quantity.minus(was?.quantity ?? 0) as Dec;
      const q = new D(i.quantity);
      if (q.lte(0)) throw new BadRequestException(`${r.description}: the quantity must be more than 0`);
      if (q.gt(left)) throw new ConflictException(`${r.description}: only ${left} can still be returned`);
      const part = (of: 'line_total' | 'tax_amount' | 'foreign_total' | 'foreign_tax'): Dec => (q.eq(left) ? r[of].minus(was?.[of] ?? 0) : round(r[of].mul(q).div(r.quantity)));
      return {
        item_id: r.item_id, unit_id: r.unit_id, unit_factor: r.unit_factor as Dec, description: r.description, quantity: q, unit_price: r.unit_price as Dec, discount_percent: r.discount_percent, tax_rate_id: r.tax_rate_id, tax_percent: r.tax_percent, tax_amount: part('tax_amount'), line_total: part('line_total'),
        batch_id: i.batch_id ?? null, [l.source]: r.id, ...(side === 'customer' ? { unit_cost: r.unit_cost } : { account_id: r.account_id, foreign_price: r.foreign_price, foreign_total: r.foreign_total && part('foreign_total'), foreign_tax: r.foreign_total && part('foreign_tax') }),
      };
    });
  }

  /** The value of a credit note while someone fills it in. Saves nothing. */
  calculate(me: Ctx, side: Side, b: CreditInput, id?: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await this.load(tx, me, side, id) : null;
      const { lines, data } = await this.prepare(tx, me, side, b, before);
      return { lines: lines.map((r) => ({ unit_price: r.unit_price, line_total: r.line_total, tax_amount: r.tax_amount, foreign_price: r.foreign_price ?? null, foreign_total: r.foreign_total ?? null })), currency: data.currency, exchange_rate: data.exchange_rate ?? '1', foreign_subtotal: data.foreign_subtotal ?? null, foreign_tax: data.foreign_tax ?? null, foreign_total: data.foreign_total ?? null, subtotal: data.subtotal, discount_total: data.discount_total, tax_total: data.tax_total, total: data.total };
    });
  }
  private async prepare(tx: Tx, me: Ctx, side: Side, b: CreditInput, before: Row | null) {
    const x = SIDES[side];
    const l = LINES[side];
    const id = before?.id;
    const party = await model(tx, x.parties).findFirst({ where: { id: b.party_id, deleted_at: null, ...(side === 'customer' && { AND: visibleCustomers(me) }) } });
    if (!party) throw new BadRequestException(`Choose a ${side}`);
    const s = await settings(tx);
    const doc_date = b.doc_date ? day(b.doc_date) : await openDay(tx, today(s.timezone));
    if (b.document_id) await tx.$queryRaw`SELECT 1 FROM ${Prisma.raw(x.docs)} WHERE id = ${b.document_id}::uuid FOR UPDATE`;
    const doc = b.document_id ? await this.document(tx, me, side, b.document_id) : null;
    if (doc && doc[x.party] !== party.id) throw new BadRequestException(`${doc.number} belongs to another ${side}`);
    if (doc && doc_date < doc.doc_date) throw new BadRequestException(`The date is before ${doc.number}`);
    const fx = side === 'supplier' && !doc ? await fxFor(tx, party, s, b.exchange_rate, doc_date) : null;
    let lines: any[];
    if (doc) lines = await this.fromDocument(tx, side, doc, b.lines, s.decimals, id ?? undefined);
    else if (b.lines.some((i) => i.source_line_id)) throw new BadRequestException('Choose the document that these lines come from');
    else if (side === 'customer') {
      if (b.lines.some((i) => !i.item_id || !i.unit_id)) throw new BadRequestException('Choose an item on every line');
      lines = (await priceLines(tx, party.id, doc_date, b.lines.map((i) => ({ item_id: i.item_id!, unit_id: i.unit_id!, description: i.description, quantity: i.quantity, unit_price: i.unit_price, tax_rate_id: i.tax_rate_id })), s.decimals, true)).lines.map(({ sales_order_item_id: _so, ...r }, i) => ({ ...r, batch_id: b.lines[i]!.batch_id ?? null }));
    } else lines = (await costLines(tx, party.id, b.lines.map((i) => ({ item_id: i.item_id, unit_id: i.unit_id, account_id: i.account_id, description: i.description, quantity: i.quantity, unit_price: i.unit_price, tax_rate_id: i.tax_rate_id })), s.decimals, fx)).lines.map(({ purchase_order_item_id: _p, goods_receipt_item_id: _g, ...r }: CostedLine, i) => ({ ...r, batch_id: b.lines[i]!.batch_id ?? null }));
    const batches = lines.flatMap((r) => r.batch_id ?? []);
    if (batches.length) { const own = new Map((await tx.batches.findMany({ where: { id: { in: batches } } })).map((r) => [r.id, r.item_id])); if (lines.some((r) => r.batch_id && own.get(r.batch_id) !== r.item_id)) throw new BadRequestException('A batch belongs to another item'); }
    const add = (k: string) => lines.reduce((n, r) => n.plus(r[k]), new D(0)) as Dec;
    const gross = lines.reduce((n, r) => n.plus(r.quantity.mul(r.unit_price).toDecimalPlaces(s.decimals, D.ROUND_HALF_UP)), new D(0)) as Dec;
    const net = add('line_total');
    const sumOf = (k: string) => (lines.some((r) => r.foreign_total) ? (lines.reduce((n, r) => n.plus(r[k] ?? 0), new D(0)) as Dec) : null);
    const abroad = sumOf('foreign_total');
    const branch_id = doc?.branch_id ?? before?.branch_id ?? party.branch_id ?? me.branchIds[0] ?? null;
    const data = {
      [x.party]: party.id, [x.doc]: doc?.id ?? null, doc_date, reason: b.reason, notes: b.notes, branch_id, currency: doc && abroad ? doc.currency : (fx?.currency ?? s.currency), ...(side === 'supplier' && { exchange_rate: doc && abroad ? doc.exchange_rate : (fx?.rate ?? 1), foreign_subtotal: abroad, foreign_tax: sumOf('foreign_tax'), foreign_total: abroad?.plus(sumOf('foreign_tax')!) ?? null }), [l.goods]: b.goods, warehouse_id: b.goods && me.modules.has('stock') ? await warehouseFor(tx, me, b.warehouse_id ?? doc?.warehouse_id, branch_id) : null,
      subtotal: D.max(gross, net), discount_total: D.max(gross.minus(net), 0), tax_total: add('tax_amount'), total: net.plus(add('tax_amount')), ...(side === 'customer' && { salesman_id: doc?.salesman_id ?? party.salesman_id }),
    };
    return { data, lines, doc };
  }
  save(me: Ctx, side: Side, id: string | null, b: CreditInput) { return this.db.tenant(me.companyId, (tx) => this.saveIn(tx, me, side, id, b)); }
  async saveIn(tx: Tx, me: Ctx, side: Side, id: string | null, b: CreditInput) {
    const x = SIDES[side];
    const l = LINES[side];
    const before = id ? await this.load(tx, me, side, id, true) : null;
    if (before && before.status !== 'draft') throw new ConflictException('Only a draft can be changed. Void it instead.');
    const { data, lines, doc } = await this.prepare(tx, me, side, b, before);
    if (side === 'supplier' && !doc && data.foreign_total && b.exchange_rate) await keepRate(tx, me, data.currency, data.doc_date as Date, b.exchange_rate);
    const c: Row = before
      ? await model(tx, x.credits).update({ where: { id }, data })
      : await model(tx, x.credits).create({ data: { ...data, company_id: me.companyId, created_by: me.userId, number: await nextNumber(tx, x.creditType) } });
    await model(tx, l.items).deleteMany({ where: { [l.parent]: c.id } });
    await model(tx, l.items).createMany({ data: lines.map((r, i) => ({ ...r, line_no: i + 1, company_id: me.companyId, [l.parent]: c.id })) });
    if (!before && doc) await link(tx, me, l.docType, doc.id, x.creditType, c.id);
    await audit(tx, me, before ? 'update' : 'create', x.creditType, c.id, `${before ? 'Changed' : 'Created'} ${x.creditName.toLowerCase()} ${c.number}`, { before, after: c });
    return { id: c.id, number: c.number, total: c.total };
  }

  /** Posts the credit, moves the goods and uses it for the document it came from. */
  post(me: Ctx, side: Side, id: string) { return this.db.tenant(me.companyId, (tx) => this.postIn(tx, me, side, id)); }
  async postIn(tx: Tx, me: Ctx, side: Side, id: string) {
    const x = SIDES[side];
    const c = await this.load(tx, me, side, id, true);
    if (c.status !== 'draft') throw new ConflictException(`This ${x.creditName.toLowerCase()} is ${c.status}`);
    if (me.approveLimit !== null && c.total.gt(me.approveLimit)) throw new ForbiddenException(`You can approve up to ${me.approveLimit}`);
    await lockParty(tx, side, c[x.party]);
    const entries = side === 'customer' ? await this.take(tx, me, c) : await this.give(tx, me, c);
    await post(tx, me, { date: c.doc_date, memo: `${x.creditName} ${c.number}`, type: x.creditType, id }, [{ account: x.account, credit: c.total.mul(x.sign), [x.party]: c[x.party] }, ...entries]);
    const done: Row = await model(tx, x.credits).update({ where: { id }, data: { status: 'posted' } });
    const doc = c[x.doc] ? await model(tx, x.docs).findUniqueOrThrow({ where: { id: c[x.doc] } }) : null;
    const share = !doc ? new D(0) : c.foreign_total ? D.min(doc.foreign_total.minus(doc.foreign_paid), c.foreign_total) : D.min(doc.total.minus(doc.amount_paid), c.total);
    if (doc && doc.status === 'posted' && share.gt(0)) await allocate(tx, me, side, this.source(side, done), [{ id: doc.id, amount: share.toString() }]);
    await audit(tx, me, 'post', x.creditType, id, `Posted ${x.creditName.toLowerCase()} ${c.number}`);
    return { ok: true };
  }

  /** Goods that come back from a customer enter stock at the cost they left with. */
  private async take(tx: Tx, me: Ctx, c: Row): Promise<Entry[]> {
    const entries: Entry[] = [{ account: 'sales_returns', debit: c.total.minus(c.tax_total) }, { account: 'tax_payable', debit: c.tax_total }];
    if (!c.restock || !me.modules.has('stock')) return entries;
    const lines = await tx.credit_note_items.findMany({ where: { credit_note_id: c.id }, orderBy: { line_no: 'asc' }, include: { items: true } });
    const stock = [];
    for (const l of lines) {
      if (!l.items?.track_stock) continue;
      const left = c.invoice_id ? await this.movements(tx, c.invoice_id, l.item_id!) : [];
      const quantity = left.reduce((n, m) => n.plus(m.quantity.abs()), new D(0));
      const back = base(l.quantity, l.unit_factor);
      if (c.invoice_id && (quantity.gt(0) || (await tx.invoices.count({ where: { id: c.invoice_id, sales_order_id: { not: null } } })))) {
        const free = quantity.minus(await this.returned(tx, c.invoice_id, l.item_id!)).minus(stock.filter((s) => s.item_id === l.item_id).reduce((n, s) => n.plus(s.quantity), new D(0)));
        if (back.gt(free)) throw new ConflictException(`${l.description}: ${free.gt(0) ? `only ${free}` : 'nothing'} was delivered and can come back. Deliver it first, or credit it without goods.`);
      }
      const known = quantity.gt(0) ? left.reduce((n, m) => n.plus(m.quantity.abs().mul(m.unit_cost)), new D(0)).div(quantity).toDecimalPlaces(6) : null;
      const batch_id = l.batch_id ?? left.find((m) => m.batch_id)?.batch_id ?? null;
      if (l.items.track_expiry && me.modules.has('batches') && !batch_id) throw new BadRequestException(`${l.description}: choose the batch that came back`);
      stock.push({ item_id: l.item_id!, line: l.id, batch_id, quantity: back, unit_cost: known ?? (l.items.average_cost.gt(0) ? l.items.average_cost : l.items.purchase_price) });
    }
    const total = await receive(tx, me, await warehouseFor(tx, me, c.warehouse_id, c.branch_id), stock, { type: 'credit_note', id: c.id, reason: 'Customer return' });
    return [...entries, { account: 'inventory', debit: total }, { account: 'cogs', credit: total }];
  }
  /** What already came back of an invoice, or of all invoices of its order. */
  private async returned(tx: Tx, invoice: string, item: string) {
    const { sales_order_id } = await tx.invoices.findUniqueOrThrow({ where: { id: invoice }, select: { sales_order_id: true } });
    const credits = await tx.credit_notes.findMany({ where: { status: 'posted', ...(sales_order_id ? { invoices: { sales_order_id } } : { invoice_id: invoice }) }, select: { id: true } });
    return (await tx.stock_movements.aggregate({ where: { item_id: item, source_type: 'credit_note', source_id: { in: credits.map((c) => c.id) } }, _sum: { quantity: true } }))._sum.quantity ?? new D(0);
  }
  /** What left stock for an invoice, by itself or by its delivery notes. */
  private async movements(tx: Tx, invoice: string, item: string) {
    const inv = await tx.invoices.findUniqueOrThrow({ where: { id: invoice }, select: { delivery_note_id: true, sales_order_id: true } });
    const notes = inv.delivery_note_id ? [inv.delivery_note_id] : inv.sales_order_id ? (await tx.delivery_notes.findMany({ where: { sales_order_id: inv.sales_order_id, status: { not: 'void' }, deleted_at: null }, select: { id: true } })).map((n) => n.id) : [];
    return tx.stock_movements.findMany({ where: { item_id: item, quantity: { lt: 0 }, OR: [{ source_type: 'invoice', source_id: invoice }, { source_type: 'delivery_note', source_id: { in: notes } }] }, orderBy: { created_at: 'desc' } });
  }

  /** Goods that go back to a supplier leave at today's average; what the supplier credits on top or below goes to cost of goods sold. */
  private async give(tx: Tx, me: Ctx, c: Row): Promise<Entry[]> {
    const lines = await tx.supplier_credit_items.findMany({ where: { supplier_credit_id: c.id }, orderBy: { line_no: 'asc' }, include: { items: true, bill_items: true } });
    const entries: Entry[] = [{ account: 'tax_payable', credit: c.tax_total, supplier_id: c.supplier_id }];
    const stock = me.modules.has('stock');
    // Goods that are billed but did not arrive yet cannot go back: the credit cancels what is still expected.
    const direct = new Set((await tx.stock_movements.findMany({ where: { source_type: 'bill', source_id: c.bill_id ?? c.id }, select: { item_id: true } })).map((m) => m.item_id));
    const clearing = (await tx.accounts.findFirstOrThrow({ where: { system_key: 'grn_clearing' } })).id;
    for (const l of lines) if (stock && l.items?.track_stock && l.bill_items && !l.bill_items.goods_receipt_item_id && !direct.has(l.item_id!)) { l.account_id = clearing; await tx.supplier_credit_items.update({ where: { id: l.id }, data: { account_id: clearing } }); }
    const goods = lines.filter((l) => stock && l.items?.track_stock && l.account_id !== clearing);
    for (const l of lines.filter((y) => !goods.includes(y))) entries.push({ account: l.account_id ?? l.items?.purchase_account_id ?? 'cogs', credit: l.line_total, description: l.description });
    if (c.goods_returned && goods.length) {
      const { total } = await issue(tx, me, await warehouseFor(tx, me, c.warehouse_id, c.branch_id), goods.map((l) => ({ item_id: l.item_id!, line: l.id, batch_id: l.batch_id, quantity: base(l.quantity, l.unit_factor) })), { type: 'supplier_credit', id: c.id, reason: 'Return to supplier' }, { anyBatch: true });
      const credited = goods.reduce((n, l) => n.plus(l.line_total), new D(0));
      entries.push({ account: 'inventory', credit: total }, { account: 'cogs', credit: credited.minus(total) });
    } else for (const l of goods) {
      // A lower price without a return makes the goods that are still here cheaper.
      const r = await revalue(tx, l.item_id!, l.line_total.neg(), base(l.quantity, l.unit_factor));
      entries.push({ account: 'inventory', debit: r.inventory }, { account: 'cogs', debit: r.cogs });
    }
    return entries;
  }

  allocate(me: Ctx, side: Side, id: string, b: z.infer<typeof shares>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.load(tx, me, side, id, true);
      if (c.status !== 'posted') throw new ConflictException(`This ${SIDES[side].creditName.toLowerCase()} is ${c.status}`);
      const r = await allocate(tx, me, side, this.source(side, c), b.allocations);
      await audit(tx, me, 'update', SIDES[side].creditType, id, `Used ${r.used} of ${c.number} for ${SIDES[side].docs}`);
      return r;
    });
  }
  refund(me: Ctx, side: Side, id: string, b: z.infer<typeof refundInput>) {
    return this.db.tenant(me.companyId, async (tx) => this.payments.refund(tx, me, side, this.source(side, await this.load(tx, me, side, id, true)), b));
  }

  void(me: Ctx, side: Side, id: string, reason: string) {
    const x = SIDES[side];
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.load(tx, me, side, id, true);
      if (c.status !== 'posted') throw new ConflictException(`Only a posted ${x.creditName.toLowerCase()} can be voided`);
      await lockParty(tx, side, c[x.party]);
      if (await tx.refunds.count({ where: { [x.refundCredit]: id, status: 'posted' } })) throw new ConflictException('Part of it was given back. Void that refund first.');
      await notReconciled(tx, x.creditType, id);
      await release(tx, me, side, this.source(side, c));
      // Stock first: it may have moved on since, and then what it costs today differs from what was posted.
      const moved = await tx.stock_movements.findMany({ where: { source_type: x.creditType, source_id: id } });
      const [was] = await tx.$queryRaw<{ v: Dec }[]>`SELECT coalesce(sum(l.debit - l.credit), 0) AS v FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id WHERE j.source_type = ${x.creditType} AND j.source_id = ${id}::uuid AND a.system_key = 'inventory'`;
      const net = moved.reduce((n, m) => n.plus(value(m.quantity, m.unit_cost)), new D(0));
      let change = was!.v.minus(net); // cost corrections that moved no goods
      if (side === 'supplier' && !c.goods_returned) for (const r of await tx.supplier_credit_items.findMany({ where: { supplier_credit_id: id }, include: { items: true, accounts: true } })) if (r.items?.track_stock && r.accounts?.system_key !== 'grn_clearing' && me.modules.has('stock')) change = change.plus((await revalue(tx, r.item_id!, r.line_total, base(r.quantity, r.unit_factor))).inventory);
      if (moved.length) change = change.minus(await undo(tx, me, x.creditType, id, `Void ${x.creditName.toLowerCase()}`));
      await reverse(tx, me, x.creditType, id, c.doc_date, `Void ${x.creditName.toLowerCase()} ${c.number}`);
      await post(tx, me, { date: await openDay(tx, c.doc_date), memo: `Void ${c.number}: cost difference`, type: `${x.creditType}_void`, id }, [{ account: 'inventory', debit: change }, { account: 'cogs', credit: change }]);
      await model(tx, x.credits).update({ where: { id }, data: { status: 'void', void_reason: reason, voided_at: new Date(), amount_applied: 0 } });
      await audit(tx, me, 'void', x.creditType, id, `Voided ${x.creditName.toLowerCase()} ${c.number}: ${reason}`);
      return { ok: true };
    });
  }
  remove(me: Ctx, side: Side, id: string) {
    const x = SIDES[side];
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.load(tx, me, side, id, true);
      if (c.status !== 'draft') throw new ConflictException('Only a draft can be deleted. Void it instead.');
      await model(tx, x.credits).update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', x.creditType, id, `Deleted draft ${x.creditName.toLowerCase()} ${c.number}`);
      return { ok: true };
    });
  }
}
