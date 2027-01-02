/**
 * `pnpm demo`: fills a separate demo company, and a few more for the Superadmin, so that every page has something to show.
 * It works through the same API as people do, so prices, stock and accounts are as real as in a real company. It refuses to
 * run in production, it never touches a company that is there already, and nothing it writes can reach a real person:
 * messages go to a stand-in inside this program, and automatic sending stays paused afterwards.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { deflateSync, crc32 } from 'node:zlib';

if (existsSync('../../.env')) process.loadEnvFile('../../.env');
if (process.env.NODE_ENV === 'production') stop('This is a production server. Demo data is only for a test installation.');
const port = process.env.API_PORT ?? 4000;
// Its worker would pick up the demo messages and send them for real.
if (await fetch(`http://127.0.0.1:${port}/api/v1/health`).then(() => true, () => false)) stop('The app is running. Stop it first (Ctrl+C where "pnpm dev" runs), then run this again.');

const PASSWORD = 'Demo-Supply-2026';
const HOOK = randomBytes(32).toString('hex');
let sent = 0;
const gateway = createServer((req, res) => { req.resume().on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 200, body: { key: { id: `DEMO${++sent}${randomUUID()}` } } }))); });
await new Promise<void>((r) => gateway.listen(0, '127.0.0.1', r));
Object.assign(process.env, { WORKER: 'off', REDIS_URL: '', TRUST_PROXY: '0', MESSAGE_GATEWAY_URL: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/`, MESSAGE_GATEWAY_KEY: HOOK, MESSAGE_HOOK_KEY: HOOK, ANTHROPIC_API_KEY: 'demo', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' });

// Only now: these read the settings above.
const { createApp } = await import('./app.js');
const { Db } = await import('./db.js');
const { SessionService } = await import('./auth/sessions.js');
const { hashPassword } = await import('./auth/passwords.js');
const { RateLimiter } = await import('./common/rate-limit.js');
const { Worker } = await import('./messaging/worker.js');
const { Messages } = await import('./messaging/messages.js');
const { DailyAgents } = await import('./ai/daily.js');

const app = await createApp({ quiet: true });
await app.listen(0, '127.0.0.1');
const base = `${await app.getUrl()}/api/v1`;
const db = app.get(Db);
const sessions = app.get(SessionService);
const password_hash = await hashPassword(PASSWORD);

type Body = Record<string, unknown>;
type Api = <T = any>(method: string, path: string, body?: Body, headers?: Record<string, string>) => Promise<T>;
const as = (token?: string): Api => async (method, path, body, headers) => {
  (app.get(RateLimiter) as unknown as { memory: Map<string, unknown> }).memory.clear();
  const r = await fetch(base + path, { method, body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-requested-with': 'webbea', ...(token && { authorization: `Bearer ${token}` }), ...headers } });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
};
const enter = async (email: string) => as((await as()('POST', '/auth/login', { email, password: PASSWORD, token: true })).token);

/** Company time, as the app counts days. */
const day = (n = 0) => new Date(Date.now() + 3 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const at = (n: number, hour = 10) => `${day(n)}T${String(hour).padStart(2, '0')}:00:00+03:00`;
const month = (back = 0) => { const d = new Date(`${day().slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - back); return d.toISOString().slice(0, 7); };
/** The same numbers on every run. */
let seed = 20_261;
const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const pick = <T>(list: readonly T[]) => list[rnd(list.length)]!;
/** Not given out to anyone in Qatar, so a message can never reach a real phone. */
let phones = 0;
const phone = () => `+974 1000 ${String(++phones).padStart(4, '0')}`;

/** A signature, drawn as a line on a clear PNG. */
function signature(k: number) {
  const [w, h] = [260, 80]; const rows = Buffer.alloc(h * (w + 1));
  for (let x = 20; x < 235; x += 0.2) {
    const y = 40 + Math.sin(x / (9 + (k % 4))) * (24 - x / 14) + Math.sin(x / 23 + k) * 10;
    for (const d of [0, 1]) { const i = Math.round(y + d) * (w + 1) + 1 + Math.round(x + d); if (i > 0 && i < rows.length) rows[i] = 1; }
  }
  const chunk = (type: string, data: Buffer) => { const b = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(b.length + 8); out.writeUInt32BE(data.length); b.copy(out, 4); out.writeUInt32BE(crc32(b), b.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 3], 8);
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('PLTE', Buffer.from([255, 255, 255, 28, 45, 90])), chunk('tRNS', Buffer.from([0, 255])), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

const COMPANY = 'Demo Supplies Trading';
const OWNER = 'owner@demo.test';
const PEOPLE = [['Sales Manager', 'Fatima Noor', 'manager'], ['Salesman', 'Ahmed Salim', 'sales'], ['Salesman', 'Suresh Kumar', 'sales2'], ['Van Salesman', 'Bilal Khan', 'van'], ['Storekeeper', 'Joseph Mathew', 'store'], ['Purchase', 'Anita Roy', 'purchase'], ['Accountant', 'Maria Santos', 'accounts'], ['Driver', 'Raju Thapa', 'driver'], ['Viewer / Auditor', 'David Cole', 'viewer']] as const;
/** More companies for the Superadmin: name, sector, owner, plan, currency, paid for how many days more, age in days, AI cost a day. */
const OTHERS = [
  ['Demo Fresh Foods', 'food', 'Leena Thomas', 'owner@demofoods.test', 'large', 'AED', 12, 140, 0.41],
  ['Demo Pack Industries', 'plastic', 'Omar Haddad', 'owner@demopack.test', 'small', 'SAR', -6, 96, 0.08],
  ['Demo Build Materials', 'building', 'George Varghese', 'owner@demobuild.test', 'small', 'OMR', 90, 60, 0],
  ['Demo Hygiene Supplies', 'cleaning', 'Sara Yusuf', 'owner@demohygiene.test', 'small', 'KWD', -40, 120, 0],
  ['Demo Hotel Supplies', 'horeca', 'Peter Dsouza', 'owner@demohotel.test', 'large', 'BHD', 300, 9, 0.22],
] as const;
type Key = (typeof PEOPLE)[number][2];

let company = '';
const others: string[] = [];
let rootToken = '';
const say = (text: string) => console.log(`  ${text}`);
try {
  const admin = await db.platform((tx) => tx.users.findFirst({ where: { is_platform_admin: true, status: 'active', deleted_at: null }, orderBy: { created_at: 'asc' } }));
  if (!admin) stop('There is no platform admin yet. Run "pnpm db:setup" first.');
  if (await db.platform((tx) => tx.users.count({ where: { email: OWNER } }))) {
    if (!process.argv.includes('--again')) stop(`The demo company is there already: sign in as ${OWNER} with ${PASSWORD}.\nFor a new one, run "pnpm demo --again". The old one is suspended and kept.`);
    for (const u of await db.platform((tx) => tx.users.findMany({ where: { is_owner: true, email: { in: [OWNER, ...OTHERS.map((x) => x[3])] } } }))) await aside(u.company_id!);
  }
  console.log('Making the demo data. This takes less than a minute.');
  // The Superadmin's own password is not needed: a session of a few minutes is, and it is ended below.
  rootToken = await sessions.create({ id: admin.id, company_id: null }, '127.0.0.1', 'Demo data');
  const root = as(rootToken);
  await superadmin(root);
  await fill();
  const admins = admin.email;
  console.log(`\nDone. Start the app with "pnpm dev" and open ${process.env.WEB_ORIGIN ?? 'http://localhost:3000'}\n`);
  console.log(`  Superadmin   ${admins}   (your own password, from .env)`);
  for (const [role, email] of [['Owner', OWNER], ...PEOPLE.map(([r, , k]) => [r, `${k}@demo.test`])]) console.log(`  ${role!.padEnd(17)}${email!.padEnd(24)}${PASSWORD}`);
} catch (e) {
  console.error(`\nThe demo data could not be finished: ${(e as Error).message}`);
  // What is half made is put away, so that the next run can start afresh.
  for (const id of [company, ...others]) if (id) await aside(id).catch(() => {});
  process.exitCode = 1;
} finally {
  if (rootToken) await db.platform((tx) => tx.sessions.updateMany({ where: { user_agent: 'Demo data', revoked_at: null }, data: { revoked_at: new Date() } })).catch(() => {});
  await app.close();
  gateway.close();
}

function stop(why: string): never { console.error(why); process.exit(1); }
/** Suspends a demo company and frees its email addresses. Nothing is deleted. */
async function aside(id: string) {
  const tag = randomBytes(3).toString('hex');
  await db.platform(async (tx) => {
    for (const u of await tx.users.findMany({ where: { company_id: id } })) await tx.users.update({ where: { id: u.id }, data: { email: `${tag}.${u.email}` } });
    const c = await tx.companies.findUniqueOrThrow({ where: { id } });
    await tx.companies.update({ where: { id }, data: { status: 'suspended', name: `${c.name} (old ${tag})`.slice(0, 150) } });
  });
}

/** Plans, companies in every state and what their AI cost, for the Superadmin pages. */
async function superadmin(root: Api) {
  const plans: { id: string; name: string }[] = await root('GET', '/platform/plans');
  const { modules } = await root('GET', '/platform/options');
  const all = modules.map((m: { key: string }) => m.key);
  const plan = async (name: string, max_users: number, max_whatsapp_numbers: number, monthly_ai_budget: number, keys: string[]) => plans.find((p) => p.name === name)?.id ?? (await root('POST', '/platform/plans', { name, max_users, max_whatsapp_numbers, monthly_ai_budget, module_keys: keys, is_active: true })).id as string;
  const small = await plan('Demo Starter', 3, 1, 5, all.filter((k: string) => !/^(van_|vehicles|routes|trips|live_|agent)/.test(k)));
  const large = await plan('Demo Business', 50, 5, 60, all);

  const add = async (name: string, sector: string, owner: string, email: string, plan_id: string, currency: string, ends: number | null, ageDays: number, cost: number) => {
    const c = await root('POST', '/platform/companies', { name, sector, currency, plan_id, owner_name: owner, owner_email: email, ends_on: ends === null ? null : day(ends) });
    await db.platform(async (tx) => {
      await tx.users.updateMany({ where: { company_id: c.id }, data: { password_hash, must_change_password: false } });
      await tx.companies.update({ where: { id: c.id }, data: { created_at: new Date(Date.now() - ageDays * 86_400_000) } });
    });
    if (cost) await db.tenant(c.id, async (tx) => { for (let d = 0; d < Math.min(ageDays, 80); d += 2) { const v = (cost * (60 + rnd(80))) / 100; await tx.usage_records.create({ data: { company_id: c.id, usage_date: new Date(day(-d)), metric: 'ai', quantity: Math.round(v * 90_000), cost: v.toFixed(6) } }); } });
    // What the AI page of the platform counts for this month.
    if (cost) await db.platform((tx) => tx.$executeRaw`INSERT INTO ai_use (day, company_id, calls, cost) SELECT day, company_id, ceil(cost * 30)::int, cost FROM (SELECT usage_date AS day, company_id, sum(cost) AS cost FROM usage_records WHERE company_id = ${c.id}::uuid AND metric = 'ai' GROUP BY 1, 2) u ON CONFLICT (day, company_id) DO UPDATE SET calls = excluded.calls, cost = excluded.cost`);
    return c.id as string;
  };
  company = await add(COMPANY, 'general', 'Khalid Rahman', OWNER, large, 'QAR', 240, 175, 0.62);
  for (const [name, sector, owner, email, size, currency, ends, age, cost] of OTHERS) others.push(await add(name, sector, owner, email, size === 'large' ? large : small, currency, ends, age, cost));
  await root('PATCH', `/platform/companies/${others[3]}`, { status: 'suspended' });
  await enter('owner@demofoods.test'); await enter('owner@demohotel.test');
  say('Superadmin: plans, companies, usage and activity');
}

async function fill() {
  const owner = await enter(OWNER);
  const sql = <T>(f: Parameters<typeof db.tenant<T>>[1]) => db.tenant(company, f);
  const list = async (path: string) => { const r = await owner('GET', path); return (Array.isArray(r) ? r : r.rows) as any[]; };

  // ---- Company, people, settings
  await owner('PATCH', '/company', { name: COMPANY, name_ar: 'شركة ديمو للتوريدات', cr_number: '000000', email: 'info@demo-supplies.example', phone: phone(), address: 'Street 10, Industrial Area, Doha' });
  await owner('PATCH', '/company/templates', { quotation_terms: 'Prices are valid until the date shown.\nDelivery within 3 working days.', invoice_terms: 'Please pay by the due date.', document_footer: 'Demo company. Not a real invoice.' });
  await owner('POST', '/company/branches', { name: 'Al Wakra branch', code: 'WAK', address: 'Al Wakra', phone: phone() });
  const { roles } = await owner('GET', '/roles');
  const ids = {} as Record<Key, string>; const who = {} as Record<Key, Api>;
  for (const [role, name, key] of PEOPLE) ids[key] = (await owner('POST', '/users', { name, email: `${key}@demo.test`, phone: phone(), role_ids: [roles.find((r: any) => r.name === role).id] })).id;
  await db.platform((tx) => tx.users.updateMany({ where: { company_id: company }, data: { password_hash, must_change_password: false } }));
  for (const [, , key] of PEOPLE) who[key] = await enter(`${key}@demo.test`);
  const me = (await owner('GET', '/auth/me')).user?.id ?? (await sql((tx) => tx.users.findFirstOrThrow({ where: { email: OWNER } }))).id;

  await owner('POST', '/approval-rules', { name: 'Small quotations need no approval', document_type: 'quotation', outcome: 'auto_approve', conditions: [{ field: 'amount', operator: 'below', value: '1500' }] });
  await owner('POST', '/approval-rules', { name: 'Large orders go to the sales manager', document_type: 'sales_order', outcome: 'require_user', approver_id: ids.manager, conditions: [{ field: 'amount', operator: 'above', value: '20000' }] });
  /** Hands in a document and, if someone has to look at it first, approves it. */
  const submit = async (kind: string, id: string) => {
    await owner('POST', `/${kind}/${id}/submit`);
    const w = (await list('/approvals')).find((x) => x.document_id === id);
    if (w) await owner('POST', `/approvals/${w.id}`, { approve: true });
  };

  // ---- Items
  const o = await owner('GET', '/items/options');
  const unit = Object.fromEntries(o.units.map((u: any) => [u.name, u.id])) as Record<string, string>;
  const cat = Object.fromEntries(o.categories.map((c: any) => [c.name, c.id])) as Record<string, string>;
  await sql(async (tx) => {
    for (const name of ['Packaging', 'Cleaning']) cat[name] = (await tx.categories.create({ data: { company_id: company, name } })).id;
    for (const name of ['GreenPack', 'PureLine', 'Golden Farm']) cat[name] = (await tx.brands.create({ data: { company_id: company, name } })).id;
  });
  const vat = (await owner('POST', '/company/tax-rates', { name: 'VAT 5%', percent: '5' })).id;
  const ITEMS = [
    // name, Arabic, category, brand, price, cost, per carton, reorder level, has expiry
    ['Paper Cup 8oz', 'كوب ورقي ٨ أونصة', 'Packaging', 'GreenPack', '0.35', '0.21', 1000, 4000, false],
    ['Paper Cup 12oz', 'كوب ورقي ١٢ أونصة', 'Packaging', 'GreenPack', '0.45', '0.28', 1000, 3000, false],
    ['Food Container 750ml', 'علبة طعام ٧٥٠ مل', 'Packaging', 'GreenPack', '0.90', '0.58', 500, 2000, false],
    ['Aluminium Foil Roll 30cm', 'رول ألمنيوم ٣٠ سم', 'Packaging', 'PureLine', '14.50', '9.80', 24, 100, false],
    ['Cling Film 45cm', 'غلاف بلاستيكي ٤٥ سم', 'Packaging', 'PureLine', '18.00', '12.40', 12, 80, false],
    ['Garbage Bag 55 Gallon', 'كيس نفايات ٥٥ جالون', 'Cleaning', 'PureLine', '1.10', '0.68', 200, 1500, false],
    ['Hand Soap 5L', 'صابون يدين ٥ لتر', 'Cleaning', 'PureLine', '22.00', '14.20', 4, 60, false],
    ['Floor Cleaner 5L', 'منظف أرضيات ٥ لتر', 'Cleaning', 'PureLine', '19.50', '12.10', 4, 60, false],
    ['Tissue Box 150 Sheets', 'علبة مناديل ١٥٠', 'Cleaning', 'PureLine', '3.25', '2.05', 30, 500, false],
    ['Basmati Rice 20kg', 'أرز بسمتي ٢٠ كجم', 'Food', 'Golden Farm', '118.00', '89.00', 1, 60, true],
    ['Sunflower Oil 5L', 'زيت دوار الشمس ٥ لتر', 'Food', 'Golden Farm', '42.00', '31.50', 4, 80, true],
    ['White Sugar 10kg', 'سكر أبيض ١٠ كجم', 'Food', 'Golden Farm', '36.00', '27.20', 1, 70, true],
    ['Tea Bags 100s', 'أكياس شاي ١٠٠', 'Food', 'Golden Farm', '16.50', '10.90', 24, 120, true],
    ['Mineral Water 500ml', 'مياه معدنية ٥٠٠ مل', 'Food', 'Golden Farm', '0.75', '0.42', 24, 5000, true],
  ] as const;
  const items: any[] = [];
  for (const [n, [name, name_ar, category, brand, selling_price, purchase_price, per, level, expiry]] of ITEMS.entries())
    items.push({ level, per, price: selling_price, cost: purchase_price, expiry, name, ...(await owner('POST', '/items', {
      name, name_ar, category_id: cat[category], brand_id: cat[brand], base_unit_id: unit.Piece, selling_price, purchase_price, track_expiry: expiry, reorder_level: String(level), reorder_quantity: String(level * 2), tax_rate_id: category === 'Food' ? null : vat,
      weight_kg: n > 5 ? '5' : '0.02', part_number: `DS-${100 + n}`, barcodes: [{ barcode: `20000000${String(n).padStart(4, '0')}` }], packs: per > 1 ? [{ unit_id: unit.Carton, factor: String(per) }] : [],
    })) });
  const gloves = await owner('POST', '/items', { name: 'Work Gloves', category_id: cat.Cleaning, base_unit_id: unit.Piece, selling_price: '6.50', purchase_price: '3.90', track_expiry: false });
  await owner('POST', `/items/${gloves.id}/variants`, { own: { Size: 'S' }, variants: ['M', 'L', 'XL'].map((Size) => ({ options: { Size } })) });
  const service = await owner('POST', '/items', { name: 'Delivery outside Doha', category_id: cat.General, base_unit_id: unit.Piece, selling_price: '75', purchase_price: '40', track_expiry: false, track_stock: false });

  const hotels = await owner('POST', '/price-lists', { name: 'Hotels', valid_from: day(-200), items: items.slice(0, 9).map((i) => ({ item_id: i.id, unit_id: unit.Piece, min_quantity: '1', price: (Number(i.price) * 0.94).toFixed(2) })) });
  await owner('POST', '/price-lists', { name: 'Year-end offer', valid_from: day(-10), valid_to: day(20), items: items.slice(9, 13).map((i) => ({ item_id: i.id, unit_id: unit.Piece, min_quantity: '10', price: (Number(i.price) * 0.9).toFixed(2) })) });
  const group: Record<string, string> = {};
  for (const [name, price_list_id] of [['Hotels', hotels.id], ['Restaurants', null], ['Groceries', null]] as const) group[name] = (await owner('POST', '/customers/groups', { name, price_list_id })).id;

  // ---- Customers and suppliers
  const CUSTOMERS = [
    ['Demo Pearl Hotel', 'Hotels', 'sales', 30, 25.3548, 51.5310], ['Demo Marina Suites', 'Hotels', 'sales', 45, 25.3712, 51.5441], ['Demo Corniche Cafe', 'Restaurants', 'sales', 15, 25.2915, 51.5298],
    ['Demo Spice Kitchen', 'Restaurants', 'sales2', 15, 25.2747, 51.5046], ['Demo Al Sadd Grill', 'Restaurants', 'sales2', 30, 25.2838, 51.5002], ['Demo Family Mart', 'Groceries', 'sales2', 30, 25.2561, 51.4712],
    ['Demo City Grocery', 'Groceries', 'van', 0, 25.2633, 51.4498], ['Demo Corner Store', 'Groceries', 'van', 7, 25.2489, 51.4371], ['Demo Sunrise Bakery', 'Restaurants', 'van', 7, 25.2402, 51.4555], ['Demo Blue Wave Resort', 'Hotels', 'sales', 60, 25.1712, 51.6034],
  ] as const;
  const customers: any[] = [];
  for (const [n, [name, g, seller, terms, latitude, longitude]] of CUSTOMERS.entries()) {
    const whatsapp = phone();
    customers.push({ name, seller, terms, whatsapp, ...(await owner('POST', '/customers', { name, email: `accounts${n}@customer.example`, phone: phone(), whatsapp, group_id: group[g], salesman_id: ids[seller], payment_terms_days: terms, credit_limit: '250000', contacts: [{ name: pick(['Hassan Ali', 'Priya Nair', 'John Peter', 'Mona Adel']), designation: 'Purchase officer', phone: phone(), is_primary: true }], addresses: [{ label: 'Main', line1: `Street ${10 + n}`, city: 'Doha', latitude, longitude, is_default: true }] })) });
  }
  const SUPPLIERS = [['Demo Gulf Packaging', [0, 1, 2], 30, null], ['Demo Clean Chemicals', [5, 6, 7, 8], 45, null], ['Demo Food Importers', [9, 10, 11, 12, 13], 30, null], ['Demo Guangzhou Wraps', [3, 4], 60, 'CNY']] as const;
  const suppliers: any[] = [];
  for (const [n, [name, sells, terms, currency]] of SUPPLIERS.entries())
    suppliers.push({ name, sells, currency, ...(await owner('POST', '/suppliers', { name, email: `sales${n}@supplier.example`, phone: phone(), whatsapp: phone(), address: currency ? 'Guangzhou, China' : 'Industrial Area, Doha', payment_terms_days: terms, lead_time_days: currency ? 35 : 5, currency, exchange_rate: currency ? '0.51' : null, items: sells.map((i) => ({ item_id: items[i].id, price: currency ? (Number(items[i].cost) / 0.51).toFixed(2) : items[i].cost, is_preferred: true })) })) });

  // ---- Money to start with
  const chart = await list('/chart-of-accounts');
  const acc = Object.fromEntries(chart.map((a) => [a.system_key, a.id])) as Record<string, string>;
  const banks = await list('/banking');
  const money = Object.fromEntries(banks.map((b) => [b.kind, b.id])) as Record<string, string>;
  await owner('POST', '/journals', { journal_date: day(-170), memo: 'Opening balances', draft: false, lines: [{ account_id: acc.bank, debit: '420000' }, { account_id: acc.cash, debit: '35000' }, { account_id: acc.petty_cash, debit: '3000' }, { account_id: acc.fixed_assets, debit: '95000' }, { account_id: acc.opening_equity, credit: '553000' }] });
  say('Company, 10 users, items, customers and suppliers');

  // ---- Buying
  const buyLines = (s: any, times: number, foreign: boolean) => s.sells.map((i: number) => ({ item_id: items[i].id, unit_id: unit.Piece, quantity: String(items[i].level * times), unit_price: foreign ? (Number(items[i].cost) / 0.51).toFixed(2) : items[i].cost }));
  const order = async (s: any, ago: number, times: number) => { const po = await owner('POST', '/purchase-orders', { supplier_id: s.id, doc_date: day(-ago), expected_on: day(-ago + 7), lines: buyLines(s, times, !!s.currency) }); await submit('purchase-orders', po.id); return po; };
  const receive = async (s: any, po: any, ago: number, part = 1) => {
    const t = await owner('GET', `/goods-receipts/template?from=purchase_order&id=${po.id}`);
    const g = await owner('POST', '/goods-receipts', { supplier_id: s.id, purchase_order_id: po.id, doc_date: day(-ago), supplier_reference: `DN-${rnd(9000) + 1000}`, landed_cost: s.currency ? '850' : '0', lines: t.lines.map((l: any, k: number) => { const i = items.find((x) => x.id === l.item_id); return { item_id: l.item_id, unit_id: l.unit_id, quantity: String(Math.round(Number(l.quantity) * part)), purchase_order_item_id: l.purchase_order_item_id, ...(i.expiry && { batch_number: `B${day(-ago).replaceAll('-', '').slice(2)}-${k + 1}`, manufactured_on: day(-ago - 30), expires_on: day(k === 0 ? 24 : 150 + k * 40 - ago) }) }; }) });
    await owner('POST', `/goods-receipts/${g.id}/post`);
    return g;
  };
  let billNo = 4100;
  const bill = async (s: any, g: any, ago: number, post = true) => {
    const t = await owner('GET', `/bills/template?from=goods_receipt&id=${g.id}`);
    const b = await owner('POST', '/bills', { supplier_id: s.id, supplier_invoice_number: `SI-${++billNo}`, doc_date: day(-ago), goods_receipt_id: g.id, ...(t.purchase_order_id && { purchase_order_id: t.purchase_order_id }), lines: t.lines.map((l: any) => ({ item_id: l.item_id, unit_id: l.unit_id, quantity: l.quantity, unit_price: l.unit_price, discount_percent: l.discount_percent, tax_rate_id: l.tax_rate_id, purchase_order_item_id: l.purchase_order_item_id, goods_receipt_item_id: l.goods_receipt_item_id })) });
    if (post) await owner('POST', `/bills/${b.id}/post`, { accept_differences: true });
    return b;
  };
  const bills: any[] = [];
  for (const [round, ago] of [165, 110, 55].entries()) for (const s of suppliers) {
    const po = await order(s, ago, 5); await owner('POST', `/purchase-orders/${po.id}/status`, { status: 'sent' });
    bills.push({ s, round, ...(await bill(s, await receive(s, po, ago - 6), ago - 8)) });
  }
  // The first two rounds are paid, the last one is still open.
  for (const b of bills.filter((x) => x.round < 2)) { const { total, foreign_total } = await owner('GET', `/bills/${b.id}`); await owner('POST', '/payments-made', { party_id: b.s.id, payment_date: day(b.round ? -62 : -120), method: 'bank', reference: `TT-${10_000 + rnd(80_000)}`, amount: String(foreign_total ?? total), allocations: 'oldest' }); }
  await owner('POST', '/payments-made', { party_id: suppliers[0].id, payment_date: day(-9), method: 'cheque', amount: '3200', allocations: 'oldest', cheque: { number: '300451', bank_name: 'Demo Bank', due_on: day(18) } });
  const recent = await order(suppliers[2], 6, 1); await owner('POST', `/purchase-orders/${recent.id}/status`, { status: 'sent' });
  await receive(suppliers[2], recent, 2, 0.5);
  const waitingBill = await order(suppliers[1], 5, 1); await bill(suppliers[1], await receive(suppliers[1], waitingBill, 1), 0, false);
  await owner('POST', '/purchase-orders', { supplier_id: suppliers[0].id, lines: buyLines(suppliers[0], 2, false) });
  const back = await owner('GET', `/bills/${bills[1].id}`);
  const sc = await owner('POST', '/supplier-credits', { party_id: suppliers[1].id, document_id: bills[1].id, doc_date: day(-90), reason: 'Leaking bottles', lines: [{ source_line_id: back.lines[1].id, quantity: '6' }] });
  await owner('POST', `/supplier-credits/${sc.id}/post`);
  say('Purchase orders, goods receipts, bills and payments to suppliers');

  // ---- Stock work
  const main = (await list('/warehouses'))[0].id;
  const second = (await owner('POST', '/warehouses', { name: 'Al Wakra store', code: 'WAK' })).id;
  const plain = items.filter((i) => !i.expiry);
  for (const [n, ago] of [70, 20, 0].entries()) { const t = await owner('POST', '/transfers', { from_warehouse_id: main, to_warehouse_id: second, transfer_date: day(-ago), notes: 'For the branch', lines: plain.slice(n, n + 3).map((i) => ({ item_id: i.id, quantity: String(Math.round(i.level / 4)) })) }); if (ago) await owner('POST', `/transfers/${t.id}/complete`); }
  const stockOf = async (id: string) => (await sql((tx) => tx.stock_balances.findMany({ where: { item_id: id, warehouse_id: main } }))).reduce((n, b) => n + Number(b.quantity), 0);

  // ---- Selling, half a year of it
  const lineOf = (i: any, q: number, extra: Body = {}) => ({ item_id: i.id, unit_id: unit.Piece, quantity: String(q), ...extra });
  const basket = (n = 3) => { const from = rnd(items.length); return Array.from({ length: n }, (_, k) => items[(from + k * 3) % items.length]).filter((i, k, a) => a.indexOf(i) === k).map((i) => lineOf(i, Math.max(2, Math.round((i.level * (35 + rnd(80))) / 100)), rnd(4) === 0 ? { discount_percent: '5' } : {})); };
  const sold: { id: string; c: any; ago: number }[] = [];
  for (let ago = 158; ago > 0; ago -= ago < 6 ? 1 : 2 + rnd(3)) {
    const c = customers[rnd(customers.length)];
    const i = await owner('POST', '/invoices', { customer_id: c.id, doc_date: day(-ago), salesman_id: ids[c.seller as Key], lines: basket(2 + rnd(3)) });
    await submit('invoices', i.id); sold.push({ id: i.id, c, ago });
    if (rnd(6) && ago > 25) {
      const x = await owner('GET', `/invoices/${i.id}`);
      const method = pick(['cash', 'bank', 'bank', 'card'] as const);
      await owner('POST', '/payments-received', { party_id: c.id, payment_date: day(-Math.max(2, ago - 5 - rnd(25))), method, amount: rnd(4) ? x.total : (Number(x.total) / 2).toFixed(2), reference: method === 'bank' ? `TRF-${10_000 + rnd(80_000)}` : null, allocations: 'oldest' });
    }
  }
  // Two items are nearly sold out, so that the stock pages and the purchase agent have work.
  const bulk = await owner('POST', '/invoices', { customer_id: customers[9].id, doc_date: day(-2), salesman_id: ids.sales, lines: [lineOf(items[0], (await stockOf(items[0].id)) - 2640), lineOf(items[7], (await stockOf(items[7].id)) - 44)] }); await submit('invoices', bulk.id);
  const cheque = (c: any, ago: number, amount: string, number: string, due: number) => owner('POST', '/payments-received', { party_id: c.id, payment_date: day(-ago), method: 'cheque', amount, allocations: 'oldest', cheque: { number, bank_name: 'Demo Bank', due_on: day(due) } });
  await cheque(customers[0], 8, '1500', '000871', 21); await cheque(customers[1], 30, '1200', '000640', -20); await cheque(customers[4], 25, '900', '000377', -15); await cheque(customers[5], 12, '750', '000512', -1);
  const cheques = await list('/cheques?size=100'); const chq = (n: string) => cheques.find((x) => (x.cheque_number ?? x.number) === n).id;
  for (const n of ['000640', '000377']) await owner('POST', `/cheques/${chq(n)}/deposit`, { date: day(-14), bank_account_id: money.bank });
  await owner('POST', `/cheques/${chq('000640')}/clear`, { date: day(-12) }); await owner('POST', `/cheques/${chq('000377')}/bounce`, { reason: 'No funds' });
  await owner('POST', '/payments-received', { party_id: customers[2].id, method: 'bank', amount: '300', draft: true, notes: 'Waits until the bank shows it' });
  for (const [k, reason, post] of [[3, 'Damaged in transport', true], [9, 'Wrong size sent', true], [14, 'Customer returned', false]] as const) {
    const x = await owner('GET', `/invoices/${sold[k]!.id}`);
    const cn = await owner('POST', '/credit-notes', { party_id: sold[k]!.c.id, document_id: x.id, doc_date: day(-Math.max(2, sold[k]!.ago - 4)), reason, lines: [{ source_line_id: x.lines[0].id, quantity: '2' }] });
    if (post) await owner('POST', `/credit-notes/${cn.id}/post`);
  }

  // ---- Enquiries, quotations, orders and deliveries in every state
  const ENQUIRIES = [['new', '200 garbage bags every week', 'phone', 3], ['new', 'Price for paper cups with our logo', 'walk_in', 2], ['in_progress', 'Monthly cleaning supplies', 'whatsapp', 0], ['in_progress', 'Rice and oil for the canteen', 'email', 4], ['quoted', 'Food containers, 5,000 pieces', 'manual', 1], ['won', 'Opening stock for a new branch', 'phone', 5], ['lost', 'Printed boxes', 'website', 8]] as const;
  const enquiries: any[] = [];
  for (const [n, [status, subject, source, c]] of ENQUIRIES.entries()) {
    const e = await owner('POST', '/enquiries', { customer_id: customers[c].id, contact_name: 'Purchase officer', source, assigned_to: ids[n % 2 ? 'sales2' : 'sales'], subject, items: [{ item_id: items[n].id, unit_id: unit.Piece, description: items[n].name, quantity: String(100 * (n + 1)) }] });
    if (status !== 'new') await owner('POST', `/enquiries/${e.id}/status`, { status, ...(status === 'lost' && { lost_reason: 'Price too high' }) });
    enquiries.push(e);
  }
  const quote = async (c: any, ago: number, over: Body = {}, by = owner) => by('POST', '/quotations', { customer_id: c.id, doc_date: day(-ago), valid_until: day(20 - ago), lines: basket(3), ...over });
  const status = (id: string, s: string, reason?: string) => owner('POST', `/quotations/${id}/status`, { status: s, ...(reason && { reason }) });
  const big = { lines: [lineOf(items[9], 40), lineOf(items[10], 30)] };
  await quote(customers[3], 0); // a draft
  for (const c of [customers[0], customers[5]]) { const q = await quote(c, 0, big); await owner('POST', `/quotations/${q.id}/submit`); } // wait for approval
  const approved = await quote(customers[4], 1, big); await submit('quotations', approved.id);
  const open: any[] = [];
  for (const [n, c] of [customers[1], customers[9], customers[2]].entries()) { const q = await quote(c, 3 + n, n ? {} : { enquiry_id: enquiries[4].id }); await submit('quotations', q.id); await status(q.id, 'sent'); open.push({ c, ...q }); }
  const no = await quote(customers[8], 15); await submit('quotations', no.id); await status(no.id, 'sent'); await status(no.id, 'rejected', 'Bought elsewhere');
  const notes: any[] = [];
  for (let n = 0; n < 7; n++) {
    const c = customers[[0, 1, 3, 4, 5, 9, 2][n]!];
    const q = await quote(c, 9 - n, { lines: [lineOf(items[n % 5], 40), lineOf(items[(n % 3) + 6], 6)] }); await submit('quotations', q.id); await status(q.id, 'sent'); await status(q.id, 'accepted');
    const so = await owner('POST', `/sales-orders/from-quotation/${q.id}`);
    if (n === 6) continue; // stays a draft
    await submit('sales-orders', so.id);
    if (n === 5) continue; // approved, not delivered
    const t = await owner('GET', `/delivery-notes/template?id=${so.id}`);
    const dn = await owner('POST', '/delivery-notes', { customer_id: c.id, sales_order_id: so.id, doc_date: day(Math.min(0, n - 6)), driver_name: 'Raju Thapa', lines: t.lines.map((l: any) => ({ item_id: l.item_id, unit_id: l.unit_id, quantity: l.quantity, sales_order_item_id: l.sales_order_item_id })) });
    notes.push({ c, ...dn });
    if (n < 4) await owner('POST', `/delivery-notes/${dn.id}/dispatch`);
    if (n < 2) await owner('POST', `/delivery-notes/${dn.id}/sign`, { received_by: 'Hassan Ali', signature: signature(n), latitude: 25.35, longitude: 51.53 });
  }
  const old = await quote(customers[6], 40); await submit('quotations', old.id); await status(old.id, 'sent');
  const gone = await quote(customers[7], 5); await owner('DELETE', `/quotations/${gone.id}`);
  await owner('POST', '/invoices', { customer_id: customers[3].id, lines: [lineOf(items[3], 6), lineOf(service, 1)] });
  const wrong = await owner('POST', '/invoices', { customer_id: customers[5].id, lines: [lineOf(items[4], 3)] }); await submit('invoices', wrong.id); await owner('POST', `/invoices/${wrong.id}/void`, { reason: 'Entered for the wrong customer' });
  say('Half a year of sales, quotations, orders, deliveries and payments');

  // ---- Running costs, journals, bank
  for (let m = 5; m >= 0; m--) {
    const on = m ? `${month(m)}-03` : day(-1); if (on < day(-168)) continue;
    for (const [account, amount, what, from] of [['rent', '3800', 'Warehouse rent', 'bank'], ['salaries', '6500', 'Salaries', 'bank'], ['utilities', String(640 + rnd(200)), 'Electricity and water', 'bank'], ['general_expense', String(90 + rnd(120)), 'Office supplies', 'petty_cash']] as const)
      await owner('POST', '/expenses', { expense_date: on, account_id: acc[account], bank_account_id: money[from], amount, description: what });
  }
  await owner('POST', '/expenses', { account_id: acc.general_expense, bank_account_id: money.cash, amount: '210', tax_amount: '10', description: 'Printer ink' });
  const wear = await owner('POST', '/journals', { journal_date: day(-25), memo: 'Monthly depreciation', draft: false, lines: [{ account_id: acc.general_expense, debit: '750' }, { account_id: acc.fixed_assets, credit: '750' }] });
  await owner('POST', '/journals', { memo: 'Correction of stationery', lines: [{ account_id: acc.utilities, debit: '40' }, { account_id: acc.general_expense, credit: '40' }] });
  await owner('POST', '/recurring-journals', { template_id: wear.id, name: 'Depreciation', period: 'month', starts_on: day(5), auto_submit: false });
  const monthly = sold.find((s) => s.ago < 20)!;
  await owner('POST', '/recurring-invoices', { template_id: monthly.id, name: 'Monthly supply', period: 'month', starts_on: day(10), auto_submit: false });
  await owner('POST', '/recurring-invoices', { template_id: sold.at(-3)!.id, name: 'Weekly supply', period: 'week', starts_on: day(4), auto_submit: false, is_active: false });
  const spare = await owner('POST', '/banking', { name: 'Demo Savings Bank', kind: 'bank', bank_name: 'Demo Savings Bank' });
  await owner('POST', '/banking/transfers', { from_id: money.bank, to_id: spare.id, amount: '60000', date: day(-40), reference: 'Savings' });
  await owner('POST', '/banking/transfers', { from_id: money.cash, to_id: money.bank, amount: '5000', date: day(-4), reference: 'Cash deposit' });
  await owner('POST', `/banking/${money.bank}/statement`, { rows: [{ date: day(-40), description: 'TRANSFER TO SAVINGS', amount: '-60000' }, { date: day(-4), description: 'CASH DEPOSIT', amount: '5000' }, { date: day(-3), description: 'BANK CHARGES', amount: '-35' }, { date: day(-2), description: 'INWARD TRANSFER DEMO CORNICHE CAFE', amount: '300' }] });

  // ---- Vans, drivers and trips
  const van = await owner('POST', '/vehicles', { registration: 'DEMO 101', name: 'Toyota Hiace', kind: 'van', sells: true, salesman_id: ids.van, capacity_kg: '1200' });
  const truck = await owner('POST', '/vehicles', { registration: 'DEMO 202', name: 'Isuzu Truck', kind: 'truck', capacity_kg: '4000' });
  await owner('POST', `/vehicles/${van.id}/documents`, { kind: 'insurance', reference: 'INS-1', expires_on: day(12) }); await owner('POST', `/vehicles/${truck.id}/documents`, { kind: 'registration', reference: 'REG-2', expires_on: day(200) });
  const driver = await owner('POST', '/drivers', { name: 'Raju Thapa', phone: phone(), user_id: ids.driver, licence_number: 'DEMO-1', licence_expires_on: day(300) });
  await owner('POST', '/drivers', { name: 'Imran Shah', phone: phone(), licence_number: 'DEMO-2', licence_expires_on: day(20) });
  for (const [v, kind, amount, ago, extra] of [[van, 'fuel', '120', 28, { litres: '57', odometer_km: 48200 }], [van, 'fuel', '115', 12, { litres: '55', odometer_km: 48810 }], [truck, 'service', '480', 20, { odometer_km: 90100 }], [truck, 'fuel', '210', 6, { litres: '100', odometer_km: 90620 }], [van, 'fine', '300', 9, {}]] as const)
    await owner('POST', '/vehicle-expenses', { vehicle_id: v.id, kind, amount, spent_on: day(-ago), bank_account_id: money.cash, ...extra });
  const shops = [customers[6], customers[7], customers[8]];
  const route = await owner('POST', '/routes', { name: 'Industrial Area', salesman_id: ids.van, weekdays: [0, 1, 2, 3, 4, 5, 6], customers: shops.map((c) => c.id) });
  await owner('POST', '/routes', { name: 'Al Wakra', salesman_id: ids.van, weekdays: [1, 4], customers: [customers[9].id, customers[8].id] });
  const seller = who.van;
  const goods = [plain[3], plain[4], plain[6], plain[8]];
  const load = async (confirm = true) => { const l = await seller('POST', '/van-loading', { vehicle_id: van.id, lines: goods.map((i) => ({ item_id: i.id, quantity: '24' })) }); if (confirm) { await who.store('POST', `/van-loading/${l.id}/confirm-store`); await seller('POST', `/van-loading/${l.id}/confirm-salesman`); } };
  const sell = async (c: any, k: number, paid: 'cash' | null) => {
    const lines = [lineOf(goods[k % 4], 3 + k), lineOf(goods[(k + 1) % 4], 2)];
    const { total } = await seller('POST', '/van-sales/check', { customer_id: c.id, lines });
    return seller('POST', '/van-sales', { client_ref: randomUUID(), customer_id: c.id, lines, received_by: 'Shop keeper', signature: signature(k), ...(paid && { payment: { method: paid, amount: String(total) } }) });
  };
  await load(); for (const [k, c] of shops.entries()) await sell(c, k, 'cash');
  const e = await seller('GET', '/van-settlement/expected');
  const settled = await seller('POST', '/van-settlement', { counted_cash: String(e.cash), cheque_ids: [], lines: e.stock.map((s: any) => ({ item_id: s.item_id, batch_id: s.batch_id, counted_quantity: s.quantity })) });
  await owner('POST', `/van-settlement/${settled.id}/decide`, { approve: true });
  await load(); await sell(shops[0], 1, 'cash'); const onCredit = await sell(shops[2], 2, null);
  await seller('POST', '/van-sales/payments', { client_ref: randomUUID(), customer_id: shops[2].id, method: 'cash', amount: '20' });
  const line = (await owner('GET', `/invoices/${onCredit.id ?? onCredit.invoice_id}`)).lines[0];
  await seller('POST', '/van-sales/returns', { invoice_id: onCredit.id ?? onCredit.invoice_id, reason: 'Box was open', lines: [{ source_line_id: line.id, quantity: '1' }] });
  await load(false);
  await seller('POST', `/routes/${route.id}/visits`, { customer_id: shops[1].id, outcome: 'no_order', notes: 'Has enough stock' });

  await who.driver('POST', '/trips/consent', { agree: true });
  const trip = (on: number, stops: Body[]) => owner('POST', '/trips', { trip_date: day(on), vehicle_id: truck.id, driver_id: driver.id, stops });
  const drive = async (id: string, from: [number, number], to: [number, number], minutes: number) => {
    const { key } = await who.driver('POST', `/trips/${id}/tracking-key`); const start = Date.now() - minutes * 60_000;
    await sql((tx) => tx.trips.update({ where: { id }, data: { started_at: new Date(start - 60_000) } }));
    await as()('POST', '/trips/positions', { key, points: Array.from({ length: 40 }, (_, k) => ({ latitude: from[0] + ((to[0] - from[0]) * k) / 39 + Math.sin(k / 4) / 900, longitude: from[1] + ((to[1] - from[1]) * k) / 39 + Math.cos(k / 5) / 900, accuracy_m: 8, speed_kmh: 30 + rnd(35), battery_percent: 90 - k, recorded_at: new Date(start + (k * minutes * 60_000) / 40).toISOString() })) });
  };
  const done = await trip(0, [{ customer_id: notes[2].c.id, delivery_note_id: notes[2].id }]);
  await who.driver('POST', `/trips/${done.id}/start`); await drive(done.id, [25.2205, 51.4610], [25.2747, 51.5046], 55);
  await who.driver('POST', `/delivery-notes/${notes[2].id}/sign`, { received_by: 'Priya Nair', signature: signature(5), latitude: 25.2747, longitude: 51.5046 });
  await who.driver('POST', `/trips/${done.id}/costs`, { kind: 'fuel', amount: '60', litres: '28' }); await who.driver('POST', `/trips/${done.id}/finish`, {});
  const running = await trip(0, [{ customer_id: notes[3].c.id, delivery_note_id: notes[3].id }, { customer_id: customers[2].id, notes: 'Collect the cheque' }]);
  await who.driver('POST', `/trips/${running.id}/start`); await drive(running.id, [25.2205, 51.4610], [25.2838, 51.5002], 20);
  await trip(1, [{ customer_id: customers[0].id, notes: 'Samples' }, { customer_id: customers[1].id }]);
  say('Vans, van sales, settlement, trips and live tracking');

  // ---- Counts, after everything that moves stock.
  const sizes = (await list('/items?q=Work%20Gloves&size=20')).map((i) => ({ item_id: i.id, counted_quantity: '60', unit_cost: '3.90' }));
  const count = async (kind: string, ago: number, reason: string | null, lines: Body[], post = true) => { const c = await owner('POST', '/stock-counts', { kind, warehouse_id: main, count_date: day(-ago), reason, lines }); if (post) await owner('POST', `/stock-counts/${c.id}/post`); };
  await count('opening', 1, null, sizes);
  await count('count', 1, 'Monthly count', [{ item_id: plain[5].id, counted_quantity: String((await stockOf(plain[5].id)) - 12) }, { item_id: plain[6].id, counted_quantity: String(await stockOf(plain[6].id)) }]);
  await count('adjustment', 0, 'Water damage', [{ item_id: plain[0].id, counted_quantity: String((await stockOf(plain[0].id)) - 40) }, { item_id: plain[7].id, counted_quantity: String((await stockOf(plain[7].id)) - 3) }]);
  await count('count', 0, 'Count of the packaging shelf', [{ item_id: plain[2].id, counted_quantity: String(await stockOf(plain[2].id)) }], false);

  // ---- Orders taken at the customer, one in every step of the store
  const mineOf = (key: Key) => customers.filter((c) => c.seller === key);
  const [m, w] = [mineOf('sales'), mineOf('van')];
  const take = (c: any, lines: Body[], extra: Body = {}, by: Api = who.sales) => by('POST', '/take-orders', { client_ref: randomUUID(), customer_id: c.id, lines, ...extra });
  const prepare = async (id: string, found: (l: any) => number) => { await who.store('POST', `/store-orders/${id}/start`); for (const l of (await who.store('GET', `/store-orders/${id}`)).lines) await who.store('PUT', `/store-orders/${id}/lines/${l.id}`, { quantity: String(found(l)) }); return (await who.store('POST', `/store-orders/${id}/ready`, {})).delivery_note.id as string; };
  const all = (l: any) => Number(l.rest);
  const delivered = await take(m[0], [lineOf(plain[1], 10), lineOf(plain[3], 6)], { delivery_date: day(0) });
  const signed = await prepare(delivered.id, all); await who.store('POST', `/delivery-notes/${signed}/dispatch`); await owner('POST', `/delivery-notes/${signed}/sign`, { received_by: 'Hassan Ali', signature: signature(3) });
  const part = await take(m[1], [lineOf(plain[1], 12), lineOf(plain[4], 8)], { delivery_date: day(0) });
  await who.store('POST', `/delivery-notes/${await prepare(part.id, (l) => (l.item_id === plain[4].id ? 5 : all(l)))}/dispatch`);
  await prepare((await take(m[2 % m.length], [lineOf(plain[3], 4), lineOf(plain[8], 2)], { delivery_date: day(1) })).id, all);
  const busy = await take(m[0], [lineOf(plain[1], 6), lineOf(plain[4], 3), lineOf(plain[8], 5)], { delivery_date: day(1), notes: 'Deliver before 11 AM, back entrance' });
  await who.store('POST', `/store-orders/${busy.id}/start`); const shelf = await who.store('GET', `/store-orders/${busy.id}`); await who.store('PUT', `/store-orders/${busy.id}/lines/${shelf.lines[0].id}`, { quantity: '6' });
  await take(m[1], [lineOf(plain[3], 10), lineOf(plain[7], (await stockOf(plain[7].id)) + 20)], { delivery_date: day(2), notes: 'Call when you are on the way' });
  await take(w[0] ?? m[0], [lineOf(plain[1], 24), lineOf(plain[8], 6)], { delivery_date: day(1) }, w[0] ? who.van : who.sales);
  await take(m[2 % m.length], [lineOf(plain[4], 20, { unit_price: '1' })], { notes: 'Asked for a special price' });
  say('Orders from salespeople, and the store that prepares them');

  // ---- Tasks, follow-ups, targets, views, imports, website form, customer portal
  for (const [title, due, assigned_to] of [['Call Demo Pearl Hotel about the new menu', 0, ids.sales], ['Renew the van insurance', 9, ids.store], ['Send samples of cups', 1, ids.sales2], ['Check the VAT figures', 3, ids.accounts], ['Order new uniforms', -2, me]] as const) await owner('POST', '/tasks', { title, due_at: at(due, 15), assigned_to });
  const finished = await owner('POST', '/tasks', { title: 'Clean the loading bay', due_at: at(-3) }); await owner('PATCH', `/tasks/${finished.id}`, { status: 'done' });
  for (const [k, due, note] of [[0, 1, 'Ask if the price is fine'], [1, 2, 'They compare with another offer'], [2, 0, 'Call after lunch']] as const) await owner('POST', '/follow-ups', { customer_id: open[k].c.id, quotation_id: open[k].id, due_at: at(due, 11), notes: note });
  const called = await owner('POST', '/follow-ups', { customer_id: customers[4].id, due_at: at(0, 9), promised_on: day(5), notes: 'About the late invoices' }); await owner('POST', `/follow-ups/${called.id}/done`, { notes: 'Will pay next week' });
  await owner('PUT', '/sales-performance/targets', { month: month(5), months: 7, rows: [['sales', '22000'], ['sales2', '15000'], ['van', '9000']].map(([k, amount]) => ({ user_id: ids[k as Key], amount })) });
  for (const [module, name, query] of [['invoices', 'Not paid, newest first', 'status=unpaid&sort=-doc_date'], ['customers', 'Owing money', 'owing=true'], ['items', 'Active items by name', 'active=true&sort=name']] as const) await owner('POST', '/views', { module, name, query, is_shared: true });
  const file = await owner('POST', '/imports/customers', { file_name: 'new-customers.xlsx', on_existing: 'skip', rows: [{ name: 'Demo Lagoon Cafe', credit_limit: '5000' }, { name: 'Demo Metro Canteen', credit_limit: '8000' }, { name: '' }] }); await owner('POST', `/imports/${file.id}/confirm`);
  const form = await owner('POST', '/company/ways-in/form', { on: true });
  const formKey = form.key ?? String(form.url ?? form.link ?? (await sql((tx) => tx.company_settings.findFirstOrThrow() as Promise<any>)).web_form_key).split('/').at(-1);
  await as()('POST', `/public/enquiry/${formKey}`, { name: 'Omar Website', phone: phone(), message: 'Do you deliver cleaning supplies to Al Wakra every week?' });
  for (const c of customers.slice(0, 3)) await owner('POST', `/customer-portal/${c.id}`);
  await owner('PATCH', '/customer-portal/settings', { portal_catalogue: true, portal_prices: true, portal_orders: true });
  await owner('POST', '/company/support-access', { reason: 'Demo: help with the price lists', hours: 24 });

  // ---- WhatsApp and email, answered by the stand-in above
  await owner('POST', '/whatsapp/notice');
  const number = await owner('POST', '/whatsapp', { phone: '+974 1000 9001', label: 'Sales', jobs: ['sales', 'accounts', 'purchase', 'van'] });
  await owner('POST', '/whatsapp', { phone: '+974 1000 9002', label: 'Spare number', jobs: [] });
  const { instance_name } = await sql((tx) => tx.whatsapp_numbers.findUniqueOrThrow({ where: { id: number.id } }));
  await owner('POST', `/whatsapp/${number.id}/connect`).catch(() => {});
  const hook = (event: string, data: Body, instance = instance_name) => as()('POST', '/hooks/whatsapp', { event, instance, data }, { authorization: `Bearer ${HOOK}` });
  await hook('connection.update', { state: 'open', wuid: '97410009001@s.whatsapp.net' });
  await owner('PUT', '/whatsapp/rules', { start_hour: 0, end_hour: 24, max_quotation_followups: 3, max_reminders_per_week: 2, email_backup: true });
  for (const key of ['quotation', 'invoice', 'payment_received', 'purchase_order']) await owner('PUT', `/automation-rules/${key}`, { mode: 'auto' }).catch(() => {});
  let heard = 0;
  const writes = (c: any, name: string, text: string, minutes: number, instance = instance_name) => hook('messages.upsert', { key: { remoteJid: `${c.whatsapp.replace(/\D/g, '')}@s.whatsapp.net`, fromMe: false, id: `DEMOIN${++heard}${randomUUID()}` }, pushName: name, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000) - minutes * 60 }, instance);
  const chat = async (c: any) => (await list('/inbox')).find((x) => x.customer_id === c.id || x.contact_address === c.whatsapp.replace(/\D/g, ''));
  /** What the server does every few seconds, without the pauses between messages. */
  const work = async () => { for (let i = 0; i < 12; i++) {
    await sql(async (tx) => { await tx.$executeRaw`UPDATE message_queue SET send_after = now() - interval '1 second' WHERE status = 'queued'`; await tx.$executeRaw`UPDATE message_queue SET sending_at = sending_at - interval '1 minute' WHERE sending_at > now() - interval '40 seconds'`; });
    await app.get(Worker).events(company); await app.get(Messages).sendDue(company, 1);
  } };
  await sql((tx) => tx.outbox_events.updateMany({ where: { processed_at: null }, data: { processed_at: new Date() } })); // only what happens from here on is sent
  await writes(customers[0], 'Hassan Ali', 'Good morning, can you send the quotation for the cups again?', 95);
  await writes(customers[1], 'Priya Nair', 'We need 10 more cartons of paper cups this week. Same price?', 60);
  await writes(customers[2], 'John Peter', 'I paid 300 by bank transfer today, please check.', 40);
  await writes(customers[4], 'Mona Adel', 'When will the delivery arrive?', 15);
  await writes({ whatsapp: phone() }, 'New Shop', 'Hello, do you sell cleaning items for a small shop?', 8);
  // A salesman's own number, connected from his own account.
  const ownLine = await who.sales('POST', '/my-whatsapp', { phone: '+974 1000 9003', take_in: 'everyone', ai_on: false, make_enquiries: true, agreed: true });
  await who.sales('POST', '/my-whatsapp/connect').catch(() => {});
  const lineName = (await sql((tx) => tx.whatsapp_numbers.findUniqueOrThrow({ where: { id: ownLine.id } }))).instance_name;
  await hook('connection.update', { state: 'open', wuid: '97410009003@s.whatsapp.net' }, lineName);
  await writes(m[0], 'Hassan Ali', 'Can you come by on Sunday with the samples?', 30, lineName);
  await writes({ whatsapp: phone() }, 'Blue Door Cafe', 'Hello, a friend gave me your number. We open a cafe next month and need cups and napkins.', 5, lineName);
  const answer = async (c: any, body: string) => { const x = await chat(c); if (x) await owner('POST', `/inbox/${x.id}/messages`, { body, client_ref: `demo-${randomUUID().slice(0, 12)}` }); };
  await answer(customers[0], 'Good morning Hassan, here it comes.'); await answer(customers[4], 'The driver is on the way, about 30 minutes.');
  await owner('POST', `/send/quotation/${open[0].id}`, {});
  for (const s of sold.slice(-3)) await owner('POST', `/send/invoice/${s.id}`, { body: 'Please find your invoice attached.' });
  await work();
  await owner('PATCH', `/inbox/${(await chat(customers[1])).id}`, { assigned_to: ids.sales });
  const claimed = await list(`/invoices?customer_id=${customers[2].id}&size=50`).then((r) => r.find((x) => x.status === 'posted' && Number(x.amount_paid) < Number(x.total)));
  await owner('POST', '/payment-claims', { customer_id: customers[2].id, invoice_id: claimed?.id, amount: '300', method: 'bank', paid_on: day(), notes: 'Written on WhatsApp' });
  // One message stays for a person to approve.
  await owner('PUT', '/automation-rules/quotation', { mode: 'ask' }).catch(() => {});
  const asks = await quote(customers[0], 0, { lines: [lineOf(items[0], 1000)] }); await submit('quotations', asks.id); await app.get(Worker).events(company);
  say('Inbox, message log, tasks, targets and customer portal');

  // ---- What the AI of this company knows
  for (const [title, text, audience] of [
    ['Delivery rules', 'We deliver from Saturday to Thursday, 7 AM to 5 PM. Nothing is delivered on Friday.\n\nOrders above QAR 500 are delivered free of charge inside Doha. Smaller orders cost QAR 25.\n\nAl Khor and Al Wakrah are served on Monday and Wednesday. Orders for them have to reach us before 2 PM of the day before.', 'customers'],
    ['Returns and exchange', 'Goods can come back within 7 days, in the closed carton and with the invoice. Food contact items such as cups and boxes cannot come back once the carton is open.\n\nDamage has to be reported on the day of delivery, with a photo. We then replace the goods or write a credit note.', 'customers'],
    ['How we give credit', 'A new customer pays cash for the first three orders. After that the sales manager can open credit of up to QAR 5,000 for 30 days. We need the CR copy, the ID of the signatory and a signed credit form.\n\nA customer who is more than 15 days late gets no new goods until the old invoice is paid.', 'staff'],
    ['റിട്ടേൺ വന്നാൽ സ്റ്റോറിൽ ചെയ്യേണ്ടത്', 'തിരിച്ചു വന്ന സാധനം ആദ്യം എണ്ണി നോക്കുക. കാർട്ടൺ പൊട്ടിയിട്ടുണ്ടെങ്കിൽ ഫോട്ടോ എടുക്കുക.\n\nനല്ല സാധനം സ്റ്റോക്കിലേക്ക് മാറ്റുക. കേടായത് വേറെ ഷെൽഫിൽ വെച്ച് അക്കൗണ്ടന്റിനെ അറിയിക്കുക.', 'staff'],
  ] as const) await owner('POST', '/knowledge', { title, text, audience });
  await owner('POST', '/knowledge', { title: 'Carton sizes of cups and boxes', audience: 'staff', file: { name: 'carton-sizes.csv', mime: 'text/csv', data: Buffer.from('Goods,Pieces in a carton,Carton size (cm),Weight (kg)\nPaper cup 8 oz,1000,42 x 34 x 46,7.5\nPaper cup 12 oz,1000,46 x 37 x 52,10.2\nFoam box 9 inch,200,48 x 24 x 50,3.1\nAluminium container 1 L,500,45 x 36 x 30,6.8\n').toString('base64') } });
  const managers = (await owner('GET', '/roles')).roles.find((r: any) => r.name === 'Sales Manager').id;
  await owner('POST', '/knowledge', { title: 'Discounts that sales may offer', text: 'Up to 5 percent on orders above QAR 2,000. Up to 8 percent for hotels with a yearly agreement. Anything above goes to the owner.', audience: 'roles', role_ids: [managers] });

  // ---- AI: agents that suggest, and what they did
  await owner('PUT', '/agents/switch', { on: true });
  await owner('PUT', '/agents/purchase/reorder', { mode: 'suggest' }); await owner('PUT', '/agents/quotation/create', { mode: 'suggest' });
  await app.get(DailyAgents).stock(company, new Date(day()));
  await sql(async (tx) => {
    const run = (agent_key: string, trigger_type: string, minutes: number, cost: string, by: string | null, summary: string | null, trigger_id: string | null = null) => tx.agent_runs.create({ data: { company_id: company, agent_key, trigger_type, trigger_id, status: 'succeeded', input_tokens: 4200 + rnd(3000), output_tokens: 300 + rnd(500), cached_tokens: 9000, cost, model: 'claude-opus-5-6', summary, created_by: by, created_at: new Date(Date.now() - minutes * 60_000), finished_at: new Date(Date.now() - minutes * 60_000 + 9_000) } });
    const act = (run_id: string, agent_key: string, action_key: string, tool: string, title: string, link: string, reasoning: string) => tx.agent_actions.create({ data: { company_id: company, run_id, agent_key, action_key, tool, title, link, reasoning, arguments: {}, status: 'done' } });
    const a = await run('chat', 'chat', 58, '0.041200', null, 'Prepared a quotation for the cups and told the staff.', (await tx.conversations.findFirstOrThrow({ where: { customer_id: customers[1].id } })).id);
    await act(a.id, 'quotation', 'create', 'prepare_quotation', `Quotation for ${customers[1].name}`, `/quotations/${open[0].id}`, 'They ask for 10 more cartons at the same price');
    const b = await run('accounts', 'morning', 300, '0.063500', null, 'One point to check.');
    await act(b.id, 'accounts', 'check', 'report_finding', 'Cheque 000377 came back, and the invoice is open again', '/cheques', 'The customer has to be told');
    for (const [title, question, reply, minutes] of [
      ['Sales this month', 'How much did we sell this month, by salesperson?', 'You find it under **Sales Performance**, with the target of each person. Ahmed looks after the hotels, Suresh the restaurants, and Bilal sells from the van.\n\n*This is an example answer from the demo data.*', 180],
      ['Unpaid invoices', 'Which customers pay late?', 'Open **Receivables & Payables** and sort by the oldest column. The late invoices of each customer are listed there.\n\n*This is an example answer from the demo data.*', 45],
    ] as const) {
      const c = await tx.ai_chats.create({ data: { company_id: company, user_id: me, title, created_by: me } }); const r = await run('ask', 'question', minutes, '0.028000', me, null);
      await tx.ai_turns.create({ data: { company_id: company, chat_id: c.id, run_id: r.id, question, answer: reply, created_by: me, created_at: r.created_at } });
    }
  });

  // ---- The days behind us are closed; today stays open to try things
  const handover = await who.sales('POST', '/daily-collections/handovers', { to_user_id: ids.accounts, amount: '150' }).catch(() => owner('POST', '/daily-collections/handovers', { to_user_id: ids.accounts, amount: '150' }));
  await who.accounts('POST', `/daily-collections/handovers/${handover.id}/accept`); await owner('POST', '/daily-collections/handovers', { to_user_id: ids.accounts, amount: '90' });
  await owner('POST', '/period-closing/lock', { month: month(5) });
  for (const n of [-3, -2, -1]) { const { cash } = await owner('GET', `/day-closing/preview?date=${day(n)}`); await owner('POST', '/day-closing', { date: day(n), counts: cash.map((x: any) => ({ bank_account_id: x.id, counted: n === -2 && x.name === 'Cash' ? (Number(x.expected) - 5).toFixed(2) : String(x.expected) })), ...(n === -2 && { reason: 'Change given' }) }); }

  // ---- Dates of what was made today but should look older
  await sql(async (tx) => {
    for (const [n, x] of enquiries.entries()) await tx.enquiries.update({ where: { id: x.id }, data: { created_at: new Date(Date.now() - (enquiries.length - n) * 2 * 86_400_000) } });
    await tx.company_settings.updateMany({ data: { agents_enabled: false } });
    // From here on nothing leaves by itself, even if this installation is connected to a real WhatsApp number later.
    await tx.sending_rules.updateMany({ data: { start_hour: 8, end_hour: 20, automation_paused_at: new Date(), pause_reason: 'this is the demo company' } });
  });
  say('AI activity, day closing and month closing');
}
