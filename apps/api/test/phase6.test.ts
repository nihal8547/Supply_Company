import type { NestExpressApplication } from '@nestjs/platform-express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkBooks } from './books.js';
import { addUser, client, newCompany, signIn, start } from './client.js';

const HOOK = 'h'.repeat(40);
const KEY = 'g'.repeat(40);
let app: NestExpressApplication;
let worker: any;
let messages: any;
let gateway: Server;
/** What the fake n8n was asked, and what it answers next. */
let calls: any[] = [];
let answer: ((c: any) => { http?: number; status?: number; body?: any; hang?: boolean } | undefined) | null = null;
let ids = 0;
let a: Awaited<ReturnType<typeof newCompany>>;
let b: typeof a;
let sales: Awaited<ReturnType<typeof addUser>>;
let accountant: typeof sales;
let units: Record<string, string>;
let cats: Record<string, string>;
let item: any;
let number: any;
let db: pg.Client;
let n = 0;

const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fail = async (p: Promise<{ status: number; body: any }>, status: number, message?: RegExp) => { const r = await p; expect(r.status, JSON.stringify(r.body)).toBe(status); if (message) expect(JSON.stringify(r.body)).toMatch(message); return r.body; };
const get = (path: string) => ok(a.owner('GET', path));
const day = (days = 0) => new Date(Date.now() + 3 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const sql = async <T = any>(q: string, args: unknown[] = [], company = a.id): Promise<T[]> => { await db.query("SELECT set_config('app.company_id', $1, false)", [company]); return (await db.query(q, args)).rows as T[]; };
const of = (action: string) => calls.filter((c) => c.action === action);
const sent = () => calls.filter((c) => ['send_text', 'send_file', 'send_email'].includes(c.action));
/** Lets the clock jump over the pauses between messages, then does what the worker does every few seconds. */
const work = async (company = a.id, rounds = 6) => {
  for (let i = 0; i < rounds; i++) {
    await sql("UPDATE message_queue SET send_after = now() - interval '1 second' WHERE status = 'queued' AND coalesce(blocked_reason, '') IN ('', 'Waits its turn')", [], company);
    await sql("UPDATE message_queue SET sending_at = sending_at - interval '1 minute' WHERE sending_at > now() - interval '40 seconds'", [], company);
    await worker.events(company);
    await messages.sendDue(company, 1);
  }
};
let phones = 0;
const phone = () => `+9743300${String(++phones).padStart(4, '0')}`;
const customer = (over: object = {}) => ok(a.owner('POST', '/customers', { name: `Cafe ${++n}`, credit_limit: '100000', whatsapp: phone(), payment_terms_days: 0, ...over }));
const digits = (c: any) => c.whatsapp.replace(/\D/g, '');
const event = (data: object, o: { event?: string; instance?: string; key?: string } = {}) => client()('POST', '/hooks/whatsapp', { event: o.event ?? 'messages.upsert', instance: o.instance ?? number.instance, data }, { authorization: `Bearer ${o.key ?? HOOK}` });
const writes = (from: string, message: object | string, over: object = {}) => ok(event({ key: { remoteJid: `${from}@s.whatsapp.net`, fromMe: false, id: `IN${++ids}` }, pushName: 'Someone', message: typeof message === 'string' ? { conversation: message } : message, messageTimestamp: Math.floor(Date.now() / 1000), ...over }));
const quote = async (c: any, over: object = {}) => { const q = await ok(a.owner('POST', '/quotations', { customer_id: c.id, valid_until: day(10), lines: [{ item_id: item.id, unit_id: units.Piece, quantity: '2', unit_price: '50' }], ...over })); await ok(a.owner('POST', `/quotations/${q.id}/submit`)); return q; };
const approve = async (id: string, yes = true, who = a.owner) => { const w = (await ok(who('GET', '/approvals'))).find((x: any) => x.document_id === id); expect(w, 'waits for approval').toBeTruthy(); await ok(who('POST', `/approvals/${w.id}`, { approve: yes, note: yes ? null : 'No' })); return w; };
const invoice = async (c: any, over: object = {}, price = '50') => { const i = await ok(a.owner('POST', '/invoices', { customer_id: c.id, lines: [{ item_id: item.id, unit_id: units.Piece, quantity: '2', unit_price: price }], ...over })); await ok(a.owner('POST', `/invoices/${i.id}/submit`)); return i; };
const log = async (q = '') => (await get(`/message-log?size=100${q}`)).rows;
const about = async (id: string) => (await log()).filter((m: any) => m.document_id === id);
const setRule = (key: string, value: object) => ok(a.owner('PUT', `/automation-rules/${key}`, value));
const rules = (over: object = {}) => ok(a.owner('PUT', '/whatsapp/rules', { start_hour: 0, end_hour: 24, max_quotation_followups: 3, max_reminders_per_week: 2, email_backup: true, ...over }));

beforeAll(async () => {
  gateway = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d)).on('end', () => {
      if (req.headers.authorization !== `Bearer ${KEY}`) return void res.writeHead(403).end();
      const c = JSON.parse(raw);
      calls.push(c);
      const r = answer?.(c);
      if (r?.hang) return void req.socket.destroy();
      if (r?.http) return void res.writeHead(r.http).end('no');
      const std = c.action === 'qr' ? { base64: 'data:image/png;base64,iVBORw0KGgo=' } : c.action === 'media' ? { base64: Buffer.from('a picture').toString('base64') } : { key: { id: `OUT${++ids}` } };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: r?.status ?? 200, body: r?.body ?? std }));
    });
  });
  await new Promise<void>((r) => gateway.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { MESSAGE_GATEWAY_URL: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/`, MESSAGE_GATEWAY_KEY: KEY, MESSAGE_HOOK_KEY: HOOK, MESSAGE_MAIL_INBOX: 'inbox@supply.test' });
  app = await start();
  worker = app.get((await import('../dist/messaging/worker.js')).Worker);
  messages = app.get((await import('../dist/messaging/messages.js')).Messages);
  db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const root = await signIn('root@test.local', 'first-Secret-77');
  a = await newCompany(root, 'Chat Co');
  b = await newCompany(root, 'Quiet Co');
  const o = await get('/items/options');
  units = Object.fromEntries(o.units.map((u: any) => [u.name, u.id]));
  cats = Object.fromEntries(o.categories.map((c: any) => [c.name, c.id]));
  item = await ok(a.owner('POST', '/items', { name: 'Paper cup', category_id: cats.General, base_unit_id: units.Piece, selling_price: '50', purchase_price: '4', track_expiry: false, track_stock: false }));
  sales = await addUser(a.owner, 'Salesman', 'sales@chatco.test');
  accountant = await addUser(a.owner, 'Accountant', 'acc@chatco.test');
  const x = await ok(a.owner('POST', '/whatsapp', { phone: '5555 0001', label: 'Sales', jobs: ['sales', 'accounts', 'purchase', 'van'] }));
  number = { id: x.id, instance: (await sql('SELECT instance_name FROM whatsapp_numbers WHERE id=$1', [x.id]))[0].instance_name };
  await rules();
});
beforeEach(async () => { calls = []; answer = null; const { RateLimiter } = await import('../dist/common/rate-limit.js'); (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear(); });
afterEach(() => checkBooks(a.id));
afterAll(async () => { await db?.end(); await app?.close(); gateway?.close(); });

describe('numbers', () => {
  it('shows a QR code only after the notice was accepted, and connects when the right phone scans it', async () => {
    await fail(a.owner('POST', `/whatsapp/${number.id}/connect`), 409, /notice/);
    await ok(a.owner('POST', '/whatsapp/notice'));
    answer = (c) => (c.action === 'qr' ? { status: 404, body: { message: 'not found' } } : c.action === 'create' ? { status: 201, body: { qrcode: { base64: 'data:image/png;base64,iVBORw0KGgo=' } } } : undefined);
    expect(await ok(a.owner('POST', `/whatsapp/${number.id}/connect`))).toEqual({ status: 'connecting', qr: 'data:image/png;base64,iVBORw0KGgo=' });
    expect(of('create')[0].instance).toBe(number.instance);
    await ok(event({ state: 'open', wuid: '97499999999@s.whatsapp.net' }, { event: 'connection.update' }));
    expect((await get('/whatsapp')).numbers[0]).toMatchObject({ status: 'disconnected', last_error: expect.stringMatching(/97499999999/) });
    await ok(event({ state: 'open', wuid: '97455550001@s.whatsapp.net' }, { event: 'CONNECTION_UPDATE' }));
    const w = await get('/whatsapp');
    expect(w.numbers[0]).toMatchObject({ status: 'connected', phone: '+97455550001', jobs: expect.arrayContaining(['sales']) });
    expect(JSON.stringify(w)).not.toContain(number.instance);
  });
  it('never passes on a picture that is not a QR code', async () => {
    const x = await ok(a.owner('POST', '/whatsapp', { phone: '+97455550009', jobs: [] }));
    answer = () => ({ body: { base64: 'javascript:alert(1)' } });
    expect((await ok(a.owner('POST', `/whatsapp/${x.id}/connect`))).qr).toBeNull();
    await ok(a.owner('DELETE', `/whatsapp/${x.id}`));
    await fail(a.owner('DELETE', `/whatsapp/${number.id}`), 409, /Disconnect/);
  });
  it('keeps to the plan and to the roles', async () => {
    const made = [];
    for (let i = 0; i < 4; i++) made.push(await ok(a.owner('POST', '/whatsapp', { phone: `+9745555010${i}` })));
    await fail(a.owner('POST', '/whatsapp', { phone: '+97455550200' }), 409, /plan allows 5/);
    for (const m of made) await ok(a.owner('DELETE', `/whatsapp/${m.id}`));
    await fail(sales.call('GET', '/whatsapp'), 403);
    await fail(b.owner('POST', `/whatsapp/${number.id}/connect`), 409); // the other company has not even read the notice
    await ok(b.owner('POST', '/whatsapp/notice'));
    await fail(b.owner('POST', `/whatsapp/${number.id}/connect`), 404);
  });
});

describe('incoming', () => {
  it('needs the key, before anything is read', async () => {
    await fail(event({}, { key: 'x'.repeat(40) }), 401);
    await fail(client()('POST', '/hooks/whatsapp', { a: 'x'.repeat(3_000_000) }), 401);
    expect((await event({ key: {} }, { instance: 'wb-nothing' })).body).toMatchObject({ ignored: true });
  });
  it('stores a message once, finds the customer and tells the right people', async () => {
    const c = await customer({ salesman_id: sales.id });
    const m = { key: { remoteJid: `${digits(c)}@s.whatsapp.net`, fromMe: false, id: 'TWICE' }, pushName: 'Ali', message: { conversation: '<b>Hello</b> need 10 cups' }, messageTimestamp: Math.floor(Date.now() / 1000) };
    await ok(event(m)); await ok(event(m));
    const chat = (await ok(sales.call('GET', '/inbox'))).rows.find((x: any) => x.contact_address === digits(c));
    expect(chat).toMatchObject({ name: c.name, unread_count: 1, last_body: '<b>Hello</b> need 10 cups', last_direction: 'in' });
    expect((await ok(sales.call('GET', '/notifications'))).rows[0]).toMatchObject({ kind: 'message_in', link: `/inbox/${chat.id}` });
    const one = await ok(sales.call('GET', `/inbox/${chat.id}`));
    expect(one).toMatchObject({ agreed: true, stopped: false, customer: { id: c.id }, balance: '0' });
    expect(one.messages).toHaveLength(1);
    await ok(sales.call('POST', `/inbox/${chat.id}/read`));
    expect((await ok(sales.call('GET', '/notifications'))).unread).toBe(0);
    // Someone else's customer stays hidden from a salesperson, and from the other company.
    const other = await customer({ salesman_id: accountant.id });
    await writes(digits(other), 'Secret');
    expect((await ok(sales.call('GET', '/inbox'))).rows.map((x: any) => x.contact_address)).not.toContain(digits(other));
    const hidden = (await get('/inbox')).rows.find((x: any) => x.contact_address === digits(other));
    await fail(sales.call('GET', `/inbox/${hidden.id}`), 404);
    await fail(b.owner('GET', `/inbox/${hidden.id}`), 404);
  });
  it('ignores groups and status updates', async () => {
    const before = (await get('/inbox')).total;
    await writes('x', 'hi', { key: { remoteJid: '12345-678@g.us', fromMe: false, id: 'G1' } });
    await writes('x', 'hi', { key: { remoteJid: 'status@broadcast', fromMe: false, id: 'G2' } });
    expect((await get('/inbox')).total).toBe(before);
  });
  it('answers a chat once, and shows what was delivered and read', async () => {
    const c = await customer(); await writes(digits(c), 'Price?');
    const chat = (await get('/inbox')).rows.find((x: any) => x.contact_address === digits(c));
    const body = { body: 'QAR 50 each', client_ref: 'reply-0001' };
    await ok(a.owner('POST', `/inbox/${chat.id}/messages`, body)); await ok(a.owner('POST', `/inbox/${chat.id}/messages`, body));
    expect((await get(`/inbox/${chat.id}`)).waiting).toHaveLength(1);
    await work();
    expect(of('send_text')).toEqual([{ action: 'send_text', instance: number.instance, number: digits(c), text: 'QAR 50 each' }]);
    let one = await get(`/inbox/${chat.id}`);
    expect(one.messages.at(-1)).toMatchObject({ direction: 'out', body: 'QAR 50 each', status: 'sent', author_name: 'Chat Co Owner' });
    const out = (await sql('SELECT external_id FROM message_queue WHERE recipient=$1', [digits(c)]))[0].external_id;
    await ok(event({ keyId: out, status: 'READ' }, { event: 'messages.update' })); await ok(event({ keyId: out, status: 'DELIVERY_ACK' }, { event: 'messages.update' }));
    one = await get(`/inbox/${chat.id}`);
    expect(one.messages.at(-1).status).toBe('read');
    expect(one.waiting).toHaveLength(0);
  });
  it('fetches a picture once and gives it only to those who may see the chat', async () => {
    const c = await customer({ salesman_id: accountant.id });
    await writes(digits(c), { imageMessage: { mimetype: 'image/jpeg', caption: 'Paid' } });
    await expect.poll(async () => (await sql('SELECT count(*)::int AS n FROM attachments WHERE entity_type=$1', ['message']))[0].n).toBeGreaterThan(0);
    const chat = (await get('/inbox')).rows.find((x: any) => x.contact_address === digits(c));
    const m = (await get(`/inbox/${chat.id}`)).messages[0];
    await fail(sales.call('GET', `/inbox/files/${m.id}`), 404);
    expect((await app.get((await import('../dist/messaging/inbound.js')).Inbound).file(a.id, m.id)).mime).toBe('image/jpeg');
    expect(of('media')).toHaveLength(1);
  });
});

describe('sending documents', () => {
  it('sends an approved quotation by itself, never before, and every revision needs a new approval', async () => {
    const c = await customer(); await writes(digits(c), 'Quote please');
    const q = await quote(c); await work();
    expect(sent()).toHaveLength(0);
    await fail(a.owner('POST', `/send/quotation/${q.id}`, {}), 409, /approved/);
    await approve(q.id); await work();
    expect(of('send_file')).toHaveLength(1);
    const s = of('send_file')[0];
    expect(s).toMatchObject({ number: digits(c), file: { mime: 'application/pdf', name: expect.stringMatching(/\.pdf$/) } });
    expect(Buffer.from(s.file.base64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(s.text).toContain(`Dear ${c.name}`); expect(s.text).toContain('QAR 100.00');
    expect((await get(`/quotations/${q.id}`)).status).toBe('sent');
    await work(); expect(sent()).toHaveLength(1);
    const r = await ok(a.owner('POST', `/quotations/${q.id}/revise`)); await work();
    expect(sent()).toHaveLength(1);
    await ok(a.owner('POST', `/quotations/${r.id}/submit`)); await work();
    expect(sent()).toHaveLength(1);
    await approve(r.id); await work();
    expect(sent()).toHaveLength(2);
  });
  it('keeps a message back for approval when the rule says so; editing, refusing and approving it work', async () => {
    await setRule('quotation', { mode: 'ask' });
    const c = await customer(); await writes(digits(c), 'Hi');
    const q = await quote(c); await approve(q.id); await work();
    expect(sent()).toHaveLength(0);
    const [m] = await about(q.id);
    expect(m.status).toBe('draft');
    await fail(sales.call('GET', `/message-log/${m.id}`), 403);
    await ok(accountant.call('PATCH', `/message-log/${m.id}`, { body: 'Our best price is attached.' }));
    const w = await approve(m.id, true, accountant.call);
    expect(w).toMatchObject({ type: 'message', party: c.name, module: 'message_log' });
    await fail(a.owner('POST', `/approvals/${w.id}`, { approve: true, note: null }), 409);
    await work();
    expect(of('send_file').map((x) => x.text)).toEqual(['Our best price is attached.']);
    const q2 = await quote(c); await approve(q2.id); await work();
    await approve((await about(q2.id))[0].id, false); await work();
    expect(sent()).toHaveLength(1);
    expect((await about(q2.id))[0].status).toBe('cancelled');
    await setRule('quotation', { mode: 'auto' });
  });
  it('sends nothing to people who did not agree, until staff write down that they did', async () => {
    const c = await customer(); const i = await invoice(c); await work();
    expect(sent()).toHaveLength(0);
    const [m] = await about(i.id);
    expect(m).toMatchObject({ status: 'blocked', blocked_reason: expect.stringMatching(/not written/) });
    await ok(accountant.call('POST', `/message-log/${m.id}/agreed`, { evidence: 'Signed the form' })); await work();
    expect(of('send_file')).toHaveLength(1);
    expect(of('send_file')[0].text).toContain('invoice');
  });
  it('uses email when WhatsApp is not possible and the customer has an address', async () => {
    const c = await customer({ email: 'buyer@cafe.test' }); await invoice(c); await work();
    expect(sent()).toHaveLength(1);
    expect(of('send_email')[0]).toMatchObject({ to: 'buyer@cafe.test', from_name: 'Chat Co', file: { mime: 'application/pdf' } });
  });
  it('stops for good after STOP, in the queue and for the future', async () => {
    const c = await customer(); await writes(digits(c), 'Hello');
    await rules({ start_hour: (new Date().getUTCHours() + 3 + 5) % 23, end_hour: (new Date().getUTCHours() + 3 + 5) % 23 + 1 });
    await sql("UPDATE conversations SET last_inbound_at = now() - interval '3 days' WHERE contact_address=$1", [digits(c)]);
    const i = await invoice(c); await work();
    expect((await about(i.id))[0]).toMatchObject({ status: 'queued', blocked_reason: 'Waits for the sending hours' });
    await writes(digits(c), ' Stop. ');
    expect((await about(i.id))[0].status).toBe('cancelled');
    await rules();
    const i2 = await invoice(c); await work();
    expect(sent()).toHaveLength(0);
    expect((await about(i2.id))[0]).toMatchObject({ status: 'blocked', blocked_reason: expect.stringMatching(/asked not/) });
    const chat = (await get('/inbox')).rows.find((x: any) => x.contact_address === digits(c));
    await fail(a.owner('POST', `/inbox/${chat.id}/messages`, { body: 'Please', client_ref: 'reply-0002' }), 409, /asked not/);
    await writes(digits(c), 'ok thanks'); // writing again is not an agreement
    await fail(a.owner('POST', `/inbox/${chat.id}/messages`, { body: 'Please', client_ref: 'reply-0003' }), 409);
    await ok(a.owner('POST', '/whatsapp/people/agreed', { phone: c.whatsapp, evidence: 'Asked us by phone' }));
    await ok(a.owner('POST', `/inbox/${chat.id}/messages`, { body: 'Welcome back', client_ref: 'reply-0004' })); await work();
    expect(of('send_text').at(-1).text).toBe('Welcome back');
  });
  it('the Send button: only with the right, only what stands, and a second time only on purpose', async () => {
    const c = await customer(); await writes(digits(c), 'Hi');
    await setRule('invoice', { mode: 'off' });
    const i = await invoice(c); await work(); expect(sent()).toHaveLength(0);
    const s = await get(`/send/invoice/${i.id}`);
    expect(s).toMatchObject({ can_send: true, agreed: true, text: expect.stringContaining('QAR 100.00') });
    await fail(sales.call('POST', `/send/invoice/${i.id}`, {}), 403);
    await fail(b.owner('GET', `/send/invoice/${i.id}`), 404);
    await fail(a.owner('GET', `/send/users/${i.id}`), 404);
    await ok(a.owner('POST', `/send/invoice/${i.id}`, { body: 'Here it is' }));
    await fail(a.owner('POST', `/send/invoice/${i.id}`, {}), 409, /already on its way/);
    await work();
    expect(of('send_file').at(-1).text).toBe('Here it is');
    await fail(a.owner('POST', `/send/invoice/${i.id}`, {}), 409, /ALREADY_SENT/);
    await ok(a.owner('POST', `/send/invoice/${i.id}`, { again: true })); await work();
    expect(of('send_file')).toHaveLength(2);
    // Voided while it waits: it never leaves.
    const v = await invoice(c); await ok(a.owner('POST', `/send/invoice/${v.id}`, {})); await ok(a.owner('POST', `/invoices/${v.id}/void`, { reason: 'Wrong' })); await work();
    expect(of('send_file')).toHaveLength(2);
    expect((await about(v.id))[0].status).toBe('cancelled');
    await setRule('invoice', { mode: 'auto' });
  });
});

describe('when things go wrong', () => {
  it('tries again only when the message certainly did not leave', async () => {
    const c = await customer(); await writes(digits(c), 'Hi');
    answer = () => ({ status: 400, body: { message: 'Connection Closed' } });
    const i = await invoice(c); await work(a.id, 2);
    expect((await about(i.id))[0]).toMatchObject({ status: 'queued', attempts: 1 });
    answer = () => ({ hang: true });
    await sql("UPDATE message_queue SET send_after=now() WHERE document_id=$1", [i.id]); await work(a.id, 2);
    expect((await about(i.id))[0]).toMatchObject({ status: 'failed', blocked_reason: expect.stringMatching(/may have arrived/) });
    const tries = of('send_file').length;
    answer = null; await work();
    expect(of('send_file')).toHaveLength(tries);
    expect((await get('/notifications')).rows[0].kind).toBe('message_failed');
    await ok(a.owner('POST', `/message-log/${(await about(i.id))[0].id}/retry`)); await work();
    expect((await about(i.id))[0].status).toBe('sent');
  });
  it('a message that was on its way when the server stopped is not sent again by itself', async () => {
    const c = await customer(); await writes(digits(c), 'Hi');
    const i = await invoice(c); await worker.events(a.id);
    await sql("UPDATE message_queue SET status='sending', sending_at=now()-interval '10 minutes', attempts=1 WHERE document_id=$1", [i.id]);
    await messages.recover(a.id); await work();
    expect(sent()).toHaveLength(0);
    expect((await about(i.id))[0].status).toBe('failed');
  });
  it('two workers at once send every message once', async () => {
    const list = await Promise.all([1, 2, 3, 4].map(() => customer()));
    for (const c of list) { await writes(digits(c), 'Hi'); await invoice(c); }
    for (let k = 0; k < 8; k++) {
      await sql("UPDATE message_queue SET send_after = now() WHERE status='queued'"); await sql("UPDATE message_queue SET sending_at = sending_at - interval '1 minute' WHERE sending_at > now() - interval '40 seconds'");
      await Promise.all([worker.events(a.id), worker.events(a.id)]); await Promise.all([messages.sendDue(a.id, 2), messages.sendDue(a.id, 2), messages.sendDue(a.id, 2)]);
    }
    expect(of('send_file').map((x) => x.number).sort()).toEqual(list.map(digits).sort());
  });
  it('a blocked number stops everything automatic and no other number takes over', async () => {
    const x = await ok(a.owner('POST', '/whatsapp', { phone: '+97455550002', label: 'Backup' }));
    await sql("UPDATE whatsapp_numbers SET status='connected' WHERE id=$1", [x.id]);
    await ok(a.owner('PATCH', `/whatsapp/${number.id}`, { phone: '+97455550001', label: 'Sales', jobs: ['sales', 'accounts', 'purchase', 'van'], backup_number_id: x.id, daily_limit: 100 }));
    // An ordinary break: the backup number helps.
    await sql("UPDATE whatsapp_numbers SET status='disconnected' WHERE id=$1", [number.id]);
    const c = await customer(); await writes(digits(c), 'Hi');
    await invoice(c); await work();
    expect(of('send_file')).toHaveLength(1); expect(of('send_file')[0].instance).not.toBe(number.instance);
    await sql("UPDATE whatsapp_numbers SET status='connected' WHERE id=$1", [number.id]);
    await ok(event({ state: 'close', statusReason: 403 }, { event: 'connection.update' }));
    const w = await get('/whatsapp');
    expect(w.numbers[0].status).toBe('banned'); expect(w.rules.automation_paused_at).toBeTruthy();
    await invoice(c); await work();
    expect(of('send_file')).toHaveLength(1);
    await fail(a.owner('POST', '/whatsapp/resume'), 409, /restricted/);
    await ok(a.owner('POST', `/whatsapp/${number.id}/checked`)); await sql("UPDATE whatsapp_numbers SET status='connected' WHERE id=$1", [number.id]);
    await ok(a.owner('POST', '/whatsapp/resume')); await work();
    expect(of('send_file')).toHaveLength(2);
    await sql("UPDATE whatsapp_numbers SET status='disconnected' WHERE id=$1", [x.id]); await ok(a.owner('DELETE', `/whatsapp/${x.id}`));
  });
  it('keeps to the daily limit for people who did not write first', async () => {
    await ok(a.owner('PATCH', `/whatsapp/${number.id}`, { phone: '+97455550001', label: 'Sales', jobs: ['sales', 'accounts', 'purchase', 'van'], daily_limit: 0 }));
    const c = await customer(); await writes(digits(c), 'Hi'); await sql("UPDATE conversations SET last_inbound_at = now() - interval '3 days' WHERE contact_address=$1", [digits(c)]);
    const i = await invoice(c); await work(); expect(sent()).toHaveLength(0);
    expect((await about(i.id))[0].blocked_reason).toMatch(/limit for today/);
    await ok(a.owner('PATCH', `/whatsapp/${number.id}`, { phone: '+97455550001', label: 'Sales', jobs: ['sales', 'accounts', 'purchase', 'van'], daily_limit: 100 }));
    await sql("UPDATE message_queue SET send_after=now(), blocked_reason=null WHERE document_id=$1", [i.id]); await work();
    expect(sent()).toHaveLength(1);
  });
});

describe('daily work', () => {
  it('follows up a quotation, stops when the customer answers, and expires it after its last day', async () => {
    await setRule('quotation_followup', { mode: 'auto', after_days: 3 });
    const [c, d] = [await customer(), await customer()];
    for (const x of [c, d]) await writes(digits(x), 'Quote');
    const [q, r] = [await quote(c), await quote(d)]; await approve(q.id); await approve(r.id); await work();
    expect(of('send_file')).toHaveLength(2);
    await writes(digits(d), 'Let me think');
    const later = new Date(Date.now() + 4 * 86_400_000);
    await sql("UPDATE follow_ups SET due_at = now() - interval '1 hour' WHERE quotation_id = ANY($1)", [[q.id, r.id]]);
    await worker.company(a.id, later); await worker.company(a.id, later); await work();
    const followed = of('send_text').filter((x) => [digits(c), digits(d)].includes(x.number));
    expect(followed.map((x) => x.number)).toEqual([digits(c)]);
    expect(followed[0].text).toContain('follow up');
    await sql("UPDATE quotations SET valid_until = current_date - 2 WHERE id=$1", [q.id]); await sql("DELETE FROM job_runs WHERE job='quotation_expiry'");
    await worker.company(a.id);
    expect((await get(`/quotations/${q.id}`)).status).toBe('expired');
    expect((await get(`/quotations/${r.id}`)).status).toBe('sent');
    await fail(a.owner('POST', `/send/quotation/${q.id}`, { again: true }), 409);
  });
  it('reminds of late invoices in one message, not while a payment is being checked', async () => {
    await setRule('payment_reminder', { mode: 'auto', after_days: 1, every_days: 7 }); await setRule('invoice', { mode: 'off' });
    const [c, d] = [await customer(), await customer()];
    const back = async (x: any, price: string) => { const i = await invoice(x, {}, price); await sql('UPDATE invoices SET due_date = current_date - 5 WHERE id=$1', [i.id]); return i; };
    for (const x of [c, d]) await writes(digits(x), 'Hi');
    await back(c, '50'); await back(c, '25.5'); const paid = await back(d, '30');
    const claim = await ok(a.owner('POST', '/payment-claims', { customer_id: d.id, invoice_id: paid.id, amount: '60', method: 'bank' }));
    const nine = new Date(`${day()}T07:00:00Z`);
    await sql("DELETE FROM job_runs WHERE job='payment_reminders'"); await worker.company(a.id, nine); await worker.company(a.id, nine); await work(a.id, 10);
    const mine = of('send_text').filter((x) => [digits(c), digits(d)].includes(x.number));
    expect(mine).toHaveLength(1);
    expect(mine[0].text).toContain('QAR 151.00'); expect(mine[0].number).toBe(digits(c));
    await sql("DELETE FROM job_runs WHERE job='payment_reminders'"); await worker.company(a.id, nine); await work();
    expect(of('send_text').filter((x) => x.number === digits(c))).toHaveLength(1);

    // The mark never pays the invoice; the payment of staff does, and closes the mark.
    expect((await get(`/send/invoice/${paid.id}`)).claims).toHaveLength(1);
    expect((await get(`/invoices/${paid.id}`)).amount_paid).toBe('0');
    const account = (await get('/banking')).find((x: any) => x.kind === 'bank');
    const pay = { party_id: d.id, method: 'bank', amount: '60', bank_account_id: account.id, allocations: 'oldest', claim_id: claim.id };
    await fail(a.owner('POST', '/payments-received', { ...pay, party_id: c.id }), 409, /already handled/);
    const p = await ok(accountant.call('POST', '/payments-received', { ...pay, draft: true }));
    expect((await get(`/payment-claims/${claim.id}`))).toMatchObject({ status: 'open', payment_id: p.id });
    await ok(accountant.call('POST', `/payments-received/${p.id}/post`));
    expect((await get(`/payment-claims/${claim.id}`)).status).toBe('confirmed');
    expect((await get(`/invoices/${paid.id}`)).amount_paid).toBe('60');
    await ok(a.owner('POST', `/payments-received/${p.id}/void`, { reason: 'Bounced' }));
    expect((await get(`/payment-claims/${claim.id}`))).toMatchObject({ status: 'open', payment_id: null });
    await fail(sales.call('POST', `/payment-claims/${claim.id}/dismiss`, {}), 403);
    await ok(a.owner('POST', `/payment-claims/${claim.id}/dismiss`, { note: 'Old receipt' }));
    await setRule('payment_reminder', { mode: 'off', after_days: 1, every_days: 7 }); await setRule('invoice', { mode: 'auto' });
  });
  it('says a few days before the due date what is to be paid, once, and not when it is paid by then', async () => {
    expect((await get('/automation-rules')).rules.find((r: any) => r.key === 'payment_due_soon').value).toEqual({ mode: 'ask', before_days: 3 });
    await fail(a.owner('PUT', '/automation-rules/payment_due_soon', { mode: 'ask', before_days: 0 }), 400);
    await setRule('invoice', { mode: 'off' });
    const [c, d, e] = [await customer(), await customer(), await customer()];
    for (const x of [c, d, e]) await writes(digits(x), 'Hi');
    const due = async (x: any, days: number, price: string) => { const i = await invoice(x, {}, price); await sql('UPDATE invoices SET doc_date = current_date - 20, due_date = $2::date WHERE id=$1', [i.id, day(days)]); return i; };
    await due(c, 3, '50'); await due(c, 3, '10.25'); await due(c, 4, '70'); const paid = await due(d, 3, '30'); await due(e, 2, '11');
    const nine = new Date(`${day()}T07:00:00Z`);
    const run = async () => { await sql("DELETE FROM job_runs WHERE job='payment_due_soon'"); await worker.company(a.id, nine); };
    await run(); await run();
    const made = (await log('&purpose=payment_due_soon')).filter((m: any) => [c.name, d.name, e.name].includes(m.party_name));
    expect(made.map((m: any) => [m.party_name, m.status]).sort()).toEqual([[c.name, 'draft'], [d.name, 'draft']].sort());
    await work(); expect(of('send_text')).toHaveLength(0);
    for (const m of made) { const w = (await get('/approvals')).find((x: any) => x.document_id === m.id); expect(w, 'waits for approval').toBeTruthy(); if (m.party_name === d.name) { const p = await ok(a.owner('POST', '/payments-received', { party_id: d.id, method: 'cash', amount: '60', allocations: [{ id: paid.id, amount: '60' }] })); expect(p.id).toBeTruthy(); } await a.owner('POST', `/approvals/${w.id}`, { approve: true }); }
    await work(a.id, 10);
    const texts = of('send_text').filter((x) => [digits(c), digits(d), digits(e)].includes(x.number));
    expect(texts).toHaveLength(1); expect(texts[0].number).toBe(digits(c)); expect(texts[0].text).toContain('QAR 120.50'); expect(texts[0].text).not.toContain('140');
    // It counts with the other reminders of the week.
    await rules({ max_reminders_per_week: 1 }); await setRule('payment_due_soon', { mode: 'auto', before_days: 4 }); calls = [];
    await run(); await work(a.id, 10);
    expect(of('send_text').filter((x) => x.number === digits(c))).toHaveLength(0);
    await rules(); await setRule('payment_due_soon', { mode: 'off', before_days: 3 }); await setRule('invoice', { mode: 'auto' });
  });
  it('sends a statement for the dates that were chosen, as a PDF', async () => {
    const c = await customer({ email: 'accounts@cafe.test' }); await writes(digits(c), 'Hi');
    await setRule('invoice', { mode: 'off' }); const old = await invoice(c, {}, '100'); await sql('UPDATE invoices SET doc_date = $2::date WHERE id=$1', [old.id, day(-40)]); await invoice(c, {}, '25');
    const s = await get(`/send/statement/${c.id}?from=${day(-10)}&to=${day()}`);
    expect(s).toMatchObject({ can_send: true, party: { name: c.name } }); expect(s.text).toContain('QAR 250.00');
    await ok(a.owner('POST', `/send/statement/${c.id}`, { via: 'whatsapp', from: day(-10), to: day() }));
    await fail(a.owner('POST', `/send/statement/${c.id}`, { via: 'whatsapp', from: day(-10), to: day() }), 409, /already on its way/);
    await work();
    await fail(a.owner('POST', `/send/statement/${c.id}`, { via: 'whatsapp', from: day(-10), to: day() }), 409, /ALREADY_SENT/);
    expect(of('send_file').filter((x) => x.number === digits(c))).toHaveLength(1);
    const m = (await log('&purpose=statement'))[0];
    expect(m).toMatchObject({ party_name: c.name, status: 'sent' }); expect(await get(`/message-log/${m.id}`)).toBeTruthy();
    // Another period is another statement; another company, and a salesman of somebody else, see none of it.
    await ok(a.owner('POST', `/send/statement/${c.id}`, { via: 'email', from: day(-60), to: day() })); await work(); expect(of('send_email').length).toBe(1);
    await fail(b.owner('GET', `/send/statement/${c.id}`), 404); await fail(b.owner('POST', `/send/statement/${c.id}`, {}), 404);
    await fail(a.owner('GET', `/send/statement/${c.id}?from=nonsense`), 400);
    await setRule('invoice', { mode: 'auto' });
  });
  it('tells who closes the day when it is late and nobody did', async () => {
    const at = (h: string) => new Date(`${day()}T${h}:05:00Z`); // three hours behind Qatar
    const told = async () => (await get('/notifications')).rows.filter((x: any) => x.kind === 'day_not_closed').length;
    await sql("DELETE FROM job_runs WHERE job='day_not_closed'");
    const before = await told();
    await worker.company(a.id, at('19')); expect(await told()).toBe(before);
    await worker.company(a.id, at('20')); await worker.company(a.id, at('20')); expect(await told()).toBe(before + 1);
    await worker.company(b.id, at('20')); expect((await ok(b.owner('GET', '/notifications'))).rows.filter((x: any) => x.kind === 'day_not_closed')).toHaveLength(0);
    expect((await ok(sales.call('GET', '/notifications'))).rows.filter((x: any) => x.kind === 'day_not_closed')).toHaveLength(0);
  });
  it('makes a recurring invoice and journal once on their day, and says why when it cannot', async () => {
    const c = await customer(); const i = await invoice(c);
    const p = await ok(a.owner('POST', '/recurring-invoices', { template_id: i.id, name: 'Rent', period: 'month', starts_on: day(), auto_submit: true }));
    // The copied invoice is today's, so today does not get a second one.
    expect(p.next_run_on.slice(0, 10) > day()).toBe(true);
    expect((await get(`/recurring-invoices/dates?period=month&every_n=1&starts_on=${day()}`))[0].slice(0, 10)).toBe(day());
    expect((await get(`/recurring-invoices/dates?period=month&every_n=1&starts_on=${day()}&template_id=${i.id}`))[0].slice(0, 10)).toBe(p.next_run_on.slice(0, 10));
    await sql('UPDATE recurring_invoices SET next_run_on=$1', [day()]);
    const accounts = await get('/journals/options'); const by = (code: string) => accounts.find((x: any) => x.code === code).id;
    const j = await ok(a.owner('POST', '/journals', { memo: 'Depreciation', lines: [{ account_id: by('6100'), debit: '75' }, { account_id: by('4200'), credit: '75' }] }));
    await ok(a.owner('POST', '/recurring-journals', { template_id: j.id, period: 'week', starts_on: day(), auto_submit: true })); await sql('UPDATE recurring_journals SET next_run_on=$1', [day()]);
    await fail(a.owner('POST', '/recurring-journals', { template_id: i.id, period: 'week', starts_on: day(), auto_submit: true }), 400);
    const noon = new Date(`${day()}T09:00:00Z`);
    await sql("DELETE FROM job_runs WHERE job LIKE 'recurring%'"); await worker.company(a.id, noon); await worker.company(a.id, noon);
    const one = await get(`/recurring-invoices/${p.id}`);
    expect(one.last_document).toMatchObject({ status: 'posted' }); expect(one.next_run_on.slice(0, 10) > day()).toBe(true);
    expect(await get(`/invoices/${one.last_document.id}`)).toMatchObject({ total: '100', customer: { id: c.id } });
    expect((await sql('SELECT count(*)::int AS n FROM invoices WHERE customer_id=$1', [c.id]))[0].n).toBe(2);
    expect((await get('/recurring-journals')).rows[0].last_run_on.slice(0, 10)).toBe(day());
    await sql('UPDATE recurring_invoices SET next_run_on=$2 WHERE id=$1', [p.id, day()]); await ok(a.owner('POST', `/invoices/${i.id}/void`, { reason: 'x' }));
    await sql("DELETE FROM job_runs WHERE job LIKE 'recurring%'"); await worker.company(a.id, noon);
    expect((await get('/recurring-invoices?status=problem')).rows[0].last_error).toMatch(/withdrawn/);
    await fail(b.owner('GET', `/recurring-invoices/${p.id}`), 404);
  });
  it('sends the owner the closed day, with the same figures as the books', async () => {
    await ok(a.owner('PUT', '/daily-report', { mode: 'auto', recipients: ['5550 7777'] }));
    const pre = await get('/day-closing/preview');
    const c = await ok(a.owner('POST', '/day-closing', { counts: pre.cash.map((x: any) => ({ bank_account_id: x.id, counted: x.expected })) }));
    await work();
    const r = of('send_text').filter((x) => x.number === '97455507777');
    expect(r).toHaveLength(1);
    expect(r[0].text).toContain('*Chat Co*'); expect(r[0].text).toMatch(/Customers owe: QAR/);
    await sql("DELETE FROM job_runs WHERE job='day_not_closed'"); const told = async () => (await get('/notifications')).rows.filter((x: any) => x.kind === 'day_not_closed').length; const was = await told(); await worker.company(a.id, new Date(`${day()}T20:05:00Z`)); expect(await told()).toBe(was);
    expect((await get('/daily-report')).rows[0]).toMatchObject({ id: c.id, messages: [{ to: '+97455507777', status: 'sent' }] });
  });
});

describe('separation', () => {
  it('a company without WhatsApp sends nothing, and no list shows another company', async () => {
    await work(b.id);
    for (const path of ['/message-log', '/inbox', '/payment-claims', '/recurring-invoices', '/recurring-journals']) expect((await ok(b.owner('GET', path))).total, path).toBe(0);
    expect((await ok(b.owner('GET', '/notifications'))).rows).toHaveLength(0);
    for (const m of (await log()).slice(0, 3)) await fail(b.owner('GET', `/message-log/${m.id}`), 404);
    await fail(a.owner('PUT', '/whatsapp/templates/quotation', { language: 'en', body: 'Hi {{secret}}' }), 400, /secret/);
    await fail(a.owner('PUT', '/whatsapp/templates/constructor', { language: 'en', body: 'Hi' }), 404);
    await ok(a.owner('PUT', '/whatsapp/templates/quotation', { language: 'en', body: 'Hi {{customer}}, {{number}}' }));
    expect((await get('/whatsapp/templates')).find((t: any) => t.key === 'quotation')).toMatchObject({ en: 'Hi {{customer}}, {{number}}', changed: { en: true, ar: false } });
    expect((await ok(b.owner('GET', '/whatsapp/templates'))).find((t: any) => t.key === 'quotation').changed.en).toBe(false);
  });
});

describe('emails and the website', () => {
  let address = '';
  const mail = (over: object = {}, key = HOOK) => client()('POST', '/hooks/email', { id: `<${++ids}@mail.test>`, to: ['Sales <x@elsewhere.test>', address], from: { address: 'Buyer@Hotel.test', name: 'Hotel buyer' }, subject: 'Need cups', text: 'Please send 200 cups', ...over }, { authorization: `Bearer ${key}` });
  const chats = async () => (await get('/inbox?size=100')).rows.filter((c: any) => c.via === 'email' && c.last_inbound_at);
  it('brings an email into the inbox of the right company, once, with its files', async () => {
    address = (await get('/company/ways-in')).mail;
    expect(address).toMatch(/^inbox\+[0-9a-f]{42}@supply\.test$/);
    const hotel = await customer({ name: 'Grand Hotel', email: 'buyer@hotel.test', whatsapp: null });
    await fail(mail({}, 'x'.repeat(40)), 401);
    // An address nobody gave out, and one with another company's number.
    expect(await ok(mail({ to: ['inbox@supply.test'] }))).toMatchObject({ ignored: true });
    expect(await ok(mail({ to: [address.replace(/[0-9a-f]{32}/, b.id.replaceAll('-', ''))] }))).toMatchObject({ ignored: true });
    const pdf = { name: '../LPO 7.pdf', mime: 'application/pdf', base64: Buffer.from('%PDF-1.4').toString('base64') };
    const letter = { id: '<same@mail.test>', text: 'Please see our order.\r\n\r\nOn Mon, 1 Jan 2027 at 10:00, Chat Co wrote:\r\n> Dear customer', files: [pdf, { name: 'x.exe', mime: 'application/x-msdownload', base64: 'TVo=' }] };
    await ok(mail(letter)); await ok(mail(letter));
    const [c, ...more] = await chats();
    expect(more.filter((x: any) => x.contact_address === c.contact_address)).toEqual([]); expect(c).toMatchObject({ name: 'Grand Hotel', contact_address: 'buyer@hotel.test', unread_count: 2 });
    const full = await get(`/inbox/${c.id}`);
    expect(full.customer.id).toBe(hotel.id);
    expect(full.messages).toMatchObject([{ kind: 'text', subject: 'Need cups', body: 'Please see our order.' }, { kind: 'document', file_name: expect.stringMatching(/LPO 7\.pdf$/), mime_type: 'application/pdf' }]);
    expect(full.messages[1].file_name).not.toMatch(/\//);
    expect((await a.owner('GET', `/inbox/files/${full.messages[1].id}`)).status).toBe(200);
    expect((await ok(b.owner('GET', '/inbox'))).total).toBe(0);
  });
  it('answers by email under the same subject, and the answer comes back to the inbox', async () => {
    const [c] = await chats();
    await ok(a.owner('POST', `/inbox/${c.id}/messages`, { body: 'We will send a quotation today.', client_ref: 'mail-reply-1' }));
    await work();
    expect(of('send_email').at(-1)).toMatchObject({ to: 'buyer@hotel.test', subject: 'Re: Need cups', reply_to: address });
    const e = await ok(a.owner('POST', `/inbox/${c.id}/enquiry`, { subject: 'Cups', notes: null }));
    expect(await get(`/enquiries/${e.id}`)).toMatchObject({ contact_email: 'buyer@hotel.test', contact_phone: null, source: 'email' });
  });
  it('leaves out newsletters, its own emails and forged ones', async () => {
    const before = (await chats()).length;
    for (const x of [{ from: { address: 'news@shop.test' }, bulk: true }, { from: { address: 'robot@shop.test' }, automatic: true }, { from: { address: address } }]) await ok(mail(x));
    expect(await chats()).toHaveLength(before);
    // An email that failed its checks cannot stop messages to the customer it names.
    await ok(mail({ text: 'STOP', forged: true }));
    const full = await get(`/inbox/${(await chats())[0].id}`);
    expect(full.stopped).toBe(false); expect(full.messages.at(-1).body).toMatch(/may not be from/);
    await ok(mail({ text: 'Stop' })); expect((await get(`/inbox/${(await chats())[0].id}`)).stopped).toBe(true);
  });
  it('takes enquiries from a page anyone can open, until the link is changed', async () => {
    const stranger = client();
    expect((await get('/company/ways-in')).form).toBeNull();
    await fail(sales.call('POST', '/company/ways-in/form', { on: true }), 403);
    const { form } = await ok(a.owner('POST', '/company/ways-in/form', { on: true }));
    const key = form.split('/').pop();
    expect(await ok(stranger('GET', `/public/enquiry/${key}`))).toEqual({ name: 'Chat Co', name_ar: null, logo: false });
    const send = (over: object = {}, k = key, who = client()) => who('POST', `/public/enquiry/${k}`, { name: 'Omar', phone: '5512 3456', message: 'Do you deliver to Al Wakra?', ...over });
    await fail(send({ phone: '' }), 400, /phone number or an email/); await fail(send({ message: '' }), 400, /what you need/); await fail(send({ customer_id: b.id }), 400);
    await ok(send({ company: 'Omar Cafe', email: 'O@cafe.test', items: [{ description: 'Napkins', quantity: '40' }, { description: 'Straws', quantity: '10' }] }));
    await ok(send({ website: 'http://spam.test' })); // a program filled in the hidden field
    const found = (await get('/enquiries?source=website')).rows;
    expect(found).toMatchObject([{ subject: '40 x Napkins and 1 more', contact_name: 'Omar, Omar Cafe', status: 'new' }]);
    expect(await get(`/enquiries/${found[0].id}`)).toMatchObject({ customer: null, contact_email: 'o@cafe.test', contact_phone: '5512 3456', items: [{ description: 'Napkins' }, { description: 'Straws' }] });
    expect((await get('/notifications')).rows.some((x: any) => /Omar.*website/.test(x.title))).toBe(true);
    const one = client(); let last = 0;
    for (let i = 0; i < 11; i++) last = (await send({}, key, one)).status;
    expect(last).toBe(429);
    const next = (await ok(a.owner('POST', '/company/ways-in/form', { on: true }))).form.split('/').pop();
    await fail(send({}, key), 404); await fail(send({}, next.slice(0, 40) + '00000000'), 404); await ok(send({}, next));
    await ok(a.owner('PUT', '/modules/enquiries', { state: 'disabled', confirm: true })); await fail(send({}, next), 404);
    await ok(a.owner('PUT', '/modules/enquiries', { state: 'enabled' })); await ok(a.owner('POST', '/company/ways-in/form', { on: false })); await fail(send({}, next), 404);
  });
});
