import { ACTION } from '../ai/agents.js';
import { describe } from '../ai/describe.js';
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, Me, SavesNothing, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { Id, optionalText, page, text, Zod } from '../common/http.js';
import { nextNumber } from '../common/numbers.js';
import { contains, visible, visibleCustomers } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { Inbound, visibleChats } from './inbound.js';
import { conversation, customerParty, enqueue, PAGE_OF, type SendDoc } from './messages.js';
import { inUse } from './numbers.js';
import { PURPOSES, type Purpose } from './text.js';
import { settings } from '../common/links.js';

const chats = page.extend({ show: z.enum(['open', 'unread', 'mine', 'unassigned', 'company', 'people', 'archived']).default('open') });
const change = z.strictObject({ assigned_to: z.uuid().nullable(), customer_id: z.uuid().nullable(), supplier_id: z.uuid().nullable(), is_archived: z.boolean(), read: z.boolean() }).partial();
const reply = z.strictObject({ body: text(4000), client_ref: z.string().regex(/^[\w-]{8,60}$/) });
const history = z.strictObject({ before: z.iso.datetime().optional() });
const INLINE = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'video/mp4']);

@Controller('inbox')
export class InboxController {
  constructor(private readonly db: Db, private readonly inbound: Inbound) {}

  @Allow('inbox', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(chats)) q: z.infer<typeof chats>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const digits = q.q?.replace(/\D/g, '');
      const where: Prisma.conversationsWhereInput = { AND: [visibleChats(me), q.q ? { OR: [{ contact_name: contains(q.q) }, { customers: { name: contains(q.q) } }, { suppliers: { name: contains(q.q) } }, ...(digits && digits.length > 2 ? [{ contact_address: { contains: digits } }] : []), ...(q.q.includes('@') ? [{ contact_address: contains(q.q) }] : [])] } : {}],
        is_archived: q.show === 'archived', last_message_at: { not: null }, ...(q.show === 'unread' && { unread_count: { gt: 0 } }), ...(q.show === 'mine' && { assigned_to: me.userId }), ...(q.show === 'unassigned' && { assigned_to: null }), ...(q.show === 'company' && { owner_id: null }), ...(q.show === 'people' && { owner_id: { not: null } }) };
      const rows = await tx.conversations.findMany({ where, orderBy: q.sort === 'last_message_at' ? [{ last_message_at: 'asc' }] : [{ last_message_at: 'desc' }, { id: 'asc' }], skip: (q.page - 1) * q.size, take: q.size, include: { customers: { select: { name: true } }, suppliers: { select: { name: true } }, users: { select: { name: true } }, owner: { select: { name: true } }, channels: { select: { kind: true } } } });
      return { total: await tx.conversations.count({ where }), unread: await tx.conversations.count({ where: { AND: [visibleChats(me)], is_archived: false, unread_count: { gt: 0 } } }), rows: rows.map(({ customers, suppliers, users, owner, channels, ...c }) => ({ ...c, number_of: owner?.name ?? null, name: customers?.name ?? suppliers?.name ?? c.contact_name, assignee: users?.name ?? null, via: channels.kind })) };
    });
  }
  @Allow('inbox', 'view') @Get('people')
  people(@Me() me: Ctx) { return this.db.tenant(me.companyId, (tx) => tx.users.findMany({ where: { deleted_at: null, status: 'active', ...(me.ownRecordsOnly && { id: me.userId }) }, orderBy: { name: 'asc' }, select: { id: true, name: true } })); }

  private async load(tx: Tx, me: Ctx, id: string) {
    const c = await tx.conversations.findFirst({ where: { AND: [{ id }, visibleChats(me)] }, include: { channels: { select: { kind: true } }, owner: { select: { name: true } }, enquiries: { select: { id: true, number: true, status: true, deleted_at: true } } } });
    if (!c) throw new NotFoundException('Chat not found');
    return c;
  }
  @Allow('inbox', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(history)) q: { before?: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { channels, owner, enquiries: e, ...c } = await this.load(tx, me, id);
      const messages = await tx.messages.findMany({ where: { conversation_id: id, deleted_at: null, ...(q.before && { sent_at: { lte: new Date(q.before) } }) }, orderBy: [{ sent_at: 'desc' }, { id: 'asc' }], take: 50, include: { message_queue: { select: { document_type: true, document_id: true, document_number: true, purpose: true } }, payment_claims: { select: { id: true, status: true } } } });
      const waiting = q.before ? [] : await tx.message_queue.findMany({ where: { recipient: c.contact_address, OR: [{ conversation_id: id }, { conversation_id: null, ...(c.owner_id && { created_by: c.owner_id }) }], status: { in: ['draft', 'queued', 'sending', 'failed', 'blocked'] }, purpose: { not: 'owner_report' }, deleted_at: null, created_at: { gt: new Date(Date.now() - 7 * 86_400_000) } }, orderBy: { created_at: 'asc' }, take: 50 });
      const can = (m: string) => me.permissions.has(`${m}:view`);
      const party = c.customer_id ? await tx.customers.findFirst({ where: { id: c.customer_id, AND: visibleCustomers(me) as Prisma.customersWhereInput[] }, select: { id: true, name: true, phone: true } }) : null;
      const supplier = c.supplier_id && can('suppliers') ? await tx.suppliers.findUnique({ where: { id: c.supplier_id }, select: { id: true, name: true, phone: true } }) : null;
      const docs = async (table: 'quotations' | 'sales_orders' | 'invoices') => (party && can(table) ? (await (tx as any)[table].findMany({ where: { customer_id: party.id, AND: visible(me) }, orderBy: [{ doc_date: 'desc' }, { created_at: 'desc' }], take: 5, select: { id: true, number: true, status: true, total: true, doc_date: true, ...(table === 'invoices' && { amount_paid: true, due_date: true }) } })) as { id: string; number: string; status: string; total: Prisma.Decimal; amount_paid?: Prisma.Decimal }[] : []);
      const owes = party && can('invoices') ? await tx.invoices.aggregate({ where: { customer_id: party.id, status: 'posted', deleted_at: null }, _sum: { total: true, amount_paid: true } }) : null;
      const offers = q.before || !me.permissions.has('inbox:send') ? [] : await tx.agent_actions.findMany({ where: { status: 'proposed', agent_runs: { trigger_type: 'chat', trigger_id: id } }, orderBy: { created_at: 'desc' }, take: 10 });
      return {
        ...c, via: channels.kind, number_of: owner?.name ?? null, is_mine: c.owner_id === me.userId, enquiry: e && !e.deleted_at && can('enquiries') ? { id: e.id, number: e.number, status: e.status } : null, name: party?.name ?? supplier?.name ?? c.contact_name, customer: party, supplier, assignee: c.assigned_to ? ((await tx.users.findUnique({ where: { id: c.assigned_to }, select: { name: true } }))?.name ?? null) : null,
        stopped: !!(await tx.opt_outs.count({ where: { address: c.contact_address, deleted_at: null } })), agreed: !!(await tx.contact_consents.count({ where: { address: c.contact_address, withdrawn_at: null, deleted_at: null } })),
        balance: owes ? (owes._sum.total ?? new Prisma.Decimal(0)).minus(owes._sum.amount_paid ?? 0) : null, currency: (await settings(tx)).currency,
        documents: party ? { quotations: await docs('quotations'), sales_orders: await docs('sales_orders'), invoices: await docs('invoices') } : null,
        more: messages.length === 50,
        messages: messages.reverse().map(({ message_queue: d, payment_claims: claim, external_id: _e, company_id: _c, ...m }) => ({ ...m, claim: claim?.status === 'dismissed' ? null : claim, document: d?.document_type && can(PAGE_OF[d.document_type as SendDoc]) ? { module: PAGE_OF[d.document_type as SendDoc], id: d.document_id, number: d.document_number } : null })),
        suggestions: await Promise.all(offers.reverse().map(async (o) => ({ id: o.id, name: ACTION.get(`${o.agent_key}.${o.action_key}`)?.name ?? null, title: o.title, details: await describe(tx, o.arguments), created_at: o.created_at }))),
        waiting: waiting.map((m) => ({ id: m.id, body: m.body, status: m.status, reason: m.blocked_reason, purpose: PURPOSES[m.purpose as Purpose].name, created_at: m.created_at })),
      };
    });
  }

  /** A chat with a customer who did not write yet. It can only be used when they agreed to messages. */
  @Allow('inbox', 'send') @Post() @HttpCode(200)
  start(@Me() me: Ctx, @Body(new Zod(z.strictObject({ customer_id: z.uuid() }))) b: { customer_id: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (!(await tx.customers.count({ where: { id: b.customer_id, AND: visibleCustomers(me) as Prisma.customersWhereInput[] } }))) throw new BadRequestException('Unknown customer');
      const p = await customerParty(tx, b.customer_id);
      if (!p.phone) throw new ConflictException(`${p.name} has no WhatsApp number`);
      // Whoever connected their own number writes from it.
      const own = await tx.whatsapp_numbers.findFirst({ where: { user_id: me.userId, status: 'connected', deleted_at: null } });
      const c = await conversation(tx, me.companyId, 'whatsapp', p.phone, own && (await inUse(tx, own)) ? me.userId : null, { customer_id: p.id, contact_name: p.name });
      if (!(await tx.conversations.count({ where: { AND: [{ id: c.id }, visibleChats(me)] } }))) throw new ForbiddenException('This chat belongs to someone else');
      if (!c.last_message_at) await tx.conversations.update({ where: { id: c.id }, data: { last_message_at: new Date() } });
      return { id: c.id };
    });
  }
  @Allow('inbox', 'send') @Post(':id/messages') @HttpCode(200)
  reply(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(reply)) b: z.infer<typeof reply>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.load(tx, me, id);
      if (await tx.opt_outs.count({ where: { address: c.contact_address, deleted_at: null } })) throw new ConflictException('This person asked not to get messages');
      if (c.channels.kind === 'whatsapp' && !(await tx.contact_consents.count({ where: { address: c.contact_address, withdrawn_at: null, deleted_at: null } }))) throw new ConflictException({ message: 'This person has not written to you or agreed to WhatsApp messages yet', code: 'NO_CONSENT' });
      const party = c.customer_id ? await tx.customers.findUnique({ where: { id: c.customer_id }, select: { name: true } }) : null;
      // The same subject keeps the letters together in the customer's own mailbox.
      const about = c.channels.kind === 'email' ? (await tx.messages.findFirst({ where: { conversation_id: id, subject: { not: null } }, orderBy: { sent_at: 'desc' }, select: { subject: true } }))?.subject : null;
      const subject = about ? (/^re:/i.test(about) ? about : `Re: ${about}`) : undefined;
      const m = await enqueue(tx, me.companyId, { key: `manual:reply:${me.userId}:${b.client_ref}`, purpose: 'reply', subject, via: c.channels.kind as 'whatsapp' | 'email', to: c.contact_address, body: b.body, conversation_id: id, created_by: me.ai ? null : me.userId, ...(me.ai && { by_ai: true, ask: me.ai.review ?? 'Written by the AI' }) });
      if (m) await tx.message_queue.update({ where: { id: m.id }, data: { party_name: party?.name ?? c.contact_name, customer_id: c.customer_id, supplier_id: c.supplier_id } });
      if (!me.ai) await tx.conversations.update({ where: { id }, data: { unread_count: 0, agent_due_at: null, agent_read_at: new Date(), ...(!c.assigned_to && { assigned_to: me.userId }) } });
      return m;
    });
  }
  /** Who looks after the chat, whose it is, and whether it is read or put away. */
  @Allow('inbox', 'send') @Patch(':id')
  change(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(change)) b: z.infer<typeof change>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await this.load(tx, me, id);
      if (b.assigned_to && !(await tx.users.count({ where: { id: b.assigned_to, deleted_at: null, status: 'active' } }))) throw new BadRequestException('Unknown person');
      if (b.assigned_to !== undefined && me.ownRecordsOnly && b.assigned_to !== me.userId) throw new ForbiddenException('Only a manager can give a chat to someone else');
      if (b.customer_id && b.supplier_id) throw new BadRequestException('Choose a customer or a supplier');
      if (b.customer_id && !(await tx.customers.count({ where: { id: b.customer_id, AND: visibleCustomers(me) as Prisma.customersWhereInput[] } }))) throw new BadRequestException('Unknown customer');
      if (b.supplier_id && !(me.permissions.has('suppliers:view') && (await tx.suppliers.count({ where: { id: b.supplier_id, deleted_at: null } })))) throw new BadRequestException('Unknown supplier');
      const link = b.customer_id ? { customer_id: b.customer_id, supplier_id: null } : b.supplier_id ? { supplier_id: b.supplier_id, customer_id: null } : { ...(b.customer_id === null && { customer_id: null }), ...(b.supplier_id === null && { supplier_id: null }) };
      await tx.conversations.update({ where: { id }, data: { ...link, assigned_to: b.assigned_to, is_archived: b.is_archived, ...(b.read !== undefined && { unread_count: b.read ? 0 : Math.max(1, c.unread_count) }) } });
      if (Object.keys(link).length || b.assigned_to !== undefined) await audit(tx, me, 'update', 'conversation', id, `Changed the chat with ${c.contact_name ?? (c.channels.kind === 'email' ? '' : '+') + c.contact_address}`, { before: { assigned_to: c.assigned_to, customer_id: c.customer_id, supplier_id: c.supplier_id }, after: b });
      return { ok: true };
    });
  }
  /** Opening a chat makes it read. */
  @Allow('inbox', 'view') @SavesNothing() @Post(':id/read') @HttpCode(200)
  read(@Me() me: Ctx, @Param('id', Id) id: string) { return this.db.tenant(me.companyId, async (tx) => { await this.load(tx, me, id); await tx.conversations.update({ where: { id }, data: { unread_count: 0 } }); await tx.notifications.updateMany({ where: { user_id: me.userId, link: `/inbox/${id}`, read_at: null }, data: { read_at: new Date() } }); return { ok: true }; }); }

  @Allow('inbox', 'view') @Get('files/:id')
  async file(@Me() me: Ctx, @Param('id', Id) id: string, @Res() res: Response) {
    await this.db.tenant(me.companyId, async (tx) => { if (!(await tx.messages.count({ where: { id, conversations: visibleChats(me) } }))) throw new NotFoundException('File not found'); });
    const f = await this.inbound.file(me.companyId, id);
    res.set({ 'Content-Type': f.mime, 'Content-Disposition': `${INLINE.has(f.mime) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}` }).send(Buffer.from(f.content));
  }

  @Allow('enquiries', 'create') @Post(':id/enquiry')
  enquiry(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ subject: text(200), notes: optionalText(5000) }))) b: { subject: string; notes: string | null }) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (!me.permissions.has('inbox:view')) throw new ForbiddenException('You do not have permission to do this');
      const c = await this.load(tx, me, id);
      const e = await tx.enquiries.create({ data: { company_id: me.companyId, created_by: me.userId, number: await nextNumber(tx, 'enquiry'), customer_id: c.customer_id, contact_name: c.contact_name ?? (c.channels.kind === 'email' ? c.contact_address : `+${c.contact_address}`), ...(c.channels.kind === 'email' ? { contact_email: c.contact_address } : { contact_phone: `+${c.contact_address}` }), source: c.channels.kind === 'email' ? 'email' : 'whatsapp', subject: b.subject, notes: b.notes, assigned_to: c.assigned_to ?? me.userId } });
      await tx.conversations.update({ where: { id }, data: { enquiry_id: e.id } });
      await audit(tx, me, 'create', 'enquiry', e.id, `Added enquiry ${e.number} from a chat`);
      return { id: e.id, number: e.number };
    });
  }
}
