import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, ownerOnly, type Ctx } from '../auth/context.js';
import { hashPassword, temporaryPassword } from '../auth/passwords.js';
import { audit } from '../common/audit.js';
import { Id, optionalText, page, text, Zod } from '../common/http.js';
import { Db, Prisma, type Tx } from '../db.js';
import { ALL_PERMISSIONS, GROUPS, MODULES } from '../modules.registry.js';

const roleIds = z.array(z.uuid()).min(1, 'Choose at least one role').max(10);
const newUser = z.strictObject({ name: text(120), email: z.email().max(200).toLowerCase(), phone: optionalText(40), role_ids: roleIds });
const editUser = z.strictObject({ name: text(120), phone: optionalText(40), role_ids: roleIds, status: z.enum(['active', 'blocked']) }).partial();
const role = z.strictObject({
  name: text(80), description: optionalText(300), permissions: z.array(z.enum(ALL_PERMISSIONS as [string, ...string[]])).max(ALL_PERMISSIONS.length),
  own_records_only: z.boolean(), can_see_cost: z.boolean(), approve_limit: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Enter an amount').nullable(), branch_ids: z.array(z.uuid()).max(100),
});
type RoleInput = z.infer<typeof role>;
const publicUser = { id: true, name: true, email: true, phone: true, status: true, is_owner: true, last_login_at: true, locked_until: true, must_change_password: true, created_at: true } satisfies Prisma.usersSelect;

@Controller()
export class UsersController {
  constructor(private readonly db: Db) {}

  @Allow('users', 'view') @Get('users')
  list(@Me() me: Ctx, @Query(new Zod(page)) q: z.infer<typeof page>) {
    const where: Prisma.usersWhereInput = {
      company_id: me.companyId, deleted_at: null,
      ...(q.q && { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }] }),
    };
    return this.db.tenant(me.companyId, async (tx) => {
      const rows = await tx.users.findMany({ where, orderBy: [{ is_owner: 'desc' }, { name: 'asc' }], skip: (q.page - 1) * q.size, take: q.size, select: { ...publicUser, user_roles: { select: { roles: { select: { id: true, name: true } } } } } });
      const plan = await tx.subscriptions.findFirst({ include: { plans: true } });
      return { total: await tx.users.count({ where }), max_users: plan?.plans.max_users ?? null, rows: rows.map(({ user_roles, ...u }) => ({ ...u, roles: user_roles.map((r) => r.roles) })) };
    });
  }

  @Allow('users', 'create') @Post('users')
  async create(@Me() me: Ctx, @Body(new Zod(newUser)) b: z.infer<typeof newUser>) {
    const temporary_password = temporaryPassword();
    const password_hash = await hashPassword(temporary_password);
    const user = await this.db.tenant(me.companyId, async (tx) => {
      await this.checkSeats(tx);
      await this.checkRoles(tx, me, b.role_ids);
      const u = await tx.users.create({ data: { company_id: me.companyId, created_by: me.userId, name: b.name, email: b.email, phone: b.phone, password_hash, must_change_password: true }, select: publicUser });
      await tx.user_roles.createMany({ data: b.role_ids.map((role_id) => ({ company_id: me.companyId, user_id: u.id, role_id, created_by: me.userId })) });
      await audit(tx, me, 'create', 'user', u.id, `Added user ${u.name}`, { after: { ...u, role_ids: b.role_ids } });
      return u;
    });
    return { ...user, temporary_password };
  }

  @Allow('users', 'edit') @Patch('users/:id')
  async edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(editUser)) { role_ids, ...data }: z.infer<typeof editUser>) {
    const after = await this.db.tenant(me.companyId, async (tx) => {
      const before = await this.target(tx, me, id);
      if (id === me.userId && (data.status === 'blocked' || role_ids)) throw new ForbiddenException('You cannot change your own role or block yourself');
      if (before.is_owner && (data.status === 'blocked' || role_ids)) throw new ForbiddenException('The owner always has full access');
      if (data.status === 'active' && before.status === 'blocked') await this.checkSeats(tx);
      const u = await tx.users.update({ where: { id }, data, select: publicUser });
      if (role_ids) {
        await this.checkRoles(tx, me, role_ids);
        await tx.user_roles.deleteMany({ where: { user_id: id } });
        await tx.user_roles.createMany({ data: role_ids.map((role_id) => ({ company_id: me.companyId, user_id: id, role_id, created_by: me.userId })) });
      }
      await audit(tx, me, 'update', 'user', id, `Changed user ${u.name}`, { before: { ...before, user_roles: undefined, role_ids: before.user_roles.map((r) => r.role_id) }, after: { ...u, role_ids } });
      if (data.status === 'blocked') await tx.sessions.updateMany({ where: { user_id: id, revoked_at: null }, data: { revoked_at: new Date() } });
      return u;
    });
    return after;
  }

  @Allow('users', 'edit') @Post('users/:id/reset-password')
  async reset(@Me() me: Ctx, @Param('id', Id) id: string) {
    if (id === me.userId) throw new BadRequestException('Use “Change password” for your own account');
    const temporary_password = temporaryPassword();
    const password_hash = await hashPassword(temporary_password);
    await this.db.tenant(me.companyId, async (tx) => {
      const u = await this.target(tx, me, id);
      await tx.users.update({ where: { id }, data: { password_hash, must_change_password: true, failed_logins: 0, locked_until: null } });
      await tx.sessions.updateMany({ where: { user_id: id, revoked_at: null }, data: { revoked_at: new Date() } });
      await audit(tx, me, 'reset_password', 'user', id, `Reset the password of ${u.name}`);
    });
    return { temporary_password };
  }

  @Allow('users', 'delete') @Delete('users/:id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    if (id === me.userId) throw new ForbiddenException('You cannot delete yourself');
    return this.db.tenant(me.companyId, async (tx) => {
      const u = await this.target(tx, me, id);
      if (u.is_owner) throw new ForbiddenException('The owner cannot be deleted');
      // The row stays, because documents and the audit log name this user. The email becomes free again.
      await tx.users.update({ where: { id }, data: { deleted_at: new Date(), status: 'blocked', email: `deleted+${id}@invalid` } });
      await tx.sessions.updateMany({ where: { user_id: id, revoked_at: null }, data: { revoked_at: new Date() } });
      await audit(tx, me, 'delete', 'user', id, `Deleted user ${u.name} (${u.email})`);
      return { ok: true };
    });
  }

  @Allow('users', 'view') @Get('users/:id/logins')
  logins(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, (tx) => tx.sessions.findMany({ where: { user_id: id }, orderBy: { created_at: 'desc' }, take: 50, select: { id: true, ip: true, user_agent: true, created_at: true, last_seen_at: true, revoked_at: true } }));
  }

  /** Finds a user this person may manage: never someone with more rights than their own. */
  private async target(tx: Tx, me: Ctx, id: string) {
    const u = await tx.users.findFirst({ where: { id, company_id: me.companyId, deleted_at: null }, select: { ...publicUser, user_roles: { select: { role_id: true } } } });
    if (!u) throw new NotFoundException('User not found');
    if (u.is_owner && !me.isOwner) throw new ForbiddenException('Only the owner can change the owner');
    if (id !== me.userId && !u.is_owner) await this.checkRoles(tx, me, u.user_roles.map((r) => r.role_id));
    return u;
  }

  private async checkSeats(tx: Tx) {
    // Locks the subscription so two people adding a user at once cannot pass the limit together.
    const [sub] = await tx.$queryRaw<{ max_users: number }[]>`SELECT p.max_users FROM subscriptions s JOIN plans p ON p.id = s.plan_id FOR UPDATE OF s`;
    const used = await tx.users.count({ where: { deleted_at: null, status: 'active' } });
    if (sub && used >= sub.max_users) throw new ConflictException(`Your plan allows ${sub.max_users} active users`);
  }

  private async checkRoles(tx: Tx, me: Ctx, ids: string[]) {
    const roles = await tx.roles.findMany({ where: { id: { in: ids }, deleted_at: null }, include: { role_permissions: true } });
    if (roles.length !== new Set(ids).size) throw new BadRequestException('Unknown role');
    for (const r of roles) {
      withinOwnRights(me, { ...r, approve_limit: r.approve_limit?.toString() ?? null, permissions: r.role_permissions.map((p) => `${p.module_key}:${p.action}`) });
    }
  }

  @Allow('users', 'view') @Get('roles')
  roles(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const rows = await tx.roles.findMany({ where: { deleted_at: null }, orderBy: { created_at: 'asc' }, include: { role_permissions: true, _count: { select: { user_roles: true } } } });
      return {
        roles: rows.map(({ role_permissions, _count, ...r }) => ({ ...r, permissions: role_permissions.map((p) => `${p.module_key}:${p.action}`), user_count: _count.user_roles })),
        modules: GROUPS.map((g) => ({ ...g, modules: MODULES.filter((m) => m.group === g.key).map((m) => ({ key: m.key, name: m.name, actions: m.actions })) })),
        branches: await tx.branches.findMany({ where: { deleted_at: null }, select: { id: true, name: true } }),
      };
    });
  }

  @Allow('users', 'create') @Post('roles')
  createRole(@Me() me: Ctx, @Body(new Zod(role)) b: RoleInput) {
    withinOwnRights(me, b);
    return this.db.tenant(me.companyId, async (tx) => {
      const { permissions, ...data } = b;
      await this.checkBranches(tx, b.branch_ids);
      const r = await tx.roles.create({ data: { ...data, company_id: me.companyId, created_by: me.userId } });
      await this.setPermissions(tx, me, r.id, permissions);
      await audit(tx, me, 'create', 'role', r.id, `Added role ${r.name}`, { after: b });
      return r;
    });
  }

  @Allow('users', 'edit') @Patch('roles/:id')
  editRole(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(role)) b: RoleInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await tx.roles.findFirst({ where: { id, deleted_at: null }, include: { role_permissions: true } });
      if (!before) throw new NotFoundException('Role not found');
      if (before.system_key === 'admin') ownerOnly(me);
      if (me.roleIds.includes(id)) throw new ForbiddenException('You cannot change a role you hold yourself');
      const had = before.role_permissions.map((p) => `${p.module_key}:${p.action}`);
      withinOwnRights(me, { ...before, approve_limit: before.approve_limit?.toString() ?? null, permissions: had });
      withinOwnRights(me, b);
      await this.checkBranches(tx, b.branch_ids);
      const { permissions, ...data } = b;
      const r = await tx.roles.update({ where: { id }, data });
      await this.setPermissions(tx, me, id, permissions);
      await audit(tx, me, 'update', 'role', id, `Changed role ${r.name}`, { before: { ...before, role_permissions: undefined, permissions: had }, after: b });
      return r;
    });
  }

  @Allow('users', 'delete') @Delete('roles/:id')
  removeRole(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const r = await tx.roles.findFirst({ where: { id, deleted_at: null }, include: { _count: { select: { user_roles: true } } } });
      if (!r) throw new NotFoundException('Role not found');
      if (r.system_key === 'admin') throw new ConflictException('The Admin role cannot be deleted');
      if (r._count.user_roles) throw new ConflictException(`${r._count.user_roles} users still have this role`);
      await tx.roles.update({ where: { id }, data: { deleted_at: new Date(), name: `${r.name} (deleted ${id.slice(0, 8)})` } });
      await audit(tx, me, 'delete', 'role', id, `Deleted role ${r.name}`);
      return { ok: true };
    });
  }

  private async setPermissions(tx: Tx, me: Ctx, role_id: string, permissions: string[]) {
    await tx.role_permissions.deleteMany({ where: { role_id } });
    await tx.role_permissions.createMany({ data: [...new Set(permissions)].map((p) => ({ company_id: me.companyId, role_id, module_key: p.split(':')[0]!, action: p.split(':')[1]! })) });
  }
  private async checkBranches(tx: Tx, ids: string[]) {
    if (ids.length && (await tx.branches.count({ where: { id: { in: ids }, deleted_at: null } })) !== new Set(ids).size) throw new BadRequestException('Unknown branch');
  }
}

/** Nobody can hand out, or take over, rights they do not have themselves. */
export function withinOwnRights(me: Ctx, r: Pick<RoleInput, 'permissions' | 'can_see_cost' | 'approve_limit' | 'own_records_only' | 'branch_ids'>) {
  if (me.isOwner) return;
  const deny = (what: string) => { throw new ForbiddenException(`This role has more rights than you have yourself (${what})`); };
  const extra = r.permissions.find((p) => me.modules.has(p.split(':')[0]!) && !me.permissions.has(p));
  if (extra) deny(extra);
  if (r.can_see_cost && !me.canSeeCost) deny('cost prices');
  if (!r.own_records_only && me.ownRecordsOnly) deny('all records');
  if (me.branchIds.length && (!r.branch_ids.length || r.branch_ids.some((b) => !me.branchIds.includes(b)))) deny('branches');
  const approves = r.permissions.some((p) => p.endsWith(':approve'));
  if (approves && me.approveLimit !== null && (r.approve_limit === null || new Prisma.Decimal(r.approve_limit).gt(me.approveLimit))) deny('approval limit');
}
