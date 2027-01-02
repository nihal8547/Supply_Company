import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { Id, Zod } from '../common/http.js';
import { settings } from '../common/links.js';
import { Db, type Tx } from '../db.js';
import { Gateway } from './gateway.js';
import { instanceName } from './inbound.js';
import { channel } from './messages.js';
import { Numbers, room } from './numbers.js';
import { phoneDigits } from './text.js';

const choices = { take_in: z.enum(['everyone', 'known']), ai_on: z.boolean(), make_enquiries: z.boolean() };
const add = z.strictObject({ phone: z.string().trim().min(6, 'Enter the number with its country code').max(30), ...choices, /** The person read what the company can see. */ agreed: z.literal(true) });
const change = z.strictObject(choices).partial();

/** A person's own WhatsApp number, connected from their own account. Nobody can reach another person's number from here. */
@Controller('my-whatsapp')
export class MyWhatsAppController {
  constructor(private readonly db: Db, private readonly gateway: Gateway, private readonly numbers: Numbers) {}

  private readonly mine = (me: Ctx) => async (tx: Tx) => {
    const n = await tx.whatsapp_numbers.findFirst({ where: { user_id: me.userId, deleted_at: null } });
    if (!n) throw new NotFoundException('You have not added a number yet');
    return n;
  };
  private async allowed(tx: Tx) {
    if (!(await settings(tx)).own_whatsapp_numbers) throw new ConflictException('Your company does not use own numbers. Ask your manager.');
  }

  @Allow('inbox', 'send') @Get()
  show(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await settings(tx);
      const n = await tx.whatsapp_numbers.findFirst({ where: { user_id: me.userId, deleted_at: null } });
      const person = await tx.users.findUniqueOrThrow({ where: { id: me.userId }, select: { phone: true } });
      return {
        ready: this.gateway.ready, allowed: s.own_whatsapp_numbers, notice: !!s.evolution_notice_ack_at, suggested: person.phone,
        number: n && { id: n.id, phone: n.phone, status: n.status, last_error: n.last_error, take_in: n.take_in, ai_on: n.ai_on, make_enquiries: n.make_enquiries },
        private: await tx.conversations.findMany({ where: { owner_id: me.userId, is_private: true }, orderBy: { updated_at: 'desc' }, take: 200, select: { id: true, contact_name: true, contact_address: true } }),
      };
    });
  }
  @Allow('inbox', 'send') @Post()
  add(@Me() me: Ctx, @Body(new Zod(add)) { phone, agreed: _, ...b }: z.infer<typeof add>) {
    return this.db.tenant(me.companyId, async (tx) => {
      await this.allowed(tx);
      if (await tx.whatsapp_numbers.count({ where: { user_id: me.userId, deleted_at: null } })) throw new ConflictException('You have a number already. Delete it first to use another one.');
      const digits = phoneDigits(phone, (await settings(tx)).currency);
      if (!digits) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'phone', message: 'Enter the number with its country code' }] });
      if (await tx.whatsapp_numbers.count({ where: { phone: `+${digits}`, deleted_at: null } })) throw new ConflictException('This number is connected to the company already');
      await room(tx);
      const n = await tx.whatsapp_numbers.create({ data: { ...b, company_id: me.companyId, created_by: me.userId, user_id: me.userId, phone: `+${digits}`, label: me.userName.slice(0, 60), channel_id: (await channel(tx, me.companyId, 'whatsapp')).id, instance_name: instanceName(me.companyId) } });
      await audit(tx, me, 'create', 'whatsapp', n.id, `Added the own WhatsApp number ${n.phone}, and agreed that the company sees its work chats`, { after: b });
      return { id: n.id };
    });
  }
  @Allow('inbox', 'send') @Patch()
  change(@Me() me: Ctx, @Body(new Zod(change)) b: z.infer<typeof change>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const n = await this.mine(me)(tx);
      await tx.whatsapp_numbers.update({ where: { id: n.id }, data: b });
      if (b.ai_on === false) await tx.conversations.updateMany({ where: { owner_id: me.userId }, data: { agent_due_at: null } });
      await audit(tx, me, 'update', 'whatsapp', n.id, `Changed the settings of ${n.phone}`, { after: b });
      return { ok: true };
    });
  }
  @Allow('inbox', 'send') @Post('connect') @HttpCode(200)
  connect(@Me() me: Ctx) { return this.numbers.connect(me, async (tx) => { await this.allowed(tx); return this.mine(me)(tx); }); }
  @Allow('inbox', 'send') @Post('disconnect') @HttpCode(200)
  disconnect(@Me() me: Ctx) { return this.numbers.disconnect(me, this.mine(me)); }
  @Allow('inbox', 'send') @Post('checked') @HttpCode(200)
  checked(@Me() me: Ctx) { return this.numbers.checked(me, this.mine(me)); }
  @Allow('inbox', 'send') @Delete()
  remove(@Me() me: Ctx) { return this.numbers.remove(me, this.mine(me)); }

  /** Someone who is no business of the company: what was taken in is deleted, and nothing more comes in from them. */
  @Allow('inbox', 'send') @Post('private/:chat') @HttpCode(200)
  hide(@Me() me: Ctx, @Param('chat', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const c = await tx.conversations.findFirst({ where: { id, owner_id: me.userId, is_private: false, deleted_at: null } });
      if (!c) throw new NotFoundException('Chat not found');
      if (c.customer_id || c.supplier_id) throw new ConflictException('This is a customer or supplier of the company, so the chat stays');
      if (await tx.message_queue.count({ where: { conversation_id: id, status: 'sending' } })) throw new ConflictException('A message is being sent. Try again in a moment.');
      const messages = await tx.messages.findMany({ where: { conversation_id: id }, select: { id: true, attachment_id: true } });
      const ids = messages.map((m) => m.id);
      const queue = (await tx.message_queue.findMany({ where: { conversation_id: id }, select: { id: true } })).map((m) => m.id);
      await tx.message_deliveries.deleteMany({ where: { OR: [{ message_id: { in: ids } }, { queue_id: { in: queue } }] } });
      await tx.messages.deleteMany({ where: { id: { in: ids } } });
      await tx.attachments.deleteMany({ where: { id: { in: messages.flatMap((m) => m.attachment_id ?? []) } } });
      await tx.approvals.updateMany({ where: { document_type: 'message', document_id: { in: queue }, status: 'pending' }, data: { status: 'cancelled' } });
      await tx.message_queue.updateMany({ where: { id: { in: queue }, status: { in: ['draft', 'queued'] } }, data: { status: 'cancelled' } });
      await tx.message_queue.updateMany({ where: { id: { in: queue } }, data: { body: '(private)', party_name: null, deleted_at: new Date() } });
      await tx.notifications.deleteMany({ where: { link: `/inbox/${id}` } });
      if (c.enquiry_id) await tx.enquiries.updateMany({ where: { id: c.enquiry_id, status: 'new', created_by: null }, data: { deleted_at: new Date(), subject: '(private)', notes: null, contact_name: null, contact_phone: null } });
      if (!(await tx.conversations.count({ where: { contact_address: c.contact_address, id: { not: id } } }))) await tx.contact_consents.deleteMany({ where: { address: c.contact_address, kind: 'inbound_message' } });
      await tx.conversations.update({ where: { id }, data: { is_private: true, last_body: null, unread_count: 0, agent_due_at: null, enquiry_id: null, last_message_at: null, last_inbound_at: null } });
      await audit(tx, me, 'update', 'conversation', id, 'Took a private chat out of the company');
      return { ok: true };
    });
  }
  @Allow('inbox', 'send') @Delete('private/:chat')
  unhide(@Me() me: Ctx, @Param('chat', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { count } = await tx.conversations.updateMany({ where: { id, owner_id: me.userId, is_private: true }, data: { is_private: false } });
      if (!count) throw new NotFoundException('Chat not found');
      return { ok: true };
    });
  }
}
