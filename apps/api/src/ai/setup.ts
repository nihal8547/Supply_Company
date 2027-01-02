import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { seal, unseal } from '../common/secret.js';
import { config } from '../config.js';
import { Db, type Tx } from '../db.js';

export const PROVIDERS = ['anthropic', 'gemini'] as const;
export type Provider = (typeof PROVIDERS)[number];
/** The first one of each is the standard. */
export const MODELS: Record<Provider, string[]> = { anthropic: ['claude-opus-5-6', 'claude-sonnet-5-6'], gemini: ['gemini-helium', 'gemini-4-carbon', 'gemini-4-neon', 'gemini-3.5-flash-lite'] };
export const standard = (p: Provider) => (p === 'anthropic' && config.aiModel) || MODELS[p][0]!;
export interface Limits { /** US dollars for all companies together. */ day: number; month: number; /** Calls of one company in a day. */ company: number; /** Questions of one person in a day. */ person: number; /** How often the agents read one chat in a day. */ chat: number }
/** The same as in the database, for a platform whose AI page was never saved. */
const LIMITS: Limits = { day: 20, month: 300, company: 600, person: 100, chat: 20 };
export interface AiSetup { on: boolean; provider: Provider; limits: Limits; /** What was wrong at the last call or test. */ problem: string | null; /** Until then nobody calls the service, because it refused the key or did not answer. */ pausedUntil: number; /** Which limit of the whole platform is reached. */ over: 'day' | 'month' | null; key: string; /** Who gave the key: the AI page of the platform, or the file of the server. */ from: 'page' | 'server' | null; askModel: string; agentModel: string; speechUrl: string; speechKey: string; speechModel: string }
type Row = NonNullable<Awaited<ReturnType<Tx['platform_ai']['findUnique']>>>;

/** The key of a service, wherever it comes from. */
export const keyOf = (r: Row | null, p: Provider): Pick<AiSetup, 'key' | 'from'> => {
  const sealed = p === 'gemini' ? r?.gemini_key : r?.api_key;
  const own = sealed ? unseal(sealed) : null;
  const server = p === 'anthropic' ? config.aiKey : '';
  return { key: own ?? server, from: own ? 'page' : server ? 'server' : null };
};
const build = (r: Row | null, spent = { day: 0, month: 0 }): AiSetup => {
  const provider = (r?.provider ?? 'anthropic') as Provider;
  const limits = r ? { day: Number(r.day_limit), month: Number(r.month_limit), company: r.company_calls, person: r.person_questions, chat: r.chat_reads } : LIMITS;
  // A model that is no longer offered does not stop anyone: the standard takes its place.
  const model = (m?: string | null) => (m && MODELS[provider].includes(m) ? m : standard(provider));
  return {
    on: r?.is_on ?? true, provider, limits, problem: r?.problem ?? null, pausedUntil: r?.paused_until?.getTime() ?? 0, over: spent.month >= limits.month ? 'month' : spent.day >= limits.day ? 'day' : null, ...keyOf(r, provider), askModel: model(r?.ask_model), agentModel: model(r?.agent_model),
    // The key of a speech server goes only to the address it was entered with.
    ...(r?.speech_url ? { speechUrl: r.speech_url, speechKey: (r.speech_key && unseal(r.speech_key)) || '' } : { speechUrl: config.speechUrl, speechKey: config.speechKey }), speechModel: r?.speech_model || config.speechModel || 'whisper-1',
  };
};
let now = build(null);
/** The one AI setup that every company, user and agent works with. No company has its own, and none gets to see it. */
export const aiSetup = () => now;
/** Why nobody may call the service right now, whoever asks. */
export const aiHeld = (s = now): string | null => (s.pausedUntil > Date.now() ? 'The AI rests for some minutes, because the AI service has a problem' : s.over ? `The AI reached its limit for this ${s.over}` : null);

/** What all companies used, on a day and in its month. */
export async function spent(tx: Tx): Promise<{ day: number; month: number; calls: number; stopped: number }> {
  const [r] = await tx.$queryRaw<{ day: number; month: number; calls: number; stopped: number }[]>`
    SELECT coalesce(sum(cost) FILTER (WHERE day = d.today), 0)::float8 AS day, coalesce(sum(cost), 0)::float8 AS month, coalesce(sum(calls) FILTER (WHERE day = d.today), 0)::int AS calls, coalesce(sum(stopped) FILTER (WHERE day = d.today), 0)::int AS stopped
    FROM (SELECT (now() AT TIME ZONE 'UTC')::date AS today) d LEFT JOIN ai_use u ON u.day >= date_trunc('month', d.today)::date AND u.day <= d.today`;
  return r!;
}

/** Keeps the setup at hand. A change on one server reaches the others within ten seconds. */
@Injectable()
export class AiSettings implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Ai');
  private timer?: NodeJS.Timeout;
  constructor(private readonly db: Db) {}
  async onModuleInit() {
    await this.load();
    this.timer = setInterval(() => void this.load(), 10_000).unref();
  }
  onModuleDestroy() { clearInterval(this.timer); }
  async load() {
    try { now = await this.db.platform(async (tx) => build(await tx.platform_ai.findUnique({ where: { id: 1 } }), await spent(tx))); } catch (e) { this.log.error(`The AI setup could not be read: ${(e as Error).message}`); }
  }
}
export const lock = (key: string) => ({ sealed: seal(key), end: key.slice(-4) });
