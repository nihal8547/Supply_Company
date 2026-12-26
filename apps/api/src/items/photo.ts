import { randomUUID } from 'node:crypto';
import type { Ctx } from '../auth/context.js';
import type { Tx } from '../db.js';

const own = (id: string) => ({ entity_type: 'item', entity_id: id, file_name: 'photo', deleted_at: null });
/** The photo that is kept here, not one that stands on another website. */
export const itemPhoto = (tx: Tx, id: string) => tx.attachments.findFirst({ where: own(id), orderBy: { created_at: 'desc' }, select: { mime_type: true, content: true } });
export const isOwnPhoto = (url: string | null) => !!url?.startsWith('/api/v1/items/');

/** Puts a photo in place of the one before, or takes it away. */
export async function setItemPhoto(tx: Tx, me: Pick<Ctx, 'companyId' | 'userId'>, id: string, p: { mime: string; content: Uint8Array } | null) {
  await dropItemPhoto(tx, id);
  const kept = p && (await tx.attachments.create({ data: { company_id: me.companyId, created_by: me.userId, entity_type: 'item', entity_id: id, file_name: 'photo', mime_type: p.mime, size_bytes: p.content.length, storage_key: `db:${randomUUID()}`, content: new Uint8Array(p.content) } }));
  const photo_url = kept && `/api/v1/items/${id}/photo?v=${kept.id}`;
  await tx.items.update({ where: { id }, data: { photo_url } });
  return photo_url;
}
export const dropItemPhoto = (tx: Tx, id: string) => tx.attachments.updateMany({ where: own(id), data: { deleted_at: new Date(), content: null } });
/** Another item gets its own copy, so changing one leaves the other as it is. */
export async function copyItemPhoto(tx: Tx, me: Pick<Ctx, 'companyId' | 'userId'>, from: string, to: string) {
  const f = await itemPhoto(tx, from);
  if (f?.content) await setItemPhoto(tx, me, to, { mime: f.mime_type, content: f.content });
}
