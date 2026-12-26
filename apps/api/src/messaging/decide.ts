import { ConflictException } from '@nestjs/common';
import { mayApprove } from '../approvals/engine.js';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import type { Prisma, Tx } from '../db.js';

/** The answer of a person to a message that waits. */
export async function decideMessage(tx: Tx, me: Ctx, a: { id: string; status: string; document_id: string; amount: Prisma.Decimal | null; approver_id: string | null }, approve: boolean, note: string | null) {
  if (a.status !== 'pending') throw new ConflictException('Someone already decided this');
  mayApprove(me, 'message_log', a);
  await tx.$queryRaw`SELECT 1 FROM message_queue WHERE id = ${a.document_id}::uuid FOR UPDATE`;
  const m = await tx.message_queue.findUniqueOrThrow({ where: { id: a.document_id } });
  if (m.status !== 'draft') throw new ConflictException('This message is no longer waiting for approval');
  await tx.approvals.update({ where: { id: a.id }, data: { status: approve ? 'approved' : 'rejected', decided_by: me.userId, decided_at: new Date(), decision_note: note } });
  await tx.message_queue.update({ where: { id: m.id }, data: approve ? (m.recipient ? { status: 'queued', send_after: new Date() } : { status: 'blocked', blocked_reason: 'No WhatsApp number or email address' }) : { status: 'cancelled', blocked_reason: note } });
  await audit(tx, me, approve ? 'approve' : 'reject', 'message', m.id, `${approve ? 'Approved' : 'Refused'} the message to ${m.party_name ?? m.recipient}${note ? `: ${note}` : ''}`);
}
