import { Injectable, Logger } from '@nestjs/common';
import { Db } from '../db.js';
import { AiError } from './common.js';
import { aiHeld, AiSettings, aiSetup, type AiSetup, spent } from './setup.js';

/** The agents leave this part of a company's calls to its people, so that many messages from outside cannot use up the day. */
const FOR_AGENTS = 0.7;
/** Pieces of work of one company at the same time. */
const AT_ONCE = 8;
const FAILS = 5;
export const agentCalls = (s = aiSetup()) => Math.max(1, Math.floor(s.limits.company * FOR_AGENTS));

/** Stands before the key. No call reaches the AI service without being counted here first, and when counting fails, there is no call. */
@Injectable()
export class Guard {
  private readonly log = new Logger('AiGuard');
  private readonly running = new Map<string, number>();
  private failed = 0;
  constructor(private readonly db: Db, private readonly settings: AiSettings) {}

  /** Room for one more piece of work. */
  async room<T>(companyId: string, work: () => Promise<T>): Promise<T> {
    const n = this.running.get(companyId) ?? 0;
    if (n >= AT_ONCE) { await this.stopped(companyId); throw new AiError('The AI is busy with other work of your company. Try again in a minute.'); }
    this.running.set(companyId, n + 1);
    try { return await work(); } finally { const left = this.running.get(companyId)! - 1; if (left) this.running.set(companyId, left); else this.running.delete(companyId); }
  }

  async call<T extends { cost: number }>(companyId: string, work: 'ask' | 'agent', setup: AiSetup, f: () => Promise<T>): Promise<T> {
    const day = await this.before(companyId, work, setup);
    let r: T;
    try { r = await f(); } catch (e) { if (e instanceof AiError && e.trouble) await this.trouble(e, setup); throw e; }
    this.failed = 0;
    await this.db.platform((tx) => tx.$executeRaw`UPDATE ai_use SET cost = cost + ${r.cost.toFixed(6)}::numeric WHERE day = ${day}::date AND company_id = ${companyId}::uuid`);
    if (aiSetup().problem && aiSetup().key === setup.key) { await this.db.platform((tx) => tx.platform_ai.updateMany({ data: { problem: null, paused_until: null, checked_at: new Date() } })); await this.settings.load(); }
    return r;
  }

  private async before(companyId: string, work: 'ask' | 'agent', setup: AiSetup) {
    const now = aiSetup();
    // Switched off or given another key while this work was going on: the old key is not used any more.
    if (!now.on || !now.key || now.key !== setup.key) throw new AiError('The AI was just set up again. Ask once more.');
    const most = work === 'agent' ? agentCalls(now) : now.limits.company;
    const r = await this.db.platform(async (tx) => {
      const used = await spent(tx);
      const over = used.month >= now.limits.month ? 'month' as const : used.day >= now.limits.day ? 'day' as const : null;
      const no = aiHeld({ ...now, over });
      if (no) return { no };
      const [ok] = await tx.$queryRaw<{ day: string }[]>`INSERT INTO ai_use AS u (day, company_id, calls) VALUES ((now() AT TIME ZONE 'UTC')::date, ${companyId}::uuid, 1) ON CONFLICT (day, company_id) DO UPDATE SET calls = u.calls + 1 WHERE u.calls < ${most} RETURNING day::text`;
      return ok ?? { no: 'Your company reached its AI limit for today' };
    });
    if ('no' in r) { await this.stopped(companyId); throw new AiError(r.no); }
    return r.day;
  }
  private stopped(companyId: string) {
    return this.db.platform((tx) => tx.$executeRaw`INSERT INTO ai_use AS u (day, company_id, stopped) VALUES ((now() AT TIME ZONE 'UTC')::date, ${companyId}::uuid, 1) ON CONFLICT (day, company_id) DO UPDATE SET stopped = u.stopped + 1`);
  }

  /** A key that is refused, or a service that is down, is left alone for a while instead of being asked again by every company. */
  private async trouble(e: AiError, setup: AiSetup) {
    if (e.trouble === 'service' && ++this.failed < FAILS) return;
    this.failed = 0;
    if (aiSetup().key !== setup.key) return;
    const paused_until = new Date(Date.now() + (e.trouble === 'key' ? 15 : 2) * 60_000);
    const data = { paused_until, checked_at: new Date(), problem: e.problem ?? 'The AI service did not answer several times in a row' };
    this.log.error(`The AI rests until ${paused_until.toISOString()}: ${data.problem}`);
    await this.db.platform((tx) => tx.platform_ai.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data }));
    await this.settings.load();
  }
}
