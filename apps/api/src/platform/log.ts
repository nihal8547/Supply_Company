import type { Identity } from '../auth/context.js';
import { audit } from '../common/audit.js';
import type { Tx } from '../db.js';

/** Writes down what a platform admin did. With `tell`, the company it is about reads it in its own audit log too; the transaction must have entered that company. */
export async function noted(tx: Tx, who: Identity, action: string, company: { id: string; name: string } | null, summary: string, tell = false) {
  await tx.platform_logs.create({ data: { user_id: who.userId, user_name: who.userName, action, subject: company?.name, summary, ip: who.ip } });
  if (company && tell) await audit(tx, { companyId: company.id, userId: who.userId, userName: `Platform (${who.userName})`, ip: '' }, action, 'company', company.id, summary);
}
