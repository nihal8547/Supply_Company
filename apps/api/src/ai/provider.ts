import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { aiSetup } from './setup.js';

export type Block = Anthropic.Beta.BetaContentBlockParam;
export type Message = Anthropic.Beta.BetaMessageParam;
export interface ToolSpec { name: string; description: string; input_schema: object }
export interface ToolCall { id: string; name: string; input: unknown }
export interface Reply { /** Goes back into the conversation exactly as it is. */ content: Block[]; text: string; calls: ToolCall[]; stop: string; tokens: { input: number; output: number; cached: number }; cost: number; model: string }
/** What went wrong, in words for the person on the screen. */
export class AiError extends Error {}

/** US dollars for a million tokens: read, written, and read again from the cache. An unknown model counts as the dearest one. */
const PRICES: Record<string, [number, number, number]> = { 'claude-opus-5-6': [4, 20, 0.2], 'claude-sonnet-5-6': [2, 10, 0.1] };
const DEAREST: [number, number, number] = [8, 40, 0.4];

let client: { key: string; api: Anthropic } | undefined;
const connect = (key: string) => (client?.key === key ? client : (client = { key, api: new Anthropic({ apiKey: key, baseURL: config.aiUrl || undefined, maxRetries: 2, timeout: 120_000 }) })).api;
export const aiReady = () => aiSetup().on && !!aiSetup().key;

/** Asks one word of a model, to know whether the key works. Null when it does, or what is wrong, for the platform admin. */
export async function tryKey(key: string, model: string): Promise<string | null> {
  try {
    await new Anthropic({ apiKey: key, baseURL: config.aiUrl || undefined, maxRetries: 0, timeout: 30_000 }).beta.messages.stream({ model, max_tokens: 1000, output_config: { effort: 'low' }, messages: [{ role: 'user', content: 'Answer with the word OK.' }] }).finalMessage();
    return null;
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return 'The AI service does not accept this key';
    if (e instanceof Anthropic.PermissionDeniedError || e instanceof Anthropic.NotFoundError) return `This key may not use ${model}`;
    if (e instanceof Anthropic.APIError && /credit balance|billing/i.test(e.message)) return 'The account of this key has no credit left. Add credit at platform.claude.com.';
    if (e instanceof Anthropic.APIConnectionError) return 'The AI service cannot be reached from this server';
    if (e instanceof Anthropic.APIError) return `The AI service refused the test (${e.status ?? 'no answer'})`;
    return 'The AI service gave an answer that cannot be read';
  }
}

/** The only place that knows which company runs the model. Another provider means another version of this file. */
export async function think(o: { system: string; messages: Message[]; tools: ToolSpec[]; /** Answer now, without another tool. */ last?: boolean; effort: 'low' | 'medium' | 'high'; signal: AbortSignal; /** For a person who asks, or for the agents. */ work: 'ask' | 'agent'; onText?: (text: string) => void }): Promise<Reply> {
  const { key, askModel, agentModel } = aiSetup();
  if (!aiReady()) throw new AiError('The AI is not set up yet');
  let m: Anthropic.Beta.BetaMessage;
  try {
    const stream = connect(key).beta.messages.stream({
      model: o.work === 'ask' ? askModel : agentModel, max_tokens: 16_000, output_config: { effort: o.effort }, cache_control: { type: 'ephemeral' },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      system: [{ type: 'text', text: o.system, cache_control: { type: 'ephemeral' } }], messages: o.messages,
      ...(o.tools.length > 0 && { tools: o.tools as Anthropic.Beta.BetaTool[], ...(o.last && { tool_choice: { type: 'none' as const } }) }),
    }, { signal: o.signal });
    if (o.onText) stream.on('text', o.onText);
    m = await stream.finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.APIUserAbortError) throw new AiError('This took too long. Ask for a smaller part.');
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new AiError('The AI service did not accept the key of this platform');
    if (e instanceof Anthropic.RateLimitError) throw new AiError('The AI service is busy. Try again in a minute.');
    if (e instanceof Anthropic.APIConnectionError) throw new AiError('The AI service cannot be reached. Try again in a minute.');
    if (e instanceof Anthropic.APIError) throw Object.assign(new AiError(Number(e.status) >= 500 ? 'The AI service has a problem. Try again in a minute.' : 'The AI service refused the request'), { cause: e });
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
