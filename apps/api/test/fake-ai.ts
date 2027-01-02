import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Said = { text: string } | { use: string; input: object };
export interface Turn { say: Said[]; stop?: string; status?: number; message?: string }
/** Speaks like the AI service, with answers written by the test. It shows what our side sent, and how it handles each kind of answer. */
export async function fakeAi() {
  const seen: any[] = [];
  /** The key each request came with. */
  const keys: string[] = [];
  let play: (body: any, results: any[]) => Turn | Promise<Turn> = () => ({ say: [{ text: 'Hello' }] });
  let n = 0;
  /** The same play, told the way Gemini tells it. It is as strict about the conversation as the real one. */
  async function speakGemini(res: any, key: string, model: string, g: any) {
    keys.push(key);
    const bad = (why: string) => void res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: 400, message: why, status: 'INVALID_ARGUMENT' } }));
    let open: any[] = [];
    for (const c of g.contents) {
      const answers = c.parts.filter((p: any) => p.functionResponse).map((p: any) => p.functionResponse);
      if (open.length || answers.length) { if (answers.length !== open.length || answers.some((a: any, i: number) => a.name !== open[i].name || a.id !== open[i].id || typeof a.response !== 'object')) return bad('function response parts do not match the function call parts'); }
      open = c.parts.filter((p: any) => p.functionCall).map((p: any) => p.functionCall);
      if (open.length && !/^sig/.test(c.parts.find((p: any) => p.functionCall).thoughtSignature ?? '')) return bad('Function call is missing a thought_signature');
      if (open.length && c.role !== 'model') return bad('function call from the user');
    }
    for (const d of g.tools?.[0].functionDeclarations ?? []) { const k = /"(\$schema|propertyNames|pattern|maxLength|minLength|default)":/.exec(JSON.stringify(d.parametersJsonSchema).replace(/"properties":\{/g, '')); if (k && !d.parametersJsonSchema.properties?.[k[1]!]) return bad(`Unknown name ${k[1]}`); }
    const block = (p: any) => p.inlineData ? { type: p.inlineData.mimeType === 'application/pdf' ? 'document' : 'image', source: p.inlineData } : p.functionResponse ? { type: 'tool_result', content: p.functionResponse.response.result ?? p.functionResponse.response.error, ...(p.functionResponse.response.error !== undefined && { is_error: true }) } : p.functionCall ? { type: 'tool_use', name: p.functionCall.name, input: p.functionCall.args } : { type: 'text', text: p.text };
    const body = { model, gemini: g, system: [{ text: g.systemInstruction?.parts[0].text }], output_config: { effort: g.generationConfig.thinkingConfig.thinkingLevel }, tools: g.tools?.[0].functionDeclarations, ...(g.toolConfig && { tool_choice: { type: g.toolConfig.functionCallingConfig.mode.toLowerCase() } }), messages: g.contents.map((c: any) => ({ role: c.role === 'model' ? 'assistant' : 'user', content: c.parts.map(block) })) };
    seen.push(body);
    const t = await play(body, body.messages.at(-1).content.filter((x: any) => x.type === 'tool_result'));
    if (t.status) return void res.writeHead(t.status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: t.status, message: t.message ?? 'secret detail' } }));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (parts: object[], more: object = {}) => res.write(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, ...more }], usageMetadata: { promptTokenCount: 3000, cachedContentTokenCount: 2000, candidatesTokenCount: 400, thoughtsTokenCount: 100 }, modelVersion: model })}\r\n\r\n`);
    let signed = false;
    t.say.forEach((s, i) => { if ('use' in s) { send([{ functionCall: { ...(i % 2 === 0 && { id: `fc${++n}` }), name: s.use, args: s.input }, ...(!signed && { thoughtSignature: `sig${n}` }) }]); signed = true; } else for (const part of s.text.match(/.{1,12}/gs) ?? []) send([{ text: part }]); });
    send([{ text: '', ...(!signed && { thoughtSignature: 'sigend' }) }], { finishReason: t.stop ?? 'STOP' });
    res.end();
  }
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d)).on('end', async () => {
      const google = /^\/v1beta\/models\/([\w.-]+):streamGenerateContent\?alt=sse$/.exec(req.url ?? '');
      if (google) return void speakGemini(res, String(req.headers['x-goog-api-key']), google[1]!, JSON.parse(raw));
      const body = JSON.parse(raw);
      seen.push(body); keys.push(String(req.headers['x-api-key'] ?? req.headers.authorization).replace('Bearer ', ''));
      const last = body.messages.at(-1).content;
      const t = await play(body, Array.isArray(last) ? last.filter((x: any) => x.type === 'tool_result') : []);
      if (t.status) return void res.writeHead(t.status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'x', message: t.message ?? 'secret detail' } }));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (e: any) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      send({ type: 'message_start', message: { id: `msg_${++n}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 2000 } } });
      const blocks = [{ think: true } as any, ...t.say];
      blocks.forEach((s, i) => {
        if (s.think) { send({ type: 'content_block_start', index: i, content_block: { type: 'thinking', thinking: '', signature: '' } }); send({ type: 'content_block_delta', index: i, delta: { type: 'signature_delta', signature: `sig${n}` } }); }
        else if (s.text !== undefined) { send({ type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } }); for (const part of s.text.match(/.{1,12}/gs) ?? []) send({ type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: part } }); }
        else { send({ type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: `toolu_${n}_${i}`, name: s.use, input: {} } }); send({ type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(s.input) } }); }
        send({ type: 'content_block_stop', index: i });
      });
      send({ type: 'message_delta', delta: { stop_reason: t.stop ?? (t.say.some((s) => 'use' in s) ? 'tool_use' : 'end_turn'), stop_sequence: null }, usage: { output_tokens: 500 } });
      send({ type: 'message_stop' });
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, keys, on: (f: typeof play) => { play = f; seen.length = 0; keys.length = 0; }, close: () => server.close() };
}
/** Plays the steps one after the other. A step can look at what the tools answered. */
export const steps = (...list: (Turn | ((results: any[], body: any) => Turn))[]) => { let i = 0; return (body: any, results: any[]): Turn => { const s = list[Math.min(i++, list.length - 1)]!; return typeof s === 'function' ? s(results, body) : s; }; };
export const use = (name: string, input: object): Turn => ({ say: [{ use: name, input }] });
export const say = (text: string): Turn => ({ say: [{ text }] });
export const read = (r: any) => JSON.parse(r.content);
