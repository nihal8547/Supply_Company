import { ConflictException, HttpException, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import type { Ctx } from '../auth/context.js';
import { settings } from '../common/links.js';
import { today } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { Inside } from './inside.js';
import { agentCalls, Guard } from './guard.js';
import { AiError, aiReady, think, type Block, type Message } from './provider.js';
import { aiHeld, aiSetup } from './setup.js';
import { compact, Refused, type Kit, type Tool } from './tools.js';

const STEPS = 16;
const LONGEST = 150_000;
/** US dollars. A piece of work that costs more than this has to come to an end. */
const DEAR = 2;
/** The AI sometimes asks for the very same thing again and again. */
const SAME = 2;
/** Something that happens while the AI works, for the person who watches. */
export type Step = { type: 'text'; text: string } | { type: 'step'; tool: string } | { type: 'made'; id: string; title: string; link: string } | { type: 'confirm'; id: string; title: string; why: string | null };
export interface Job {
  me: Ctx; agent: string; trigger: { type: string; id: string | null }; system: string; messages: Message[]; tools: Tool[]; scope?: Kit['scope'];
  effort?: 'low' | 'medium' | 'high'; watch?: (s: Step) => void;
  /** Written down for a person instead of done. */
  onlySuggest?: (t: Tool) => boolean;
  /** Which reason a tool's document is handed in with. Undefined leaves it a draft. */
  submit?: (t: Tool, b: any) => { review: string | null } | undefined;
}
export interface Outcome { run: string; text: string; made: { title: string; link: string }[]; proposed: { id: string; title: string }[] }

/** What the plan of the company allows in a month, and what is used. In US dollars, because the AI service counts in them. */
export async function budget(tx: Tx) {
  const now = today((await settings(tx)).timezone);
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const used = (await tx.usage_records.aggregate({ where: { metric: 'ai', usage_date: { gte: from } }, _sum: { cost: true } }))._sum.cost ?? new Prisma.Decimal(0);
  const limit = (await tx.subscriptions.findFirst({ select: { plans: { select: { monthly_ai_budget: true } } } }))?.plans.monthly_ai_budget ?? new Prisma.Decimal(0);
  return { now, used, limit, left: Prisma.Decimal.max(0, limit.minus(used)) };
}
export async function aiState(tx: Tx, work: 'ask' | 'agent' = 'ask'): Promise<{ ready: boolean; reason: string | null }> {
  if (!aiReady()) return { ready: false, reason: 'The AI is not set up yet' };
  const held = aiHeld();
  if (held) return { ready: false, reason: held };
  const b = await budget(tx);
  if (b.limit.lte(0)) return { ready: false, reason: 'The plan of this company does not include the AI' };
  if (b.left.lte(0)) return { ready: false, reason: 'The AI budget of this month is used up' };
  const [day] = await tx.$queryRaw<{ calls: number }[]>`SELECT calls FROM ai_use WHERE day = (now() AT TIME ZONE 'UTC')::date AND company_id = app_company_id()`;
  if (day && day.calls >= (work === 'agent' ? agentCalls() : aiSetup().limits.company)) return { ready: false, reason: 'Your company reached its AI limit for today' };
  return { ready: true, reason: null };
}

@Injectable()
export class Engine {
  private readonly log = new Logger('Ai');
  constructor(private readonly db: Db, private readonly inside: Inside, private readonly guard: Guard) {}

  async run(job: Job): Promise<Outcome> {
    const { me } = job;
    const work = job.trigger.type === 'question' ? 'ask' as const : 'agent' as const;
    const setup = aiSetup();
    const own = { company_id: me.companyId, created_by: job.trigger.type === 'question' ? me.userId : null };
    const { id: run } = await this.db.tenant(me.companyId, async (tx) => {
      const s = await aiState(tx, work);
      if (!s.ready) throw new ConflictException({ message: s.reason, code: 'AI_OFF' });
      return tx.agent_runs.create({ data: { ...own, agent_key: job.agent, trigger_type: job.trigger.type, trigger_id: job.trigger.id } });
    });
    const out: Outcome = { run, text: '', made: [], proposed: [] };
    const stop = AbortSignal.timeout(LONGEST);
    try {
      await this.guard.room(me.companyId, () => this.inside.visit(me, async (call) => {
        const kit: Kit = { me, call, scope: job.scope ?? {} };
        const messages = [...job.messages];
        const specs = job.tools.map((t) => ({ name: t.name, description: t.description, input_schema: z.toJSONSchema(t.input, { io: 'input' }) }));
        const before = new Map<string, number>();
        let [cost, useless, again] = [0, 0, 0];
        for (let i = 0; ; i++) {
          const last = i >= STEPS || cost >= DEAR || again >= 3;
          // The budget of the company is looked at before every call, because several people may be using it up together.
          if (i) { const s = await this.db.tenant(me.companyId, (tx) => aiState(tx, work)); if (!s.ready) throw new AiError(s.reason!); }
          // On the last step it may not use tools, so it has to answer with what it knows.
          const r = await this.guard.call(me.companyId, work, setup, () => think({ setup, system: job.system, messages: last ? [...messages, { role: 'user', content: 'No more steps are possible. Answer now with what you have, and say what is missing.' }] : messages, tools: specs, last, effort: job.effort ?? 'medium', work, signal: stop, onText: (text) => job.watch?.({ type: 'text', text }) }));
          cost += r.cost;
          await this.count(me.companyId, run, r);
          if (r.stop === 'refusal') throw new AiError('The AI did not want to answer this');
          if (r.stop === 'schema_enforcement_failed') { if (!last && ++useless < 3) continue; throw new AiError('The AI gave no usable answer. Ask again.'); }
          if (r.stop !== 'tool_use' || !r.calls.length || last) {
            out.text = r.text;
            if (r.stop === 'max_tokens') out.text = `${out.text}…`.trim();
            return;
          }
          messages.push({ role: 'assistant', content: r.content });
          const results: Block[] = [];
          for (const c of r.calls) {
            const what = `${c.name} ${JSON.stringify(c.input)}`; const n = (before.get(what) ?? 0) + 1;
            before.set(what, n);
            if (n > SAME) { again++; results.push({ type: 'tool_result', tool_use_id: c.id, is_error: true, content: 'You did exactly this before and have the answer. Go on without it.' }); } else results.push(await this.use(job, kit, run, out, c));
          }
          messages.push({ role: 'user', content: results });
          if (r.text) job.watch?.({ type: 'text', text: '\n\n' });
        }
      }));
      await this.db.tenant(me.companyId, (tx) => tx.agent_runs.update({ where: { id: run }, data: { status: 'succeeded', finished_at: new Date(), /* What a person asked stays between them and the assistant. */ summary: job.trigger.type === 'question' ? null : out.text.slice(0, 2000) || null } }));
      return out;
    } catch (e) {
      const said = e instanceof AiError || e instanceof HttpException ? e.message : 'Something went wrong';
      this.log[e instanceof AiError && !e.cause ? 'warn' : 'error'](`Run ${run}: ${e instanceof AiError && e.cause ? (e.cause as Error).message : e instanceof AiError ? e.message : (e as Error).stack}`);
      await this.db.tenant(me.companyId, (tx) => tx.agent_runs.update({ where: { id: run }, data: { status: 'failed', finished_at: new Date(), error: said } }));
      throw Object.assign(e instanceof AiError ? e : new AiError(said), { run, made: out.made });
    }
  }

  private async use(job: Job, kit: Kit, run: string, out: Outcome, c: { id: string; name: string; input: unknown }): Promise<Block> {
    const answer = (content: unknown, is_error = false): Block => ({ type: 'tool_result', tool_use_id: c.id, content: typeof content === 'string' ? content : compact(content), ...(is_error && { is_error }) });
    const t = job.tools.find((x) => x.name === c.name);
    if (!t) return answer('There is no such tool', true);
    const parsed = t.input.safeParse(c.input);
    if (!parsed.success) return answer(`Wrong input: ${parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, true);
    const b = parsed.data as { why?: string };
    job.watch?.({ type: 'step', tool: t.name });
    const [agent_key, action_key] = t.action ?? [job.agent, null];
    const note = (d: { status: string; title?: string; link?: string; result?: object }) => this.db.tenant(job.me.companyId, (tx) => tx.agent_actions.create({ data: { company_id: job.me.companyId, created_by: job.trigger.type === 'question' ? job.me.userId : null, run_id: run, tool: t.name, agent_key, action_key, arguments: JSON.parse(JSON.stringify(c.input)), reasoning: b.why ?? null, status: d.status, title: d.title?.slice(0, 300) ?? null, link: d.link ?? null, result: d.result } }));
    try {
      if (t.confirm || (t.writes && job.onlySuggest?.(t))) {
        const title = t.confirm ? await t.confirm(kit, b) : (b.why ?? t.name);
        const a = await note({ status: 'proposed', title });
        out.proposed.push({ id: a.id, title });
        job.watch?.({ type: 'confirm', id: a.id, title, why: t.confirm ? (b.why ?? null) : null });
        return answer('Not saved yet. A person sees it now and decides with one tap. Do not repeat it.');
      }
      const r = await t.run({ ...kit, scope: { ...kit.scope, submit: job.submit?.(t, b) } }, b);
      if (t.writes) {
        const a = await note({ status: 'done', title: r.made?.title, link: r.made?.link });
        if (r.made) { out.made.push(r.made); job.watch?.({ type: 'made', id: a.id, ...r.made }); }
      } else await note({ status: 'done' });
      return answer(r.data);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      await note({ status: 'failed', result: { message: e.message } });
      return answer({ refused: e.message, fields: e.answer.body?.fields }, true);
    }
  }

  /** Work that needs no thinking, such as adding up what runs low. It is logged like the rest and costs nothing. */
  async direct(o: { me: Ctx; agent: string; trigger: string; tool: Tool; input: object; suggest: boolean; submit?: { review: string | null }; summary: string }): Promise<Outcome> {
    const run = await this.db.tenant(o.me.companyId, (tx) => tx.agent_runs.create({ data: { company_id: o.me.companyId, agent_key: o.agent, trigger_type: o.trigger, summary: o.summary } }));
    const out: Outcome = { run: run.id, text: o.summary, made: [], proposed: [] };
    const job: Job = { me: o.me, agent: o.agent, trigger: { type: o.trigger, id: null }, system: '', messages: [], tools: [o.tool], onlySuggest: () => o.suggest, submit: () => o.submit };
    let error: string | null = null;
    try { const r = await this.inside.visit(o.me, (call) => this.use(job, { me: o.me, call, scope: {} }, run.id, out, { id: '', name: o.tool.name, input: o.input })); if ('is_error' in r && r.is_error) error = String((r as { content: unknown }).content).slice(0, 500); } catch (e) { this.log.error((e as Error).stack); error = 'Something went wrong'; }
    await this.db.tenant(o.me.companyId, (tx) => tx.agent_runs.update({ where: { id: run.id }, data: { status: error ? 'failed' : 'succeeded', finished_at: new Date(), error } }));
    return out;
  }

  private count(companyId: string, run: string, r: { tokens: { input: number; output: number; cached: number }; cost: number; model: string }) {
    return this.db.tenant(companyId, async (tx) => {
      await tx.agent_runs.update({ where: { id: run }, data: { model: r.model, input_tokens: { increment: r.tokens.input }, output_tokens: { increment: r.tokens.output }, cached_tokens: { increment: r.tokens.cached }, cost: { increment: r.cost.toFixed(6) } } });
      const day = today((await settings(tx)).timezone);
      await tx.$executeRaw`INSERT INTO usage_records (company_id, usage_date, metric, quantity, cost) VALUES (${companyId}::uuid, ${day}::date, 'ai', ${r.tokens.input + r.tokens.output + r.tokens.cached}, ${r.cost.toFixed(6)}::numeric)
        ON CONFLICT (company_id, usage_date, metric) DO UPDATE SET quantity = usage_records.quantity + excluded.quantity, cost = usage_records.cost + excluded.cost`;
    });
  }

  /** A person accepts what was only suggested. It is done with that person's own rights. */
  async accept(me: Ctx, id: string, tools: (a: { run: { trigger_type: string; trigger_id: string | null } }) => Promise<{ tools: Tool[]; scope: Kit['scope'] }>) {
    const a = await this.db.tenant(me.companyId, async (tx) => {
      const n = await tx.agent_actions.updateMany({ where: { id, status: 'proposed' }, data: { status: 'working', decided_by: me.userId, decided_at: new Date() } });
      if (!n.count) throw new ConflictException('Someone already decided this');
      return tx.agent_actions.findUniqueOrThrow({ where: { id }, include: { agent_runs: true } });
    });
    const back = (data: object) => this.db.tenant(me.companyId, (tx) => tx.agent_actions.update({ where: { id }, data }));
    try {
      const { tools: known, scope } = await tools({ run: a.agent_runs });
      const t = known.find((x) => x.name === a.tool);
      if (!t) throw new Refused({ status: 403, body: { message: 'You do not have permission to do this' } });
      const input = t.input.parse(a.arguments);
      const r = await this.inside.visit(me, (call) => t.run({ me, call, scope }, input));
      await back({ status: 'done', title: r.made?.title ?? a.title, link: r.made?.link ?? null });
      return { ok: true, title: r.made?.title ?? a.title, link: r.made?.link ?? null };
    } catch (e) {
      await back({ status: 'proposed', decided_by: null, decided_at: null });
      if (e instanceof Refused) throw new HttpException(e.answer.body ?? { message: e.message }, e.answer.status);
      throw e;
    }
  }
}
