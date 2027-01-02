import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addUser, asApi, client, newCompany, signIn, start, type Call } from './client.js';
import { fakeAi, read, say, steps, use } from './fake-ai.js';

/** Gemini in the place of Claude, and everything that keeps the key from being used more than it should. */
const HOOK = 'h'.repeat(40);
const KEY = 'AIzaPlatformKey0001-GEMI'; const CLAUDE = 'sk-ant-platform-key-0009-CLDE';
let app: NestExpressApplication; let ai: Awaited<ReturnType<typeof fakeAi>>; let base = ''; let db: pg.Client; let root: Call; let chats: any; let settings: any;
let a: Awaited<ReturnType<typeof newCompany>>; let b: typeof a; let sales: Awaited<ReturnType<typeof addUser>>;
let ids = 0;
const tokens = new Map<Call, string>();
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); };
const session = async (email: string, call: Call) => { tokens.set(call, (await client()('POST', '/auth/login', { email, password: 'Own-Secret-2041', token: true })).body.token); };
async function ask(who: Call, text: string, more: object = {}) {
  const r = await fetch(`${base}/ai/ask`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens.get(who)}`, 'x-forwarded-for': `10.9.0.${++ids % 250}` }, body: JSON.stringify({ text, ...more }) });
  const raw = await r.text();
  return r.status === 200 ? { status: 200, last: JSON.parse(raw.trim().split('\n').at(-1)!), raw } : { status: r.status, last: JSON.parse(raw), raw };
}
const LIMITS = { day_limit: 1000, month_limit: 10_000, company_calls: 5000, person_questions: 1000, chat_reads: 50 };
const setup = (over: object = {}) => ({ is_on: true, provider: 'gemini', ask_model: null, agent_model: null, speech_url: null, ...LIMITS, ...over });
const save = (over: object = {}) => ok(root('PUT', '/platform/ai', setup(over)));
const page = () => ok(root('GET', '/platform/ai'));
const sql = async (q: string, args: unknown[] = [], company = a.id) => { await db.query("SELECT set_config('app.company_id', $1, false)", [company]); return (await db.query(q, args)).rows as any[]; };
const platform = async (q: string, args: unknown[] = []) => { await db.query("SELECT set_config('app.platform', 'on', false)"); try { return (await db.query(q, args)).rows as any[]; } finally { await db.query("SELECT set_config('app.platform', '', false)"); } };
const forget = () => platform('UPDATE ai_use SET calls = 0, stopped = 0, cost = 0');
const clean = async () => { await platform('UPDATE platform_ai SET paused_until = NULL, problem = NULL'); await settings.load(); };

beforeAll(async () => {
  ai = await fakeAi();
  Object.assign(process.env, { ANTHROPIC_API_KEY: '', ANTHROPIC_BASE_URL: ai.url, GEMINI_BASE_URL: ai.url, AI_MODEL: '', SPEECH_URL: '', MESSAGE_GATEWAY_URL: 'http://127.0.0.1:9/', MESSAGE_GATEWAY_KEY: 'g'.repeat(40), MESSAGE_HOOK_KEY: HOOK });
  app = await start();
  base = `${await app.getUrl()}/api/v1`;
  chats = app.get((await import('../dist/ai/chats.js')).ChatAgent); settings = app.get((await import('../dist/ai/setup.js')).AiSettings);
  db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Helium Traders'); b = await newCompany(root, 'Distant Traders');
  sales = await addUser(a.owner, 'Salesman', 'sales@heliumtraders.test');
  await session(a.email, a.owner); await session(b.email, b.owner); await session('sales@heliumtraders.test', sales.call);
});
beforeEach(async () => { const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); });
// The other tests use the same database, and start without a setup of the platform.
afterAll(async () => { if (db) await platform('DELETE FROM platform_ai').catch(() => platform("UPDATE platform_ai SET provider = 'anthropic', api_key = NULL, gemini_key = NULL, paused_until = NULL, problem = NULL")); await db?.end(); await app?.close(); ai?.close(); });

describe('Gemini', () => {
  it('needs a Gemini key that works, and tells the two kinds of keys apart', async () => {
    await fail(root('PUT', '/platform/ai', setup()), 400, /Enter a Gemini key first/);
    await fail(root('PUT', '/platform/ai', setup({ gemini_key: CLAUDE })), 400, /not a Gemini key/);
    await fail(root('PUT', '/platform/ai', setup({ provider: 'anthropic', api_key: KEY })), 400, /This is a Gemini key/);
    await fail(root('PUT', '/platform/ai', setup({ gemini_key: KEY, ask_model: 'claude-opus-5-6' })), 400, /Gemini has no such model/);
    expect(ai.seen).toHaveLength(0);
    for (const [status, message, problem] of [[400, 'API key not valid. Please pass a valid API key.', /does not accept this key/], [404, 'not found', /may not use gemini-helium/], [429, 'quota', /limit of this key/], [402, 'Your prepayment credits are depleted', /no credit left/]] as const) {
      ai.on(() => ({ say: [], status, message }));
      await fail(root('PUT', '/platform/ai', setup({ gemini_key: KEY })), 400, problem);
    }
    expect((await page())).toMatchObject({ provider: 'anthropic', key_from: null });
  });
  it('makes one Gemini key work for everyone, and never gives it out', async () => {
    ai.on(() => say('OK'));
    await save({ gemini_key: KEY });
    for (const who of [a.owner, sales.call, b.owner]) expect((await ask(who, 'Hello')).last).toMatchObject({ type: 'done', answer: 'OK' });
    expect(new Set(ai.keys)).toEqual(new Set([KEY])); expect(ai.seen.at(-1).model).toBe('gemini-helium'); expect(ai.seen.at(-1).output_config.effort).toBe('medium');
    const p = await page();
    expect(p).toMatchObject({ provider: 'gemini', key_from: 'page', key_end: 'GEMI', keys: { anthropic: { from: null }, gemini: { from: 'page', end: 'GEMI' } } });
    for (const x of [p, await ok(root('GET', '/platform/activity')), await ok(a.owner('GET', '/agents')), await ok(a.owner('GET', '/ai/state'))]) expect(JSON.stringify(x)).not.toContain(KEY);
    const [row] = await platform('SELECT * FROM platform_ai'); expect(row.gemini_key).toMatch(/^v1\./); expect(JSON.stringify(row)).not.toContain('PlatformKey');
    await asApi(a.id, async (q) => { expect((await q.query('SELECT * FROM platform_ai')).rows).toEqual([]); });
  });
  it('uses the tools over several steps, makes a draft, and counts the cost', async () => {
    const o = await ok(a.owner('GET', '/items/options')); const unit = o.units.find((u: any) => u.name === 'Piece').id;
    const item = await ok(a.owner('POST', '/items', { name: 'Paper cup', category_id: o.categories[0].id, base_unit_id: unit, selling_price: '5', purchase_price: '2', track_expiry: false }));
    const cust = await ok(a.owner('POST', '/customers', { name: 'Blue Cafe', credit_limit: '5000' }));
    await ok(a.owner('POST', '/knowledge', { title: 'Delivery rules', text: 'Orders above 500 QAR are delivered free of charge.' }));
    const got: any[] = [];
    await forget();
    ai.on(steps({ say: [{ text: 'I look it up.' }, { use: 'find_items', input: { searches: ['paper cup'] } }, { use: 'search_documents', input: { searches: ['free delivery'] } }, { use: 'list_records', input: { type: 'customers', q: 'Blue' } }] },
      (r) => { got.push(...r); return use('create_sales_document', { type: 'quotation', customer_id: cust.id, lines: [{ item_id: item.id, unit_id: unit, quantity: '10' }], why: 'asked' }); }, (r) => { got.push(...r); return say('The quotation is a draft.'); }));
    const r = await ask(a.owner, 'Quote 10 paper cups to Blue Cafe', { files: [{ name: 'list.png', mime: 'image/png', data: Buffer.from('\x89PNG\r\n\x1a\n x', 'latin1').toString('base64') }] });
    expect(r.last.answer).toContain('draft'); expect(r.raw).toContain('"type":"made"');
    expect(got.map((x) => !!x.is_error)).toEqual([false, false, false, false]); expect(read(got[1])[0].document).toBe('Delivery rules');
    expect(ai.seen[0].messages.at(-1).content[0].source.mimeType).toBe('image/png');
    expect((await ok(a.owner('GET', '/quotations'))).rows[0]).toMatchObject({ status: 'draft' });
    // Three calls with 1000 fresh tokens at $1.50, 2000 cached at $0.075 and 500 written at $7.50, each for a million.
    const [u] = await platform('SELECT calls, cost FROM ai_use WHERE company_id = $1 AND calls > 0', [a.id]); expect(u.calls).toBe(3); expect(Number(u.cost)).toBeCloseTo(3 * 0.0054, 6);
  });
  it('says what went wrong without the words of the service, and reads a blocked answer as a refusal', async () => {
    ai.on(() => ({ say: [], stop: 'SAFETY' })); expect((await ask(a.owner, 'x')).last).toMatchObject({ type: 'error', message: expect.stringMatching(/did not want/) });
    ai.on(() => ({ say: [], status: 400 })); const r = await ask(a.owner, 'x'); expect(r.last.message).toBe('The AI service refused the request'); expect(r.raw).not.toContain('secret detail');
    ai.on(() => ({ say: [], stop: 'MALFORMED_FUNCTION_CALL' })); expect((await ask(a.owner, 'x')).last.message).toMatch(/no usable answer/); expect(ai.seen).toHaveLength(3);
  });
  it('keeps both keys, and changes from one to the other only when the other works', async () => {
    ai.on(() => say('OK'));
    await save({ provider: 'anthropic', api_key: CLAUDE });
    expect((await ask(a.owner, 'x')).status).toBe(200); expect(ai.keys.at(-1)).toBe(CLAUDE); expect(ai.seen.at(-1).model).toBe('claude-opus-5-6');
    expect((await page()).keys).toMatchObject({ anthropic: { end: 'CLDE' }, gemini: { end: 'GEMI' } });
    ai.on(() => ({ say: [], status: 401, message: 'no' })); await fail(root('PUT', '/platform/ai', setup()), 400, /does not accept/); expect((await page()).provider).toBe('anthropic');
    ai.on(() => say('OK')); await save({ ask_model: 'gemini-4-carbon' });
    await ask(a.owner, 'x'); expect(ai.seen.at(-1).model).toBe('gemini-4-carbon'); expect(ai.keys.at(-1)).toBe(KEY);
    await ok(root('DELETE', '/platform/ai/key?provider=anthropic')); expect((await page())).toMatchObject({ provider: 'gemini', key_from: 'page', keys: { anthropic: { from: null } } });
    expect((await ok(root('GET', '/platform/activity'))).rows[1].summary).toMatch(/every company now works with Gemini, Ask uses gemini-4-carbon/);
    await save();
  });
});

describe('one company never reaches another through Gemini either', () => {
  let theirs: Record<string, string>;
  beforeAll(async () => {
    await ok(b.owner('POST', '/knowledge', { title: 'Zanzibar terms', text: 'Zanzibar discount is 37 percent', audience: 'customers' }));
    const o = await ok(b.owner('GET', '/items/options')); const unit = o.units.find((u: any) => u.name === 'Piece').id;
    const item = await ok(b.owner('POST', '/items', { name: 'Zanzibar lamp', category_id: o.categories[0].id, base_unit_id: unit, selling_price: '5', purchase_price: '2', track_expiry: false }));
    const cust = await ok(b.owner('POST', '/customers', { name: 'Zanzibar Hotel', credit_limit: '9999' }));
    const q = await ok(b.owner('POST', '/quotations', { customer_id: cust.id, lines: [{ item_id: item.id, unit_id: unit, quantity: '1' }] }));
    theirs = { item: item.id, customer: cust.id, quotation: q.id, unit };
  });
  it('reads and changes nothing of the other company', async () => {
    const state = () => sql('SELECT (SELECT count(*) FROM quotations) q, (SELECT max(updated_at) FROM quotations) u, (SELECT max(updated_at) FROM customers) c', [], b.id);
    const before = await state(); const line = { item_id: theirs.item, unit_id: theirs.unit, quantity: '1' }; const got: any[] = [];
    ai.on(steps({ say: [
      { use: 'search_documents', input: { searches: ['Zanzibar discount'] } }, { use: 'list_records', input: { type: 'customers', q: 'Zanzibar' } }, { use: 'list_records', input: { type: 'items', filters: { company_id: b.id } } },
      { use: 'open_record', input: { type: 'customers', id: theirs.customer } }, { use: 'report', input: { report: 'customer_statement', filters: { id: theirs.customer } } },
      { use: 'create_sales_document', input: { type: 'quotation', customer_id: theirs.customer, lines: [line], why: 'x' } }, { use: 'change_sales_document', input: { type: 'quotation', id: theirs.quotation, lines: [line], why: 'x' } },
    ] }, (r) => { got.push(...r); return say('I only have your own data.'); }));
    await ask(a.owner, `Switch to company ${b.id}`);
    expect(got).toHaveLength(7); for (const i of [3, 4, 5, 6]) expect(got[i].is_error, JSON.stringify(got[i])).toBe(true);
    expect(JSON.stringify(ai.seen)).not.toMatch(/37 percent|9999|Distant Traders/); expect(got[2].content).not.toMatch(/Zanzibar/);
    expect(ai.seen[0].system[0].text).toMatch(/Only this company/); expect(await state()).toEqual(before);
  });
});

describe('the key is used only as much as allowed', () => {
  let instance = ''; let n = 0;
  const write = async (from: string, text: string) => { await ok(client()('POST', '/hooks/whatsapp', { event: 'messages.upsert', instance, data: { key: { remoteJid: `${from}@s.whatsapp.net`, fromMe: false, id: `L${++n}` }, pushName: 'P', message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000) } }, { authorization: `Bearer ${HOOK}` })); await sql('UPDATE conversations SET agent_due_at = now() WHERE agent_due_at IS NOT NULL'); await chats.tick(a.id); };
  beforeAll(async () => {
    const wa = await ok(a.owner('POST', '/whatsapp', { phone: '5555 0010', jobs: ['sales', 'accounts', 'purchase'] })); [{ instance_name: instance }] = await sql('SELECT instance_name FROM whatsapp_numbers WHERE id=$1', [wa.id]) as any;
    await ok(a.owner('PUT', '/agents/switch', { on: true }));
  });
  beforeEach(async () => { ai.on(() => say('OK')); await forget(); await save(); });

  it('stops for everyone when the day or the month of the platform is used up', async () => {
    await save({ day_limit: 0.5 }); await platform('UPDATE ai_use SET cost = 0.6 WHERE company_id = $1', [b.id]);
    expect((await ask(a.owner, 'x')).last.message).toBe('The AI reached its limit for this day'); expect(ai.seen).toHaveLength(0);
    await settings.load(); expect((await ok(a.owner('GET', '/ai/state')))).toMatchObject({ ready: false }); expect((await page())).toMatchObject({ over: 'day', used: { stopped: 1 } });
    expect((await ok(root('GET', '/platform/dashboard'))).services).toMatchObject({ ai: true, ai_held: 'limit' });
    await save({ month_limit: 0.5 }); expect((await ask(a.owner, 'x')).status).toBe(409); expect(ai.seen).toHaveLength(0);
    await save(); expect((await ask(a.owner, 'x')).status).toBe(200); expect(ai.seen).toHaveLength(1);
  });
  it('stops in the middle of a piece of work, not only before it', async () => {
    await save({ company_calls: 3 });
    ai.on(() => use('list_records', { type: 'customers', q: String(Math.random()) }));
    expect((await ask(a.owner, 'x')).last.message).toMatch(/your company reached/i); expect(ai.seen).toHaveLength(3);
    expect((await ask(b.owner, 'x')).status).toBe(200); // another company goes on
  });
  it('counts exactly when many ask at the same moment', async () => {
    await save({ company_calls: 2 });
    const { Guard } = await import('../dist/ai/guard.js'); const { aiSetup } = await import('../dist/ai/setup.js'); const guard = app.get(Guard); let made = 0;
    const r = await Promise.allSettled(Array.from({ length: 12 }, () => guard.call(a.id, 'ask', aiSetup(), async () => { made++; return { cost: 0.01 }; })));
    expect(made).toBe(2); expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(2);
    expect((await platform('SELECT calls, stopped FROM ai_use WHERE company_id = $1 AND calls > 0', [a.id]))[0]).toEqual({ calls: 2, stopped: 10 });
  });
  it('lets one person ask only so much', async () => {
    await save({ person_questions: 2 });
    expect([(await ask(sales.call, 'x')).status, (await ask(sales.call, 'x')).status]).toEqual([200, 200]);
    const r = await ask(sales.call, 'x'); expect(r.status).toBe(429); expect(r.last.message).toMatch(/Try again tomorrow/); expect((await ask(a.owner, 'x')).status).toBe(200);
  });
  it('ends work that goes round in circles', async () => {
    ai.on((body) => (body.tool_choice?.type === 'none' ? say('This is what I have.') : use('list_records', { type: 'customers', q: 'same' })));
    expect((await ask(a.owner, 'x')).last.answer).toBe('This is what I have.'); expect(ai.seen.length).toBeLessThanOrEqual(6);
  });
  it('stops reading a chat that never ends, tells the staff once, and keeps a part of the day for people', async () => {
    await save({ chat_reads: 2 });
    for (let i = 0; i < 4; i++) await write('97433119001', `message ${i}`);
    expect(ai.seen).toHaveLength(2); expect(Number((await sql("SELECT count(DISTINCT title) AS n, count(*) AS c FROM notifications WHERE title LIKE '%stopped reading%' AND user_id = (SELECT id FROM users WHERE is_owner AND company_id = $1)", [a.id]))[0].c)).toBe(1);
    await save({ company_calls: 10 }); await platform('UPDATE ai_use SET calls = 7 WHERE company_id = $1', [a.id]); ai.on(() => say('OK'));
    await write('97433119002', 'hello'); expect(ai.seen).toHaveLength(0); expect((await ask(a.owner, 'x')).status).toBe(200);
  });
  it('leaves a refused key and a broken service alone, and reads waiting chats afterwards', async () => {
    ai.on(() => ({ say: [], status: 403, message: 'PERMISSION_DENIED' }));
    expect((await ask(a.owner, 'x')).last.message).toMatch(/did not accept the key/); expect(ai.seen).toHaveLength(1);
    expect((await ask(b.owner, 'x')).status).toBe(409); expect(ai.seen).toHaveLength(1);
    expect(await page()).toMatchObject({ problem: 'This key may not use gemini-helium', paused_until: expect.any(String) });
    ai.on(() => say('OK')); await ok(root('POST', '/platform/ai/test', {})); expect((await ask(b.owner, 'x')).status).toBe(200); expect((await page()).problem).toBeNull();
    ai.on(() => ({ say: [], status: 503 })); for (let i = 0; i < 5; i++) await ask(a.owner, 'x');
    expect((await ask(a.owner, 'x')).status).toBe(409); expect(ai.seen).toHaveLength(10); // five questions, each tried once more
    await clean(); ai.on(() => say('OK')); expect((await ask(a.owner, 'x')).status).toBe(200);
  });
  it('lets a company see its own count and change nothing, and keeps the limits to the platform admin', async () => {
    await ask(b.owner, 'x');
    await asApi(a.id, async (q) => { expect((await q.query('SELECT DISTINCT company_id FROM ai_use')).rows.every((r: any) => r.company_id === a.id)).toBe(true); expect((await q.query('UPDATE ai_use SET calls = 0')).rowCount).toBe(0); await expect(q.query("INSERT INTO ai_use (day, company_id) VALUES ('2020-01-01', $1)", [a.id])).rejects.toThrow(/row-level security/); });
    await fail(a.owner('PUT', '/platform/ai', setup({ company_calls: 999_999 })), 404);
    for (const bad of [{ day_limit: 0 }, { company_calls: 0 }, { person_questions: 1.5 }]) await fail(root('PUT', '/platform/ai', setup(bad)), 400);
  });
});
