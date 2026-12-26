import { Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Patch, ForbiddenException, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, Member, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { addDays, contains, visibleCustomers } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { PurchaseOrders } from '../purchases/orders.js';
import { Payments } from '../accounts/payments.js';
import { withPortal } from '../crm/portal-link.js';
import { periodInput } from '../accounts/statement.js';
import { SalesDocuments } from '../sales/documents.js';
import { claimsOf } from './claims.controller.js';
import { DOCUMENTS, facts, Messages, MODULE_OF, type SendDoc } from './messages.js';
import { fill, PURPOSES, template, type Purpose } from './text.js';
import { consent } from './whatsapp.controller.js';

const typeInput = z.enum(DOCUMENTS);
const sendInput = z.strictObject({ via: z.enum(['whatsapp', 'email']).optional(), body: optionalText(3000), again: z.boolean().default(false), from: z.iso.date().optional(), to: z.iso.date().optional() });
export const MESSAGE_STATUSES = ['draft', 'queued', 'sending', 'sent', 'failed', 'blocked', 'cancelled'] as const;

/** The Send button and what became of it, the same for every kind of document. */
@Controller('send')
export class SendController {
  constructor(private readonly db: Db, private readonly messages: Messages, private readonly sales: SalesDocuments, private readonly orders: PurchaseOrders, private readonly payments: Payments) {}
  private type(me: Ctx, raw: string, action: 'view' | 'send'): SendDoc {
    const t = typeInput.safeParse(raw);
    if (!t.success || !me.modules.has(MODULE_OF[t.data]) || !me.modules.has('whatsapp')) throw new NotFoundException();
    if (!me.permissions.has(`${MODULE_OF[t.data]}:${action}`)) throw new ForbiddenException('You do not have permission to do this');
    return t.data;
  }
  @Member() @Get(':type/:id')
  status(@Me() me: Ctx, @Param('type') raw: string, @Param('id', Id) id: string, @Query(new Zod(periodInput)) period: z.infer<typeof periodInput>) {
    const type = this.type(me, raw, 'view');
    return this.db.tenant(me.companyId, async (tx) => {
      if (type === 'purchase_order') await this.orders.full(tx, me, id);
      else if (type === 'payment_received') await this.payments.load(tx, me, 'customer', id);
      else if (type === 'statement') await this.messages.customer(tx, me, id);
      else await this.sales.load(tx, me, type, id);
      const f = await facts(tx, type, id, period);
      if (!f) throw new NotFoundException('Document not found');
      const messages = await tx.message_queue.findMany({ where: { document_type: type, document_id: id, deleted_at: null }, orderBy: { created_at: 'desc' }, take: 10, include: { messages: { select: { status: true }, take: 1 } } });
      return {
        can_send: f.ready && me.permissions.has(`${MODULE_OF[type]}:send`), party: { name: f.party.name, phone: f.party.phone, email: f.party.email },
        agreed: !!f.party.phone && !!(await tx.contact_consents.count({ where: { address: f.party.phone, withdrawn_at: null, deleted_at: null } })),
        text: f.ready ? await withPortal(tx, type, f.party, fill(await template(tx, type, f.party.language), { ...f.values } as unknown as Record<string, string>)) : null,
        messages: messages.map((m) => ({ id: m.id, purpose: PURPOSES[m.purpose as Purpose].name, status: m.messages[0]?.status ?? m.status, reason: m.blocked_reason, via: m.via, recipient: m.recipient, sent_at: m.sent_at, created_at: m.created_at })),
        claims: type === 'invoice' || type === 'quotation' ? await claimsOf(tx, me, type, id) : [],
      };
    });
  }
  @Member() @Post(':type/:id') @HttpCode(200)
  send(@Me() me: Ctx, @Param('type') raw: string, @Param('id', Id) id: string, @Body(new Zod(sendInput)) b: z.infer<typeof sendInput>) { return this.messages.sendDocument(me, this.type(me, raw, 'send'), id, b); }
}

const logQuery = page.extend({ status: z.enum(MESSAGE_STATUSES).optional(), purpose: z.enum(Object.keys(PURPOSES) as [Purpose, ...Purpose[]]).optional(), via: z.enum(['whatsapp', 'email']).optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
export const seenMessages = (me: Ctx): Prisma.message_queueWhereInput => ({ deleted_at: null, ...(me.ownRecordsOnly && { OR: [{ created_by: me.userId }, { customers: { AND: visibleCustomers(me) as Prisma.customersWhereInput[] } }] }) });

@Controller('message-log')
export class MessageLogController {
  constructor(private readonly db: Db) {}

  @Allow('message_log', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(logQuery)) q: z.infer<typeof logQuery>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.message_queueWhereInput = { AND: [seenMessages(me), q.q ? { OR: [{ party_name: contains(q.q) }, { recipient: contains(q.q) }, { document_number: contains(q.q) }, { body: contains(q.q) }] } : {}], status: q.status, purpose: q.purpose, via: q.via, created_at: { gte: q.from ? new Date(q.from) : undefined, lt: q.to ? addDays(new Date(q.to), 1) : undefined } };
      const rows = await tx.message_queue.findMany({ where, orderBy: sorted<Prisma.message_queueOrderByWithRelationInput>(q.sort, columns('created_at', 'sent_at', 'party_name', 'purpose', 'status', 'document_number', 'via'), [{ created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { messages: { select: { status: true }, take: 1 } } });
      return { total: await tx.message_queue.count({ where }), rows: rows.map(({ messages, idempotency_key: _k, ...m }) => ({ ...m, purpose_name: PURPOSES[m.purpose as Purpose].name, delivery: messages[0]?.status ?? null })) };
    });
  }
  @Allow('message_log', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { idempotency_key: _k, ...m } = await this.load(tx, me, id);
      const approval = await tx.approvals.findFirst({ where: { document_type: 'message', document_id: id }, orderBy: { created_at: 'desc' }, include: { users_approvals_company_id_decided_byTousers: { select: { name: true } } } });
      const number = m.number_id ? await tx.whatsapp_numbers.findUnique({ where: { id: m.number_id }, select: { phone: true, label: true } }) : null;
      return {
        ...m, purpose_name: PURPOSES[m.purpose as Purpose].name, module: m.document_type ? MODULE_OF[m.document_type as SendDoc] : null, number: number && (number.label ? `${number.label} (${number.phone})` : number.phone),
        by: m.created_by ? ((await tx.users.findUnique({ where: { id: m.created_by }, select: { name: true } }))?.name ?? null) : 'Automation',
        agreed: m.via !== 'whatsapp' || !!(await tx.contact_consents.count({ where: { address: m.recipient, withdrawn_at: null, deleted_at: null } })),
        steps: (await tx.message_deliveries.findMany({ where: { queue_id: id }, orderBy: { created_at: 'asc' } })).map((d) => ({ id: d.id, status: d.status, error: d.error, at: d.created_at })),
        approval: approval && { id: approval.id, status: approval.status, reason: approval.reason, note: approval.decision_note, decided_by: approval.users_approvals_company_id_decided_byTousers?.name ?? null },
      };
    });
  }
  private async load(tx: Tx, me: Ctx, id: string, lock = false) {
    if (lock) await tx.$queryRaw`SELECT 1 FROM message_queue WHERE id = ${id}::uuid FOR UPDATE`;
    const m = await tx.message_queue.findFirst({ where: { AND: [{ id }, seenMessages(me)] } });
    if (!m) throw new NotFoundException('Message not found');
    return m;
  }

  /** The words of a message that nobody approved yet. What is approved is what was read last. */
  @Allow('message_log', 'approve') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ body: text(4000) }))) b: { body: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const m = await this.load(tx, me, id, true);
      if (m.status !== 'draft') throw new ConflictException('Only a message that waits for approval can be changed');
      await tx.message_queue.update({ where: { id }, data: { body: b.body } });
      await audit(tx, me, 'update', 'message', id, `Changed the message to ${m.party_name ?? m.recipient}`, { before: { body: m.body }, after: b });
      return { ok: true };
    });
  }
  @Allow('message_log', 'approve') @Post(':id/retry') @HttpCode(200)
  retry(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const m = await this.load(tx, me, id, true);
      if (!['failed', 'blocked'].includes(m.status)) throw new ConflictException('Only a message that was not sent can be tried again');
      await this.requeue(tx, me, m);
      return { ok: true };
    });
  }
  /** The customer agreed by phone or on paper. The message that waited for it goes out. */
  @Allow('message_log', 'approve') @Post(':id/agreed') @HttpCode(200)
  agreed(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ evidence: text(300) }))) b: { evidence: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const m = await this.load(tx, me, id, true);
      if (m.status !== 'blocked' || !m.recipient || m.via !== 'whatsapp') throw new ConflictException('This message does not wait for an agreement');
      await consent(tx, me, `+${m.recipient}`, b.evidence);
      await this.requeue(tx, me, m);
      return { ok: true };
    });
  }
  private async requeue(tx: Tx, me: Ctx, m: Prisma.message_queueGetPayload<object>) {
    let { recipient } = m;
    if (!recipient && m.document_type && m.document_id) { // the number was filled in after the message was made
      const f = await facts(tx, m.document_type as SendDoc, m.document_id);
      recipient = (m.via === 'email' ? f?.party.email : f?.party.phone) ?? '';
    }
    if (!recipient) throw new ConflictException(`Add a WhatsApp number to ${m.party_name ?? 'this contact'} first`);
    await tx.message_queue.update({ where: { id: m.id }, data: { status: 'queued', recipient, attempts: 0, send_after: new Date(), blocked_reason: null } });
    await audit(tx, me, 'retry', 'message', m.id, `Tried again to send to ${m.party_name ?? recipient}`);
  }
  @Allow('message_log', 'approve') @Post(':id/cancel') @HttpCode(200)
  cancel(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const m = await this.load(tx, me, id, true);
      if (!['draft', 'queued', 'blocked', 'failed'].includes(m.status)) throw new ConflictException('This message has already left');
      await tx.message_queue.update({ where: { id }, data: { status: 'cancelled', blocked_reason: `Cancelled by ${me.userName}` } });
      await tx.approvals.updateMany({ where: { document_type: 'message', document_id: id, status: 'pending' }, data: { status: 'cancelled' } });
      await audit(tx, me, 'cancel', 'message', id, `Cancelled the message to ${m.party_name ?? m.recipient}`);
      return { ok: true };
    });
  }
}
