import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, Member, SavesNothing, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { Id, page, Zod } from '../common/http.js';
import { settings } from '../common/links.js';
import { Db, Prisma, type Tx } from '../db.js';
import { reportText } from './report.js';
import { rule, RULES, type RuleKey } from './rules.js';
import { phoneDigits } from './text.js';

async function store(tx: Tx, me: Ctx, key: RuleKey, value: object) {
  const before = await rule(tx, key);
  await tx.automation_rules.upsert({ where: { company_id_key: { company_id: me.companyId, key } }, update: { config: value as Prisma.InputJsonObject, is_enabled: true, deleted_at: null }, create: { company_id: me.companyId, created_by: me.userId, key, config: value as Prisma.InputJsonObject } });
  await audit(tx, me, 'update', 'automation_rules', null, `Changed the rule “${RULES[key].name}”`, { before, after: value });
}

@Controller('automation-rules')
export class AutomationRulesController {
  constructor(private readonly db: Db) {}
  @Allow('automation_rules', 'view') @Get()
  all(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await tx.sending_rules.findFirstOrThrow();
      const rows = [];
      for (const key of Object.keys(RULES) as RuleKey[]) if (key !== 'owner_report') rows.push({ key, name: RULES[key].name, value: await rule(tx, key) });
      return { rules: rows, paused_at: s.automation_paused_at, pause_reason: s.pause_reason, limits: { followups: s.max_quotation_followups, reminders: s.max_reminders_per_week } };
    });
  }
  @Allow('automation_rules', 'edit') @Put(':key')
  save(@Me() me: Ctx, @Param('key') key: string, @Body() raw: unknown) {
    if (!Object.hasOwn(RULES, key) || key === 'owner_report') throw new NotFoundException('Rule not found');
    const value = new Zod(RULES[key as RuleKey].input).transform(raw);
    return this.db.tenant(me.companyId, async (tx) => { await store(tx, me, key as RuleKey, value); return { ok: true }; });
  }
}

@Controller('daily-report')
export class DailyReportController {
  constructor(private readonly db: Db) {}
  @Allow('daily_report', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(page)) q: z.infer<typeof page>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const rows = await tx.day_closings.findMany({ where: { deleted_at: null }, orderBy: { closing_date: q.sort === 'closing_date' ? 'asc' : 'desc' }, skip: (q.page - 1) * q.size, take: q.size, select: { id: true, closing_date: true, summary: true, counted_cash: true, expected_cash: true, users: { select: { name: true } } } });
      const sent = await tx.message_queue.findMany({ where: { purpose: 'owner_report', OR: rows.map((r) => ({ idempotency_key: { startsWith: `report:${r.id}:` } })) }, select: { idempotency_key: true, status: true, recipient: true } });
      return {
        rule: await rule(tx, 'owner_report'), total: await tx.day_closings.count({ where: { deleted_at: null } }),
        rows: rows.map(({ users, summary, counted_cash, expected_cash, ...r }) => ({ ...r, sales: (summary as Record<string, unknown>).sales ?? 0, invoices: (summary as Record<string, unknown>).invoices ?? 0, receivable: (summary as Record<string, unknown>).receivable ?? 0, difference: counted_cash.minus(expected_cash), closed_by: users.name, messages: sent.filter((m) => m.idempotency_key.startsWith(`report:${r.id}:`)).map((m) => ({ to: `+${m.recipient}`, status: m.status })) })),
      };
    });
  }
  @Allow('daily_report', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => { const text = await reportText(tx, id); if (!text) throw new NotFoundException('Report not found'); return { id, text }; });
  }
  @Allow('daily_report', 'edit') @Put()
  save(@Me() me: Ctx, @Body(new Zod(RULES.owner_report.input)) b: { mode: 'off' | 'auto'; recipients: string[] }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { currency } = await settings(tx);
      const recipients = [...new Set(b.recipients.filter(Boolean).map((p) => { const d = phoneDigits(p, currency); if (!d) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'recipients', message: `${p} is not a phone number` }] }); return `+${d}`; }))];
      await store(tx, me, 'owner_report', { mode: b.mode, recipients });
      return { ok: true };
    });
  }
}

const noticeQuery = z.strictObject({ page: z.coerce.number().int().min(1).max(1000).default(1), unread: z.enum(['true']).optional() });
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly db: Db) {}
  @Member() @Get()
  list(@Me() me: Ctx, @Query(new Zod(noticeQuery)) q: z.infer<typeof noticeQuery>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const mine = { user_id: me.userId };
      return { unread: await tx.notifications.count({ where: { ...mine, read_at: null } }), rows: await tx.notifications.findMany({ where: { ...mine, ...(q.unread && { read_at: null }) }, orderBy: [{ created_at: 'desc' }, { id: 'asc' }], skip: (q.page - 1) * 20, take: 20, select: { id: true, kind: true, title: true, body: true, link: true, read_at: true, created_at: true } }) };
    });
  }
  /** Read ones, or all of them when no ids are given. */
  @Member() @SavesNothing() @Post('read') @HttpCode(200)
  read(@Me() me: Ctx, @Body(new Zod(z.strictObject({ ids: z.array(z.uuid()).max(100).optional() }))) b: { ids?: string[] }) {
    return this.db.tenant(me.companyId, async (tx) => { await tx.notifications.updateMany({ where: { user_id: me.userId, read_at: null, ...(b.ids && { id: { in: b.ids } }) }, data: { read_at: new Date() } }); return { ok: true }; });
  }
}
