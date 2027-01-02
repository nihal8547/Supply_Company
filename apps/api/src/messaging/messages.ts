import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Payments } from '../accounts/payments.js';
import { agreed } from '../purchases/fx.js';
import { statement, statementDoc, type Period } from '../accounts/statement.js';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { settings } from '../common/links.js';
import { addDays, day, today, visibleCustomers } from '../common/scope.js';
import { systemCtx } from '../common/system.js';
import { withPortal } from '../crm/portal-link.js';
import { Db, Prisma, type Tx } from '../db.js';
import { PurchaseOrders } from '../purchases/orders.js';
import { SalesDocuments } from '../sales/documents.js';
import { drawPdf } from '../sales/pdf.js';
import { Gateway, GatewayError } from './gateway.js';
import { companyMail } from './mail.js';
import { notify } from './notify.js';
import { BAD, inUse } from './numbers.js';
import { rule } from './rules.js';
import { date, fill, money, phoneDigits, PURPOSES, template, type Purpose } from './text.js';

export const DOCUMENTS = ['quotation', 'sales_order', 'invoice', 'payment_received', 'purchase_order', 'statement'] as const;
export type SendDoc = (typeof DOCUMENTS)[number];
export const MODULE_OF: Record<SendDoc, string> = { quotation: 'quotations', sales_order: 'sales_orders', invoice: 'invoices', payment_received: 'payments_received', purchase_order: 'purchase_orders', statement: 'invoices' };
/** The page a sent document opens on. A statement opens with its customer. */
export const PAGE_OF: Record<SendDoc, string> = { ...MODULE_OF, statement: 'customers' };
type Queued = Prisma.message_queueGetPayload<object>;
type Verdict = { go: { id: string; instance_name: string; user_id: string | null } | null } | { wait: Date; reason: string } | { stop: 'blocked' | 'cancelled' | 'failed'; reason: string } | { email: string };
const HOUR = 3_600_000;
const REMINDERS = ['payment_reminder', 'payment_due_soon'];
/** Sent by itself in the name of the salesperson. */
const SALES: string[] = ['quotation', 'quotation_followup', 'sales_order'];
const RETRY = [1, 5, 15, 60, 180]; // minutes

export interface Party { kind: 'customer' | 'supplier'; id: string; name: string; phone: string | null; email: string | null; language: string }
export async function customerParty(tx: Tx, id: string): Promise<Party> {
  const s = await settings(tx);
  const c = await tx.customers.findUniqueOrThrow({ where: { id }, include: { contacts: { where: { deleted_at: null }, orderBy: { is_primary: 'desc' }, take: 5 } } });
  const phones = [c.whatsapp, ...c.contacts.map((x) => x.whatsapp), c.phone, ...c.contacts.map((x) => x.phone)];
  const language = c.document_language ?? s.document_language;
  return { kind: 'customer', id, name: (language === 'ar' && c.name_ar) || c.name, phone: phones.map((p) => phoneDigits(p, s.currency)).find(Boolean) ?? null, email: c.email ?? c.contacts.find((x) => x.email)?.email ?? null, language };
}
async function supplierParty(tx: Tx, id: string): Promise<Party> {
  const s = await settings(tx);
  const c = await tx.suppliers.findUniqueOrThrow({ where: { id }, include: { contacts: { where: { deleted_at: null }, orderBy: { is_primary: 'desc' }, take: 5 } } });
  const phones = [c.whatsapp, ...c.contacts.map((x) => x.whatsapp), c.phone, ...c.contacts.map((x) => x.phone)];
  return { kind: 'supplier', id, name: c.name, phone: phones.map((p) => phoneDigits(p, s.currency)).find(Boolean) ?? null, email: c.email ?? c.contacts.find((x) => x.email)?.email ?? null, language: 'en' };
}

/** What a message about a document says, and whether that document may still go out. */
export async function facts(tx: Tx, type: SendDoc, id: string, period: Period = {}) {
  const s = await settings(tx);
  const company = (await tx.companies.findFirstOrThrow({ select: { name: true } })).name;
  const m = (v: Prisma.Decimal, currency: string) => money(v, currency, s.decimals);
  /** As it is printed on the document, which can be in a currency of its own. */
  const printed = async (d: { currency: string; exchange_rate: Prisma.Decimal; total?: Prisma.Decimal; amount?: Prisma.Decimal }) => {
    const { total, amount } = agreed(d, s.currency);
    return money((total ?? amount)!, d.currency, d.currency === s.currency ? s.decimals : (await tx.currencies.findUniqueOrThrow({ where: { code: d.currency } })).decimals);
  };
  if (type === 'statement') { // the id is the customer's
    const c = await tx.customers.findFirst({ where: { id, deleted_at: null }, select: { code: true, salesman_id: true } });
    if (!c) return null;
    const party = await customerParty(tx, id);
    const to = period.to ? day(period.to) : today(s.timezone);
    const r = await statement(tx, 'customer', id, { from: period.from, to });
    const from = period.from ? day(period.from) : (r.lines[0]?.date ?? to);
    return { party, number: c.code, owner: c.salesman_id, ready: true, values: { customer: party.name, number: c.code, period: `${date(from)} - ${date(to)}`, balance: m(r.closing, s.currency), company } };
  }
  if (type === 'purchase_order') {
    const d = await tx.purchase_orders.findFirst({ where: { id, deleted_at: null } });
    if (!d) return null;
    const party = await supplierParty(tx, d.supplier_id);
    return { party, number: d.number, owner: d.created_by, ready: ['approved', 'sent', 'partially_received'].includes(d.status), values: { customer: party.name, number: d.number, total: await printed(d), company } };
  }
  if (type === 'payment_received') {
    const d = await tx.payments_received.findFirst({ where: { id, deleted_at: null } });
    if (!d) return null;
    const party = await customerParty(tx, d.customer_id);
    return { party, number: d.number, owner: d.salesman_id, ready: d.status === 'posted', values: { customer: party.name, number: d.number, total: await printed(d), company } };
  }
  if (type === 'invoice') {
    const d = await tx.invoices.findFirst({ where: { id, deleted_at: null } });
    if (!d) return null;
    const party = await customerParty(tx, d.customer_id);
    return { party, number: d.number, owner: d.salesman_id, ready: d.status === 'posted', values: { customer: party.name, number: d.number, total: await printed(d), balance: m(d.total.minus(d.amount_paid), s.currency), due_date: date(d.due_date), company } };
  }
  if (type === 'sales_order') {
    const d = await tx.sales_orders.findFirst({ where: { id, deleted_at: null } });
    if (!d) return null;
    const party = await customerParty(tx, d.customer_id);
    return { party, number: d.number, owner: d.salesman_id, ready: !['draft', 'pending_approval', 'cancelled'].includes(d.status), values: { customer: party.name, number: d.number, total: await printed(d), company } };
  }
  const d = await tx.quotations.findFirst({ where: { id, deleted_at: null } });
  if (!d) return null;
  const party = await customerParty(tx, d.customer_id);
  return { party, number: d.number, owner: d.salesman_id, ready: ['approved', 'sent', 'accepted'].includes(d.status) && (!d.valid_until || d.valid_until >= today(s.timezone)), values: { customer: party.name, number: d.number, total: await printed(d), valid_until: date(d.valid_until), company } };
}

export interface NewMessage {
  key: string; purpose: Purpose; party?: Party; to?: string | null; via?: 'whatsapp' | 'email'; body: string; subject?: string; document?: { type: SendDoc; id: string; number: string; pdf: boolean; period?: Period };
  /** Kept until a person approves it. */
  ask?: string | null; /** The AI wrote it. */ by_ai?: boolean; created_by?: string | null; conversation_id?: string; follow_up_id?: string; note?: string;
}
/** Puts a message in the queue once. The same key a second time changes nothing. */
export async function enqueue(tx: Tx, companyId: string, n: NewMessage): Promise<{ id: string; status: string } | null> {
  const known = await tx.message_queue.findFirst({ where: { idempotency_key: n.key }, select: { id: true, status: true } });
  if (known) return known;
  const s = await tx.sending_rules.findFirst();
  const via = n.via ?? (n.party && !n.party.phone && n.party.email && s?.email_backup !== false ? 'email' : 'whatsapp');
  const recipient = n.to ?? (via === 'email' ? n.party?.email : n.party?.phone) ?? '';
  const status = n.ask ? 'draft' : recipient ? 'queued' : 'blocked';
  const m = await tx.message_queue.create({ data: {
    company_id: companyId, created_by: n.created_by ?? null, idempotency_key: n.key, purpose: n.purpose, via, recipient, body: n.body.slice(0, 4000), subject: n.subject ?? null, language: n.party?.language ?? 'en', status,
    blocked_reason: status === 'blocked' ? 'No WhatsApp number or email address' : null, party_name: n.party?.name ?? null, customer_id: n.party?.kind === 'customer' ? n.party.id : null, supplier_id: n.party?.kind === 'supplier' ? n.party.id : null,
    document_type: n.document?.type ?? null, document_id: n.document?.id ?? null, document_number: n.document?.number ?? null, with_pdf: n.document?.pdf ?? false, period_from: n.document?.period?.from ? day(n.document.period.from) : null, period_to: n.document?.period?.to ? day(n.document.period.to) : null, conversation_id: n.conversation_id ?? null, follow_up_id: n.follow_up_id ?? null, note: n.note ?? null,
  } });
  if (n.ask) {
    await tx.approvals.create({ data: { company_id: companyId, created_by: n.created_by ?? null, document_type: 'message', document_id: m.id, reason: n.ask, status: 'pending', requested_by_kind: n.by_ai ? 'agent' : 'user' } });
    await notify(tx, companyId, { kind: 'message_approval', title: `${PURPOSES[n.purpose].name} to ${n.party?.name ?? recipient} is waiting for approval`, link: '/approvals', needs: 'message_log:approve' });
  }
  return { id: m.id, status };
}

/** Writes the message for a document and queues it. */
export async function enqueueDocument(tx: Tx, companyId: string, type: SendDoc, id: string, o: { key: string; purpose?: Purpose; ask?: string | null; created_by?: string | null; body?: string; via?: 'whatsapp' | 'email'; follow_up_id?: string; period?: Period }) {
  const f = await facts(tx, type, id, o.period);
  if (!f?.ready) return null;
  const purpose = o.purpose ?? type;
  const body = o.body ?? (await withPortal(tx, purpose, f.party, fill(await template(tx, purpose, f.party.language), { ...f.values } as unknown as Record<string, string>)));
  const to = o.via === 'email' ? f.party.email : o.via === 'whatsapp' ? f.party.phone : undefined;
  return enqueue(tx, companyId, { key: o.key, purpose, party: f.party, via: o.via, to, body, subject: `${PURPOSES[type].name} ${f.number} - ${f.values.company}`, document: { type, id, number: f.number, pdf: purpose === type, period: o.period }, ask: o.ask, created_by: o.created_by, follow_up_id: o.follow_up_id });
}

export async function channel(tx: Tx, companyId: string, kind: 'whatsapp' | 'email') {
  const name = kind === 'whatsapp' ? 'WhatsApp' : 'Email';
  return tx.channels.upsert({ where: { company_id_name: { company_id: companyId, name } }, update: {}, create: { company_id: companyId, kind, name } });
}
/** One chat for each person who writes, and one more for each salesperson they write to on that person's own number (`owner`). */
export async function conversation(tx: Tx, companyId: string, kind: 'whatsapp' | 'email', address: string, owner: string | null, d: { number_id?: string | null; customer_id?: string | null; supplier_id?: string | null; contact_name?: string | null }) {
  const c = await channel(tx, companyId, kind);
  const key = { channel_id: c.id, contact_address: address, owner_id: owner };
  const known = await tx.conversations.findFirst({ where: key });
  if (!known) {
    await tx.conversations.createMany({ data: [{ company_id: companyId, ...key, ...d, assigned_to: owner }], skipDuplicates: true });
    return tx.conversations.findFirstOrThrow({ where: key });
  }
  // A link that staff made by hand stays.
  const linked = known.customer_id || known.supplier_id;
  return tx.conversations.update({ where: { id: known.id }, data: { number_id: d.number_id ?? undefined, contact_name: known.contact_name ?? d.contact_name, ...(!linked && { customer_id: d.customer_id, supplier_id: d.supplier_id }) } });
}

/** The next moment inside the sending hours, seen from the company's own clock. */
export function nextOpening(now: Date, timezone: string, start: number, end: number): Date | null {
  const hour = (d: Date) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' }).format(d));
  const open = (d: Date) => hour(d) >= start && hour(d) < end;
  if (open(now)) return null;
  const d = new Date(Math.ceil(now.getTime() / (HOUR / 2)) * (HOUR / 2)); // half hours, because not every zone is a whole hour away
  while (!open(d)) d.setTime(d.getTime() + HOUR / 2);
  return d;
}

@Injectable()
export class Messages {
  constructor(private readonly db: Db, private readonly gateway: Gateway, private readonly sales: SalesDocuments, private readonly orders: PurchaseOrders, private readonly payments: Payments) {}

  /** Every rule, checked again at the moment of sending: hours, consent, limits, and whether the document still stands. */
  private async check(tx: Tx, m: Queued, now: Date): Promise<Verdict> {
    const s = await settings(tx);
    const r = await tx.sending_rules.findFirstOrThrow();
    const purpose = PURPOSES[m.purpose as Purpose];
    if (m.document_type && m.document_id) {
      const f = await facts(tx, m.document_type as SendDoc, m.document_id);
      if (!f?.ready) return { stop: 'cancelled', reason: `${m.document_number ?? 'The document'} was changed, withdrawn or has expired` };
      if (m.purpose === 'quotation_followup' && (await tx.quotations.count({ where: { id: m.document_id, status: 'accepted' } }))) return { stop: 'cancelled', reason: 'The quotation was accepted' };
    }
    if (m.purpose === 'payment_reminder' && !(await openInvoices(tx, m.customer_id!, today(s.timezone))).length) return { stop: 'cancelled', reason: 'Everything is paid' };
    if (m.purpose === 'payment_due_soon' && !(await dueSoon(tx, m.customer_id!, today(s.timezone))).length) return { stop: 'cancelled', reason: 'Everything is paid or already due' };
    if (m.via === 'email') return { go: null };

    // Staff answering a chat, and the report to the owner, are not started by the system towards a customer.
    const own = m.purpose === 'owner_report';
    const manual = m.purpose === 'reply' || m.idempotency_key.startsWith('manual:');
    if (r.automation_paused_at && !manual) return { wait: new Date(now.getTime() + HOUR), reason: `Automatic messages are paused${r.pause_reason ? `: ${r.pause_reason}` : ''}` };
    const mail = async (reason: string): Promise<Verdict> => {
      const email = purpose.document && r.email_backup && (m.customer_id ? (await customerParty(tx, m.customer_id)).email : m.supplier_id ? (await supplierParty(tx, m.supplier_id)).email : null);
      return email ? { email } : { stop: 'blocked', reason };
    };
    if (!own && (await tx.opt_outs.count({ where: { address: m.recipient, deleted_at: null } }))) return { stop: 'blocked', reason: 'This person asked not to get messages' };
    if (!own && !(await tx.contact_consents.count({ where: { address: m.recipient, withdrawn_at: null, deleted_at: null } }))) return mail('This person has not written to you or agreed to WhatsApp messages yet');

    const numbers = await tx.whatsapp_numbers.findMany({ where: { deleted_at: null }, include: { number_assignments: true } });
    const from = own ? { owner: null, chat: null } : await this.sender(tx, m, manual, numbers);
    const { chat } = from;
    const waiting = !!chat?.last_inbound_at && now.getTime() - chat.last_inbound_at.getTime() < 24 * HOUR;
    const reminder = REMINDERS.includes(m.purpose) || m.purpose === 'quotation_followup';
    if (!manual && !own && !(waiting && !reminder)) {
      const opens = nextOpening(now, s.timezone, r.start_hour, r.end_hour);
      if (opens) return { wait: opens, reason: 'Waits for the sending hours' };
    }
    if (REMINDERS.includes(m.purpose) && (await tx.message_queue.count({ where: { customer_id: m.customer_id, purpose: { in: REMINDERS }, sent_at: { gt: addDays(now, -7) } } })) >= r.max_reminders_per_week) return { stop: 'cancelled', reason: 'This customer already got the reminders allowed in a week' };

    const usable = numbers.filter((n) => n.user_id === from.owner);
    if (!usable.length) return from.owner ? { stop: 'blocked', reason: 'The number this chat came in on is no longer connected to the company' } : mail('No WhatsApp number is set up');
    // A restricted number is never replaced by another one: that would put the others at risk as well.
    if (usable.some((n) => BAD.includes(n.status)) && !manual) return mail('WhatsApp has restricted a number, so automatic messages have stopped');
    const first = usable.find((n) => n.id === chat?.number_id) ?? usable.find((n) => n.number_assignments.some((a) => a.job === purpose.job)) ?? usable.find((n) => n.status === 'connected') ?? usable[0]!;
    const backup = usable.find((n) => n.id === first.backup_number_id);
    const day = new Date(now.getTime() - (now.getTime() % (24 * HOUR)));
    const full = async (id: string, limit: number) => !manual && !waiting && !own && (await tx.message_queue.findMany({ where: { number_id: id, sent_at: { gte: day }, purpose: { notIn: ['reply', 'owner_report'] } }, distinct: ['recipient'], select: { recipient: true } })).filter((x) => x.recipient !== m.recipient).length >= limit;
    let busy = false;
    for (const n of [first, backup]) {
      if (n?.status !== 'connected') continue;
      if (await full(n.id, n.daily_limit)) { busy = true; if (reminder) break; continue; }
      const last = await tx.message_queue.findFirst({ where: { number_id: n.id, sending_at: { not: null }, id: { not: m.id } }, orderBy: { sending_at: 'desc' }, select: { sending_at: true } });
      const free = (last?.sending_at?.getTime() ?? 0) + (manual ? 1500 : 5000 + Math.random() * 5000);
      if (free > now.getTime()) return { wait: new Date(free), reason: 'Waits its turn' };
      return { go: n };
    }
    if (busy) return { wait: new Date(day.getTime() + 24 * HOUR), reason: 'The number has reached its limit for today' };
    if (now.getTime() - m.created_at.getTime() > 4 * HOUR) { const v = await mail(''); if ('email' in v) return v; }
    return { wait: new Date(now.getTime() + 5 * 60_000), reason: `${first.label ?? first.phone} is not connected` };
  }

  /**
   * Whose number a message leaves from: null for the company's. An answer leaves from the number that the chat came in on. What a person
   * sends by hand leaves from their own number, if they connected one. What the system sends about a sale goes where the customer last
   * wrote, or from the salesperson's number. Everything else, such as invoices and reminders, comes from the company.
   */
  private async sender(tx: Tx, m: Queued, manual: boolean, numbers: { user_id: string | null; status: string }[]) {
    const chats = await tx.conversations.findMany({ where: { contact_address: m.recipient, is_private: false, channels: { kind: 'whatsapp' } }, orderBy: { last_inbound_at: { sort: 'desc', nulls: 'last' } } });
    const of = (owner: string | null) => ({ owner, chat: chats.find((c) => c.owner_id === owner) ?? null });
    const ready = async (id: string | null | undefined): Promise<boolean> => { const n = id && numbers.find((x) => x.user_id === id); return !!n && (n.status === 'connected' || (!manual && BAD.includes(n.status))) && (await inUse(tx, n)); };
    const at = m.conversation_id ? chats.find((c) => c.id === m.conversation_id) : undefined;
    if (at) return !at.owner_id || (await inUse(tx, { user_id: at.owner_id })) ? of(at.owner_id) : { owner: at.owner_id, chat: null };
    if (manual) return of((await ready(m.created_by)) ? m.created_by : null);
    if (!SALES.includes(m.purpose) || !m.document_id) return of(null);
    const seller = (await facts(tx, m.document_type as SendDoc, m.document_id))?.owner ?? null;
    if (!(await ready(seller))) return of(null);
    const last = chats.find((c) => c.last_inbound_at && (!c.owner_id || c.owner_id === seller));
    return of(last ? last.owner_id : seller);
  }

  /** Sends what is due, one after another. Returns how many were handled. */
  async sendDue(companyId: string, most = 20): Promise<number> {
    let n = 0;
    while (n < most && (await this.sendNext(companyId))) n++;
    return n;
  }

  private async sendNext(companyId: string): Promise<boolean> {
    const now = new Date();
    const picked = await this.db.tenant(companyId, async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM message_queue WHERE status = 'queued' AND send_after <= now() AND deleted_at IS NULL ORDER BY (purpose = 'reply') DESC, send_after, created_at LIMIT 1 FOR UPDATE SKIP LOCKED`;
      if (!row) return null;
      const m = await tx.message_queue.findUniqueOrThrow({ where: { id: row.id } });
      const v = await this.check(tx, m, now);
      if ('wait' in v) { await tx.message_queue.update({ where: { id: m.id }, data: { send_after: v.wait, blocked_reason: v.reason } }); return { m, go: false as const }; }
      if ('email' in v) { await tx.message_queue.update({ where: { id: m.id }, data: { via: 'email', recipient: v.email, blocked_reason: null, note: 'Sent by email because WhatsApp was not possible' } }); return { m, go: false as const }; }
      if ('stop' in v) {
        await tx.message_queue.update({ where: { id: m.id }, data: { status: v.stop, blocked_reason: v.reason } });
        if (v.stop === 'blocked') await notify(tx, companyId, { kind: 'message_blocked', title: `Not sent: ${PURPOSES[m.purpose as Purpose].name.toLowerCase()} to ${m.party_name ?? m.recipient}`, body: v.reason, link: `/message-log/${m.id}`, needs: 'message_log:view', users: [m.created_by] });
        return { m, go: false as const };
      }
      // Marked before it leaves. If this program stops now, the message is looked at by a person and never sent twice.
      await tx.message_queue.update({ where: { id: m.id }, data: { status: 'sending', sending_at: now, attempts: { increment: 1 }, number_id: v.go?.id ?? null, blocked_reason: null } });
      const company = await tx.companies.findFirstOrThrow({ select: { name: true, email: true } });
      return { m: { ...m, attempts: m.attempts + 1 }, go: true as const, number: v.go, company, me: m.with_pdf ? await systemCtx(tx, companyId) : null };
    });
    if (!picked) return false;
    if (!picked.go) return true;
    const { m, number, company, me } = picked;
    try {
      const pdf = me ? await this.pdf(me, m.document_type as SendDoc, m.document_id!, m.language as 'en' | 'ar', { from: m.period_from, to: m.period_to }).catch((e) => { throw new GatewayError(`The PDF could not be made: ${(e as Error).message}`, false, true); }) : null;
      const file = pdf && { name: pdf.name, mime: 'application/pdf', base64: pdf.file.toString('base64') };
      const reply = m.via === 'email'
        ? await this.gateway.call('send_email', { from_name: company.name, reply_to: companyMail(companyId) ?? company.email, to: m.recipient, subject: m.subject ?? company.name, text: m.body, file })
        : file ? await this.gateway.call('send_file', { instance: number!.instance_name, number: m.recipient, text: m.body, file })
          : await this.gateway.call('send_text', { instance: number!.instance_name, number: m.recipient, text: m.body });
      await this.db.tenant(companyId, (tx) => this.sent(tx, companyId, m, number, reply?.key?.id ?? null, pdf?.name ?? null));
    } catch (e) {
      const g = e instanceof GatewayError ? e : new GatewayError('Something went wrong on our side', null, false);
      await this.db.tenant(companyId, (tx) => this.notSent(tx, companyId, m, g));
    }
    return true;
  }

  pdf(me: Ctx, type: SendDoc, id: string, lang: 'en' | 'ar', period: Period = {}) {
    if (type === 'statement') return drawPdf(this.db, me, type, lang, (tx) => statementDoc(tx, me, 'customer', id, period));
    if (type === 'purchase_order') return drawPdf(this.db, me, type, lang, async (tx) => { const { supplier, ...o } = await this.orders.full(tx, me, id); return { ...o, customer: supplier }; });
    if (type === 'payment_received') return drawPdf(this.db, me, 'receipt', lang, async (tx) => { const p = await this.payments.full(tx, me, 'customer', id); return { ...p, customer: p.party, doc_date: p.payment_date }; });
    return drawPdf(this.db, me, type, lang, (tx) => this.sales.full(tx, me, type, id));
  }

  private async sent(tx: Tx, companyId: string, m: Queued, number: { id: string; user_id: string | null } | null, external: string | null, fileName: string | null) {
    const now = new Date();
    let chatId: string | null = null;
    if (m.purpose !== 'owner_report') {
      const chat = await conversation(tx, companyId, m.via as 'whatsapp' | 'email', m.recipient, number?.user_id ?? null, { number_id: number?.id ?? null, customer_id: m.customer_id, supplier_id: m.supplier_id, contact_name: m.party_name });
      chatId = chat.id;
      const author = m.created_by ? await tx.users.findUnique({ where: { id: m.created_by }, select: { name: true } }) : null;
      const data = { queue_id: m.id, body: m.body, kind: fileName ? 'document' : 'text', file_name: fileName, mime_type: fileName ? 'application/pdf' : null, status: 'sent', author_name: author?.name ?? 'Automation', created_by: m.created_by };
      // WhatsApp may have reported our own message back before we got here.
      const echo = external ? await tx.messages.findFirst({ where: { external_id: external } }) : null;
      if (echo) await tx.messages.update({ where: { id: echo.id }, data });
      else await tx.messages.create({ data: { ...data, company_id: companyId, conversation_id: chat.id, direction: 'out', external_id: external, sent_at: now } });
      await tx.conversations.update({ where: { id: chat.id }, data: { last_message_at: now, last_body: m.body.slice(0, 200), last_direction: 'out', is_archived: false } });
    }
    await tx.message_queue.update({ where: { id: m.id }, data: { status: 'sent', sent_at: now, external_id: external, blocked_reason: null, conversation_id: chatId ?? m.conversation_id } });
    await tx.message_deliveries.create({ data: { company_id: companyId, queue_id: m.id, status: 'sent' } });
    if (m.follow_up_id) await tx.follow_ups.updateMany({ where: { id: m.follow_up_id, status: 'scheduled' }, data: { status: 'sent' } });
    if (!m.document_id || !m.document_type) return;
    const me = await systemCtx(tx, companyId);
    await audit(tx, me, 'send', m.document_type === 'statement' ? 'customer' : m.document_type, m.document_id, `${m.purpose === 'quotation_followup' ? 'Follow-up' : 'Sent'} ${m.via === 'email' ? 'by email' : 'on WhatsApp'} to ${m.party_name ?? ''} (${m.recipient})`);
    if (m.purpose === 'purchase_order') await tx.purchase_orders.updateMany({ where: { id: m.document_id, status: 'approved' }, data: { status: 'sent' } });
    if (m.document_type !== 'quotation') return;
    await tx.quotations.updateMany({ where: { id: m.document_id, status: 'approved' }, data: { status: 'sent' } });
    const follow = await rule(tx, 'quotation_followup');
    const limit = (await tx.sending_rules.findFirstOrThrow()).max_quotation_followups;
    const done = await tx.follow_ups.count({ where: { quotation_id: m.document_id, is_auto: true } });
    const open = await tx.follow_ups.count({ where: { quotation_id: m.document_id, is_auto: true, status: 'scheduled' } });
    if (follow.mode !== 'off' && m.customer_id && !open && done < limit) await tx.follow_ups.create({ data: { company_id: companyId, quotation_id: m.document_id, customer_id: m.customer_id, due_at: addDays(now, follow.after_days), attempt: done + 1, is_auto: true } });
  }

  private async notSent(tx: Tx, companyId: string, m: Queued, e: GatewayError) {
    const again = e.sent === false && e.retry && m.attempts < RETRY.length;
    await tx.message_queue.update({ where: { id: m.id }, data: again ? { status: 'queued', send_after: new Date(Date.now() + RETRY[m.attempts - 1]! * 60_000), blocked_reason: e.message } : { status: 'failed', blocked_reason: e.sent === null ? `${e.message}. It may have arrived: look at the chat before you send it again.` : e.message } });
    await tx.message_deliveries.create({ data: { company_id: companyId, queue_id: m.id, status: 'failed', error: e.message.slice(0, 500) } });
    if (again) return;
    await notify(tx, companyId, { kind: 'message_failed', title: `Not sent: ${PURPOSES[m.purpose as Purpose].name.toLowerCase()} to ${m.party_name ?? m.recipient}`, body: e.message, link: `/message-log/${m.id}`, needs: 'message_log:view', users: [m.created_by] });
    const failed = await tx.message_queue.count({ where: { status: 'failed', via: 'whatsapp', updated_at: { gt: new Date(Date.now() - HOUR) } } });
    if (failed >= 5) await pause(tx, companyId, 'Five messages failed within an hour');
  }

  /** After a restart: a message that was on its way when the program stopped. Nobody knows whether it left. */
  async recover(companyId: string) {
    await this.db.tenant(companyId, async (tx) => {
      const lost = await tx.message_queue.findMany({ where: { status: 'sending', sending_at: { lt: new Date(Date.now() - 5 * 60_000) } } });
      for (const m of lost) await this.notSent(tx, companyId, m, new GatewayError('The server stopped while sending', null, false));
    });
  }

  /** A statement can be sent by those who may see the customer. */
  async customer(tx: Tx, me: Ctx, id: string) {
    if (!(await tx.customers.count({ where: { id, AND: visibleCustomers(me) } }))) throw new NotFoundException('Customer not found');
  }

  /** Someone presses Send on a document. */
  async sendDocument(me: Ctx, type: SendDoc, id: string, b: { via?: 'whatsapp' | 'email'; body?: string | null; again: boolean; from?: string; to?: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      // The words and the PDF are of the same days, also when it leaves tomorrow.
      const period = type === 'statement' ? { from: b.from, to: b.to ?? today((await settings(tx)).timezone).toISOString().slice(0, 10) } : undefined;
      if (type === 'purchase_order') await this.orders.full(tx, me, id);
      else if (type === 'payment_received') await this.payments.load(tx, me, 'customer', id);
      else if (type === 'statement') await this.customer(tx, me, id);
      else await this.sales.load(tx, me, type, id);
      const f = await facts(tx, type, id, period);
      if (!f) throw new NotFoundException('Document not found');
      if (!f.ready) throw new ConflictException(type === 'quotation' || type === 'purchase_order' || type === 'sales_order' ? 'Only an approved document can be sent. Submit it for approval first.' : 'Only a posted document can be sent');
      const all = await tx.message_queue.findMany({ where: { document_type: type, document_id: id, purpose: type, deleted_at: null }, orderBy: { created_at: 'desc' } });
      const before = period ? all.filter((x) => x.period_to?.getTime() === day(period.to).getTime() && (x.period_from?.getTime() ?? null) === (period.from ? day(period.from).getTime() : null)) : all;
      const waits = before.find((x) => x.status === 'draft');
      if (waits) throw new ConflictException('This message is already waiting for approval');
      if (before.some((x) => ['queued', 'sending'].includes(x.status))) throw new ConflictException('This document is already on its way');
      const done = before.find((x) => x.status === 'sent');
      if (done && !b.again) throw new ConflictException({ message: `Already sent on ${date(done.sent_at)}`, code: 'ALREADY_SENT' });
      if (b.via && !(b.via === 'email' ? f.party.email : f.party.phone)) throw new BadRequestException(`${f.party.name} has no ${b.via === 'email' ? 'email address' : 'WhatsApp number'}`);
      if (!f.party.email && !f.party.phone) throw new BadRequestException(`${f.party.name} has no WhatsApp number or email address`);
      const m = await enqueueDocument(tx, me.companyId, type, id, { key: `manual:${type}:${id}:${all.length}`, period, via: b.via, body: b.body ?? undefined, created_by: me.userId });
      await audit(tx, me, 'send', type === 'statement' ? 'customer' : type, id, `Asked to send ${type === 'statement' ? 'the statement of ' : ''}${f.number}`);
      return m;
    });
  }
}

/** Nothing leaves by itself until a person has looked at it. */
export async function pause(tx: Tx, companyId: string, reason: string) {
  const { count } = await tx.sending_rules.updateMany({ where: { automation_paused_at: null }, data: { automation_paused_at: new Date(), pause_reason: reason } });
  if (count) await notify(tx, companyId, { kind: 'automation_paused', title: 'Automatic WhatsApp messages are paused', body: reason, link: '/whatsapp', needs: 'whatsapp:edit' });
}

export const openInvoices = (tx: Tx, customerId: string, due: Date) =>
  tx.invoices.findMany({ where: { customer_id: customerId, status: 'posted', deleted_at: null, is_disputed: false, due_date: { lt: due }, amount_paid: { lt: tx.invoices.fields.total } }, orderBy: { due_date: 'asc' } });
/** Unpaid invoices that are not due yet, up to the given day. */
export const dueSoon = (tx: Tx, customerId: string, from: Date, until?: Date) =>
  tx.invoices.findMany({ where: { customer_id: customerId, status: 'posted', deleted_at: null, is_disputed: false, due_date: { gte: from, lte: until }, amount_paid: { lt: tx.invoices.fields.total } }, orderBy: { due_date: 'asc' } });
