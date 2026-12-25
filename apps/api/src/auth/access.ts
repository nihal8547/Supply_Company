import type { Tx } from '../db.js';
import { effectiveModules, MODULE_BY_KEY, MODULES, perm, type ModuleState } from '../modules.registry.js';
import type { Ctx, Identity } from './context.js';

export async function loadModules(tx: Tx) {
  const rows = await tx.company_modules.findMany({ select: { module_key: true, state: true, sort: true } });
  const sub = await tx.subscriptions.findFirst({ select: { plans: { select: { module_keys: true } } } });
  const states = new Map(rows.map((r) => [r.module_key, r.state as ModuleState]));
  const sort = new Map(rows.flatMap((r) => (r.sort == null ? [] : [[r.module_key, r.sort] as const])));
  const planKeys = sub?.plans.module_keys ?? [];
  return { states, sort, planKeys, effective: effectiveModules(states, planKeys) };
}

/** Rights of a user: the union of their roles, cut down to the modules that are switched on. */
export async function loadAccess(tx: Tx, identity: Identity, companyId: string, support = false): Promise<Ctx> {
  const mods = await loadModules(tx);
  const base = {
    ...identity, companyId, modules: mods.effective, moduleStates: mods.states, moduleSort: mods.sort, support,
  };
  const every = (view: boolean) =>
    new Set(MODULES.filter((x) => mods.effective.has(x.key)).flatMap((x) => x.actions.filter((a) => !view || a === 'view').map((a) => perm(x.key, a))));
  if (support) {
    return { ...base, isOwner: false, roleIds: [], permissions: every(true), canSeeCost: false, ownRecordsOnly: false, approveLimit: '0', branchIds: [] };
  }
  const user = await tx.users.findUniqueOrThrow({ where: { id: identity.userId }, select: { is_owner: true } });
  if (user.is_owner) {
    return { ...base, isOwner: true, roleIds: [], permissions: every(false), canSeeCost: true, ownRecordsOnly: false, approveLimit: null, branchIds: [] };
  }
  const links = await tx.user_roles.findMany({
    where: { user_id: identity.userId, roles: { deleted_at: null } },
    select: { roles: { include: { role_permissions: { select: { module_key: true, action: true } } } } },
  });
  const roles = links.map((l) => l.roles);
  const permissions = new Set(
    roles.flatMap((r) => r.role_permissions).filter((p) => mods.effective.has(p.module_key) && MODULE_BY_KEY.has(p.module_key)).map((p) => `${p.module_key}:${p.action}`),
  );
  const limits = roles.filter((r) => r.role_permissions.some((p) => p.action === 'approve')).map((r) => r.approve_limit);
  return {
    ...base, isOwner: false, roleIds: roles.map((r) => r.id), permissions,
    canSeeCost: roles.some((r) => r.can_see_cost),
    ownRecordsOnly: roles.every((r) => r.own_records_only),
    approveLimit: limits.length === 0 ? '0' : limits.some((l) => l == null) ? null : limits.reduce((a, b) => (a!.gt(b!) ? a : b))!.toString(),
    branchIds: roles.some((r) => r.branch_ids.length === 0) ? [] : [...new Set(roles.flatMap((r) => r.branch_ids))],
  };
}
