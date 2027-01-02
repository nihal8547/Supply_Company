import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Said = { text: string } | { use: string; input: object };
export interface Turn { say: Said[]; stop?: string; status?: number }
/** Speaks like the AI service, with answers written by the test. It shows what our side sent, and how it handles each kind of answer. */
export async function fakeAi() {
  const seen: any[] = [];
  /** The key each request came with. */
  const keys: string[] = [];
  let play: (body: any, results: any[]) => Turn | Promise<Turn> = () => ({ say: [{ text: 'Hello' }] });
  let n = 0;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d)).on('end', async () => {
      const body = JSON.parse(raw);
      seen.push(body); keys.push(String(req.headers['x-api-key'] ?? req.headers.authorization).replace('Bearer ', ''));
      const last = body.messages.at(-1).content;
      const t = await play(body, Array.isArray(last) ? last.filter((x: any) => x.type === 'tool_result') : []);
      if (t.status) return void res.writeHead(t.status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'x', message: 'secret detail' } }));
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
