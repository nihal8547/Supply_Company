import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { AiError, DEAREST, SAYS, type Block, type GeminiBlock, type Message, type Reply, type Thought } from './common.js';

const PRICES: Record<string, [number, number, number]> = { 'gemini-4-carbon': [4, 20, 0.2], 'gemini-4-neon': [3, 15, 0.15], 'gemini-helium': [1.5, 7.5, 0.075], 'gemini-3.5-flash-lite': [0.3, 2.5, 0.03] };
interface Part { text?: string; thought?: boolean; thoughtSignature?: string; functionCall?: { id?: string; name?: string; args?: unknown } }
interface Chunk { candidates?: { content?: { parts?: Part[] }; finishReason?: string }[]; promptFeedback?: { blockReason?: string }; usageMetadata?: { promptTokenCount?: number; cachedContentTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; toolUsePromptTokenCount?: number }; modelVersion?: string; error?: { code?: number; message?: string } }

/** Gemini knows a part of JSON Schema. The rest is checked on our side anyway, when the tool is used. */
const KNOWN = new Set(['type', 'format', 'description', 'enum', 'items', 'minItems', 'maxItems', 'minimum', 'maximum', 'anyOf', 'properties', 'additionalProperties', 'required']);
export function schema(s: any): any {
  if (Array.isArray(s)) return s.map(schema);
  if (!s || typeof s !== 'object') return s;
  return Object.fromEntries(Object.entries(s).filter(([k]) => KNOWN.has(k)).map(([k, v]) => [k, k === 'properties' ? Object.fromEntries(Object.entries(v as object).map(([n, x]) => [n, schema(x)])) : k === 'items' || k === 'anyOf' || k === 'additionalProperties' ? schema(v) : v]));
}

function contents(messages: Message[]) {
  const calls = new Map<string, GeminiBlock['calls'][number]>();
  const part = (b: Block | GeminiBlock): object[] => {
    if (b.type === 'gemini') { for (const c of b.calls) calls.set(c.id, c); return b.parts; }
    if (b.type === 'text') return [{ text: b.text }];
    if ((b.type === 'image' || b.type === 'document') && b.source.type === 'base64') return [{ inlineData: { mimeType: b.source.media_type, data: b.source.data } }];
    if (b.type === 'tool_result') {
      const c = calls.get(b.tool_use_id);
      if (c) return [{ functionResponse: { ...(c.given && { id: c.id }), name: c.name, response: { [b.is_error ? 'error' : 'result']: b.content } } }];
    }
    throw new Error(`Gemini cannot be given a ${b.type}`);
  };
  return messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: typeof m.content === 'string' ? [{ text: m.content }] : (m.content as (Block | GeminiBlock)[]).flatMap(part) }));
}

/** The words of the service, turned into what a person can do something with. */
function trouble(status: number, said: string, model: string): AiError {
  const key = (problem: string) => new AiError(SAYS.key, 'key', problem);
  if (status === 401 || /API[ _]key (not valid|expired|not found)|API_KEY_INVALID/i.test(said)) return key('The AI service does not accept this key');
  if (/billing|credits? (are|is) depleted|prepay/i.test(said) && status !== 404) return key('The account of this key has no credit left. Look at Billing in aistudio.google.com.');
  if (status === 403 || status === 404) return key(`This key may not use ${model}`);
  if (status === 429) return new AiError(SAYS.busy, 'service', 'The limit of this key is reached for now. A key without billing has a very low limit.');
  if (status >= 500) return new AiError(SAYS.broken, 'service', `The AI service answered with an error (${status})`);
  return Object.assign(new AiError(SAYS.refused, undefined, `The AI service answered with an error (${status})`), { cause: new Error(`Gemini ${status}: ${said.slice(0, 500)}`) });
}

async function open(key: string, model: string, body: string, signal: AbortSignal, again: number): Promise<Response> {
  for (let i = 0; ; i++) {
    // The key goes in a header and never in the address, because addresses end up in logs.
    const r = await fetch(`${(config.geminiUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '')}/v1beta/models/${model}:streamGenerateContent?alt=sse`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body, signal }).catch((e: Error) => { if (signal.aborted) throw new AiError(SAYS.slow); return e; });
    if (r instanceof Error) { if (i < again) { await rest(i); continue; } throw new AiError(SAYS.away, 'service', 'The AI service cannot be reached from this server'); }
    if (r.ok && r.body) return r;
    const raw = await r.text().catch(() => '');
    if (i < again && (r.status === 429 || r.status >= 500)) { await rest(i); continue; }
    let said = raw; try { const e = JSON.parse(raw); said = `${(Array.isArray(e) ? e[0] : e).error.message} ${JSON.stringify((Array.isArray(e) ? e[0] : e).error.details ?? '')}`; } catch { /* not JSON */ }
    throw trouble(r.status, said, model);
  }
}
const rest = (i: number) => new Promise((r) => setTimeout(r, 700 * 2 ** i + Math.random() * 300));

async function* chunks(r: Response): AsyncGenerator<Chunk> {
  let left = '';
  const text = new TextDecoder();
  for await (const bytes of r.body as unknown as AsyncIterable<Uint8Array>) {
    left += text.decode(bytes, { stream: true });
    const lines = left.split(/\r?\n/);
    left = lines.pop()!;
    for (const l of lines) if (l.startsWith('data:')) yield JSON.parse(l.slice(5));
  }
  if (left.startsWith('data:')) yield JSON.parse(left.slice(5));
}

const STOP: Record<string, string> = { STOP: 'end_turn', MAX_TOKENS: 'max_tokens', MALFORMED_FUNCTION_CALL: 'schema_enforcement_failed', UNEXPECTED_TOOL_CALL: 'schema_enforcement_failed', TOO_MANY_TOOL_CALLS: 'schema_enforcement_failed', MALFORMED_RESPONSE: 'schema_enforcement_failed', MISSING_THOUGHT_SIGNATURE: 'schema_enforcement_failed' };

export async function gemini(o: Omit<Thought, 'setup' | 'work'> & { key: string; model: string; again?: number; most?: number }): Promise<Reply> {
  const signal = AbortSignal.any([o.signal, AbortSignal.timeout(120_000)]);
  const body = JSON.stringify({
    ...(o.system && { systemInstruction: { parts: [{ text: o.system }] } }), contents: contents(o.messages),
    ...(o.tools.length > 0 && { tools: [{ functionDeclarations: o.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: schema(t.input_schema) })) }], ...(o.last && { toolConfig: { functionCallingConfig: { mode: 'NONE' } } }) }),
    // Thinking counts as written text here, so there is more room than an answer needs.
    generationConfig: { maxOutputTokens: o.most ?? 32_768, thinkingConfig: { thinkingLevel: o.effort } },
  });
  const r = await open(o.key, o.model, body, signal, o.again ?? 1);
  const parts: Part[] = [];
  const [told, calls]: [GeminiBlock['calls'], Reply['calls']] = [[], []];
  let [text, finish, blocked]: [string, string | undefined, string | undefined] = ['', undefined, undefined];
  let u: Chunk['usageMetadata'];
  try {
    for await (const c of chunks(r)) {
      if (c.error) throw trouble(c.error.code ?? 500, c.error.message ?? '', o.model);
      u = c.usageMetadata ?? u; blocked = c.promptFeedback?.blockReason ?? blocked; finish = c.candidates?.[0]?.finishReason ?? finish;
      for (const p of c.candidates?.[0]?.content?.parts ?? []) {
        if (p.functionCall) {
          const id = p.functionCall.id ?? `call_${randomUUID()}`; const name = p.functionCall.name ?? '';
          told.push({ id, name, given: !!p.functionCall.id }); calls.push({ id, name, input: p.functionCall.args ?? {} });
        } else if (p.text && !p.thought) { text += p.text; o.onText?.(p.text); }
        const last = parts.at(-1);
        // Words come in many small pieces. They are one part, unless a signature belongs to one of them.
        if (last && p.text !== undefined && !p.functionCall && !p.thoughtSignature && last.text !== undefined && !last.functionCall && !last.thoughtSignature && !!p.thought === !!last.thought) last.text += p.text;
        else if (p.functionCall || p.text || p.thoughtSignature) parts.push({ ...p });
      }
    }
  } catch (e) {
    if (e instanceof AiError) throw e;
    if (signal.aborted) throw new AiError(SAYS.slow);
    throw new AiError(SAYS.away, 'service', 'The AI service gave an answer that cannot be read');
  }
  if (!finish && !blocked) throw new AiError(SAYS.broken, 'service', 'The AI service gave an answer that cannot be read');
  const said = blocked ? 'refusal' : (STOP[finish!] ?? 'refusal');
  const [read, write, cached] = PRICES[o.model] ?? DEAREST;
  const kept = u?.cachedContentTokenCount ?? 0;
  const fresh = Math.max(0, (u?.promptTokenCount ?? 0) + (u?.toolUsePromptTokenCount ?? 0) - kept);
  const out = (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0);
  return {
    content: [{ type: 'gemini', parts, calls: told } satisfies GeminiBlock as unknown as Block], text: text.trim(), calls, stop: said === 'end_turn' && calls.length ? 'tool_use' : said, model: o.model,
    tokens: { input: fresh, output: out, cached: kept },
    // Gemini 4 takes a quarter more for what it puts into its cache, and does not say how much that was. Counted in full, so never too little.
    cost: (fresh * read * (o.model.startsWith('gemini-4-') ? 1.25 : 1) + out * write + kept * cached) / 1e6,
  };
}
