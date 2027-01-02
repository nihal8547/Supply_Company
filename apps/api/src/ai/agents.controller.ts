import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, page, sorted, Zod } from '../common/http.js';
import { addDays, day } from '../common/scope.js';
import { Db, type Prisma } from '../db.js';
import { rule } from '../messaging/rules.js';
import { ACTION, AGENTS, MODES, modes, ruleName, type Mode } from './agents.js';
import { describe } from './describe.js';
import { aiState, budget } from './engine.js';

const activity = page.extend({ agent: z.string().max(30).optional(), status: z.enum(['running', 'succeeded', 'failed', 'proposed']).optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
const NAMES: Record<string, string> = { ask: 'Ask', knowledge: 'Knowledge', chat: 'Customer chats', ...Object.fromEntries(AGENTS.map((g) => [g.key, g.name])) };

@Controller('agents')
export class AgentsController {
  constructor(private readonly db: Db) {}
  @Allow('agents', 'view') @Get()
  list(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { on, saved } = await modes(tx, me);
      const b = await budget(tx);
      return {
        on, ...(await aiState(tx)), used: b.used, limit: b.limit,
        agents: await Promise.all(AGENTS.map(async (g) => ({
          key: g.key, name: g.name, about: g.about,
          actions: g.actions.map((x) => ({ key: x.key, name: x.name, about: x.about, modes: x.modes, mode: saved(g.key, x.key), missing: x.needs.filter((n) => !me.modules.has(n)) })),
          rules: await Promise.all((g.linked ?? []).map(async (l) => ({ key: l.rule, name: ruleName(l.rule), mode: (await rule(tx, l.rule)).mode }))),
        }))),
      };
    });
  }
  /** Starts or stops every agent at once. Ask keeps working, because it only does what someone asks for. */
  @Allow('agents', 'edit') @Put('switch') @HttpCode(200)
  switch(@Me() me: Ctx, @Body(new Zod(z.strictObject({ on: z.boolean() }))) b: { on: boolean }) {
    return this.db.tenant(me.companyId, async (tx) => {
      await tx.company_settings.updateMany({ data: { agents_enabled: b.on } });
      // Old messages are not worked through when the agents start again.
      await tx.conversations.updateMany({ where: { agent_due_at: { not: null } }, data: { agent_due_at: null } });
      await audit(tx, me, 'update', 'company_settings', null, b.on ? 'Switched the AI agents on' : 'Stopped all AI agents');
      return { ok: true };
    });
  }
  @Allow('agents', 'edit') @Put(':agent/:action')
  set(@Me() me: Ctx, @Param('agent') agent: string, @Param('action') action: string, @Body(new Zod(z.strictObject({ mode: z.enum(MODES) }))) b: { mode: Mode }) {
    const d = ACTION.get(`${agent}.${action}`);
    if (!d) throw new NotFoundException('There is no such agent');
    if (!d.modes.includes(b.mode)) throw new BadRequestException('This work cannot be set like that');
    return this.db.tenant(me.companyId, async (tx) => {
      const key = { company_id: me.companyId, agent_key: agent, action_key: action };
      await tx.agent_settings.upsert({ where: { company_id_agent_key_action_key: key }, update: { mode: b.mode, deleted_at: null }, create: { ...key, mode: b.mode, created_by: me.userId } });
      await audit(tx, me, 'update', 'agent', null, `AI agent: ${d.name} set to ${b.mode}`);
      return { ok: true };
    });
  }
}

@Controller('agent-activity')
export class AgentActivityController {
  constructor(private readonly db: Db) {}
  /** What the agents did, why, and what it cost. Questions show that someone asked, not what was asked. */
  @Allow('agent_activity', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(activity)) q: z.infer<typeof activity>) {
    const where: Prisma.agent_runsWhereInput = {
      agent_key: q.agent, status: q.status === 'proposed' ? undefined : q.status, created_at: { gte: q.from ? day(q.from) : undefined, lt: q.to ? addDays(day(q.to), 1) : undefined },
      ...(q.status === 'proposed' && { agent_actions: { some: { status: 'proposed' } }, trigger_type: { not: 'question' } }), ...(q.q && { OR: [{ summary: { contains: q.q, mode: 'insensitive' } }, { agent_actions: { some: { title: { contains: q.q, mode: 'insensitive' } } } }] }),
    };
    return this.db.tenant(me.companyId, async (tx) => {
      const rows = await tx.agent_runs.findMany({ where, orderBy: sorted<Prisma.agent_runsOrderByWithRelationInput>(q.sort, columns('created_at', 'agent_key', 'status', 'cost'), [{ created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { agent_actions: { where: { OR: [{ title: { not: null } }] }, orderBy: { created_at: 'asc' }, select: { title: true, status: true } } } });
      const people = new Map((await tx.users.findMany({ where: { id: { in: rows.flatMap((r) => r.created_by ?? []) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const sum = await tx.agent_runs.aggregate({ where, _sum: { cost: true } });
      return { total: await tx.agent_runs.count({ where }), cost: sum._sum.cost ?? '0', rows: rows.map(({ agent_actions, summary, ...r }) => ({ ...r, agent: NAMES[r.agent_key] ?? r.agent_key, person: r.created_by ? (people.get(r.created_by) ?? null) : null, did: agent_actions.map((x) => x.title).join('; ') || summary, proposed: agent_actions.filter((x) => x.status === 'proposed').length })) };
    });
  }
  @Allow('agent_activity', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const r = await tx.agent_runs.findFirst({ where: { id }, include: { agent_actions: { orderBy: { created_at: 'asc' }, include: { users: { select: { name: true } } } } } });
      if (!r) throw new NotFoundException('Not found');
      const { agent_actions, ...run } = r;
      const asked = r.trigger_type === 'question';
      return {
        ...run, agent: NAMES[r.agent_key] ?? r.agent_key, person: r.created_by ? ((await tx.users.findUnique({ where: { id: r.created_by }, select: { name: true } }))?.name ?? null) : null, chat_id: r.trigger_type === 'chat' && me.permissions.has('inbox:view') ? r.trigger_id : null,
        actions: await Promise.all(agent_actions.map(async ({ users, ...a }) => ({ id: a.id, tool: a.tool, agent: NAMES[a.agent_key ?? ''] ?? a.agent_key, status: a.status, title: a.title, link: a.link, why: a.reasoning, at: a.created_at, decided_by: users?.name ?? null, problem: a.status === 'failed' ? ((a.result as { message?: string } | null)?.message ?? null) : null, details: asked ? [] : await describe(tx, a.arguments) }))),
      };
    });
  }
}
