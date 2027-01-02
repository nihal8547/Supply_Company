import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { tryKey } from '../ai/provider.js';
import { AiSettings, aiSetup, lock, MODELS } from '../ai/setup.js';
import { PlatformAdmin, Who, type Identity } from '../auth/context.js';
import { optionalText, Zod } from '../common/http.js';
import { unseal } from '../common/secret.js';
import { config } from '../config.js';
import { Db } from '../db.js';
import { noted } from './log.js';

const secret = z.string().trim().min(8, 'Too short for a key').max(500).regex(/^[\x21-\x7e]+$/, 'Copy the key again: it has a space or a letter that keys do not have');
const input = z.strictObject({
  is_on: z.boolean(), /** Left out: the stored key stays. */ api_key: secret.nullish(), ask_model: z.enum(MODELS).nullable(), agent_model: z.enum(MODELS).nullable(),
  speech_url: z.url({ protocol: /^https?$/, error: 'Use an address like https://speech.example.com' }).max(300).nullish().transform((v) => v || null), speech_key: secret.nullish(), speech_model: optionalText(100),
});

/** The AI for the whole platform. Keys go in here and never come out: the page gets only their last four characters. */
@PlatformAdmin()
@Controller('platform/ai')
export class PlatformAiController {
  constructor(private readonly db: Db, private readonly settings: AiSettings) {}

  @Get()
  async one() {
    const [r, used] = await this.db.platform(async (tx) => {
      const d = new Date();
      const sum = await tx.usage_records.aggregate({ where: { metric: 'ai', usage_date: { gte: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)) } }, _sum: { cost: true } });
      const companies = await tx.usage_records.groupBy({ by: ['company_id'], where: { metric: 'ai', usage_date: { gte: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)) } } });
      return [await tx.platform_ai.findUnique({ where: { id: 1 } }), { cost: sum._sum.cost ?? '0', companies: companies.length }] as const;
    });
    const s = aiSetup();
    return {
      is_on: r?.is_on ?? true, key_from: s.from, key_end: r?.api_key ? r.api_key_end : null, key_unreadable: !!r?.api_key && !unseal(r.api_key),
      ask_model: r?.ask_model ?? null, agent_model: r?.agent_model ?? null, models: MODELS, standard_model: config.aiModel || MODELS[0],
      speech_url: r?.speech_url ?? null, speech_key_end: r?.speech_key_end ?? null, speech_model: r?.speech_model ?? null, speech_on_server: !!config.speechUrl,
      checked_at: r?.checked_at ?? null, problem: r?.problem ?? null, used,
    };
  }

  @Put()
  async save(@Who() who: Identity, @Body(new Zod(input)) b: z.output<typeof input>) {
    const old = await this.db.platform((tx) => tx.platform_ai.findUnique({ where: { id: 1 } }));
    const { api_key, speech_key, ...rest } = b;
    // A wrong key would stop the AI of every company, so it is tried before it takes the place of the one that works.
    if (api_key) {
      const problem = await tryKey(api_key, b.ask_model ?? (config.aiModel || MODELS[0]));
      if (problem) throw new BadRequestException({ message: `${problem}. Nothing was changed.`, fields: [{ field: 'api_key', message: problem }] });
    }
    const moved = (old?.speech_url ?? null) !== b.speech_url;
    const data = {
      ...rest, updated_at: new Date(), ...(api_key && { api_key: lock(api_key).sealed, api_key_end: lock(api_key).end, checked_at: new Date(), problem: null }),
      // The stored key belongs to the old address.
      ...(speech_key && b.speech_url ? { speech_key: lock(speech_key).sealed, speech_key_end: lock(speech_key).end } : moved ? { speech_key: null, speech_key_end: null } : {}),
    };
    const did = [api_key && `new key ending in ${api_key.slice(-4)}`, (old?.is_on ?? true) !== b.is_on && (b.is_on ? 'switched on' : 'switched off for every company'), (old?.ask_model ?? null) !== b.ask_model && `Ask uses ${b.ask_model ?? 'the standard model'}`, (old?.agent_model ?? null) !== b.agent_model && `agents use ${b.agent_model ?? 'the standard model'}`, (moved || speech_key) && 'speech server changed'].filter(Boolean);
    await this.db.platform(async (tx) => {
      await tx.platform_ai.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
      if (did.length) await noted(tx, who, 'update', null, `AI setup: ${did.join(', ')}`);
    });
    await this.settings.load();
    return { ok: true };
  }

  /** One short question to each model in use, with the key that is in use now. */
  @Post('test') @HttpCode(200)
  async test() {
    const s = aiSetup();
    if (!s.key) throw new ConflictException('Enter a key first');
    let problem: string | null = null;
    for (const m of new Set([s.askModel, s.agentModel])) problem ??= await tryKey(s.key, m);
    const at = { checked_at: new Date(), problem };
    await this.db.platform((tx) => tx.platform_ai.upsert({ where: { id: 1 }, create: { id: 1, ...at }, update: at }));
    return { ok: !problem, problem };
  }

  @Delete('key')
  async remove(@Who() who: Identity) {
    await this.db.platform(async (tx) => {
      await tx.platform_ai.updateMany({ data: { api_key: null, api_key_end: null, checked_at: null, problem: null, updated_at: new Date() } });
      await noted(tx, who, 'delete', null, 'AI setup: removed the key');
    });
    await this.settings.load();
    return { ok: true };
  }
}
