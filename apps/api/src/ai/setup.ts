import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { seal, unseal } from '../common/secret.js';
import { config } from '../config.js';
import { Db, type Tx } from '../db.js';

export const MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6'] as const;
export interface AiSetup { on: boolean; key: string; /** Who gave the key: the AI page of the platform, or the file of the server. */ from: 'page' | 'server' | null; askModel: string; agentModel: string; speechUrl: string; speechKey: string; speechModel: string }
type Row = NonNullable<Awaited<ReturnType<Tx['platform_ai']['findUnique']>>>;

const build = (r: Row | null): AiSetup => {
  const own = r?.api_key ? unseal(r.api_key) : null;
  const model = config.aiModel || MODELS[0];
  return {
    on: r?.is_on ?? true, key: own ?? config.aiKey, from: own ? 'page' : config.aiKey ? 'server' : null, askModel: r?.ask_model ?? model, agentModel: r?.agent_model ?? model,
    // The key of a speech server goes only to the address it was entered with.
    ...(r?.speech_url ? { speechUrl: r.speech_url, speechKey: (r.speech_key && unseal(r.speech_key)) || '' } : { speechUrl: config.speechUrl, speechKey: config.speechKey }), speechModel: r?.speech_model || config.speechModel || 'whisper-1',
  };
};
let now = build(null);
/** The one AI setup that every company, user and agent works with. No company has its own, and none gets to see it. */
export const aiSetup = () => now;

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
    try { now = build(await this.db.platform((tx) => tx.platform_ai.findUnique({ where: { id: 1 } }))); } catch (e) { this.log.error(`The AI setup could not be read: ${(e as Error).message}`); }
  }
}
export const lock = (key: string) => ({ sealed: seal(key), end: key.slice(-4) });
