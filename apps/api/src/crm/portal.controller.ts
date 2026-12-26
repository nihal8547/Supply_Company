import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { periodInput, statement, statementDoc } from '../accounts/statement.js';
import { standing } from '../accounts/settle.js';
import { Allow, Me, Public, SavesNothing, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, Zod } from '../common/http.js';
import { companyLogo, settings } from '../common/links.js';
import { RateLimiter } from '../common/rate-limit.js';
import { contains, day, today, visibleCustomers } from '../common/scope.js';
import { systemCtx } from '../common/system.js';
import { Db, Prisma, type Tx } from '../db.js';
import { quantity } from '../items/items.controller.js';
import { itemPhoto, isOwnPhoto } from '../items/photo.js';
import { notify } from '../messaging/notify.js';
import { agreed } from '../purchases/fx.js';
import { SalesDocuments } from '../sales/documents.js';
import { sendPdf } from '../sales/pdf.js';
import { priceLines } from '../sales/pricing.js';
import { creditPosition } from './customers.controller.js';
import { portalUrl } from './portal-link.js';

const Key = new Zod(z.string().regex(/^[0-9a-f]{80}$/));
const lang = z.strictObject({ lang: z.enum(['en', 'ar']).optional() });
const lines = z.array(z.strictObject({ item_id: z.uuid(), unit_id: z.uuid(), quantity })).min(1, 'Choose at least one item').max(100);
const basket = z.strictObject({ lines });
const orderInput = basket.extend({ /** Made by the page, so that a second tap is not a second order. */ ref: z.uuid(), reference: optionalText(100), notes: optionalText(1000), delivery_date: z.iso.date().nullish() });
const answerInput = z.strictObject({ answer: z.enum(['accept', 'change', 'decline']), note: optionalText(500) }).superRefine((b, c) => { if (b.answer === 'change' && !b.note) c.addIssue({ code: 'custom', path: ['note'], message: 'Write what should change' }); });
const shopQuery = page.extend({ category: z.uuid().optional() });

/** What a customer may see: nothing that is still being written or waits for approval inside the company. */
const QUOTES = ['sent', 'accepted', 'rejected'];
const ORDERS: Prisma.sales_ordersWhereInput = { deleted_at: null, OR: [{ portal_ref: { not: null } }, { status: { in: ['approved', 'partially_delivered', 'delivered', 'invoiced'] } }] };
/** An order in the words of the customer. */
const stage = (status: string) => (['draft', 'pending_approval'].includes(status) ? 'received' : status === 'approved' ? 'confirmed' : status);
const secret = (s: string) => createHash('sha256').update(s).digest();
const gone = () => new NotFoundException('This page is not in use');

interface Visit { tx: Tx; me: Ctx; customer: { id: string; name: string; name_ar: string | null; document_language: string | null; salesman_id: string | null }; s: Awaited<ReturnType<typeof settings>> }

/**
 * The customer's own page. The key in its address names one customer, and every query below is held to that customer.
 * Answers are put together field by field, so costs, margins and internal notes cannot slip in.
 */
@Controller('public/portal/:key')
export class PortalController {
  constructor(private readonly db: Db, private readonly limiter: RateLimiter, private readonly docs: SalesDocuments) {}

  private visit<T>(key: string, fn: (v: Visit) => Promise<T>, needs?: string): Promise<T> {
    const companyId = key.slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    return this.db.tenant(companyId, async (tx) => {
      const p = await tx.customer_portals.findFirst({ where: { token: key.slice(32) }, include: { customers: { select: { id: true, name: true, name_ar: true, document_language: true, salesman_id: true, is_active: true, deleted_at: true } }, companies: { select: { status: true } } } });
      if (!p || !timingSafeEqual(secret(p.token), secret(key.slice(32))) || p.companies.status !== 'active' || p.customers.deleted_at || !p.customers.is_active) throw gone();
      const me = await systemCtx(tx, companyId);
      if (!me.modules.has('customer_portal') || (needs && !me.modules.has(needs))) throw gone();
      return fn({ tx, me: { ...me, userName: `${p.customers.name} (customer portal)` }, customer: p.customers, s: await settings(tx) });
    });
  }
  private shop<T>(key: string, fn: (v: Visit) => Promise<T>) { return this.visit(key, (v) => { if (!v.s.portal_catalogue) throw gone(); return fn(v); }); }
  private ordering<T>(key: string, fn: (v: Visit) => Promise<T>) { return this.visit(key, (v) => { if (!v.s.portal_orders) throw gone(); return fn(v); }, 'sales_orders'); }

  @Public() @Get()
  home(@Param('key', Key) key: string) {
    return this.visit(key, async ({ tx, me, customer: c, s }) => {
      const now = today(s.timezone);
      const on = (m: string) => me.modules.has(m);
      await tx.customer_portals.update({ where: { customer_id: c.id }, data: { last_seen_at: new Date() } });
      const company = await tx.companies.findUniqueOrThrow({ where: { id: me.companyId }, select: { name: true, name_ar: true, phone: true, email: true } });
      const [late] = await tx.$queryRaw<{ v: Prisma.Decimal | null }[]>`SELECT sum(total - amount_paid) AS v FROM invoices WHERE customer_id = ${c.id}::uuid AND status = 'posted' AND deleted_at IS NULL AND due_date < ${now}::date AND amount_paid < total`;
      return {
        company: { ...company, logo: !!(await companyLogo(tx, me.companyId)) }, customer: { name: c.name, name_ar: c.name_ar }, language: c.document_language ?? s.document_language,
        currency: s.currency, decimals: s.decimals, timezone: s.timezone, today: now,
        on: { quotations: on('quotations'), orders: on('sales_orders'), invoices: on('invoices'), catalogue: s.portal_catalogue, prices: s.portal_prices, ordering: s.portal_orders && on('sales_orders') },
        waiting: on('quotations') ? await tx.quotations.count({ where: { customer_id: c.id, status: 'sent', deleted_at: null, OR: [{ valid_until: null }, { valid_until: { gte: now } }] } }) : 0,
        ...(on('invoices') && { balance: (await creditPosition(tx, c.id)).net, overdue: late?.v ?? '0' }),
      };
    });
  }
  @Public() @Get('logo')
  async logo(@Param('key', Key) key: string, @Res() res: Response) {
    const f = await this.visit(key, ({ tx, me }) => companyLogo(tx, me.companyId));
    if (!f?.content) throw new NotFoundException('No logo');
    res.set({ 'Content-Type': f.mime_type, 'Content-Disposition': 'inline' }).send(Buffer.from(f.content));
  }

  @Public() @Get('quotations')
  quotations(@Param('key', Key) key: string, @Query(new Zod(page.extend({ waiting: z.enum(['true']).optional() }))) q: z.infer<typeof page> & { waiting?: 'true' }) {
    return this.visit(key, async ({ tx, customer: c, s }) => {
      const where: Prisma.quotationsWhereInput = { customer_id: c.id, deleted_at: null, status: { in: QUOTES }, ...(q.waiting && { status: 'sent', AND: { OR: [{ valid_until: null }, { valid_until: { gte: today(s.timezone) } }] } }), ...(q.q && { number: contains(q.q) }) };
      const rows = await tx.quotations.findMany({ where, orderBy: sorted<object>(q.sort, columns('number', 'doc_date', 'valid_until', 'total'), [{ doc_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size });
      return { total: await tx.quotations.count({ where }), rows: rows.map((d) => agreed(d, s.currency)).map((d) => ({ id: d.id, number: d.number, doc_date: d.doc_date, valid_until: d.valid_until, currency: d.currency, total: d.total, status: this.quote(d, s.timezone) })) };
    }, 'quotations');
  }
  /** A quotation that nobody answered in time can be seen, but not accepted. */
  private quote(d: { status: string; valid_until: Date | null }, zone: string) { return d.status === 'sent' && d.valid_until && d.valid_until < today(zone) ? 'expired' : d.status; }
  @Public() @Get('quotations/:id')
  quotation(@Param('key', Key) key: string, @Param('id', Id) id: string) {
    return this.visit(key, async ({ tx, customer: c, s }) => {
      const d = await tx.quotations.findFirst({ where: { id, customer_id: c.id, deleted_at: null, status: { in: QUOTES } }, include: { quotation_items: { orderBy: { line_no: 'asc' }, include: { units: { select: { symbol: true } }, items: { select: { sku: true, name_ar: true, photo_url: true } } } } } });
      if (!d) throw new NotFoundException('Quotation not found');
      return { ...paper(agreed(d, s.currency), d.quotation_items), valid_until: d.valid_until, terms: d.terms, status: this.quote(d, s.timezone) };
    }, 'quotations');
  }
  @Public() @Get('quotations/:id/pdf')
  quotationPdf(@Param('key', Key) key: string, @Param('id', Id) id: string, @Query(new Zod(lang)) q: z.infer<typeof lang>, @Req() req: Request, @Res() res: Response) { return this.pdf(key, req, res, 'quotation', id, q.lang); }
  @Public() @Post('quotations/:id/answer') @HttpCode(200)
  async answer(@Param('key', Key) key: string, @Param('id', Id) id: string, @Body(new Zod(answerInput)) b: z.infer<typeof answerInput>) {
    const { me, number, users } = await this.visit(key, async ({ tx, me, customer: c, s }) => {
      await this.limiter.hit(`portal:answer:${c.id}`, 30, 3600);
      const d = await tx.quotations.findFirst({ where: { id, customer_id: c.id, deleted_at: null, status: { in: QUOTES } } });
      if (!d) throw new NotFoundException('Quotation not found');
      const status = this.quote(d, s.timezone);
      if (status !== 'sent') throw new ConflictException(status === 'expired' ? 'This quotation is no longer valid. Ask for a new one.' : 'This quotation was already answered');
      return { me, number: d.number, users: [d.salesman_id, c.salesman_id] };
    }, 'quotations');
    // The same step as when a person in the company marks it, with the same checks.
    if (b.answer !== 'change') await this.docs.mark(me, 'quotation', id, b.answer === 'accept' ? 'accepted' : 'rejected', b.note);
    const said = { accept: 'accepted', change: 'asks for a change in', decline: 'declined' }[b.answer];
    await this.visit(key, async ({ tx, customer: c }) => {
      if (b.answer === 'change') await audit(tx, me, 'comment', 'quotation', id, `Asked for a change: ${b.note}`);
      await notify(tx, me.companyId, { kind: 'quotation_answer', title: `${c.name} ${said} ${number}`, body: b.note, link: `/quotations/${id}`, needs: 'quotations:edit', users });
    });
    return { ok: true };
  }

  @Public() @Get('orders')
  orders(@Param('key', Key) key: string, @Query(new Zod(page)) q: z.infer<typeof page>) {
    return this.visit(key, async ({ tx, customer: c, s }) => {
      const where: Prisma.sales_ordersWhereInput = { customer_id: c.id, ...ORDERS, ...(q.q && { AND: { OR: [{ number: contains(q.q) }, { customer_reference: contains(q.q) }] } }) };
      const rows = await tx.sales_orders.findMany({ where, orderBy: sorted<object>(q.sort, columns('number', 'doc_date', 'total'), [{ doc_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size });
      return { total: await tx.sales_orders.count({ where }), rows: rows.map((d) => agreed(d, s.currency)).map((d) => ({ id: d.id, number: d.number, doc_date: d.doc_date, customer_reference: d.customer_reference, currency: d.currency, total: this.priced(d, s) ? d.total : null, status: stage(d.status) })) };
    }, 'sales_orders');
  }
  /** Without prices in the catalogue, an order shows them once the company has confirmed it. */
  private priced(d: { status: string }, s: { portal_prices: boolean }) { return s.portal_prices || !['received', 'cancelled'].includes(stage(d.status)); }
  @Public() @Get('orders/:id')
  order(@Param('key', Key) key: string, @Param('id', Id) id: string) {
    return this.visit(key, async ({ tx, customer: c, s }) => {
      const d = await tx.sales_orders.findFirst({ where: { id, customer_id: c.id, ...ORDERS }, include: { sales_order_items: { orderBy: { line_no: 'asc' }, include: { units: { select: { symbol: true } }, items: { select: { sku: true, name_ar: true, photo_url: true, is_active: true, deleted_at: true } } } } } });
      if (!d) throw new NotFoundException('Order not found');
      const doc = paper(agreed(d, s.currency), d.sales_order_items);
      const seen = this.priced(d, s) ? doc : { ...doc, subtotal: null, discount_total: null, tax_total: null, total: null, lines: doc.lines.map((l) => ({ ...l, unit_price: null, discount_percent: null, line_total: null })) };
      return { ...seen, lines: seen.lines.map((l, i) => { const x = d.sales_order_items[i]!; return { ...l, delivered_quantity: x.delivered_quantity, again: !!x.items?.is_active && !x.items.deleted_at }; }), customer_reference: d.customer_reference, delivery_date: d.delivery_date, status: stage(d.status) };
    }, 'sales_orders');
  }
  @Public() @SavesNothing() @Post('orders/calculate') @HttpCode(200)
  calculate(@Param('key', Key) key: string, @Body(new Zod(basket)) b: z.infer<typeof basket>) {
    return this.ordering(key, async ({ tx, customer: c, s }) => {
      const p = await priceLines(tx, c.id, today(s.timezone), b.lines, s.decimals);
      if (!s.portal_prices) return { lines: [], subtotal: null, tax_total: null, total: null };
      return { subtotal: p.subtotal, tax_total: p.tax_total, total: p.total, lines: p.lines.map((l) => ({ item_id: l.item_id, unit_id: l.unit_id, unit_price: l.unit_price, line_total: l.line_total })) };
    });
  }
  /** Stays a draft until someone in the company has looked at it. Prices are the customer's own and cannot be sent along. */
  @Public() @Post('orders')
  place(@Param('key', Key) key: string, @Body(new Zod(orderInput)) b: z.infer<typeof orderInput>) {
    return this.ordering(key, async ({ tx, me, customer: c, s }) => {
      await this.limiter.hit(`portal:order:${c.id}`, 20, 3600);
      // Two taps at the same moment wait for each other here.
      await tx.$queryRaw`SELECT 1 FROM customer_portals WHERE customer_id = ${c.id}::uuid FOR UPDATE`;
      const known = await tx.sales_orders.findFirst({ where: { portal_ref: b.ref, customer_id: c.id }, select: { id: true, number: true } });
      if (known) return known;
      if (b.delivery_date && day(b.delivery_date) < today(s.timezone)) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'delivery_date', message: 'This day has passed' }] });
      const o = await this.docs.create(tx, me, 'sales_order', { customer_id: c.id, lines: b.lines.map((l) => ({ ...l, description: null, discount_percent: '0' })), notes: b.notes, terms: null, customer_reference: b.reference, delivery_date: b.delivery_date }, { portal_ref: b.ref, created_by: null, salesman_id: c.salesman_id });
      await notify(tx, me.companyId, { kind: 'portal_order', title: `${c.name} ordered online: ${o.number}`, body: `${b.lines.length === 1 ? '1 item' : `${b.lines.length} items`}. Check it and submit it.`, link: `/sales-orders/${o.id}`, needs: 'sales_orders:edit', users: [c.salesman_id] });
      return { id: o.id, number: o.number };
    });
  }

  @Public() @Get('invoices')
  invoices(@Param('key', Key) key: string, @Query(new Zod(page.extend({ open: z.enum(['true']).optional() }))) q: z.infer<typeof page> & { open?: 'true' }) {
    return this.visit(key, async ({ tx, customer: c, s }) => {
      const where: Prisma.invoicesWhereInput = { customer_id: c.id, deleted_at: null, status: 'posted', ...(q.open && { amount_paid: { lt: tx.invoices.fields.total } }), ...(q.q && { number: contains(q.q) }) };
      const rows = await tx.invoices.findMany({ where, orderBy: sorted<object>(q.sort, columns('number', 'doc_date', 'due_date', 'total'), [{ doc_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size });
      const now = today(s.timezone);
      return { total: await tx.invoices.count({ where }), rows: rows.map((d) => { const x = standing(d, now); return { id: d.id, number: d.number, doc_date: d.doc_date, due_date: d.due_date, currency: s.currency, total: d.total, balance: x.balance, status: x.state }; }) };
    }, 'invoices');
  }
  @Public() @Get('invoices/:id/pdf')
  invoicePdf(@Param('key', Key) key: string, @Param('id', Id) id: string, @Query(new Zod(lang)) q: z.infer<typeof lang>, @Req() req: Request, @Res() res: Response) { return this.pdf(key, req, res, 'invoice', id, q.lang); }

  @Public() @Get('statement')
  statement(@Param('key', Key) key: string, @Query(new Zod(periodInput)) q: z.infer<typeof periodInput>) {
    return this.visit(key, ({ tx, customer: c }) => statement(tx, 'customer', c.id, q), 'invoices');
  }
  @Public() @Get('statement/pdf')
  async statementPdf(@Param('key', Key) key: string, @Query(new Zod(periodInput.extend(lang.shape))) q: z.infer<typeof periodInput> & z.infer<typeof lang>, @Req() req: Request, @Res() res: Response) {
    await this.limiter.hit(`portal:pdf:${req.ip ?? 'unknown'}`, 60, 600);
    const { me, id } = await this.visit(key, async ({ me, customer }) => ({ me, id: customer.id }), 'invoices');
    return sendPdf(this.db, me, res, 'statement', q.lang, (tx) => statementDoc(tx, me, 'customer', id, q));
  }

  @Public() @Get('items')
  items(@Param('key', Key) key: string, @Query(new Zod(shopQuery)) q: z.infer<typeof shopQuery>) {
    return this.shop(key, async ({ tx, customer: c, s }) => {
      const where: Prisma.itemsWhereInput = { deleted_at: null, is_active: true, category_id: q.category, ...(q.q && { OR: [{ name: contains(q.q) }, { name_ar: contains(q.q) }, { sku: contains(q.q) }, { part_number: contains(q.q) }, { item_barcodes: { some: { barcode: q.q } } }] }) };
      const rows = await tx.items.findMany({ where, orderBy: sorted<object>(q.sort, columns('name', 'sku'), [{ name: 'asc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { units: { select: { id: true, name: true, symbol: true } }, unit_conversions: { include: { units: { select: { id: true, name: true, symbol: true } } }, orderBy: { factor: 'asc' } }, categories: { select: { name: true } } } });
      const packs = rows.flatMap((i) => [{ item: i.id, factor: new Prisma.Decimal(1), unit: i.units }, ...i.unit_conversions.map((u) => ({ item: i.id, factor: u.factor, unit: u.units }))]);
      const prices = s.portal_prices ? (await priceLines(tx, c.id, today(s.timezone), packs.map((p) => ({ item_id: p.item, unit_id: p.unit.id, quantity: '1' })), s.decimals)).lines : null;
      return {
        total: await tx.items.count({ where }),
        categories: await tx.categories.findMany({ where: { deleted_at: null, items: { some: { deleted_at: null, is_active: true } } }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
        rows: rows.map((i) => ({
          id: i.id, name: i.name, name_ar: i.name_ar, sku: i.sku, description: i.description, category: i.categories?.name ?? null,
          photo: isOwnPhoto(i.photo_url) ? 'own' : i.photo_url, version: i.updated_at.getTime(),
          units: packs.flatMap((p, n) => (p.item === i.id ? { id: p.unit.id, name: p.unit.name, symbol: p.unit.symbol, factor: p.factor, price: prices?.[n]!.unit_price ?? null } : [])),
        })),
      };
    });
  }
  @Public() @Get('items/:id/photo')
  async photo(@Param('key', Key) key: string, @Param('id', Id) id: string, @Res() res: Response) {
    const f = await this.shop(key, async ({ tx }) => ((await tx.items.count({ where: { id, deleted_at: null, is_active: true } })) ? itemPhoto(tx, id) : null));
    if (!f?.content) throw new NotFoundException('No photo');
    res.set({ 'Content-Type': f.mime_type, 'Content-Disposition': 'inline', 'Cache-Control': 'private, max-age=604800' }).send(Buffer.from(f.content));
  }

  private async pdf(key: string, req: Request, res: Response, type: 'quotation' | 'invoice', id: string, language?: 'en' | 'ar') {
    await this.limiter.hit(`portal:pdf:${req.ip ?? 'unknown'}`, 60, 600);
    const me = await this.visit(key, async ({ tx, me, customer: c }) => {
      const mine = { id, customer_id: c.id, deleted_at: null };
      if (!(type === 'quotation' ? await tx.quotations.count({ where: { ...mine, status: { in: QUOTES } } }) : await tx.invoices.count({ where: { ...mine, status: 'posted' } }))) throw new NotFoundException('Document not found');
      return me;
    }, type === 'quotation' ? 'quotations' : 'invoices');
    return sendPdf(this.db, me, res, type, language, (tx) => this.docs.full(tx, me, type, id));
  }
}

interface PaperLine { item_id: string | null; unit_id: string | null; description: string; quantity: Prisma.Decimal; unit_price: Prisma.Decimal; discount_percent: Prisma.Decimal; line_total: Prisma.Decimal; units: { symbol: string } | null; items: { sku: string; name_ar: string | null; photo_url: string | null } | null }
const paper = (d: { id: string; number: string; doc_date: Date; currency: string; subtotal: Prisma.Decimal; discount_total: Prisma.Decimal; tax_total: Prisma.Decimal; total: Prisma.Decimal; notes: string | null }, rows: PaperLine[]) => ({
  id: d.id, number: d.number, doc_date: d.doc_date, currency: d.currency, subtotal: d.subtotal, discount_total: d.discount_total, tax_total: d.tax_total, total: d.total, notes: d.notes,
  lines: rows.map((l) => ({ item_id: l.item_id, unit_id: l.unit_id, description: l.description, name_ar: l.items?.name_ar ?? null, sku: l.items?.sku ?? '', unit: l.units?.symbol ?? '', quantity: l.quantity, unit_price: l.unit_price, discount_percent: l.discount_percent, line_total: l.line_total })),
});

const settingsInput = z.strictObject({ portal_catalogue: z.boolean(), portal_prices: z.boolean(), portal_orders: z.boolean() });
const listInput = page.extend({ state: z.enum(['opened', 'new']).optional() });

/** Where the company gives customers their page, and takes it away. */
@Controller('customer-portal')
export class PortalLinksController {
  constructor(private readonly db: Db) {}
  @Allow('customer_portal', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(listInput)) q: z.infer<typeof listInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.customer_portalsWhereInput = { customers: { AND: [...visibleCustomers(me), ...(q.q ? [{ OR: [{ name: contains(q.q) }, { code: contains(q.q) }, { phone: contains(q.q) }] }] : [])] }, ...(q.state && { last_seen_at: q.state === 'opened' ? { not: null } : null }) };
      const by = (d: 'asc' | 'desc') => ({ customers: { name: d } });
      const key = q.sort?.replace('-', '');
      const d = q.sort?.startsWith('-') ? ('desc' as const) : ('asc' as const);
      const rows = await tx.customer_portals.findMany({ where, orderBy: [key === 'last_seen_at' ? { last_seen_at: { sort: d, nulls: 'last' } } : key === 'created_at' ? { created_at: d } : by(key === 'customer' ? d : 'asc'), { customer_id: 'asc' }], skip: (q.page - 1) * q.size, take: q.size, include: { customers: { select: { name: true, code: true, phone: true, is_active: true } } } });
      return { total: await tx.customer_portals.count({ where }), rows: rows.map((r) => ({ id: r.customer_id, customer: r.customers.name, code: r.customers.code, phone: r.customers.phone, is_active: r.customers.is_active, created_at: r.created_at, last_seen_at: r.last_seen_at, link: portalUrl(me.companyId, r.token) })) };
    });
  }
  @Allow('customer_portal', 'view') @Get('settings')
  settings(@Me() me: Ctx) { return this.db.tenant(me.companyId, (tx) => tx.company_settings.findFirstOrThrow({ select: { portal_catalogue: true, portal_prices: true, portal_orders: true } })); }
  @Allow('customer_portal', 'edit') @Patch('settings')
  change(@Me() me: Ctx, @Body(new Zod(settingsInput)) b: z.infer<typeof settingsInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      await tx.company_settings.updateMany({ data: b });
      await audit(tx, me, 'update', 'company_settings', me.companyId, 'Changed the customer portal', { after: b });
      return b;
    });
  }
  private async customer(tx: Tx, me: Ctx, id: string) {
    const c = await tx.customers.findFirst({ where: { id, AND: visibleCustomers(me) }, select: { id: true, name: true, is_active: true } });
    if (!c) throw new NotFoundException('Customer not found');
    return c;
  }
  @Allow('customer_portal', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.customer(tx, me, id);
      const p = await tx.customer_portals.findUnique({ where: { customer_id: id } });
      return { customer: c.name, ...(p ? { link: portalUrl(me.companyId, p.token), created_at: p.created_at, last_seen_at: p.last_seen_at } : { link: null }) };
    });
  }
  /** A customer who already has a page gets a new address, and the one before stops working. */
  @Allow('customer_portal', 'create') @Post(':id') @HttpCode(200)
  make(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.customer(tx, me, id);
      if (!c.is_active) throw new BadRequestException(`${c.name} is inactive`);
      const data = { token: randomBytes(24).toString('hex'), created_by: me.userId, created_at: new Date(), last_seen_at: null };
      const p = await tx.customer_portals.upsert({ where: { customer_id: id }, create: { ...data, customer_id: id, company_id: me.companyId }, update: data });
      await audit(tx, me, 'update', 'customer', id, `Made a portal link for ${c.name}`);
      return { link: portalUrl(me.companyId, p.token), created_at: p.created_at, last_seen_at: null };
    });
  }
  @Allow('customer_portal', 'create') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.customer(tx, me, id);
      await tx.customer_portals.deleteMany({ where: { customer_id: id } });
      await audit(tx, me, 'update', 'customer', id, `Switched off the portal link of ${c.name}`);
      return { ok: true };
    });
  }
}
