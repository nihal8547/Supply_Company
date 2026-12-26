import type { Ctx } from '../auth/context.js';
import { loadAccess } from '../auth/access.js';
import type { Tx } from '../db.js';

/** For work that starts by itself. It has the owner's rights, and the audit log says that no person did it. */
export async function systemCtx(tx: Tx, companyId: string): Promise<Ctx> {
  const owner = await tx.users.findFirstOrThrow({ where: { is_owner: true, deleted_at: null }, orderBy: { created_at: 'asc' }, select: { id: true, email: true } });
  return loadAccess(tx, { sessionId: '', userId: owner.id, userName: 'Automation', email: owner.email, language: 'en', isPlatformAdmin: false, mustChangePassword: false, ip: '' }, companyId);
}
