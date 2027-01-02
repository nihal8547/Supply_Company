import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { Id, optionalText, page, text, Zod } from '../common/http.js';
import { settings } from '../common/links.js';
import { Db, type Tx } from '../db.js';
import { Gateway } from './gateway.js';
import { instanceName } from './inbound.js';
import { channel, pause } from './messages.js';
import { BAD, findNumber, Numbers, room } from './numbers.js';
import { phoneDigits, TEMPLATES } from './text.js';

const JOBS = ['sales', 'accounts', 'purchase', 'van'] as const;
const phone = z.string().trim().min(6, 'Enter the number with its country code').max(30);
const number = z.strictObject({ phone, label: optionalText(60), jobs: z.array(z.enum(JOBS)).max(4).default([]), backup_number_id: z.uuid().nullish(), daily_limit: z.int().min(0).max(100).default(100) });
const sending = z.strictObject({ start_hour: z.int().min(0).max(23), end_hour: z.int().min(1).max(24), max_quotation_followups: z.int().min(0).max(3), max_reminders_per_week: z.int().min(0).max(2), email_backup: z.boolean() }).refine((r) => r.end_hour > r.start_hour, { message: 'The end must be after the start', path: ['end_hour'] });
const person = z.strictObject({ phone, evidence: text(300) });
const templateInput = z.strictObject({ language: z.enum(['en', 'ar']), body: text(3000) });

@Controller('whatsapp')
export class WhatsAppController {
  constructor(private readonly db: Db, private readonly gateway: Gateway, private readonly numbers: Numbers) {}

  @Allow('whatsapp', 'view') @Get()
  all(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await tx.company_settings.findFirstOrThrow();
      const plan = await tx.subscriptions.findFirst({ select: { plans: { select: { max_whatsapp_numbers: true } } } });
      const numbers = await tx.whatsapp_numbers.findMany({ where: { deleted_at: null }, orderBy: { created_at: 'asc' }, include: { users: { select: { name: true, status: true, deleted_at: true } }, number_assignments: true, number_events: { orderBy: { created_at: 'desc' }, take: 5 } } });
      const since = new Date(Date.now() - 86_400_000);
      const sent = new Map((await tx.message_queue.groupBy({ by: ['number_id'], where: { sent_at: { gt: since } }, _count: true })).map((x) => [x.number_id, x._count]));
      return {
        ready: this.gateway.ready, notice_ack_at: s.evolution_notice_ack_at, limit: plan?.plans.max_whatsapp_numbers ?? 0, rules: await tx.sending_rules.findFirstOrThrow(), own_numbers: s.own_whatsapp_numbers, used: numbers.length,
        people: numbers.filter((n) => n.user_id).map((n) => ({ id: n.id, user_id: n.user_id, name: n.users!.name, works_here: n.users!.status === 'active' && !n.users!.deleted_at, phone: n.phone, status: n.status, last_error: n.last_error, sent_today: sent.get(n.id) ?? 0 })),
        numbers: numbers.filter((n) => !n.user_id).map(({ number_assignments, number_events, instance_name: _i, users: _u, ...n }) => ({ ...n, jobs: number_assignments.map((a) => a.job), sent_today: sent.get(n.id) ?? 0, events: number_events.map((e) => ({ id: e.id, kind: e.kind, detail: e.detail, created_at: e.created_at })) })),
      };
    });
  }
  /** Evolution API's licence asks that the people who run it know that it is used, and what the risk is. */
  @Allow('whatsapp', 'edit') @Post('notice') @HttpCode(200)
  notice(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      await tx.company_settings.updateMany({ where: { evolution_notice_ack_at: null }, data: { evolution_notice_ack_at: new Date() } });
      await audit(tx, me, 'accept', 'whatsapp', null, 'Read and accepted the WhatsApp notice');
      return { ok: true };
    });
  }

  @Allow('whatsapp', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(number)) b: z.infer<typeof number>) { return this.save(me, null, b); }
  @Allow('whatsapp', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(number)) b: z.infer<typeof number>) { return this.save(me, id, b); }
  private save(me: Ctx, id: string | null, b: z.infer<typeof number>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const digits = phoneDigits(b.phone, (await settings(tx)).currency);
      if (!digits) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'phone', message: 'Enter the number with its country code' }] });
      const before = id ? await this.ours(tx, id) : null;
      if (before && before.phone !== `+${digits}` && before.status !== 'disconnected') throw new ConflictException('Disconnect this number before you change it');
      if (b.backup_number_id && (b.backup_number_id === id || !(await tx.whatsapp_numbers.count({ where: { id: b.backup_number_id, user_id: null, deleted_at: null } })))) throw new BadRequestException('Choose another backup number');
      const data = { phone: `+${digits}`, label: b.label, backup_number_id: b.backup_number_id ?? null, daily_limit: b.daily_limit };
      if (!before) {
        await room(tx);
      }
      const n = before ? await tx.whatsapp_numbers.update({ where: { id: before.id }, data }) : await tx.whatsapp_numbers.create({ data: { ...data, company_id: me.companyId, created_by: me.userId, channel_id: (await channel(tx, me.companyId, 'whatsapp')).id, instance_name: instanceName(me.companyId) } });
      // One number per job: the newest choice wins.
      await tx.number_assignments.deleteMany({ where: { OR: [{ number_id: n.id }, { job: { in: b.jobs }, branch_id: null }] } });
      if (b.jobs.length) await tx.number_assignments.createMany({ data: b.jobs.map((job) => ({ company_id: me.companyId, number_id: n.id, job })) });
      await audit(tx, me, before ? 'update' : 'create', 'whatsapp', n.id, `${before ? 'Changed' : 'Added'} WhatsApp number ${n.phone}`, { before, after: { ...data, jobs: b.jobs } });
      return { id: n.id };
    });
  }
  /** A company number. A person's own number is scanned and set up by that person alone. */
  private async ours(tx: Tx, id: string) {
    const n = await findNumber(tx, id);
    if (n.user_id) throw new ConflictException('Only the person it belongs to can do this, under My account');
    return n;
  }
  @Allow('whatsapp', 'edit') @Post(':id/connect') @HttpCode(200)
  connect(@Me() me: Ctx, @Param('id', Id) id: string) { return this.numbers.connect(me, (tx) => this.ours(tx, id)); }
  @Allow('whatsapp', 'edit') @Post(':id/disconnect') @HttpCode(200)
  disconnect(@Me() me: Ctx, @Param('id', Id) id: string) { return this.numbers.disconnect(me, (tx) => findNumber(tx, id)); }
  @Allow('whatsapp', 'edit') @Post(':id/checked') @HttpCode(200)
  checked(@Me() me: Ctx, @Param('id', Id) id: string) { return this.numbers.checked(me, (tx) => findNumber(tx, id)); }
  @Allow('whatsapp', 'edit') @Post(':id/restricted') @HttpCode(200)
  restricted(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const n = await findNumber(tx, id);
      await tx.whatsapp_numbers.update({ where: { id }, data: { status: 'restricted', last_error: 'Marked as restricted by staff' } });
      if (!n.user_id) await pause(tx, me.companyId, `${n.label ?? n.phone} got a warning from WhatsApp`);
      await audit(tx, me, 'update', 'whatsapp', id, `Marked ${n.phone} as restricted`);
      return { ok: true };
    });
  }
  @Allow('whatsapp', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) { return this.numbers.remove(me, (tx) => findNumber(tx, id)); }
  /** Whether salespeople may connect their own numbers. Switched off, those numbers stop at once: nothing comes in and nothing goes out. */
  @Allow('whatsapp', 'edit') @Put('own-numbers')
  own(@Me() me: Ctx, @Body(new Zod(z.strictObject({ on: z.boolean() }))) b: { on: boolean }) {
    return this.db.tenant(me.companyId, async (tx) => {
      await tx.company_settings.updateMany({ data: { own_whatsapp_numbers: b.on } });
      await audit(tx, me, 'update', 'whatsapp', null, b.on ? 'Allowed own WhatsApp numbers' : 'Stopped own WhatsApp numbers');
      return { ok: true };
    });
  }

  @Allow('whatsapp', 'edit') @Put('rules')
  rules(@Me() me: Ctx, @Body(new Zod(sending)) b: z.infer<typeof sending>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await tx.sending_rules.findFirstOrThrow();
      await tx.sending_rules.update({ where: { id: before.id }, data: b });
      await audit(tx, me, 'update', 'sending_rules', before.id, 'Changed the sending rules', { before, after: b });
      return { ok: true };
    });
  }
  @Allow('whatsapp', 'edit') @Post('pause') @HttpCode(200)
  hold(@Me() me: Ctx) { return this.db.tenant(me.companyId, async (tx) => { await pause(tx, me.companyId, `Paused by ${me.userName}`); await audit(tx, me, 'update', 'sending_rules', null, 'Paused automatic messages'); return { ok: true }; }); }
  @Allow('whatsapp', 'edit') @Post('resume') @HttpCode(200)
  resume(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (await tx.whatsapp_numbers.count({ where: { deleted_at: null, user_id: null, status: { in: BAD } } })) throw new ConflictException('Check the restricted number first');
      await tx.sending_rules.updateMany({ data: { automation_paused_at: null, pause_reason: null } });
      await tx.message_queue.updateMany({ where: { status: 'queued' }, data: { send_after: new Date() } });
      await audit(tx, me, 'update', 'sending_rules', null, 'Started automatic messages again');
      return { ok: true };
    });
  }

  @Allow('whatsapp', 'view') @Get('people')
  people(@Me() me: Ctx, @Query(new Zod(page.extend({ kind: z.enum(['agreed', 'stopped']).default('agreed') }))) q: { kind: 'agreed' | 'stopped'; q?: string; page: number; size: number }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const search = q.q?.replace(/\D/g, '');
      const paged = { skip: (q.page - 1) * q.size, take: q.size, orderBy: { updated_at: 'desc' as const } };
      const address = search ? { contains: search } : undefined;
      const rows = q.kind === 'agreed'
        ? (await tx.contact_consents.findMany({ where: { deleted_at: null, withdrawn_at: null, address }, ...paged })).map((c) => ({ id: c.id, address: c.address, note: c.evidence, kind: c.kind, at: c.consented_at }))
        : (await tx.opt_outs.findMany({ where: { deleted_at: null, address }, ...paged })).map((c) => ({ id: c.id, address: c.address, note: c.reason, kind: 'stop', at: c.updated_at }));
      const names = new Map((await tx.conversations.findMany({ where: { contact_address: { in: rows.map((r) => r.address) } }, include: { customers: { select: { name: true } }, suppliers: { select: { name: true } } } })).map((c) => [c.contact_address, c.customers?.name ?? c.suppliers?.name ?? c.contact_name]));
      return { total: q.kind === 'agreed' ? await tx.contact_consents.count({ where: { deleted_at: null, withdrawn_at: null, address } }) : await tx.opt_outs.count({ where: { deleted_at: null, address } }), rows: rows.map((r) => ({ ...r, name: names.get(r.address) ?? null })) };
    });
  }
  /** Consent on paper or by phone. Whoever writes it down says how it was given. */
  @Allow('whatsapp', 'edit') @Post('people/agreed') @HttpCode(200)
  agreed(@Me() me: Ctx, @Body(new Zod(person)) b: z.infer<typeof person>) { return this.db.tenant(me.companyId, async (tx) => consent(tx, me, b.phone, b.evidence)); }
  @Allow('whatsapp', 'edit') @Post('people/stopped') @HttpCode(200)
  stopped(@Me() me: Ctx, @Body(new Zod(person)) b: z.infer<typeof person>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const address = await digitsOf(tx, b.phone);
      await tx.opt_outs.upsert({ where: { company_id_address: { company_id: me.companyId, address } }, update: { deleted_at: null, reason: b.evidence }, create: { company_id: me.companyId, address, reason: b.evidence, created_by: me.userId } });
      await audit(tx, me, 'create', 'opt_out', null, `No more messages to +${address}: ${b.evidence}`);
      return { ok: true };
    });
  }

  @Allow('whatsapp', 'view') @Get('templates')
  templates(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const own = await tx.message_templates.findMany({ where: { deleted_at: null } });
      const body = (key: string, l: 'en' | 'ar') => own.find((o) => o.key === key && o.language === l)?.body;
      return Object.entries(TEMPLATES).map(([key, t]) => ({ key, marks: t.marks, en: body(key, 'en') ?? t.en, ar: body(key, 'ar') ?? t.ar, changed: { en: !!body(key, 'en'), ar: !!body(key, 'ar') } }));
    });
  }
  @Allow('whatsapp', 'edit') @Put('templates/:key')
  template(@Me() me: Ctx, @Param('key') key: string, @Body(new Zod(templateInput)) b: z.infer<typeof templateInput>) {
    const t = Object.hasOwn(TEMPLATES, key) ? TEMPLATES[key] : undefined;
    if (!t) throw new NotFoundException('Text not found');
    const unknown = [...b.body.matchAll(/\{\{\s*(\w*)\s*\}\}/g)].map((x) => x[1]!).filter((x) => !t.marks.includes(x));
    if (unknown.length) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'body', message: `{{${unknown[0]}}} cannot be used here` }] });
    return this.db.tenant(me.companyId, async (tx) => {
      const where = { company_id_key_language: { company_id: me.companyId, key, language: b.language } };
      if (b.body.trim() === t[b.language].trim()) await tx.message_templates.deleteMany({ where: { key, language: b.language } });
      else await tx.message_templates.upsert({ where, update: { body: b.body, deleted_at: null }, create: { company_id: me.companyId, created_by: me.userId, key, language: b.language, body: b.body } });
      await audit(tx, me, 'update', 'message_template', null, `Changed the text “${key}” (${b.language})`, { after: b });
      return { ok: true };
    });
  }
}

async function digitsOf(tx: Tx, raw: string) {
  const digits = phoneDigits(raw, (await settings(tx)).currency);
  if (!digits) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'phone', message: 'Enter the number with its country code' }] });
  return digits;
}
/** Written consent. It also ends an earlier "stop", because the person now asks for messages again. */
export async function consent(tx: Tx, me: Ctx, raw: string, evidence: string) {
  const address = await digitsOf(tx, raw);
  const data = { kind: 'written', evidence, consented_at: new Date(), withdrawn_at: null, deleted_at: null, created_by: me.userId };
  await tx.contact_consents.upsert({ where: { company_id_address: { company_id: me.companyId, address } }, update: data, create: { ...data, company_id: me.companyId, address } });
  await tx.opt_outs.updateMany({ where: { address, deleted_at: null }, data: { deleted_at: new Date() } });
  await audit(tx, me, 'create', 'consent', null, `+${address} agreed to WhatsApp messages: ${evidence}`);
  return { ok: true, address };
}
