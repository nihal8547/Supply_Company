export { visibleChats } from '../common/scope.js';
import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { settings } from '../common/links.js';
import { Db, Prisma, type Tx } from '../db.js';
import { config } from '../config.js';
import { aiReady } from '../ai/provider.js';
import { Gateway, GatewayError } from './gateway.js';
import { companyOfMail, newPart } from './mail.js';
import { conversation, pause } from './messages.js';
import { nextNumber } from '../common/numbers.js';
import { systemCtx } from '../common/system.js';
import { modes } from '../ai/agents.js';
import { notify } from './notify.js';
import { inUse, type Num } from './numbers.js';
import { phoneDigits } from './text.js';

export const hookInput = z.object({ event: z.string().max(60), instance: z.string().max(100), data: z.unknown() });
export const mailInput = z.object({
  id: z.string().min(1).max(1000), to: z.array(z.string().max(320)).max(50), from: z.object({ address: z.email().max(320), name: z.string().max(300).nullish().transform((v) => v || null) }),
  subject: z.string().max(2000).default(''), text: z.string().max(500_000).default(''), date: z.string().max(60).nullish(), automatic: z.boolean().default(false), bulk: z.boolean().default(false), forged: z.boolean().default(false),
  files: z.array(z.object({ name: z.string().max(500).default(''), mime: z.string().max(200), base64: z.string() })).max(20).default([]),
});
/** The name of a number at Evolution API carries its company, so an event finds its way without a search across companies. */
export const instanceName = (companyId: string) => `wb-${companyId}-${randomUUID().slice(0, 8)}`;
const NAME = /^wb-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-[0-9a-f]{8}$/;
const STOP = /^\s*(stop|unsubscribe|stop messages|توقف|الغاء الاشتراك|إلغاء الاشتراك)\s*[.!]*\s*$/i;
const FILES = new Map([['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['application/pdf', 'pdf'], ['audio/ogg', 'ogg'], ['audio/mpeg', 'mp3'], ['audio/mp4', 'm4a'], ['video/mp4', 'mp4'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'], ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'], ['text/csv', 'csv'], ['text/plain', 'txt']]);
const MOST = 16 * 1024 * 1024;
const cleanName = (s: string) => s.replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(-120);
const RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3 };

interface Content { kind: string; body: string | null; mime: string | null; file: string | null }
/** The parts of a WhatsApp message that people read. Everything is text from outside and is only ever stored and shown. */
function read(message: Record<string, any> | undefined): Content | null {
  const m = message ?? {};
  const str = (v: unknown, n = 4000) => (typeof v === 'string' && v ? v.slice(0, n) : null);
  const mime = (v: unknown) => str(v, 100)?.split(';')[0]!.trim().toLowerCase() ?? null;
  if (m.conversation) return { kind: 'text', body: str(m.conversation), mime: null, file: null };
  if (m.extendedTextMessage) return { kind: 'text', body: str(m.extendedTextMessage.text), mime: null, file: null };
  if (m.imageMessage) return { kind: 'image', body: str(m.imageMessage.caption), mime: mime(m.imageMessage.mimetype), file: null };
  if (m.documentMessage) return { kind: 'document', body: str(m.documentMessage.caption), mime: mime(m.documentMessage.mimetype), file: str(m.documentMessage.fileName, 200) };
  if (m.audioMessage) return { kind: 'audio', body: null, mime: mime(m.audioMessage.mimetype), file: null };
  if (m.videoMessage) return { kind: 'video', body: str(m.videoMessage.caption), mime: mime(m.videoMessage.mimetype), file: null };
  if (m.locationMessage) return { kind: 'location', body: `${Number(m.locationMessage.degreesLatitude)}, ${Number(m.locationMessage.degreesLongitude)}${m.locationMessage.name ? ` ${str(m.locationMessage.name, 200)}` : ''}`, mime: null, file: null };
  if (m.contactMessage) return { kind: 'contact', body: str(m.contactMessage.displayName, 200), mime: null, file: null };
  return null;
}
const PREVIEW: Record<string, string> = { image: 'Photo', document: 'Document', audio: 'Voice message', video: 'Video', location: 'Location', contact: 'Contact' };

@Injectable()
export class Inbound {
  constructor(private readonly db: Db, private readonly gateway: Gateway) {}

  async receive(b: z.infer<typeof hookInput>) {
    const companyId = NAME.exec(b.instance)?.[1];
    if (!companyId) return { ok: true, ignored: true };
    const event = b.event.toLowerCase().replaceAll('_', '.');
    const stored = await this.db.tenant(companyId, async (tx) => {
      const number = await tx.whatsapp_numbers.findFirst({ where: { instance_name: b.instance, deleted_at: null } });
      if (!number) return null;
      const items = (Array.isArray(b.data) ? b.data : [b.data]).slice(0, 100) as Record<string, any>[];
      if (event === 'connection.update') await this.connection(tx, companyId, number, items[0] ?? {});
      if (event === 'messages.update') for (const x of items) await this.status(tx, x);
      if (event !== 'messages.upsert') return null;
      if (!(await inUse(tx, number))) return null; // the company or the person no longer wants it
      const files: string[] = [];
      for (const x of items) { const id = await this.message(tx, companyId, number, x); if (id) files.push(id); }
      return files;
    });
    // Fetched afterwards, so a slow file never delays the message itself. The chat can ask for it again.
    for (const id of stored ?? []) void this.file(companyId, id).catch(() => undefined);
    return { ok: true };
  }

  private async connection(tx: Tx, companyId: string, n: Num, d: Record<string, any>) {
    const code = Number(d.statusReason ?? 0);
    const wuid = String(d.wuid ?? '').split('@')[0]!.replace(/\D/g, '');
    const s = await settings(tx);
    const name = n.label ?? n.phone;
    const event = (kind: string, detail?: string) => tx.number_events.create({ data: { company_id: companyId, number_id: n.id, kind, detail: detail ?? null } });
    if (d.state === 'open') {
      if (wuid && wuid !== phoneDigits(n.phone, s.currency)) {
        await tx.whatsapp_numbers.update({ where: { id: n.id }, data: { status: 'disconnected', last_error: `The phone that scanned the code uses +${wuid}, not ${n.phone}. Disconnect it and scan with the right phone.` } });
        await event('wrong_phone', wuid);
        return;
      }
      await tx.whatsapp_numbers.update({ where: { id: n.id }, data: { status: 'connected', last_error: null, last_seen_at: new Date(), ...(n.status !== 'connected' && { connected_at: new Date() }) } });
      if (n.status !== 'connected') await event('connected');
      return;
    }
    if (d.state === 'connecting') { if (n.status === 'disconnected') await tx.whatsapp_numbers.update({ where: { id: n.id }, data: { status: 'connecting' } }); return; }
    if (d.state !== 'close' && d.state !== 'refused') return;
    if (code === 403) {
      await tx.whatsapp_numbers.update({ where: { id: n.id }, data: { status: 'banned', last_error: 'WhatsApp has blocked this number' } });
      await event('banned');
      // One person's number does not stop the company's own.
      if (n.user_id) await notify(tx, companyId, { kind: 'number_offline', title: `WhatsApp has blocked ${name}`, body: 'Nothing is sent from it. Open WhatsApp on that phone to see why.', link: '/whatsapp', needs: 'whatsapp:view', users: [n.user_id] });
      else await pause(tx, companyId, `WhatsApp has blocked ${name}`);
      return;
    }
    if (n.status === 'banned' || n.status === 'restricted') return;
    const out = code === 401;
    if (n.status === 'connected' && (out || d.reconnectStopped)) {
      await event(out ? 'logged_out' : 'disconnected', String(code));
      await notify(tx, companyId, { kind: 'number_offline', title: `${name} is no longer connected to WhatsApp`, body: out ? 'It was logged out on the phone. Scan the QR code again.' : 'The connection was lost. Check the phone and scan the QR code again.', ...(n.user_id ? { link: '/account', users: [n.user_id] } : { link: '/whatsapp', needs: 'whatsapp:view' as const }) });
    }
    // Short breaks repair themselves; only a real end changes what the page shows.
    if (out || d.reconnectStopped || n.status !== 'connected') await tx.whatsapp_numbers.update({ where: { id: n.id }, data: { status: 'disconnected', ...(out && { last_error: 'Logged out on the phone' }) } });
  }

  private async status(tx: Tx, d: Record<string, any>) {
    const id = String(d.keyId ?? d.key?.id ?? '');
    const next = ({ DELIVERY_ACK: 'delivered', READ: 'read', PLAYED: 'read' } as Record<string, string>)[String(d.status)];
    if (!id || !next) return;
    const m = await tx.messages.findFirst({ where: { external_id: id, direction: 'out' } });
    if (!m || (RANK[m.status ?? 'sent'] ?? 0) >= RANK[next]!) return;
    await tx.messages.update({ where: { id: m.id }, data: { status: next } });
    if (m.queue_id) await tx.message_deliveries.create({ data: { company_id: m.company_id, queue_id: m.queue_id, message_id: m.id, status: next } });
  }

  /** Stores one message. Returns its id when it has a file to fetch. */
  private async message(tx: Tx, companyId: string, number: Num, d: Record<string, any>): Promise<string | null> {
    const key = d.key ?? {};
    const jid = [key.remoteJid, key.remoteJidAlt].map(String).find((j) => j.endsWith('@s.whatsapp.net'));
    const external = String(key.id ?? '');
    const address = jid?.split('@')[0]!.replace(/:.*$/, '');
    if (!address || !/^\d{7,15}$/.test(address) || !external) return null; // groups, status updates and channels
    const c = read(d.message);
    if (!c) return null;
    if (await tx.messages.count({ where: { external_id: external } })) return null;
    // Two people of the company who write to each other: no customer is there.
    if (await tx.whatsapp_numbers.count({ where: { phone: `+${address}`, deleted_at: null } })) return null;
    const at = new Date(Math.min(Date.now(), Number(d.messageTimestamp) > 0 ? Number(d.messageTimestamp) * 1000 : Date.now()));
    const m = await this.store(tx, companyId, 'whatsapp', address, { ...c, external: external.slice(0, 200), mine: key.fromMe === true, at, name: typeof d.pushName === 'string' ? d.pushName : null, number }, (currency) => this.party(tx, address, currency));
    if (!m) return null;
    return c.mime && ['image', 'document', 'audio'].includes(c.kind) ? m.id : null;
  }

  /** Puts a message into its chat, whichever way it came. */
  private async store(tx: Tx, companyId: string, via: 'whatsapp' | 'email', address: string, c: Content & { external: string; mine: boolean; at: Date; name: string | null; number?: Num; subject?: string | null; /** Nobody wrote it, or it may not be from who it says. */ quiet?: boolean }, find: (currency: string) => Promise<{ customer_id?: string; supplier_id?: string }>) {
    const s = await settings(tx);
    const { mine, at } = c;
    const n = c.number;
    const owner = n?.user_id ?? null;
    if (owner && (await tx.conversations.count({ where: { contact_address: address, owner_id: owner, is_private: true } }))) return null;
    const known = await tx.conversations.findFirst({ where: { contact_address: address, owner_id: owner, channels: { kind: via }, OR: [{ customer_id: { not: null } }, { supplier_id: { not: null } }] }, select: { customer_id: true } });
    const who = known ? {} : await find(s.currency);
    // On a phone that is used privately too, only people in the company's lists are taken in.
    if (owner && n!.take_in === 'known' && !known && !('customer_id' in who && who.customer_id) && !('supplier_id' in who && who.supplier_id)) return null;
    const chat = await conversation(tx, companyId, via, address, owner, { number_id: n?.id, ...who, contact_name: !mine && c.name ? c.name.slice(0, 120) : null });
    const m = await tx.messages.create({ data: { company_id: companyId, conversation_id: chat.id, direction: mine ? 'out' : 'in', kind: c.kind, body: c.body, subject: c.subject, mime_type: c.mime, file_name: c.file, external_id: c.external, sent_at: at, ...(mine && { status: 'sent', author_name: 'From the phone' }) } });
    const newest = !chat.last_message_at || at >= chat.last_message_at;
    const preview = c.body || c.subject || (PREVIEW[c.kind] ?? '');
    await tx.conversations.update({ where: { id: chat.id }, data: {
      ...(newest && { last_message_at: at, last_body: preview.slice(0, 200), last_direction: mine ? 'out' : 'in' }), is_archived: false,
      ...(mine ? { unread_count: 0, agent_due_at: null, agent_read_at: at } : { unread_count: { increment: 1 }, last_inbound_at: at }),
    } });
    if (!mine) {
      const stop = c.kind === 'text' && STOP.test(c.body ?? '');
      if (stop && !c.quiet) await this.optOut(tx, companyId, address);
      else if (!c.quiet) {
        // The agents read a little later, because people send what they want in several short messages.
        if (s.agents_enabled && aiReady() && !chat.supplier_id && n?.ai_on !== false) await tx.conversations.update({ where: { id: chat.id }, data: { agent_due_at: new Date(Date.now() + 20_000) } });
        // Writing first is consent to an answer. It does not bring back someone who said stop: staff do that when asked.
        await tx.contact_consents.upsert({ where: { company_id_address: { company_id: companyId, address } }, update: {}, create: { company_id: companyId, address, kind: 'inbound_message', evidence: `Wrote to us on ${at.toISOString().slice(0, 10)}`, consented_at: at } });
      }
      if (chat.customer_id && !c.quiet) await tx.follow_ups.updateMany({ where: { customer_id: chat.customer_id, is_auto: true, status: 'scheduled' }, data: { status: 'stopped', notes: 'The customer answered' } });
      const customer = chat.customer_id ? await tx.customers.findUnique({ where: { id: chat.customer_id }, select: { name: true, salesman_id: true } }) : null;
      const enquiry = via === 'whatsapp' && n?.make_enquiries && !stop && !chat.customer_id && !chat.supplier_id ? await this.enquiry(tx, companyId, chat, n, preview, c.at) : null;
      if (chat.unread_count === 0 || enquiry) await notify(tx, companyId, { kind: 'message_in', title: `${customer?.name ?? chat.contact_name ?? (via === 'email' ? address : `+${address}`)} ${via === 'email' ? 'sent an email' : 'wrote on WhatsApp'}`, body: enquiry ? `New enquiry ${enquiry}: ${preview}` : preview || null, link: `/inbox/${chat.id}`, ...(!owner && { needs: 'inbox:view' as const }), users: [chat.assigned_to, customer?.salesman_id] });
    }
    return m;
  }

  /**
   * Somebody new writes: that is an enquiry for the salesperson, also without the AI. What they write in the next day, while nobody has
   * started on it, is added to it. When the AI reads the chat and may note enquiries itself, it does this better, so this stands back.
   */
  private async enquiry(tx: Tx, companyId: string, chat: { id: string; enquiry_id: string | null; assigned_to: string | null; contact_name: string | null; contact_address: string; last_inbound_at: Date | null }, n: Num, text: string, at: Date): Promise<string | null> {
    const before = chat.enquiry_id ? await tx.enquiries.findFirst({ where: { id: chat.enquiry_id, deleted_at: null } }) : null;
    if (before && !['won', 'lost'].includes(before.status)) {
      if (before.status === 'new' && !before.created_by && at.getTime() - before.created_at.getTime() < 86_400_000) await tx.enquiries.update({ where: { id: before.id }, data: { notes: `${before.notes ?? ''}\n${text}`.trim().slice(0, 5000) } });
      return null;
    }
    // A word of thanks after the end is not a new enquiry. Someone who comes back a week later is.
    if (before && chat.last_inbound_at && at.getTime() - chat.last_inbound_at.getTime() < 7 * 86_400_000) return null;
    const me = await systemCtx(tx, companyId);
    if (!me.modules.has('enquiries')) return null;
    if (n.ai_on && aiReady()) { const m = await modes(tx, me); if (m.on && m.mode('enquiry', 'create') !== 'off') return null; }
    const e = await tx.enquiries.create({ data: { company_id: companyId, number: await nextNumber(tx, 'enquiry'), contact_name: chat.contact_name ?? `+${chat.contact_address}`, contact_phone: `+${chat.contact_address}`, source: 'whatsapp', subject: text.split('\n')[0]!.slice(0, 120) || 'WhatsApp message', notes: text.slice(0, 5000) || null, assigned_to: chat.assigned_to ?? n.user_id } });
    await tx.conversations.update({ where: { id: chat.id }, data: { enquiry_id: e.id } });
    await audit(tx, me, 'create', 'enquiry', e.id, `Added enquiry ${e.number} from a WhatsApp message`);
    return e.number;
  }

  /** An email from the mailbox that n8n reads. The address it was sent to says for which company it is. */
  async email(b: z.infer<typeof mailInput>) {
    const companyId = b.to.map(companyOfMail).find(Boolean);
    if (!companyId) return { ok: true, ignored: true };
    return this.db.tenant(companyId, async (tx) => {
      const address = b.from.address.toLowerCase();
      const company = await tx.companies.findUnique({ where: { id: companyId }, select: { email: true, status: true } });
      // Our own emails that came back, and a company that no longer uses the program.
      if (company?.status !== 'active' || address === company.email?.toLowerCase() || address.replace(/\+[^@]*/, '') === config.mailInbox.toLowerCase()) return { ok: true, ignored: true };
      const external = b.id.slice(0, 180);
      if (await tx.messages.count({ where: { external_id: external } })) return { ok: true };
      // Newsletters are not letters to the company. An automatic answer is only of use in a chat that is there already.
      const has = await tx.conversations.count({ where: { contact_address: address, channels: { kind: 'email' } } });
      if ((b.bulk || b.automatic) && !has) return { ok: true, ignored: true };
      const at = new Date(Math.min(Date.now(), b.date ? +new Date(b.date) || Date.now() : Date.now()));
      const files = b.files.flatMap((f) => { const mime = f.mime.split(';')[0]!.trim().toLowerCase(); const content = Buffer.from(f.base64, 'base64'); return FILES.has(mime) && content.length && content.length <= MOST ? [{ mime, content, name: cleanName(f.name || `file.${FILES.get(mime)}`) }] : []; }).slice(0, 10);
      const quiet = b.automatic || b.bulk || b.forged;
      const body = [b.forged && '(This email may not be from the address it names. Check before you act on it.)', newPart(b.text).slice(0, 10_000)].filter(Boolean).join('\n\n') || null;
      const find = async () => {
        const only = (rows: { id: string | null }[]) => { const ids = [...new Set(rows.map((r) => r.id).filter(Boolean))]; return ids.length === 1 ? ids[0]! : undefined; };
        const same = { equals: address, mode: 'insensitive' as const };
        const contacts = await tx.contacts.findMany({ where: { deleted_at: null, email: same }, select: { customer_id: true, supplier_id: true }, take: 20 });
        const customer_id = only([...(await tx.customers.findMany({ where: { deleted_at: null, email: same }, select: { id: true }, take: 5 })), ...contacts.map((c) => ({ id: c.customer_id }))]);
        return customer_id ? { customer_id } : { supplier_id: only([...(await tx.suppliers.findMany({ where: { deleted_at: null, email: same }, select: { id: true }, take: 5 })), ...contacts.map((c) => ({ id: c.supplier_id }))]) };
      };
      const shared = { external, mine: false, name: b.from.name, subject: b.subject.slice(0, 300) || null, quiet };
      if (body || !files.length) await this.store(tx, companyId, 'email', address, { ...shared, at, kind: 'text', body, mime: null, file: null }, find);
      for (const [i, f] of files.entries()) {
        const m = await this.store(tx, companyId, 'email', address, { ...shared, external: body || i ? `${external}#${i}` : external, at: new Date(+at + i + 1), kind: f.mime.startsWith('image/') ? 'image' : f.mime.startsWith('audio/') ? 'audio' : f.mime.startsWith('video/') ? 'video' : 'document', body: null, mime: f.mime, file: f.name }, find);
        await this.keep(tx, companyId, m!.id, f);
      }
      return { ok: true };
    });
  }

  private async keep(tx: Tx, companyId: string, messageId: string, f: { mime: string; content: Buffer; name: string }) {
    const a = await tx.attachments.create({ data: { company_id: companyId, entity_type: 'message', entity_id: messageId, file_name: f.name, mime_type: f.mime, size_bytes: f.content.length, storage_key: `db:${randomUUID()}`, content: new Uint8Array(f.content) } });
    await tx.messages.update({ where: { id: messageId }, data: { attachment_id: a.id } });
  }

  private async optOut(tx: Tx, companyId: string, address: string) {
    await tx.opt_outs.upsert({ where: { company_id_address: { company_id: companyId, address } }, update: { deleted_at: null, reason: 'Wrote STOP' }, create: { company_id: companyId, address, reason: 'Wrote STOP' } });
    await tx.message_queue.updateMany({ where: { recipient: address, status: { in: ['queued', 'draft'] } }, data: { status: 'cancelled', blocked_reason: 'This person asked not to get messages' } });
    await tx.$executeRaw`UPDATE approvals SET status = 'cancelled' WHERE document_type = 'message' AND status = 'pending' AND document_id IN (SELECT id FROM message_queue WHERE recipient = ${address} AND status = 'cancelled')`;
    if ((await tx.opt_outs.count({ where: { updated_at: { gt: new Date(Date.now() - 86_400_000) }, deleted_at: null } })) >= 3) await pause(tx, companyId, 'Three people asked to stop within a day');
  }

  /** Who a number belongs to. Two owners of one number: nobody is chosen, and staff link the chat. */
  private async party(tx: Tx, address: string, currency: string): Promise<{ customer_id?: string; supplier_id?: string }> {
    const tail = address.replace(/\D/g, '').slice(-8); // digits only: it becomes part of the query below
    const digits = (c: string) => Prisma.raw(`regexp_replace(coalesce(${c}, ''), '\\D', '', 'g') LIKE '%${tail}'`);
    const find = (table: 'customers' | 'suppliers', key: 'customer_id' | 'supplier_id') => tx.$queryRaw<{ id: string; a: string | null; b: string | null }[]>`
      SELECT id, whatsapp AS a, phone AS b FROM ${Prisma.raw(table)} WHERE deleted_at IS NULL AND (${digits('whatsapp')} OR ${digits('phone')})
      UNION SELECT ${Prisma.raw(key)}, whatsapp, phone FROM contacts WHERE deleted_at IS NULL AND ${Prisma.raw(key)} IS NOT NULL AND (${digits('whatsapp')} OR ${digits('phone')}) LIMIT 20`;
    const same = (r: { a: string | null; b: string | null }) => [r.a, r.b].some((p) => phoneDigits(p, currency) === address);
    const only = (rows: { id: string; a: string | null; b: string | null }[]) => { const ids = [...new Set(rows.filter(same).map((r) => r.id))]; return ids.length === 1 ? ids[0] : undefined; };
    const customer_id = only(await find('customers', 'customer_id'));
    return customer_id ? { customer_id } : { supplier_id: only(await find('suppliers', 'supplier_id')) };
  }

  /** The file of a message, from our own store or, the first time, from WhatsApp. */
  async file(companyId: string, messageId: string): Promise<{ content: Uint8Array; mime: string; name: string }> {
    const { m, instance, own } = await this.db.tenant(companyId, async (tx) => {
      const m = await tx.messages.findFirst({ where: { id: messageId }, include: { conversations: { include: { whatsapp_numbers: true } } } });
      return { m, instance: m?.conversations.whatsapp_numbers?.instance_name, own: m?.attachment_id ? await tx.attachments.findUnique({ where: { id: m.attachment_id } }) : null };
    });
    if (own?.content) return { content: own.content, mime: own.mime_type, name: own.file_name };
    if (!m?.external_id || !m.mime_type || !instance || m.queue_id) throw new NotFoundException('This message has no file');
    if (!FILES.has(m.mime_type)) throw new NotFoundException('Files of this kind can only be opened on the phone');
    const reply = await this.gateway.call('media', { instance, id: m.external_id }).catch((e) => { throw e instanceof GatewayError ? new NotFoundException('The file could not be fetched from WhatsApp. Open it on the phone.') : e; });
    const content = Buffer.from(String(reply?.base64 ?? ''), 'base64');
    if (!content.length || content.length > MOST) throw new NotFoundException('The file is empty or too large');
    const name = cleanName(m.file_name ?? `${m.kind}-${m.sent_at.toISOString().slice(0, 10)}.${FILES.get(m.mime_type)}`);
    await this.db.tenant(companyId, (tx) => this.keep(tx, companyId, m.id, { mime: m.mime_type!, content, name }));
    return { content, mime: m.mime_type, name };
  }
}
