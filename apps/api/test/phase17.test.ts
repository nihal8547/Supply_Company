import type { NestExpressApplication } from '@nestjs/platform-express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addUser, client, newCompany, signIn, start, type Call } from './client.js';

const HOOK = 'h'.repeat(40);
const KEY = 'g'.repeat(40);
const QR = 'data:image/png;base64,iVBORw0KGgo=';
let app: NestExpressApplication; let worker: any; let messages: any; let gateway: Server; let db: pg.Client;
let calls: any[] = []; let ids = 0; let phones = 0;
let a: Awaited<ReturnType<typeof newCompany>>; let b: typeof a;
let ali: Awaited<ReturnType<typeof addUser>>; let sam: typeof ali; let boss: typeof ali;
let office = ''; let item: any; let piece = '';

const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); };
const sql = async <T = any>(q: string, args: unknown[] = [], company = a.id): Promise<T[]> => { await db.query("SELECT set_config('app.company_id', $1, false)", [company]); return (await db.query(q, args)).rows as T[]; };
const work = async (rounds = 5) => { for (let i = 0; i < rounds; i++) {
  await sql("UPDATE message_queue SET send_after = now() - interval '1 second' WHERE status = 'queued'");
  await sql("UPDATE message_queue SET sending_at = sending_at - interval '1 minute' WHERE sending_at > now() - interval '40 seconds'");
  await worker.events(a.id); await messages.sendDue(a.id, 1);
} };
const sent = () => calls.filter((c) => ['send_text', 'send_file'].includes(c.action));
const fresh = () => `9743377${String(++phones).padStart(4, '0')}`;
const hook = (instance: string, event: string, data: object) => ok(client()('POST', '/hooks/whatsapp', { event, instance, data }, { authorization: `Bearer ${HOOK}` }));
const writes = (instance: string, from: string, text: string, key: object = {}) => hook(instance, 'messages.upsert', { key: { remoteJid: `${from}@s.whatsapp.net`, fromMe: false, id: `OWN${++ids}`, ...key }, pushName: 'Someone', message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000) });
const instance = async (id: string) => (await sql('SELECT instance_name FROM whatsapp_numbers WHERE id=$1', [id]))[0].instance_name as string;
const open = (i: string, phone: string) => hook(i, 'connection.update', { state: 'open', wuid: `${phone}@s.whatsapp.net` });
const own = { take_in: 'everyone', ai_on: false, make_enquiries: true, agreed: true };
/** Adds a person's own number and scans it. */
const join = async (who: Call, phone: string, over: object = {}) => { const { id } = await ok(who('POST', '/my-whatsapp', { ...own, phone: `+${phone}`, ...over })); const i = await instance(id); expect(await ok(who('POST', '/my-whatsapp/connect'))).toEqual({ status: 'connecting', qr: QR }); await open(i, phone); return i; };
const chatOf = async (who: Call, address: string, show = 'open') => (await ok(who('GET', `/inbox?size=100&show=${show}`))).rows.filter((x: any) => x.contact_address === address);
const customer = (over: object = {}) => ok(a.owner('POST', '/customers', { name: `Own Cafe ${ids++}`, credit_limit: '100000', whatsapp: `+${fresh()}`, ...over }));
const quote = async (c: any, salesman_id: string) => { const q = await ok(a.owner('POST', '/quotations', { customer_id: c.id, salesman_id, lines: [{ item_id: item.id, unit_id: piece, quantity: '2', unit_price: '50' }] })); await ok(a.owner('POST', `/quotations/${q.id}/submit`)); const w = (await ok(a.owner('GET', '/approvals'))).find((x: any) => x.document_id === q.id); if (w) await ok(a.owner('POST', `/approvals/${w.id}`, { approve: true })); return q; };
const agree = (c: any) => ok(a.owner('POST', '/whatsapp/people/agreed', { phone: c.whatsapp, evidence: 'On paper' }));
let aliLine = '';

beforeAll(async () => {
  gateway = createServer((req, res) => { let raw = ''; req.on('data', (d) => (raw += d)).on('end', () => { const c = JSON.parse(raw); calls.push(c); res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 200, body: c.action === 'qr' ? { base64: QR } : { key: { id: `OWNOUT${++ids}` } } })); }); });
  await new Promise<void>((r) => gateway.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { MESSAGE_GATEWAY_URL: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/`, MESSAGE_GATEWAY_KEY: KEY, MESSAGE_HOOK_KEY: HOOK });
  app = await start();
  worker = app.get((await import('../dist/messaging/worker.js')).Worker); messages = app.get((await import('../dist/messaging/messages.js')).Messages);
  db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Ownline Co'); b = await newCompany(root, 'Otherline Co');
  ali = await addUser(a.owner, 'Salesman', 'ali@ownline.test'); sam = await addUser(a.owner, 'Salesman', 'sam@ownline.test'); boss = await addUser(a.owner, 'Sales Manager', 'boss@ownline.test');
  const o = await ok(a.owner('GET', '/items/options')); piece = o.units.find((u: any) => u.name === 'Piece').id;
  item = await ok(a.owner('POST', '/items', { name: 'Own cup', category_id: o.categories[0].id, base_unit_id: piece, selling_price: '50', purchase_price: '4', track_expiry: false, track_stock: false }));
});
beforeEach(async () => { calls = []; const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); });
afterAll(async () => { await db?.end(); await app?.close(); gateway?.close(); });

describe('connecting an own number', () => {
  it('needs the company to have accepted the notice, and the person to agree', async () => {
    await fail(ali.call('POST', '/my-whatsapp', { ...own, phone: '+97433000001', agreed: false }), 400);
    await ok(ali.call('POST', '/my-whatsapp', { ...own, phone: '+97433000001' }));
    await fail(ali.call('POST', '/my-whatsapp/connect'), 409, /notice/);
    await ok(a.owner('POST', '/whatsapp/notice'));
    const { id } = await ok(a.owner('POST', '/whatsapp', { phone: '+97433000009', label: 'Office', jobs: ['sales', 'accounts', 'purchase', 'van'] }));
    await ok(a.owner('POST', `/whatsapp/${id}/connect`)); office = await instance(id); await open(office, '97433000009');
    await ok(a.owner('PUT', '/whatsapp/rules', { start_hour: 0, end_hour: 24, max_quotation_followups: 3, max_reminders_per_week: 2, email_backup: true }));
  });
  it('shows the QR code to its person, who alone can use it, and refuses another phone', async () => {
    expect(await ok(ali.call('POST', '/my-whatsapp/connect'))).toEqual({ status: 'connecting', qr: QR });
    const mine = await ok(ali.call('GET', '/my-whatsapp'));
    expect(mine).toMatchObject({ allowed: true, notice: true, number: { phone: '+97433000001', status: 'connecting' } });
    aliLine = await instance(mine.number.id);
    await open(aliLine, '97433999999');
    expect((await ok(ali.call('GET', '/my-whatsapp'))).number).toMatchObject({ status: 'disconnected', last_error: expect.stringMatching(/97433999999/) });
    await ok(ali.call('POST', '/my-whatsapp/connect')); await open(aliLine, '97433000001');
    expect((await ok(ali.call('GET', '/my-whatsapp'))).number.status).toBe('connected');
    expect((await ok(sam.call('GET', '/my-whatsapp'))).number).toBeNull();
    await fail(sam.call('POST', '/my-whatsapp/connect'), 404); await fail(sam.call('DELETE', '/my-whatsapp'), 404);
  });
  it('is one number a person, never the office number, and counts for the plan', async () => {
    await fail(ali.call('POST', '/my-whatsapp', { ...own, phone: '+97433000002' }), 409, /already/);
    await fail(sam.call('POST', '/my-whatsapp', { ...own, phone: '+97433000009' }), 409, /already/);
    const more = []; for (let i = 0; i < 3; i++) more.push(await ok(a.owner('POST', '/whatsapp', { phone: `+9743300010${i}` })));
    await fail(sam.call('POST', '/my-whatsapp', { ...own, phone: '+97433000002' }), 409, /plan allows 5/);
    for (const m of more) await ok(a.owner('DELETE', `/whatsapp/${m.id}`));
  });
  it('lets the office see and stop it, but not scan or change it', async () => {
    const w = await ok(a.owner('GET', '/whatsapp'));
    expect(w.numbers.map((n: any) => n.label)).toEqual(['Office']);
    expect(w.people).toMatchObject([{ name: 'Salesman', phone: '+97433000001', status: 'connected', works_here: true }]);
    expect(JSON.stringify(w)).not.toContain(aliLine);
    await fail(a.owner('POST', `/whatsapp/${w.people[0].id}/connect`), 409, /Only the person/);
    await fail(a.owner('PATCH', `/whatsapp/${w.people[0].id}`, { phone: '+97433000009', jobs: ['accounts'] }), 409, /Only the person/);
    await fail(a.owner('PATCH', `/whatsapp/${w.numbers[0].id}`, { phone: '+97433000009', jobs: ['sales'], backup_number_id: w.people[0].id }), 400, /backup/);
    await fail(b.owner('POST', `/whatsapp/${w.people[0].id}/disconnect`), 404);
    await fail(ali.call('GET', '/whatsapp'), 403);
  });
});

describe('chats and enquiries', () => {
  it('a new person who writes to a salesman becomes his chat and his enquiry, once', async () => {
    const who = fresh();
    await writes(aliLine, who, 'Hello, do you have cups?'); await writes(aliLine, who, 'I need 500 pieces');
    const [chat] = await chatOf(ali.call, who);
    expect(chat).toMatchObject({ unread_count: 2, assignee: 'Salesman', number_of: 'Salesman' });
    const list = (await ok(ali.call('GET', '/enquiries'))).rows.filter((e: any) => e.subject === 'Hello, do you have cups?');
    expect(list).toHaveLength(1);
    const e = await ok(ali.call('GET', `/enquiries/${list[0].id}`));
    expect(e).toMatchObject({ source: 'whatsapp', status: 'new', contact_phone: `+${who}`, notes: 'Hello, do you have cups?\nI need 500 pieces', chat_id: chat.id, assignee: 'Salesman' });
    expect((await ok(ali.call('GET', `/inbox/${chat.id}`))).enquiry).toMatchObject({ id: e.id });
    // The other salesman sees neither; the manager sees both.
    expect(await chatOf(sam.call, who)).toHaveLength(0);
    await fail(sam.call('GET', `/inbox/${chat.id}`), 404); await fail(sam.call('GET', `/enquiries/${e.id}`), 404);
    expect(await chatOf(boss.call, who, 'people')).toHaveLength(1); expect(await chatOf(boss.call, who, 'company')).toHaveLength(0);
    expect((await ok(ali.call('GET', '/notifications'))).rows.some((n: any) => n.link === `/inbox/${chat.id}` && /New enquiry/.test(n.body))).toBe(true);
    expect((await ok(boss.call('GET', '/notifications'))).rows.some((n: any) => n.link === `/inbox/${chat.id}`)).toBe(false);
  });
  it('a new person on the official number becomes an enquiry too; a customer, a file sent out and STOP do not', async () => {
    const who = fresh(); await writes(office, who, 'Price list please');
    expect((await ok(boss.call('GET', '/enquiries'))).rows.filter((e: any) => e.contact_phone === `+${who}` || e.subject === 'Price list please')).toHaveLength(1);
    const count = async () => (await ok(a.owner('GET', '/enquiries'))).total;
    const before = await count();
    const c = await customer(); await writes(office, c.whatsapp.slice(1), 'Hi'); await writes(office, fresh(), 'STOP'); await writes(aliLine, fresh(), 'We can deliver', { fromMe: true });
    expect(await count()).toBe(before);
  });
  it('the same customer has one chat with the office and one with the salesman, each answered from its own number', async () => {
    const c = await customer({ salesman_id: ali.id }); const who = c.whatsapp.slice(1);
    await writes(office, who, 'To the office'); await writes(aliLine, who, 'To Ali');
    const chats = await chatOf(a.owner, who); expect(chats).toHaveLength(2);
    for (const x of chats) await ok(a.owner('POST', `/inbox/${x.id}/messages`, { body: `Re ${x.last_body}`, client_ref: `own-${x.id.slice(0, 8)}` }));
    for (const x of chats) expect((await ok(a.owner('GET', `/inbox/${x.id}`))).waiting).toHaveLength(1);
    await work();
    expect(sent().map((x) => [x.instance, x.text]).sort()).toEqual([[office, 'Re To the office'], [aliLine, 'Re To Ali']].sort());
    expect((await chatOf(a.owner, who)).map((x: any) => x.last_body).sort()).toEqual(['Re To Ali', 'Re To the office']);
  });
  it('people of the company who write to each other are left out', async () => {
    const before = (await ok(a.owner('GET', '/inbox'))).total;
    await writes(office, '97433000001', 'Where are you?');
    expect((await ok(a.owner('GET', '/inbox'))).total).toBe(before);
  });
});

describe('from which number', () => {
  it('a quotation leaves from its salesman, an invoice from the office', async () => {
    const c = await customer({ salesman_id: ali.id }); await agree(c);
    await quote(c, ali.id); await work();
    expect(sent()).toHaveLength(1); expect(sent()[0]).toMatchObject({ action: 'send_file', instance: aliLine, number: c.whatsapp.slice(1) });
    calls = [];
    const i = await ok(a.owner('POST', '/invoices', { customer_id: c.id, salesman_id: ali.id, lines: [{ item_id: item.id, unit_id: piece, quantity: '1', unit_price: '50' }] })); await ok(a.owner('POST', `/invoices/${i.id}/submit`)); await work();
    expect(sent().map((x) => x.instance)).toEqual([office]);
  });
  it('a quotation goes where the customer asked for it, and from the office for a salesman without a number', async () => {
    const c = await customer({ salesman_id: ali.id }); await writes(office, c.whatsapp.slice(1), 'Quotation please');
    await quote(c, ali.id); await work(); expect(sent().map((x) => x.instance)).toEqual([office]);
    calls = []; const d = await customer({ salesman_id: sam.id }); await agree(d); await quote(d, sam.id); await work(); expect(sent().map((x) => x.instance)).toEqual([office]);
  });
  it('what a salesman sends or starts by hand leaves from his own number', async () => {
    const c = await customer({ salesman_id: ali.id }); await agree(c);
    const { id } = await ok(ali.call('POST', '/inbox', { customer_id: c.id }));
    expect((await ok(ali.call('GET', `/inbox/${id}`)))).toMatchObject({ is_mine: true, number_of: 'Salesman' });
    await ok(ali.call('POST', `/inbox/${id}/messages`, { body: 'Good morning', client_ref: 'ali-start-1' })); await work();
    expect(sent()).toMatchObject([{ instance: aliLine, text: 'Good morning' }]);
  });
  it('a blocked own number stops only itself, and is not replaced by the office number', async () => {
    const line = await join(sam.call, '97433000002');
    const c = await customer({ salesman_id: sam.id }); await agree(c); const d = await customer({ salesman_id: ali.id }); await agree(d);
    await hook(line, 'connection.update', { state: 'close', statusReason: 403 });
    expect((await ok(a.owner('GET', '/whatsapp'))).rules.automation_paused_at).toBeNull();
    const q = await quote(c, sam.id); await quote(d, ali.id); await work(8);
    expect(sent().map((x) => x.number)).toEqual([d.whatsapp.slice(1)]);
    expect((await sql('SELECT status, blocked_reason FROM message_queue WHERE document_id=$1', [q.id]))[0]).toMatchObject({ status: 'blocked' });
    await ok(sam.call('POST', '/my-whatsapp/checked')); await ok(sam.call('DELETE', '/my-whatsapp'));
    expect(calls.some((x) => x.action === 'delete' && x.instance === line)).toBe(true);
  });
});

describe('private life', () => {
  it('a phone that is also private takes in only people from the lists', async () => {
    const line = await join(sam.call, '97433000003', { take_in: 'known' });
    const friend = fresh(); const c = await customer({ salesman_id: sam.id });
    await writes(line, friend, 'Dinner tonight?'); await writes(line, friend, 'Yes', { fromMe: true }); await writes(line, c.whatsapp.slice(1), 'Order please');
    expect(await sql('SELECT 1 FROM conversations WHERE contact_address=$1', [friend])).toHaveLength(0);
    expect(await sql('SELECT 1 FROM contact_consents WHERE address=$1', [friend])).toHaveLength(0);
    expect(await chatOf(sam.call, c.whatsapp.slice(1))).toHaveLength(1);
  });
  it('a private chat is deleted for everyone and stays out, until its person takes it back', async () => {
    const friend = fresh(); await writes(aliLine, friend, 'Call your mother');
    const [chat] = await chatOf(ali.call, friend);
    await fail(boss.call('POST', `/my-whatsapp/private/${chat.id}`), 404);
    await ok(ali.call('POST', `/my-whatsapp/private/${chat.id}`));
    await writes(aliLine, friend, 'Did you call her?');
    for (const who of [ali.call, boss.call, a.owner]) { expect(await chatOf(who, friend)).toHaveLength(0); await fail(who('GET', `/inbox/${chat.id}`), 404); }
    for (const t of ["messages WHERE body ILIKE '%mother%' OR body ILIKE '%call her%'", "enquiries WHERE subject ILIKE '%mother%' OR notes ILIKE '%mother%'", "notifications WHERE body ILIKE '%mother%'", "conversations WHERE last_body ILIKE '%mother%'"]) expect(await sql(`SELECT 1 FROM ${t}`), t).toHaveLength(0);
    expect((await ok(ali.call('GET', '/my-whatsapp'))).private).toMatchObject([{ contact_address: friend }]);
    await fail(sam.call('DELETE', `/my-whatsapp/private/${chat.id}`), 404);
    await ok(ali.call('DELETE', `/my-whatsapp/private/${chat.id}`)); await writes(aliLine, friend, 'I want to buy cups');
    expect((await chatOf(ali.call, friend))[0].last_body).toBe('I want to buy cups');
  });
  it('a customer of the company cannot be made private', async () => {
    const c = await customer({ salesman_id: ali.id }); await writes(aliLine, c.whatsapp.slice(1), 'Hi');
    await fail(ali.call('POST', `/my-whatsapp/private/${(await chatOf(ali.call, c.whatsapp.slice(1)))[0].id}`), 409, /customer/);
  });
});

describe('the end', () => {
  it('nothing comes in from the phone of somebody who left, and nothing goes out from it', async () => {
    const sams = (await ok(a.owner('GET', '/whatsapp'))).people.find((p: any) => p.user_id === sam.id);
    const c = await customer({ salesman_id: sam.id }); await agree(c); await quote(c, sam.id);
    await ok(a.owner('PATCH', `/users/${sam.id}`, { status: 'blocked' }));
    await writes(await instance(sams.id), c.whatsapp.slice(1), 'Are you there?'); expect(await chatOf(a.owner, c.whatsapp.slice(1))).toHaveLength(0);
    await work(); expect(sent().map((x) => x.instance)).toEqual([office]);
    expect((await ok(a.owner('GET', '/whatsapp'))).people.find((p: any) => p.user_id === sam.id).works_here).toBe(false);
    await ok(a.owner('POST', `/whatsapp/${sams.id}/disconnect`)); await ok(a.owner('DELETE', `/whatsapp/${sams.id}`));
  });
  it('the company can switch own numbers off', async () => {
    await fail(ali.call('PUT', '/whatsapp/own-numbers', { on: false }), 403);
    await ok(a.owner('PUT', '/whatsapp/own-numbers', { on: false }));
    const who = fresh(); await writes(aliLine, who, 'Hello'); expect(await chatOf(a.owner, who)).toHaveLength(0);
    await fail(ali.call('POST', '/my-whatsapp/connect'), 409, /does not use/);
    expect((await ok(ali.call('GET', '/my-whatsapp'))).allowed).toBe(false);
    await ok(a.owner('PUT', '/whatsapp/own-numbers', { on: true }));
  });
  it('another company sees none of it', async () => {
    expect((await ok(b.owner('GET', '/whatsapp'))).people).toEqual([]); expect((await ok(b.owner('GET', '/inbox'))).total).toBe(0); expect((await ok(b.owner('GET', '/enquiries'))).total).toBe(0);
  });
});
