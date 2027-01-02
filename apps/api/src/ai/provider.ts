import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { AiError, DEAREST, SAYS, type Block, type Reply, type Thought } from './common.js';
import { gemini } from './gemini.js';
import { aiSetup, type Provider } from './setup.js';

export { AiError, type Block, type Message, type Reply } from './common.js';

const PRICES: Record<string, [number, number, number]> = { 'claude-opus-5-6': [4, 20, 0.2], 'claude-sonnet-5-6': [2, 10, 0.1] };

let client: { key: string; api: Anthropic } | undefined;
const connect = (key: string) => (client?.key === key ? client : (client = { key, api: new Anthropic({ apiKey: key, baseURL: config.aiUrl || undefined, maxRetries: 2, timeout: 120_000 }) })).api;
export const aiReady = () => aiSetup().on && !!aiSetup().key;

/** Why the service does not work with this key, for the platform admin. */
function wrong(e: InstanceType<typeof Anthropic.APIError>, model: string): string | null {
  if (e instanceof Anthropic.AuthenticationError) return 'The AI service does not accept this key';
  if (/credit balance|billing/i.test(e.message)) return 'The account of this key has no credit left. Add credit at platform.claude.com.';
  if (e instanceof Anthropic.PermissionDeniedError || e instanceof Anthropic.NotFoundError) return `This key may not use ${model}`;
  return null;
}

/** Asks one word of a model, to know whether the key works. Null when it does, or what is wrong, for the platform admin. */
export async function tryKey(provider: Provider, key: string, model: string): Promise<string | null> {
  const question = [{ role: 'user' as const, content: 'Answer with the word OK.' }];
  try {
    if (provider === 'gemini') await gemini({ key, model, system: '', messages: question, tools: [], effort: 'low', signal: AbortSignal.timeout(30_000), again: 0, most: 1000 });
    else await new Anthropic({ apiKey: key, baseURL: config.aiUrl || undefined, maxRetries: 0, timeout: 30_000 }).beta.messages.stream({ model, max_tokens: 1000, output_config: { effort: 'low' }, messages: question }).finalMessage();
    return null;
  } catch (e) {
    if (e instanceof AiError) return e.problem ?? 'The AI service cannot be reached from this server';
    if (e instanceof Anthropic.APIConnectionError) return 'The AI service cannot be reached from this server';
    if (e instanceof Anthropic.APIError) return wrong(e, model) ?? `The AI service refused the test (${e.status ?? 'no answer'})`;
    return 'The AI service gave an answer that cannot be read';
  }
}

/** The only place that knows which company runs the model. */
export async function think(o: Thought): Promise<Reply> {
  const { key, askModel, agentModel, provider } = o.setup;
  const model = o.work === 'ask' ? askModel : agentModel;
  if (provider === 'gemini') return gemini({ ...o, key, model });
  let m: Anthropic.Beta.BetaMessage;
  try {
    const stream = connect(key).beta.messages.stream({
      model, max_tokens: 16_000, output_config: { effort: o.effort }, cache_control: { type: 'ephemeral' },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      system: [{ type: 'text', text: o.system, cache_control: { type: 'ephemeral' } }], messages: o.messages,
      ...(o.tools.length > 0 && { tools: o.tools as Anthropic.Beta.BetaTool[], ...(o.last && { tool_choice: { type: 'none' as const } }) }),
    }, { signal: o.signal });
    if (o.onText) stream.on('text', o.onText);
    m = await stream.finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.APIUserAbortError) throw new AiError(SAYS.slow);
    if (e instanceof Anthropic.APIConnectionError) throw new AiError(SAYS.away, 'service');
    if (e instanceof Anthropic.APIError) {
      const problem = wrong(e, model);
      if (problem) throw new AiError(SAYS.key, 'key', problem);
      if (e instanceof Anthropic.RateLimitError) throw new AiError(SAYS.busy, 'service');
      if (Number(e.status) >= 500) throw Object.assign(new AiError(SAYS.broken, 'service'), { cause: e });
      throw Object.assign(new AiError(SAYS.refused), { cause: e });
    }
    throw e;
  }
  // When another model took over halfway, what the first one had begun does not count.
  const switched = m.content.findLastIndex((b) => b.type === 'fallback');
  const content = m.content.filter((b, i) => i >= switched || b.type === 'text') as Block[];
  const u = m.usage;
  const [read, write, cached] = PRICES[m.model] ?? DEAREST;
  const fresh = u.input_tokens + (u.cache_creation_input_tokens ?? 0) * 1.25;
  return {
    content, stop: m.stop_reason ?? 'end_turn', model: m.model, text: content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim(),
    calls: content.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, name: b.name, input: b.input }] : [])),
    tokens: { input: u.input_tokens + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens, cached: u.cache_read_input_tokens ?? 0 },
    cost: (fresh * read + u.output_tokens * write + (u.cache_read_input_tokens ?? 0) * cached) / 1e6,
  };
}
