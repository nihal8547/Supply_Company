import type { Tx } from '../db.js';
import type { Ctx } from '../auth/context.js';

const SECRET = /password|token|secret|hash/i;
const clean = (v: unknown) =>
  v == null ? undefined : JSON.parse(JSON.stringify(v, (k, x) => (k && SECRET.test(k) ? undefined : x)));

export async function audit(
  tx: Tx, ctx: Pick<Ctx, 'companyId' | 'userId' | 'userName' | 'ip' | 'ai'>, action: string, entity: string,
  entityId: string | null, summary: string, change: { before?: unknown; after?: unknown } = {},
) {
  await tx.audit_logs.create({
    data: {
      company_id: ctx.companyId, user_id: ctx.userId, user_name: ctx.userName, created_by: ctx.userId, ip: ctx.ip,
      action, entity_type: entity, entity_id: entityId, summary: ctx.ai ? `${summary} (with AI)` : summary, before: clean(change.before), after: clean(change.after),
    },
  });
}
