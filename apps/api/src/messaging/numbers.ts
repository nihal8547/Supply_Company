import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { settings } from '../common/links.js';
import { Db, Prisma, type Tx } from '../db.js';
import { Gateway, GatewayError } from './gateway.js';

export type Num = Prisma.whatsapp_numbersGetPayload<object>;
type Find = (tx: Tx) => Promise<Num>;
const failed = (e: unknown): never => { throw e instanceof GatewayError ? new ConflictException(e.message) : e; };
export const BAD = ['banned', 'restricted'];

export async function findNumber(tx: Tx, id: string) {
  const n = await tx.whatsapp_numbers.findFirst({ where: { id, deleted_at: null } });
  if (!n) throw new NotFoundException('Number not found');
  return n;
}
/** A person's own number works only while the company allows it and the person works here. The company's numbers always do. */
export async function inUse(tx: Tx, n: { user_id: string | null }) {
  return !n.user_id || ((await settings(tx)).own_whatsapp_numbers && (await tx.users.count({ where: { id: n.user_id, deleted_at: null, status: 'active' } })) > 0);
}
/** Every number counts for the plan, whoever it belongs to. */
export async function room(tx: Tx) {
  await tx.$queryRaw`SELECT 1 FROM subscriptions FOR UPDATE`;
  const limit = (await tx.subscriptions.findFirst({ select: { plans: { select: { max_whatsapp_numbers: true } } } }))?.plans.max_whatsapp_numbers ?? 0;
  if ((await tx.whatsapp_numbers.count({ where: { deleted_at: null } })) >= limit) throw new ConflictException(`Your plan allows ${limit} WhatsApp ${limit === 1 ? 'number' : 'numbers'}`);
}

/** What can be done with a number, the same for the company's numbers and for a person's own. `find` says which one, and refuses others. */
@Injectable()
export class Numbers {
  constructor(private readonly db: Db, private readonly gateway: Gateway) {}

  /** The QR code to scan. The page asks again every few seconds, because WhatsApp changes the code. */
  async connect(me: Ctx, find: Find) {
    const n = await this.db.tenant(me.companyId, async (tx) => {
      if (!(await tx.company_settings.findFirstOrThrow()).evolution_notice_ack_at) throw new ConflictException({ message: 'Read the WhatsApp notice first', code: 'NOTICE' });
      return find(tx);
    });
    if (n.status === 'connected') return { status: 'connected', qr: null };
    if (BAD.includes(n.status)) throw new ConflictException('WhatsApp has restricted this number. Check it on the phone, then press “I have checked it”.');
    let r: any;
    try { r = await this.gateway.call('qr', { instance: n.instance_name }); } catch (e) {
      if (!(e instanceof GatewayError) || !e.notFound) return failed(e);
      r = await this.gateway.call('create', { instance: n.instance_name }).catch(failed);
    }
    const open = (r?.instance?.state ?? r?.instance?.status) === 'open';
    const qr = r?.base64 ?? r?.qrcode?.base64 ?? null;
    await this.db.tenant(me.companyId, async (tx) => {
      if (open) await tx.whatsapp_numbers.update({ where: { id: n.id }, data: { status: 'connected', last_error: null, connected_at: new Date(), last_seen_at: new Date() } });
      else if (n.status === 'disconnected') await tx.whatsapp_numbers.updateMany({ where: { id: n.id, status: 'disconnected' }, data: { status: 'connecting', last_error: null } });
      if (n.status === 'disconnected') await audit(tx, me, 'connect', 'whatsapp', n.id, `Asked for a QR code for ${n.phone}`);
    });
    return { status: open ? 'connected' : 'connecting', qr: !open && typeof qr === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(qr) ? qr : null };
  }

  async disconnect(me: Ctx, find: Find) {
    const n = await this.db.tenant(me.companyId, find);
    await this.gateway.call('logout', { instance: n.instance_name }).catch((e) => { if (!(e instanceof GatewayError) || e.sent === null || e.retry) { if (!(e as GatewayError).notFound) failed(e); } });
    await this.db.tenant(me.companyId, async (tx) => {
      await tx.whatsapp_numbers.update({ where: { id: n.id }, data: { status: 'disconnected', last_error: null } });
      await tx.number_events.create({ data: { company_id: me.companyId, number_id: n.id, kind: 'disconnected', detail: 'By hand', created_by: me.userId } });
      await audit(tx, me, 'disconnect', 'whatsapp', n.id, `Disconnected ${n.phone}`);
    });
    return { ok: true };
  }

  /** After a warning from WhatsApp, a person looks at the phone and says so. Nothing starts again by itself. */
  checked(me: Ctx, find: Find) {
    return this.db.tenant(me.companyId, async (tx) => {
      const n = await find(tx);
      if (!BAD.includes(n.status)) throw new ConflictException('This number is not restricted');
      await tx.whatsapp_numbers.update({ where: { id: n.id }, data: { status: 'disconnected', last_error: null } });
      await audit(tx, me, 'update', 'whatsapp', n.id, `Checked ${n.phone} after WhatsApp restricted it`);
      return { ok: true };
    });
  }

  async remove(me: Ctx, find: Find) {
    const n = await this.db.tenant(me.companyId, find);
    if (n.status === 'connected') throw new ConflictException('Disconnect this number first');
    await this.gateway.call('delete', { instance: n.instance_name }).catch(() => undefined); // it may never have been connected
    return this.db.tenant(me.companyId, async (tx) => {
      await tx.number_assignments.deleteMany({ where: { number_id: n.id } });
      await tx.whatsapp_numbers.updateMany({ where: { backup_number_id: n.id }, data: { backup_number_id: null } });
      await tx.whatsapp_numbers.update({ where: { id: n.id }, data: { deleted_at: new Date(), status: 'disconnected' } });
      await audit(tx, me, 'delete', 'whatsapp', n.id, `Removed WhatsApp number ${n.phone}`);
      return { ok: true };
    });
  }
}
