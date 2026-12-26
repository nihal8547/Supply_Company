import { Prisma, type Tx } from '../db.js';

/** Tells people inside the app. `needs` is a right, such as "invoices:view"; only those who have it are told. */
export async function notify(tx: Tx, companyId: string, n: { kind: string; title: string; body?: string | null; link?: string; needs?: `${string}:${string}`; users?: (string | null | undefined)[] }) {
  const [module, action] = n.needs?.split(':') ?? [];
  const chosen = [...new Set(n.users?.filter((u): u is string => !!u))];
  const people = await tx.$queryRaw<{ id: string }[]>`
    SELECT u.id FROM users u WHERE u.company_id = ${companyId}::uuid AND u.deleted_at IS NULL AND u.status = 'active' AND (
      ${n.needs ? Prisma.sql`u.is_owner OR EXISTS (SELECT 1 FROM user_roles x JOIN roles r ON r.id = x.role_id AND r.deleted_at IS NULL AND NOT r.own_records_only JOIN role_permissions p ON p.role_id = r.id WHERE x.user_id = u.id AND p.module_key = ${module} AND p.action = ${action})` : Prisma.sql`false`}
      ${chosen.length ? Prisma.sql`OR u.id = ANY (${chosen}::uuid[])` : Prisma.empty})`;
  if (people.length) await tx.notifications.createMany({ data: people.map((p) => ({ company_id: companyId, user_id: p.id, kind: n.kind, title: n.title.slice(0, 200), body: n.body?.slice(0, 500) ?? null, link: n.link ?? null })) });
}
