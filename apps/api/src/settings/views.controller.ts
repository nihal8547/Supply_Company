import { Body, ConflictException, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Me, Member, type Ctx } from '../auth/context.js';
import { Id, text, Zod } from '../common/http.js';
import { Db } from '../db.js';

const module = z.string().regex(/^[a-z_]{1,40}$/);
const input = z.strictObject({ module, name: text(60), query: z.string().trim().min(1, 'Set a filter, search or order first').max(1500).regex(/^[\w.~%+*=&-]+$/, 'Not the address of a list'), is_shared: z.boolean().default(false) });
const MOST = 30;

/** Lists the way people like them: filters, search and order under a name of their own. */
@Controller('views')
export class ViewsController {
  constructor(private readonly db: Db) {}
  private may(me: Ctx, name: string) { if (!me.modules.has(name) || !me.permissions.has(`${name}:view`)) throw new ForbiddenException('You do not have permission to do this'); }

  @Member() @Get()
  list(@Me() me: Ctx, @Query(new Zod(z.object({ module }))) q: { module: string }) {
    this.may(me, q.module);
    return this.db.tenant(me.companyId, async (tx) => (await tx.saved_views.findMany({ where: { module: q.module, OR: [{ user_id: me.userId }, { is_shared: true }] }, orderBy: { name: 'asc' }, include: { users: { select: { name: true } } } }))
      .map((v) => ({ id: v.id, name: v.name, query: v.query, is_shared: v.is_shared, mine: v.user_id === me.userId, by: v.users.name, can_delete: v.user_id === me.userId || me.isOwner })));
  }
  /** The same name again takes the place of the one before. */
  @Member() @Post()
  save(@Me() me: Ctx, @Body(new Zod(input)) b: z.infer<typeof input>) {
    this.may(me, b.module);
    return this.db.tenant(me.companyId, async (tx) => {
      const same = await tx.saved_views.findFirst({ where: { user_id: me.userId, module: b.module, name: b.name } });
      if (!same && (await tx.saved_views.count({ where: { user_id: me.userId, module: b.module } })) >= MOST) throw new ConflictException(`At most ${MOST} views on one page. Delete one first.`);
      const v = same ? await tx.saved_views.update({ where: { id: same.id }, data: b }) : await tx.saved_views.create({ data: { ...b, company_id: me.companyId, user_id: me.userId } });
      return { id: v.id, name: v.name };
    });
  }
  @Member() @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { count } = await tx.saved_views.deleteMany({ where: { id, ...(!me.isOwner && { user_id: me.userId }), ...(me.isOwner && { OR: [{ user_id: me.userId }, { is_shared: true }] }) } });
      if (!count) throw new NotFoundException('View not found');
      return { ok: true };
    });
  }
}
