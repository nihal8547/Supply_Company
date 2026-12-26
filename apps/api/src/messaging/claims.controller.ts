import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, Zod } from '../common/http.js';
import { settings } from '../common/links.js';
import { contains, day, visibleCustomers } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { visibleChats } from './inbound.js';
import { notify } from './notify.js';
import { money } from './text.js';

export const claimInput = z.strictObject({
  customer_id: z.uuid(), invoice_id: z.uuid().nullish(), message_id: z.uuid().nullish(), amount: z.string().trim().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Enter an amount').refine((v) => Number(v) > 0, 'Must be more than 0').nullish(),
  paid_on: z.iso.date().nullish(), method: z.enum(['cash', 'cheque', 'bank', 'card']).nullish(), reference: optionalText(100), notes: optionalText(500),
});
export type ClaimInput = z.infer<typeof claimInput>;
const claimList = page.extend({ status: z.enum(['open', 'confirmed', 'dismissed']).optional() });

/** Marks that a customer says something is paid. It never touches the invoice: the money counts only when staff record it. */
export async function addClaim(tx: Tx, me: Ctx, b: ClaimInput, source: 'staff' | 'agent' = 'staff') {
  const customer = await tx.customers.findFirst({ where: { id: b.customer_id, AND: visibleCustomers(me) as Prisma.customersWhereInput[] } });
  if (!customer) throw new BadRequestException('Unknown customer');
  const invoice = b.invoice_id ? await tx.invoices.findFirst({ where: { id: b.invoice_id, customer_id: customer.id, status: 'posted', deleted_at: null } }) : null;
  if (b.invoice_id && !invoice) throw new BadRequestException('Choose an open invoice of this customer');
  if (b.message_id) {
    const m = await tx.messages.findFirst({ where: { id: b.message_id, direction: 'in', conversations: { customer_id: customer.id, ...visibleChats(me) } } });
    if (!m) throw new BadRequestException('This message is not from this customer');
    if (await tx.payment_claims.count({ where: { message_id: m.id, status: { not: 'dismissed' } } })) throw new ConflictException('This message is already marked as a payment');
  }
  const s = await settings(tx);
  const c = await tx.payment_claims.create({ data: { ...b, paid_on: b.paid_on ? day(b.paid_on) : null, company_id: me.companyId, created_by: me.userId, source } });
  await notify(tx, me.companyId, { kind: 'payment_claim', title: `${customer.name} says ${invoice ? invoice.number : 'an invoice'} is paid${b.amount ? `: ${money(b.amount, s.currency, s.decimals)}` : ''}`, body: 'Check the money and record the payment.', link: invoice ? `/invoices/${invoice.id}` : `/customers/${customer.id}`, needs: 'payments_received:create' });
  await audit(tx, me, 'create', 'payment_claim', c.id, `Marked: ${customer.name} says it is paid`, { after: b });
  if (invoice) await audit(tx, me, 'claim', 'invoice', invoice.id, `The customer says this is paid${b.amount ? ` (${money(b.amount, s.currency, s.decimals)})` : ''}. Not checked yet.`);
  return { id: c.id };
}
const show = { invoices: { select: { number: true } }, customers: { select: { name: true } }, messages: { select: { conversation_id: true, mime_type: true, body: true } }, payments_received: { select: { number: true, status: true } } } as const;
const plain = ({ invoices, customers, messages, payments_received, ...c }: Prisma.payment_claimsGetPayload<{ include: typeof show }>) => ({ ...c, customer: customers.name, invoice: invoices?.number ?? null, chat_id: messages?.conversation_id ?? null, has_file: !!messages?.mime_type, message: messages?.body ?? null, payment: payments_received });
/** Open marks of an invoice, or of the invoices that came from a quotation. A mark without an invoice shows on all open ones of the customer. */
export async function claimsOf(tx: Tx, me: Ctx, type: 'invoice' | 'quotation', id: string) {
  if (!me.permissions.has('invoices:view')) return [];
  const invoices = await tx.invoices.findMany({ where: { deleted_at: null, status: 'posted', ...(type === 'invoice' ? { id } : { OR: [{ quotation_id: id }, { sales_orders: { quotation_id: id } }] }) }, select: { id: true, customer_id: true, total: true, amount_paid: true } });
  if (!invoices.length) return [];
  const open = invoices.some((i) => i.amount_paid.lt(i.total));
  return (await tx.payment_claims.findMany({ where: { status: 'open', deleted_at: null, OR: [{ invoice_id: { in: invoices.map((i) => i.id) } }, ...(open ? [{ invoice_id: null, customer_id: invoices[0]!.customer_id }] : [])] }, orderBy: { created_at: 'asc' }, include: show })).map(plain);
}

@Controller('payment-claims')
export class PaymentClaimsController {
  constructor(private readonly db: Db) {}
  @Allow('payments_received', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(claimList)) q: z.infer<typeof claimList>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.payment_claimsWhereInput = { deleted_at: null, status: q.status, customers: { AND: visibleCustomers(me) as Prisma.customersWhereInput[], ...(q.q && { name: contains(q.q) }) } };
      return { total: await tx.payment_claims.count({ where }), rows: (await tx.payment_claims.findMany({ where, orderBy: sorted<Prisma.payment_claimsOrderByWithRelationInput>(q.sort, { ...columns('created_at', 'amount', 'status'), customer: (d) => ({ customers: { name: d } }) }, [{ created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: show })).map(plain) };
    });
  }
  @Allow('payments_received', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) { return this.db.tenant(me.companyId, async (tx) => plain(await this.load(tx, me, id))); }
  @Allow('invoices', 'view') @Post()
  create(@Me() me: Ctx, @Body(new Zod(claimInput)) b: ClaimInput) { return this.db.tenant(me.companyId, (tx) => addClaim(tx, me, b, me.ai ? 'agent' : 'staff')); }
  /** The money did not come, or the picture was something else. */
  @Allow('payments_received', 'create') @Post(':id/dismiss') @HttpCode(200)
  dismiss(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ note: optionalText(300) }))) b: { note: string | null }) {
    return this.db.tenant(me.companyId, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM payment_claims WHERE id = ${id}::uuid FOR UPDATE`;
      const c = await this.load(tx, me, id);
      if (c.status !== 'open') throw new ConflictException('Someone already handled this');
      if (c.payment_id) throw new ConflictException('A payment was already entered for this. Delete that draft first.');
      await tx.payment_claims.update({ where: { id }, data: { status: 'dismissed', decided_by: me.userId, decided_at: new Date(), decision_note: b.note } });
      await audit(tx, me, 'dismiss', 'payment_claim', id, `Not a payment: ${c.customers.name}${b.note ? ` (${b.note})` : ''}`);
      if (c.invoice_id) await audit(tx, me, 'claim', 'invoice', c.invoice_id, `Checked: the money did not come${b.note ? ` (${b.note})` : ''}`);
      return { ok: true };
    });
  }
  private async load(tx: Tx, me: Ctx, id: string) {
    const c = await tx.payment_claims.findFirst({ where: { id, deleted_at: null, customers: { AND: visibleCustomers(me) as Prisma.customersWhereInput[] } }, include: show });
    if (!c) throw new NotFoundException('Not found');
    return c;
  }
}
