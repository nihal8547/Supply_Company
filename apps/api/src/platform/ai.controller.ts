import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { tryKey } from '../ai/provider.js';
import { AiSettings, aiSetup, keyOf, lock, MODELS, PROVIDERS, spent, standard, type Provider } from '../ai/setup.js';
import { PlatformAdmin, Who, type Identity } from '../auth/context.js';
import { optionalText, Zod } from '../common/http.js';
import { RateLimiter } from '../common/rate-limit.js';
import { unseal } from '../common/secret.js';
import { config } from '../config.js';
import { Db } from '../db.js';
import { noted } from './log.js';

const NAME: Record<Provider, string> = { anthropic: 'Claude', gemini: 'Gemini' };
const secret = z.string().trim().min(8, 'Too short for a key').max(500).regex(/^[\x21-\x7e]+$/, 'Copy the key again: it has a space or a letter that keys do not have');
const model = z.string().max(60).nullable();
const input = z.strictObject({
  is_on: z.boolean(), provider: z.enum(PROVIDERS).default('anthropic'), /** Left out: the stored key stays. */ api_key: secret.nullish(), gemini_key: secret.nullish(), ask_model: model, agent_model: model,
  speech_url: z.url({ protocol: /^https?$/, error: 'Use an address like https://speech.example.com' }).max(300).nullish().transform((v) => v || null), speech_key: secret.nullish(), speech_model: optionalText(100),
  day_limit: z.number().min(0.5).max(100_000).multipleOf(0.01).optional(), month_limit: z.number().min(0.5).max(1_000_000).multipleOf(0.01).optional(), company_calls: z.int().min(1).max(1_000_000).optional(), person_questions: z.int().min(1).max(10_000).optional(), chat_reads: z.int().min(1).max(1_000).optional(),
}).superRefine((b, c) => { for (const k of ['ask_model', 'agent_model'] as const) if (b[k] && !MODELS[b.provider].includes(b[k])) c.addIssue({ code: 'custom', path: [k], message: `${NAME[b.provider]} has no such model` }); });
const FIELD = { anthropic: 'api_key', gemini: 'gemini_key' } as const;
const LIMIT = { day_limit: (v: number) => `at most $${v} a day`, month_limit: (v: number) => `at most $${v} a month`, company_calls: (v: number) => `${v} calls a day for a company`, person_questions: (v: number) => `${v} questions a day for a person`, chat_reads: (v: number) => `${v} readings a day of a chat` };
/** Keys of the two services are easily mixed up, and then the error of the service says little. */
const mixed = (p: Provider, key: string) => (p === 'gemini' ? key.startsWith('sk-') && 'This is not a Gemini key' : /^(AIza|AQ\.)/.test(key) && 'This is a Gemini key. Enter it under Gemini');

/** The AI for the whole platform. Keys go in here and never come out: the page gets only their last four characters. */
@PlatformAdmin()
@Controller('platform/ai')
export class PlatformAiController {
  constructor(private readonly db: Db, private readonly settings: AiSettings, private readonly limiter: RateLimiter) {}

  @Get()
  async one() {
    const [r, used, most] = await this.db.platform(async (tx) => {
      const today = await spent(tx);
      const from = new Date(); from.setUTCDate(1); from.setUTCHours(0, 0, 0, 0);
      const companies = await tx.ai_use.groupBy({ by: ['company_id'], where: { day: { gte: from }, cost: { gt: 0 } } });
      const top = await tx.ai_use.findMany({ where: { day: new Date(new Date().toISOString().slice(0, 10)) }, orderBy: [{ calls: 'desc' }], take: 5, select: { calls: true, stopped: true, cost: true, companies: { select: { id: true, name: true } } } });
      return [await tx.platform_ai.findUnique({ where: { id: 1 } }), { cost: today.month, today: today.day, calls: today.calls, stopped: today.stopped, companies: companies.length }, top] as const;
    });
    const s = aiSetup();
    const key = (p: Provider, sealed?: string | null, end?: string | null) => ({ from: keyOf(r, p).from, end: sealed ? end : null, unreadable: !!sealed && !unseal(sealed) });
    const keys = { anthropic: key('anthropic', r?.api_key, r?.api_key_end), gemini: key('gemini', r?.gemini_key, r?.gemini_key_end) };
    return {
      is_on: s.on, provider: s.provider, keys, key_from: keys[s.provider].from, key_end: keys[s.provider].end, key_unreadable: keys[s.provider].unreadable,
      ask_model: r?.ask_model ?? null, agent_model: r?.agent_model ?? null, models: MODELS, standard_models: { anthropic: standard('anthropic'), gemini: standard('gemini') },
      speech_url: r?.speech_url ?? null, speech_key_end: r?.speech_key_end ?? null, speech_model: r?.speech_model ?? null, speech_on_server: !!config.speechUrl,
      checked_at: r?.checked_at ?? null, problem: r?.problem ?? null, paused_until: s.pausedUntil > Date.now() ? new Date(s.pausedUntil) : null, limits: s.limits,
      over: used.cost >= s.limits.month ? 'month' : used.today >= s.limits.day ? 'day' : null, used, most: most.map(({ companies, ...m }) => ({ ...companies, ...m })),
    };
  }

  @Put()
  async save(@Who() who: Identity, @Body(new Zod(input)) b: z.output<typeof input>) {
    const old = await this.db.platform((tx) => tx.platform_ai.findUnique({ where: { id: 1 } }));
    const { api_key, gemini_key, speech_key, ...rest } = b;
    const fresh = { anthropic: api_key, gemini: gemini_key };
    const switched = (old?.provider ?? 'anthropic') !== b.provider;
    const refuse = (p: Provider, problem: string) => new BadRequestException({ message: `${problem}. Nothing was changed.`, fields: [{ field: FIELD[p], message: problem }] });
    if (b.provider === 'gemini' && !gemini_key && !keyOf(old, 'gemini').key) throw refuse('gemini', 'Enter a Gemini key first');
    // A wrong key would stop the AI of every company, so it is tried before it takes the place of the one that works.
    for (const p of PROVIDERS) {
      const key = fresh[p] ?? (switched && p === b.provider ? keyOf(old, p).key : '');
      if (!key) continue;
      const mix = mixed(p, key); if (mix) throw refuse(p, mix);
      await this.tries();
      const problem = await tryKey(p, key, (p === b.provider && b.ask_model) || standard(p));
      if (problem) throw refuse(p, problem);
    }
    const moved = (old?.speech_url ?? null) !== b.speech_url;
    const now = { checked_at: new Date(), problem: null, paused_until: null };
    const data = {
      ...rest, updated_at: new Date(), ...(api_key && { api_key: lock(api_key).sealed, api_key_end: lock(api_key).end }), ...(gemini_key && { gemini_key: lock(gemini_key).sealed, gemini_key_end: lock(gemini_key).end }),
      ...((fresh[b.provider] || (switched && keyOf(old, b.provider).key)) ? now : switched ? { ...now, checked_at: null } : {}),
      // The stored key belongs to the old address.
      ...(speech_key && b.speech_url ? { speech_key: lock(speech_key).sealed, speech_key_end: lock(speech_key).end } : moved ? { speech_key: null, speech_key_end: null } : {}),
    };
    const before = aiSetup().limits;
    const was = { day_limit: before.day, month_limit: before.month, company_calls: before.company, person_questions: before.person, chat_reads: before.chat };
    const did = [switched && `every company now works with ${NAME[b.provider]}`, api_key && `new key ending in ${api_key.slice(-4)}`, gemini_key && `new Gemini key ending in ${gemini_key.slice(-4)}`, (old?.is_on ?? true) !== b.is_on && (b.is_on ? 'switched on' : 'switched off for every company'), (old?.ask_model ?? null) !== b.ask_model && `Ask uses ${b.ask_model ?? 'the standard model'}`, (old?.agent_model ?? null) !== b.agent_model && `agents use ${b.agent_model ?? 'the standard model'}`,
      ...(Object.keys(LIMIT) as (keyof typeof LIMIT)[]).map((k) => b[k] !== undefined && b[k] !== was[k] && LIMIT[k](b[k])), (moved || speech_key) && 'speech server changed'].filter(Boolean);
    await this.db.platform(async (tx) => {
      await tx.platform_ai.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
      if (did.length) await noted(tx, who, 'update', null, `AI setup: ${did.join(', ')}`);
    });
    await this.settings.load();
    return { ok: true };
  }
  /** Each try is a call with a key, so it has a limit too. */
  private tries() { return this.limiter.hit('ai-key-tries', 30, 3600, 'Too many tests. Try again in an hour.'); }

  /** One short question to each model in use, with the key that is in use now. */
  @Post('test') @HttpCode(200)
  async test() {
    const s = aiSetup();
    if (!s.key) throw new ConflictException('Enter a key first');
    await this.tries();
    let problem: string | null = null;
    for (const m of new Set([s.askModel, s.agentModel])) problem ??= await tryKey(s.provider, s.key, m);
    const at = { checked_at: new Date(), problem, ...(!problem && { paused_until: null }) };
    await this.db.platform((tx) => tx.platform_ai.upsert({ where: { id: 1 }, create: { id: 1, ...at }, update: at }));
    await this.settings.load();
    return { ok: !problem, problem };
  }

  @Delete('key')
  async remove(@Who() who: Identity, @Query(new Zod(z.strictObject({ provider: z.enum(PROVIDERS).default('anthropic') }))) q: { provider: Provider }) {
    await this.db.platform(async (tx) => {
      const inUse = aiSetup().provider === q.provider;
      await tx.platform_ai.updateMany({ data: { ...(q.provider === 'gemini' ? { gemini_key: null, gemini_key_end: null } : { api_key: null, api_key_end: null }), ...(inUse && { checked_at: null, problem: null, paused_until: null }), updated_at: new Date() } });
      await noted(tx, who, 'delete', null, `AI setup: removed the ${NAME[q.provider]} key`);
    });
    await this.settings.load();
    return { ok: true };
  }
}
