import { z } from 'zod';
import type { Ctx } from '../auth/context.js';
import { MODULE_BY_KEY, perm, type Action } from '../modules.registry.js';
import type { Answer, Call } from './inside.js';

/** What a tool works with. `scope` is set by the server, never by the model. */
export interface Kit { me: Ctx; call: Call; scope: { chat?: string; customer?: string | null; /** Hand it in for approval, for this reason or, with null, by the approval rules. */ submit?: { review: string | null } } }
export interface Made { title: string; link: string }
export interface Tool {
  name: string; description: string; input: z.ZodType;
  /** Rights the person needs. Without all of them the model never hears of the tool. */
  needs: [module: string, action: Action][];
  /** Which switch on the Agents page it belongs to, for work that starts by itself. */
  action?: [agent: string, action: string];
  /** Changes something. Reading tools are logged without what they found. */
  writes?: boolean;
  /** Always shown to a person first, because it counts at once. */
  confirm?: (kit: Kit, b: any) => Promise<string>;
  run(kit: Kit, b: any): Promise<{ data: unknown; made?: Made }>;
}
/** The API said no. Its reason goes back to the model, so it can correct itself or ask. */
export class Refused extends Error { constructor(readonly answer: Answer) { super(answer.body?.message ?? `The server answered ${answer.status}`); } }
export const ok = (a: Answer) => { if (a.status >= 300) throw new Refused(a); return a.body; };

const NOISE = new Set(['company_id', 'updated_at', 'deleted_at', 'created_by', 'import_job_id', 'company', 'history', 'name_ar', 'exchange_rate', 'original_total', 'original_subtotal', 'original_tax', 'original_price', 'original_amount', 'client_ref', 'photo_url', 'hs_code', 'previous_version_id']);
const MOST = 30_000;
/** Empty fields and internal ones cost money and help nobody. */
export function compact(v: unknown): string {
  const text = JSON.stringify(v, (k, x) => {
    if (NOISE.has(k) || x === null || x === '' || (Array.isArray(x) && !x.length)) return undefined;
    // Made before the company changed its currency: the amounts are in the new one.
    return x?.original_total || x?.original_amount ? { ...x, currency: undefined } : x;
  }) ?? 'null';
  return text.length > MOST ? `${text.slice(0, MOST)}… (cut: ask for fewer rows, a filter or the next page)` : text;
}

const name = (module: string) => MODULE_BY_KEY.get(module)!.name;
const path = (module: string) => MODULE_BY_KEY.get(module)!.path;
const LISTS: Record<string, string> = {
  customers: 'active, group_id, salesman_id, owing=true (has overdue or open invoices)', items: 'category_id, brand_id, active', suppliers: 'active, item_id',
  enquiries: 'status (new, in_progress, quoted, won, lost), assigned_to, from, to', quotations: 'status (draft, pending_approval, approved, sent, accepted, rejected, converted, expired, cancelled), customer_id, salesman_id, from, to',
  sales_orders: 'status, customer_id, salesman_id, from, to', delivery_notes: 'status, customer_id, from, to', invoices: 'status (draft, posted, paid, unpaid, partly_paid, overdue, void), customer_id, salesman_id, from, to',
  payments_received: 'status, method, from, to', credit_notes: 'status, from, to', follow_ups: 'state (open, done)', tasks: 'status (open, done, cancelled), mine=true',
  purchase_orders: 'status (draft, pending_approval, approved, sent, partially_received, received, open, late), supplier_id, from, to', goods_receipts: 'status, supplier_id, from, to', bills: 'status (draft, posted, paid, unpaid, overdue), supplier_id, from, to',
  payments_made: 'status, method, from, to', supplier_credits: 'status, from, to', expenses: 'status, account_id, from, to', journals: 'status, from, to', cheques: 'status, from, to',
  stock: 'show (all, in, low, out), warehouse_id, category_id', batches: 'show (in_stock, expiring, expired), days, item_id', transfers: 'status, from, to', stock_counts: 'status, kind, from, to', price_lists: 'active',
  vehicles: '', trips: 'status, from, to', van_sales: 'from, to', van_settlement: 'status, from, to', approvals: 'type, mine=true',
};
const REPORTS: Record<string, [module: string, path: string, about: string]> = {
  dashboard: ['dashboard', '/dashboard', 'today at a glance; no filters'],
  sales_performance: ['sales_performance', '/sales-performance', 'every salesperson in one month: sales, target, change, quotations won, collected, six-month trend; month=YYYY-MM'],
  salesperson: ['sales_performance', '/sales-performance/people/:id', 'one salesperson: twelve months and best customers; id (from sales_performance), month'],
  sales: ['sales_reports', '/sales-reports', 'by (customer, item, salesman, category, month), from, to, sort such as -sales, page'],
  receivables: ['ageing_reports', '/ageing-reports/receivables', 'what customers owe by age; q, sort, page'], payables: ['ageing_reports', '/ageing-reports/payables', 'what we owe suppliers by age; q, sort, page'],
  profit_loss: ['financial_reports', '/financial-reports/profit-loss', 'from, to, compare (previous, year)'], balance_sheet: ['financial_reports', '/financial-reports/balance-sheet', 'to'],
  trial_balance: ['financial_reports', '/financial-reports/trial-balance', 'to'], cash_flow: ['financial_reports', '/financial-reports/cash-flow', 'from, to'],
  accounts: ['financial_reports', '/financial-reports/accounts', 'ids of the ledger accounts'], general_ledger: ['financial_reports', '/financial-reports/general-ledger', 'account_id (required), from, to, page'],
  inventory: ['inventory_reports', '/inventory-reports', 'report (valuation, movement, slow), from, to, days, page'], van: ['van_reports', '/van-reports', 'report (van, salesman, route, settlements, costs), from, to'],
  bank_accounts: ['banking', '/banking', 'bank and cash accounts with balances'], daily_collections: ['daily_collections', '/daily-collections', 'money taken by each person; from, to'],
  customer_statement: ['customers', '/customers/:id/statement', 'id of the customer, from, to'], item_stock: ['stock', '/stock/items/:id', 'id of the item: every warehouse and batch'], stock_movements: ['stock', '/stock/movements', 'item_id, warehouse_id, page'],
};
const filters = z.record(z.string().regex(/^[a-z_]{1,40}$/), z.union([z.string().max(100), z.number(), z.boolean()])).default({});
const id = z.uuid();
const clean = (f: Record<string, unknown>) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, String(v)]));

/** Reading tools. The choices they offer are the pages this person can open. */
export function readers(me: Ctx): Tool[] {
  const can = (m: string) => me.permissions.has(perm(m, 'view'));
  const lists = Object.keys(LISTS).filter(can) as [string, ...string[]];
  const reports = Object.keys(REPORTS).filter((r) => can(REPORTS[r]![0])) as [string, ...string[]];
  const tools: Tool[] = [];
  if (lists.length) tools.push(
    { name: 'list_records', needs: [], description: `Search or list records. q searches names and numbers. sort is a column, with "-" in front for largest or latest first. total is the number of all matches. Filters by type:\n${lists.map((l) => `- ${l}: ${LISTS[l] || 'none'}`).join('\n')}\nDates are YYYY-MM-DD.`,
      input: z.strictObject({ type: z.enum(lists), q: z.string().max(100).optional(), filters, sort: z.string().max(40).optional(), page: z.int().min(1).optional(), size: z.int().min(1).max(50).default(20) }),
      run: async ({ call }, b) => ({ data: ok(await call('GET', path(b.type), { query: { ...clean(b.filters), q: b.q, sort: b.sort, page: b.type === 'approvals' ? undefined : b.page, size: b.type === 'approvals' ? undefined : b.size } })) }) },
    { name: 'open_record', needs: [], description: 'Open one record with its lines, related documents and status. The id comes from list_records or another result.', input: z.strictObject({ type: z.enum(lists), id }),
      run: async ({ call }, b) => ({ data: ok(await call('GET', b.type === 'stock' ? `/stock/items/${b.id}` : `${path(b.type)}/${b.id}`)) }) });
  if (reports.length) tools.push({ name: 'report', needs: [], description: `Figures worked out by the system. Always use these for totals, never add up rows yourself.\n${reports.map((r) => `- ${r}: ${REPORTS[r]![2]}`).join('\n')}`,
    input: z.strictObject({ report: z.enum(reports), filters }),
    run: async ({ call }, b) => {
      const [, at] = REPORTS[b.report]!;
      const { id: one, ...rest } = clean(b.filters);
      if (at.includes(':id') && !id.safeParse(one).success) throw new Refused({ status: 400, body: { message: 'This report needs an id' } });
      return { data: ok(await call('GET', at.replace(':id', one ?? ''), { query: rest })) };
    } });
  if (can('items')) tools.push(finder);
  if (can('knowledge')) tools.push(lookUp);
  return tools;
}
const words = z.string().trim().min(1).max(100);
/** Looks things up in the company's own documents. Which of them count is decided by the API, from who asks. */
export const lookUp: Tool = { name: 'search_documents', needs: [['knowledge', 'view']], description: 'Search the documents and notes this company gave you: policies, product sheets, warranty and delivery terms, procedures, opening hours and the like. Use it for every question that records and reports do not answer, before you say that you do not know. Give the question in two or three wordings, with other words for the same thing, and both in English and in the language of the question, because the documents can be in either. Answer only from what comes back, and name the document (and page).',
  input: z.strictObject({ searches: z.array(words).min(1).max(5) }),
  run: async ({ call }, b) => { const { rows } = ok(await call('GET', '/knowledge/search', { query: { q: b.searches.join(' ') } })); return { data: rows.length ? rows : 'Nothing in the documents fits. Try other words once, or say that the documents do not answer it.' }; } };
interface Pack { unit_id: string; name: string; symbol: string; factor: string; price: string }
export const finder: Tool = { name: 'find_items', needs: [['items', 'view']], description: 'Find items to put on a document, with the units they are sold in. Search by name, SKU or barcode, a few words at a time, in English. If nothing fits, try a shorter word before you give up. Prices here are the normal ones; the document uses the price of the customer.',
  input: z.strictObject({ searches: z.array(words).min(1).max(20) }),
  run: async ({ me, call }, b) => {
    const stock = me.permissions.has('stock:view');
    const out = [];
    for (const q of b.searches as string[]) {
      const r = ok(await call('GET', '/items', { query: { q, size: 8, active: 'true' } }));
      const have = stock && r.rows.length ? ok(await call('GET', '/stock', { query: { q, size: 50 } })).rows as { id: string; on_hand: string; available: string }[] : [];
      // Something else to offer when an item is not there.
      const others = new Map<string, unknown>();
      for (const i of r.rows.filter((i: any) => i.track_stock && Number(have.find((h) => h.id === i.id)?.available ?? 1) <= 0).slice(0, 3)) others.set(i.id, ok(await call('GET', `/items/${i.id}`)).alternatives.filter((a: any) => a.is_active && Number(a.free) > 0).map((a: any) => ({ item_id: a.id, name: a.name, in_stock: a.free, price: a.selling_price, unit: a.unit })));
      out.push({ search: q, found: r.total, items: r.rows.map((i: any) => ({ item_id: i.id, sku: i.sku, part_number: i.part_number ?? undefined, warranty_months: i.warranty_months ?? undefined, name: i.name, can_be_given_instead: others.get(i.id), in_stock: have.find((h) => h.id === i.id)?.available, units: [{ unit_id: i.unit.id, unit: i.unit.symbol, price: i.selling_price }, ...i.packs.map((p: Pack) => ({ unit_id: p.unit_id, unit: p.symbol, holds: `${p.factor} ${i.unit.symbol}`, price: p.price }))] })) });
    }
    return { data: out };
  } };

const number = z.union([z.string().regex(/^\d{1,12}(\.\d{1,4})?$/), z.number().min(0)]).transform(String);
export const why = z.string().trim().min(1).max(500).describe('One short sentence for the staff: what this is and where it comes from');
export const saleLine = z.strictObject({ item_id: id, unit_id: id, quantity: number, unit_price: number.optional().describe('Leave out: the system uses the price of this customer. Only when the person names a price.'), discount_percent: number.optional().describe('Only when the person names a discount'), description: z.string().max(500).optional() });
const lines = z.array(saleLine).min(1).max(100);
type Line = z.infer<typeof saleLine>;
export const SALE = { quotation: 'quotations', sales_order: 'sales_orders', invoice: 'invoices' } as const;
export type Sale = keyof typeof SALE;
const NAMES: Record<Sale, string> = { quotation: 'Quotation', sales_order: 'Sales order', invoice: 'Invoice' };

/** What the model hears after it made a document: the totals that the system worked out. */
export async function told(kit: Kit, type: Sale, docId: string) {
  const d = ok(await kit.call('GET', `${path(SALE[type])}/${docId}`));
  return { data: { id: d.id, number: d.number, status: d.status, customer: d.customer.name, currency: d.currency, subtotal: d.subtotal, tax: d.tax_total, total: d.total, valid_until: d.valid_until, approval: d.approval?.reason, lines: d.lines.map((l: any) => ({ item: l.description, quantity: l.quantity, unit: l.unit, price: l.unit_price, discount_percent: l.discount_percent, total: l.line_total })) }, made: { title: `${NAMES[type]} ${d.number}, ${d.customer.name}: ${d.currency} ${money(d.total)}`, link: `${path(SALE[type])}/${d.id}` } };
}
export const money = (v: string) => { const [w, p = ''] = String(v).split('.'); return `${w!.replace(/\B(?=(\d{3})+$)/g, ',')}.${p.padEnd(2, '0').replace(/(\d{2,3}?)0*$/, '$1')}`; };
export async function handIn(kit: Kit, type: Sale | 'purchase_order', docId: string) {
  if (kit.scope.submit) ok(await kit.call('POST', `${type === 'purchase_order' ? path('purchase_orders') : path(SALE[type])}/${docId}/submit`, { review: kit.scope.submit.review }));
}
/** Puts new lines on a document. A quotation that went out already becomes a new version, so the old one stays as it was. */
export async function rewrite(kit: Kit, type: Sale, docId: string, b: { lines?: Line[]; notes?: string; valid_until?: string }) {
  const at = path(SALE[type]);
  let d = ok(await kit.call('GET', `${at}/${docId}`));
  // Taken back from the person who has not decided yet, because they would approve something that is out of date.
  if (d.status === 'pending_approval') { ok(await kit.call('POST', `${at}/${docId}/status`, { body: { status: 'draft' } })); d.status = 'draft'; }
  if (d.status !== 'draft') {
    if (type !== 'quotation') throw new Refused({ status: 409, body: { message: `Only a draft can be changed. ${d.number} is ${d.status}.` } });
    d = ok(await kit.call('GET', `${at}/${ok(await kit.call('POST', `${at}/${docId}/revise`)).id}`));
  }
  const keep = d.lines.map((l: any) => ({ item_id: l.item_id, unit_id: l.unit_id, quantity: l.quantity, unit_price: l.unit_price, discount_percent: l.discount_percent, description: l.description, tax_rate_id: l.tax_rate_id, ...(l.sales_order_item_id && { sales_order_item_id: l.sales_order_item_id }) }));
  // A price that a person agreed on stays, unless a new one is named.
  const next = b.lines?.map((l) => { const old = keep.find((k: any) => k.item_id === l.item_id && k.unit_id === l.unit_id); return { ...(old && { unit_price: old.unit_price, discount_percent: old.discount_percent, description: old.description, tax_rate_id: old.tax_rate_id, ...(old.sales_order_item_id && { sales_order_item_id: old.sales_order_item_id }) }), ...l }; });
  const own = type === 'quotation' ? { valid_until: b.valid_until ?? d.valid_until?.slice(0, 10), enquiry_id: d.enquiry_id, terms: d.terms } : type === 'sales_order' ? { customer_reference: d.customer_reference, delivery_date: d.delivery_date?.slice(0, 10), terms: d.terms, warehouse_id: d.warehouse_id } : { due_date: d.due_date?.slice(0, 10), terms: d.terms, warehouse_id: d.warehouse_id };
  ok(await kit.call('PATCH', `${at}/${d.id}`, { body: { customer_id: d.customer_id, doc_date: d.doc_date.slice(0, 10), branch_id: d.branch_id, salesman_id: d.salesman_id, notes: b.notes ?? d.notes, ...own, lines: next ?? keep } }));
  return d.id as string;
}
const tidy = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([k, v]) => v !== undefined && k !== 'why' && k !== 'type')) as Partial<T>;

/** Tools that save something for the person who asked. Everything starts as a draft, or is shown first. */
export function writers(me: Ctx): Tool[] {
  const can = (m: string, a: Action) => me.permissions.has(perm(m, a));
  const make = (Object.keys(SALE) as Sale[]).filter((t) => can(SALE[t], 'create')) as [Sale, ...Sale[]];
  const change = (Object.keys(SALE) as Sale[]).filter((t) => can(SALE[t], 'edit')) as [Sale, ...Sale[]];
  const send = change.filter((t) => t !== 'invoice') as [Sale, ...Sale[]];
  const all: Tool[] = [
    ...(make.length ? [{ name: 'create_sales_document', writes: true, needs: [], description: `Save a draft ${make.map((t) => NAMES[t].toLowerCase()).join(', ')} for a customer. Prices, tax and totals are worked out by the system. Nothing is sent.`,
      input: z.strictObject({ type: z.enum(make), customer_id: id, lines, notes: z.string().max(2000).optional(), valid_until: z.iso.date().optional().describe('Quotations only'), enquiry_id: id.optional().describe('Quotations only'), delivery_date: z.iso.date().optional().describe('Sales orders only'), customer_reference: z.string().max(100).optional().describe('Sales orders only: the number of the customer\'s own order'), why }),
      run: async (kit, b) => { const d = ok(await kit.call('POST', path(SALE[b.type as Sale]), { body: tidy(b) })); await handIn(kit, b.type, d.id); return told(kit, b.type, d.id); } } satisfies Tool] : []),
    ...(change.length ? [{ name: 'change_sales_document', writes: true, needs: [], description: 'Change a draft. A quotation that was already approved or sent gets a new draft version instead. Give every line the document should have afterwards, not only the changed ones. Lines that stay keep their price.',
      input: z.strictObject({ type: z.enum(change), id, lines: lines.optional(), notes: z.string().max(2000).optional(), valid_until: z.iso.date().optional(), why }),
      run: async (kit, b) => told(kit, b.type, await rewrite(kit, b.type, b.id, b)) } satisfies Tool] : []),
    ...(send.length ? [{ name: 'submit_for_approval', writes: true, needs: [], description: 'Hand in a draft for approval. Only when the person asks for it. After approval the system sends it to the customer by itself, if that is switched on.',
      input: z.strictObject({ type: z.enum(send), id, why }), run: async (kit, b) => { ok(await kit.call('POST', `${path(SALE[b.type as Sale])}/${b.id}/submit`)); return told(kit, b.type, b.id); } } satisfies Tool] : []),
    { name: 'create_customer', writes: true, needs: [['customers', 'create']], description: 'Add a customer. Search first, so nobody is entered twice.', input: z.strictObject({ name: z.string().trim().min(1).max(200), phone: z.string().max(20).optional(), whatsapp: z.string().max(20).optional(), email: z.email().optional(), tax_number: z.string().max(50).optional(), notes: z.string().max(2000).optional(), why }),
      run: async (kit, b) => { const c = ok(await kit.call('POST', '/customers', { body: tidy(b) })); return { data: { id: c.id, name: c.name, code: c.code }, made: { title: `Customer ${c.name}`, link: `/customers/${c.id}` } }; } },
    { name: 'create_enquiry', writes: true, needs: [['enquiries', 'create']], description: 'Note what someone asked for. Use it when they are not a customer yet, or items are not clear enough for a quotation.',
      input: z.strictObject({ customer_id: id.optional(), contact_name: z.string().max(120).optional(), contact_phone: z.string().max(40).optional(), source: z.enum(['manual', 'whatsapp', 'email', 'website', 'phone', 'walk_in']).default('manual'), subject: z.string().min(1).max(200), notes: z.string().max(5000).optional(), items: z.array(z.strictObject({ item_id: id.optional(), unit_id: id.optional(), description: z.string().min(1).max(500), quantity: number })).max(100).default([]), why }),
      run: async (kit, b) => { const e = ok(await kit.call('POST', '/enquiries', { body: tidy(b) })); return { data: { id: e.id, number: e.number }, made: { title: `Enquiry ${e.number}: ${e.subject}`, link: `/enquiries/${e.id}` } }; } },
    { name: 'create_task', writes: true, needs: [['tasks', 'create']], description: 'Add a task or reminder. due_at has a time zone, such as 2027-01-05T09:00:00+03:00.', input: z.strictObject({ title: z.string().min(1).max(200), notes: z.string().max(2000).optional(), due_at: z.iso.datetime({ offset: true }).optional(), why }),
      run: async (kit, b) => { const t = ok(await kit.call('POST', '/tasks', { body: tidy(b) })); return { data: { id: t.id }, made: { title: `Task: ${t.title}`, link: '/tasks' } }; } },
    { name: 'plan_follow_up', writes: true, needs: [['follow_ups', 'create']], description: 'Plan to get back to a customer. promised_on is the day they said they would pay, if they said one.', input: z.strictObject({ customer_id: id, quotation_id: id.optional(), due_at: z.iso.datetime({ offset: true }), promised_on: z.iso.date().optional(), notes: z.string().max(1000).optional(), why }),
      run: async (kit, b) => { ok(await kit.call('POST', '/follow-ups', { body: tidy(b) })); return { data: { ok: true }, made: { title: `Follow-up on ${b.due_at.slice(0, 10)}`, link: '/follow-ups' } }; } },
    { name: 'create_purchase_order', writes: true, needs: [['purchase_orders', 'create']], description: 'Save a draft purchase order to one supplier. Leave the price out to use the price of the supplier.', input: z.strictObject({ supplier_id: id, lines: z.array(z.strictObject({ item_id: id, unit_id: id, quantity: number, unit_price: number.optional() })).min(1).max(100), expected_on: z.iso.date().optional(), notes: z.string().max(2000).optional(), why }),
      run: async (kit, b) => { const o = ok(await kit.call('POST', '/purchase-orders', { body: tidy(b) })); await handIn(kit, 'purchase_order', o.id); return toldOrder(kit, o.id); } },
    { name: 'suggest_van_load', needs: [['van_loading', 'create']], description: 'What to load into a van for a day, worked out from its past sales, the customers planned for that day, what is still in the van, the stock and the weight it can carry. vehicle_id comes from list_records of vehicles; leave it out for the person\'s own van.', input: z.strictObject({ vehicle_id: id.optional(), warehouse_id: id.optional(), date: z.iso.date().optional() }),
      run: async ({ call }, b) => ({ data: ok(await call('GET', '/van-loading/suggestion', { query: b })) }) },
    { name: 'create_van_load', writes: true, needs: [['van_loading', 'create']], description: 'Save a draft van load. No stock moves until the storekeeper and the salesperson have confirmed it. Use suggest_van_load first unless the person named the quantities. Quantities are in the base unit of the item.', input: z.strictObject({ vehicle_id: id.optional(), from_warehouse_id: id.optional(), load_date: z.iso.date().optional(), lines: z.array(z.strictObject({ item_id: id, quantity: number })).min(1).max(200), notes: z.string().max(1000).optional(), why }),
      run: async (kit, b) => { const l = ok(await kit.call('POST', '/van-loading', { body: tidy(b) })); return { data: { id: l.id, number: l.number, status: 'draft' }, made: { title: `Van load ${l.number}`, link: `/van-loading/${l.id}` } }; } },
    { name: 'create_bill', writes: true, needs: [['bills', 'create']], description: 'Save a draft bill from a supplier\'s invoice, such as one the person attached. Look for the purchase order of this supplier first and name it. The answer compares the bill with that order; tell the person every difference.',
      input: z.strictObject({ supplier_id: id, supplier_invoice_number: z.string().min(1).max(60), doc_date: z.iso.date(), due_date: z.iso.date().optional(), purchase_order_id: id.optional(), lines: z.array(z.strictObject({ item_id: id, unit_id: id, quantity: number, unit_price: number, description: z.string().max(500).optional() })).min(1).max(100), printed_total: number.optional().describe('The total printed on the paper'), why }), run: bill },
    { name: 'record_expense', writes: true, needs: [['expenses', 'create'], ['expenses', 'view']], description: 'Prepare an expense. It counts in the books at once, so the person sees it first and saves it with one tap. The accounts and the ways to pay come from expense_choices.',
      input: z.strictObject({ expense_date: z.iso.date().optional(), account_id: id, bank_account_id: id, supplier_id: id.optional(), amount: number, tax_amount: number.optional(), description: z.string().min(1).max(500), why }),
      confirm: async ({ call }, b) => { const o = ok(await call('GET', '/expenses/options')); const [a, p] = [o.accounts.find((x: any) => x.id === b.account_id), o.paid_from.find((x: any) => x.id === b.bank_account_id)]; if (!a || !p) throw new Refused({ status: 400, body: { message: 'Choose account_id and bank_account_id from expense_choices' } }); return `Expense ${money(b.amount)}: ${b.description} (${a.name}, paid from ${p.name}${b.expense_date ? `, ${b.expense_date}` : ''})`; },
      run: async (kit, b) => { const e = ok(await kit.call('POST', '/expenses', { body: tidy(b) })); return { data: { id: e.id, number: e.number }, made: { title: `Expense ${e.number}: ${money(b.amount)}`, link: `/expenses/${e.id}` } }; } },
    { name: 'expense_choices', needs: [['expenses', 'create'], ['expenses', 'view']], description: 'Ids of the expense accounts and of the cash and bank accounts that can pay.', input: z.strictObject({}), run: async ({ call }) => ({ data: ok(await call('GET', '/expenses/options')) }) },
  ];
  return all.filter((t) => t.needs.every(([m, a]) => can(m, a)));
}
export async function toldOrder(kit: Kit, docId: string) {
  const d = ok(await kit.call('GET', `/purchase-orders/${docId}`));
  return { data: { id: d.id, number: d.number, status: d.status, supplier: d.supplier.name, currency: d.currency, total: d.foreign_total ?? d.total, lines: d.lines.map((l: any) => ({ item: l.description, quantity: l.quantity, unit: l.unit, price: l.foreign_price ?? l.unit_price })) }, made: { title: `Purchase order ${d.number}, ${d.supplier.name}: ${d.currency} ${money(d.foreign_total ?? d.total)}`, link: `/purchase-orders/${d.id}` } };
}
/** Saves the bill, and compares it with its order line by line. The comparing is arithmetic, so the server does it. */
async function bill(kit: Kit, { why: _, printed_total, purchase_order_id, ...b }: any) {
  const order = purchase_order_id ? ok(await kit.call('GET', `/purchase-orders/${purchase_order_id}`)) : null;
  if (order && order.supplier_id !== b.supplier_id) throw new Refused({ status: 400, body: { message: 'That order belongs to another supplier' } });
  const differences: string[] = [];
  const linked = b.lines.map((l: any) => {
    const o = order?.lines.find((x: any) => x.item_id === l.item_id && x.unit_id === l.unit_id);
    if (order && !o) differences.push(`${l.description ?? l.item_id}: not on ${order.number}`);
    if (o && Number(l.quantity) > Number(o.quantity)) differences.push(`${o.description}: billed ${Number(l.quantity)}, ordered ${Number(o.quantity)}`);
    if (o && Number(l.unit_price) !== Number(o.foreign_price ?? o.unit_price)) differences.push(`${o.description}: price ${Number(l.unit_price)}, ordered at ${Number(o.foreign_price ?? o.unit_price)}`);
    return { ...l, ...(o && { purchase_order_item_id: o.id }) };
  });
  const d = ok(await kit.call('POST', '/bills', { body: { ...b, ...(order && { purchase_order_id }), lines: linked } }));
  d.total = d.foreign_total ?? d.total;
  if (printed_total !== undefined && Math.abs(Number(printed_total) - Number(d.total)) > 0.01) differences.push(`The paper says ${money(printed_total)}, the lines make ${money(d.total)}`);
  return { data: { id: d.id, number: d.number, status: d.status, currency: d.currency, total: d.total, compared_with: order?.number ?? 'no purchase order', differences: differences.length ? differences : 'none' }, made: { title: `Bill ${d.number}: ${money(d.total)}${differences.length ? `, ${differences.length} to check` : ''}`, link: `/bills/${d.id}` } };
}
export const label = (module: string) => name(module);
