import { Body, ConflictException, Controller, Get, NotFoundException, Param, ParseEnumPipe, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, Me, Member, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { settings } from '../common/links.js';
import { addDays, day, today } from '../common/scope.js';
import { Id, text, Zod } from '../common/http.js';
import { customerFields, customerUsed, saveCustomer } from '../crm/customers.controller.js';
import { groupCalled, mustFit, setVariant, type Options } from './variants.js';
import { Db, Prisma, type Tx } from '../db.js';
import { postCount, saveCount } from '../inventory/stock.controller.js';
import { openDay } from '../ledger/ledger.js';
import { saveSupplier, supplierFields, supplierUsed } from '../purchases/suppliers.controller.js';
import { COLUMNS, ENTITIES, template, type Entity } from './import-columns.js';
import { itemFields, itemUsed, price as anyPrice, saveItem } from './items.controller.js';
import { advance, advanceExists, dropAdvances, dropOld, oldBill, oldBillExists, oldInvoice, oldInvoiceExists, type Advance, type Old } from './opening.js';

const cell = z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]).transform((v) => (v === null ? '' : String(v).trim()));
const upload = z.strictObject({ file_name: text(200), on_existing: z.enum(['skip', 'update']), rows: z.array(z.record(z.string().max(60), cell)).min(1, 'The file has no rows').max(2000, 'Import at most 2,000 rows at a time') });
type Upload = z.infer<typeof upload>;
type Row = Record<string, string>;
type Checked = { input?: unknown; errors: string[]; existing: string | null };
const yes = (v: string | undefined) => /^(yes|y|true|1)$/i.test(v ?? '');
/** Accepts "1,250.50" as people type it in Excel. */
const num = (v: string | undefined) => (v ? v.replaceAll(',', '') : undefined);
/** 2027-10-31, 31/10/2027 or 31-10-2027. */
const isoDate = (v: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v) ?? /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v);
  if (!m) return null;
  const [y, mo, d] = m[1]!.length === 4 ? [m[1], m[2], m[3]] : [m[3], m[2], m[1]];
  const s = `${y}-${mo!.padStart(2, '0')}-${d!.padStart(2, '0')}`;
  const t = new Date(s);
  return Number.isNaN(+t) || t.toISOString().slice(0, 10) !== s ? null : s;
};
const blank = (v: string | undefined) => v || undefined;
const problems = (e: z.ZodError) => e.issues.map((i) => `${String(i.path[0] ?? 'row').replaceAll('_', ' ')}: ${i.message}`);

const Entities = Object.fromEntries(ENTITIES.map((e) => [e, e])) as { [E in Entity]: E };
/** Which rights an import needs. Old invoices and bills change the books, so they also need the right to enter journals. */
const NEEDS: Record<Entity, string[]> = { items: ['items'], customers: ['customers'], suppliers: ['suppliers'], price_lists: ['price_lists'], unpaid_invoices: ['invoices', 'journals'], unpaid_bills: ['bills', 'journals'], customer_advances: ['payments_received', 'journals'], supplier_advances: ['payments_made', 'journals'] };
const may = (me: Ctx, entity: string, action: 'create' | 'edit' | 'delete') => !!NEEDS[entity as Entity]?.every((m) => me.permissions.has(`${m}:${m === 'journals' ? 'create' : action}`));
const COUNT = /^\d{1,12}(\.\d{1,4})?$/;
/** Finds one record by its full name. Two with the same name are not guessed between. */
function names<T extends { name: string }>(rows: T[]) {
  const map = new Map<string, T | 'two'>();
  for (const r of rows) map.set(r.name.toLowerCase(), map.has(r.name.toLowerCase()) ? 'two' : r);
  return (word: string) => (word ? map.get(word) : undefined);
}
export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
@Controller('imports')
export class ImportsController {
  constructor(private readonly db: Db) {}

  /** What the file may hold, for matching columns. */
  @Member() @Get(':entity/columns')
  columns(@Me() me: Ctx, @Param('entity', new ParseEnumPipe(Entities)) entity: Entity) { this.mayAdd(me, entity); return COLUMNS[entity]; }
  @Member() @Get(':entity/template')
  async template(@Me() me: Ctx, @Param('entity', new ParseEnumPipe(Entities)) entity: Entity, @Res() res: Response) {
    this.mayAdd(me, entity);
    res.set({ 'Content-Type': XLSX, 'Content-Disposition': `attachment; filename="${entity}-template.xlsx"` }).send(await template(entity));
  }
  private mayAdd(me: Ctx, entity: Entity) { if (!may(me, entity, 'create')) throw new NotFoundException(); }

  /** Checks every row and stores the result. Nothing is added until the import is confirmed. */
  @Allow('items', 'create') @Post('items')
  checkItems(@Me() me: Ctx, @Body(new Zod(upload)) b: Upload) {
    return this.check(me, 'items', b, async (tx) => {
      const canStock = me.modules.has('stock') && me.permissions.has('stock_counts:approve');
      const units = await tx.units.findMany({ where: { deleted_at: null } });
      const categories = await tx.categories.findMany({ where: { deleted_at: null } });
      const known = new Map((await tx.items.findMany({ where: { deleted_at: null }, select: { id: true, sku: true } })).map((i) => [i.sku.toLowerCase(), i.id]));
      const codes = new Map((await tx.item_barcodes.findMany({ select: { barcode: true, item_id: true } })).map((x) => [x.barcode, x.item_id]));
      const seen = new Set<string>();
      const groups = new Map<string, { id: string | null; name: string; variant_options: Options }[]>();
      for (const v of await tx.items.findMany({ where: { variant_group: { not: null }, deleted_at: null }, select: { id: true, name: true, variant_base: true, variant_options: true } })) { const k = v.variant_base!.toLowerCase(); groups.set(k, [...(groups.get(k) ?? []), { id: v.id, name: v.name, variant_options: v.variant_options as Options }]); }
      const same = (a: string, v: string | undefined) => a.toLowerCase() === (v ?? '').toLowerCase();
      return (r: Row): Checked => {
        const errors: string[] = [];
        const unit = (v: string | undefined, what: string) => {
          const u = units.find((x) => same(x.name, v) || same(x.symbol, v));
          if (!u) errors.push(v ? `${what}: “${v}” is not one of your units` : `${what}: Required`);
          return u;
        };
        const category = categories.find((c) => same(c.name, r.category || 'General'));
        const base = unit(r.unit, 'unit');
        const pack = r.pack_unit ? unit(r.pack_unit, 'pack unit') : null;
        if (pack && !r.pack_quantity) errors.push('pack quantity: Required with a pack unit');
        const existing = known.get((r.sku ?? '').toLowerCase()) ?? null;
        for (const key of [r.sku && `s:${r.sku.toLowerCase()}`, r.barcode && `b:${r.barcode}`].filter(Boolean) as string[]) {
          if (seen.has(key)) errors.push(`${key[0] === 's' ? 'sku' : 'barcode'}: Repeated in this file`);
          seen.add(key);
        }
        if (r.barcode && codes.has(r.barcode) && codes.get(r.barcode) !== existing) errors.push('barcode: Another item has it');
        const p = itemFields.safeParse({
          sku: blank(r.sku), name: r.name ?? '', name_ar: r.name_ar, description: r.description, selling_price: num(r.selling_price) ?? '', purchase_price: num(r.purchase_price) ?? '',
          category_id: category?.id ?? '00000000-0000-4000-8000-000000000000', base_unit_id: base?.id ?? '00000000-0000-4000-8000-000000000000',
          track_expiry: r.track_expiry ? yes(r.track_expiry) : (category?.track_expiry_default ?? false), reorder_level: num(r.reorder_level), reorder_quantity: num(r.reorder_quantity),
          origin_country: blank(r.origin_country?.toUpperCase()), hs_code: r.hs_code, part_number: r.part_number, weight_kg: num(blank(r.weight_kg)), warranty_months: r.warranty_months ? Number(num(r.warranty_months)) : undefined, barcodes: r.barcode ? [{ barcode: r.barcode }] : [],
          packs: pack && r.pack_quantity ? [{ unit_id: pack.id, factor: num(r.pack_quantity), selling_price: num(blank(r.pack_price)) }] : [],
        });
        if (!p.success) errors.push(...problems(p.error));
        const options: Options = Object.fromEntries((['size', 'colour', 'thickness'] as const).flatMap((k) => (r[k] ? [[k[0]!.toUpperCase() + k.slice(1), r[k]!.slice(0, 60)]] : [])));
        let variant;
        if (r.variant_of && !Object.keys(options).length) errors.push('variant of: Fill in size, colour or thickness too');
        else if (!r.variant_of && Object.keys(options).length) errors.push('variant of: Write the name that all variants share');
        else if (r.variant_of) {
          const k = r.variant_of.toLowerCase();
          const others = (groups.get(k) ?? []).filter((x) => !existing || x.id !== existing);
          try { mustFit(others, [options]); groups.set(k, [...others, { id: existing, name: r.name ?? '', variant_options: options }]); variant = { of: r.variant_of.slice(0, 200), options }; } catch (e) { errors.push(`variant of: ${(e as Error).message}`); }
        }
        // Opening stock is taken for new items only; stock of existing items changes through a count.
        let opening;
        if (r.opening_stock && Number(num(r.opening_stock)) !== 0 && !existing) {
          if (!canStock) errors.push('opening stock: You may not add opening stock');
          else if (!/^\d{1,12}(\.\d{1,4})?$/.test(num(r.opening_stock)!)) errors.push('opening stock: Enter a number');
          const expires = r.expiry_date ? isoDate(r.expiry_date) : null;
          if (r.expiry_date && !expires) errors.push('expiry date: Write it as year-month-day');
          if (p.success && p.data.track_expiry && !r.expiry_date && me.modules.has('batches')) errors.push('expiry date: Needed for opening stock of this item');
          opening = { quantity: num(r.opening_stock), batch_number: r.batch_number || null, expires_on: expires };
        }
        // A category we do not know yet is created when the import runs.
        return { input: p.success ? { ...p.data, new_category: category ? undefined : r.category, opening, variant } : undefined, errors, existing };
      };
    });
  }

  @Allow('customers', 'create') @Post('customers')
  checkCustomers(@Me() me: Ctx, @Body(new Zod(upload)) b: Upload) {
    return this.check(me, 'customers', b, async (tx) => {
      const known = new Map((await tx.customers.findMany({ where: { deleted_at: null }, select: { id: true, code: true } })).map((c) => [c.code.toLowerCase(), c.id]));
      const seen = new Set<string>();
      return (r: Row): Checked => {
        const errors: string[] = [];
        const code = (r.code ?? '').toLowerCase();
        if (code && seen.has(code)) errors.push('code: Repeated in this file');
        seen.add(code);
        const p = customerFields.safeParse({
          code: blank(r.code), name: r.name ?? '', name_ar: r.name_ar, email: r.email ?? '', phone: r.phone ?? '', whatsapp: r.whatsapp ?? '', cr_number: r.cr_number, tax_number: r.tax_number,
          payment_terms_days: r.payment_terms_days ? Number(r.payment_terms_days) : undefined, credit_limit: num(blank(r.credit_limit)), notes: r.notes,
          addresses: r.address ? [{ label: 'Main', line1: r.address, city: r.city, is_default: true }] : [],
        });
        if (!p.success) errors.push(...problems(p.error));
        return { input: p.success ? p.data : undefined, errors, existing: known.get(code) ?? null };
      };
    });
  }

  @Allow('suppliers', 'create') @Post('suppliers')
  checkSuppliers(@Me() me: Ctx, @Body(new Zod(upload)) b: Upload) {
    return this.check(me, 'suppliers', b, async (tx) => {
      const currencies = new Set((await tx.currencies.findMany({ select: { code: true } })).map((c) => c.code));
      const rated = new Set([(await settings(tx)).currency, ...(await tx.exchange_rates.findMany({ distinct: ['currency'], select: { currency: true } })).map((c) => c.currency)]);
      const known = new Map((await tx.suppliers.findMany({ where: { deleted_at: null }, select: { id: true, code: true } })).map((c) => [c.code.toLowerCase(), c.id]));
      const seen = new Set<string>();
      return (r: Row): Checked => {
        const errors: string[] = [];
        const code = (r.code ?? '').toLowerCase();
        if (code && seen.has(code)) errors.push('code: Repeated in this file');
        seen.add(code);
        const p = supplierFields.safeParse({
          code: blank(r.code), name: r.name ?? '', email: r.email ?? '', phone: r.phone ?? '', whatsapp: r.whatsapp ?? '', cr_number: r.cr_number, tax_number: r.tax_number, address: r.address, group_name: r.group_name, notes: r.notes,
          payment_terms_days: r.payment_terms_days ? Number(r.payment_terms_days) : undefined, lead_time_days: r.lead_time_days ? Number(r.lead_time_days) : undefined, currency: blank(r.currency), exchange_rate: blank(r.exchange_rate),
        });
        if (!p.success) errors.push(...problems(p.error));
        else if (p.data.currency && !currencies.has(p.data.currency)) errors.push('currency: Is not known. Write its three letters, such as USD');
        else if (p.data.currency && !p.data.exchange_rate && !rated.has(p.data.currency)) errors.push(`exchange rate: Write what 1 ${p.data.currency} is worth`);
        return { input: p.success ? p.data : undefined, errors, existing: known.get(code) ?? null };
      };
    });
  }

  @Allow('price_lists', 'create') @Post('price_lists')
  checkPrices(@Me() me: Ctx, @Body(new Zod(upload)) b: Upload) {
    return this.check(me, 'price_lists', b, async (tx) => {
      const items = await tx.items.findMany({ where: { deleted_at: null }, select: { id: true, sku: true, name: true, base_unit_id: true, unit_conversions: { select: { unit_id: true } } } });
      const units = await tx.units.findMany({ where: { deleted_at: null } });
      const bySku = new Map(items.map((i) => [i.sku.toLowerCase(), i]));
      const byName = names(items);
      const have = new Map((await tx.price_list_items.findMany({ where: { price_lists: { deleted_at: null } }, include: { price_lists: { select: { name: true } } } })).map((x) => [`${x.price_lists.name.toLowerCase()}|${x.item_id}|${x.unit_id}|${Number(x.min_quantity)}`, x.id]));
      const seen = new Set<string>();
      return (r: Row): Checked => {
        const errors: string[] = [];
        const list = (r.price_list ?? '').slice(0, 100);
        const word = (r.sku ?? '').toLowerCase();
        const item = bySku.get(word) ?? byName(word);
        const unit = r.unit ? units.find((u) => [u.name, u.symbol].some((n) => n.toLowerCase() === r.unit!.toLowerCase())) : units.find((u) => item && item !== 'two' && u.id === item.base_unit_id);
        if (!list) errors.push('price list: Required');
        if (!item) errors.push(`sku: “${r.sku ?? ''}” is not one of your items`);
        else if (item === 'two') errors.push(`sku: Two items are called “${r.sku}”. Write the SKU`);
        else if (!unit || ![item.base_unit_id, ...item.unit_conversions.map((c) => c.unit_id)].includes(unit.id)) errors.push(`unit: ${item.name} is not sold in “${r.unit ?? ''}”`);
        const price = anyPrice.safeParse(num(r.price) ?? '');
        if (!price.success) errors.push(...problems(price.error).map((x) => x.replace(/^row/, 'price')));
        const min = num(blank(r.min_quantity)) ?? '1';
        if (!COUNT.test(min) || Number(min) <= 0) errors.push('min quantity: Enter a number');
        const key = item && item !== 'two' && unit ? `${list.toLowerCase()}|${item.id}|${unit.id}|${Number(min)}` : null;
        if (key && seen.has(key)) errors.push('sku: This price is in the file twice');
        if (key) seen.add(key);
        return { input: errors.length ? undefined : { list, item_id: (item as { id: string }).id, unit_id: unit!.id, min_quantity: min, price: price.data }, errors, existing: (key && have.get(key)) || null };
      };
    });
  }

  /** What customers already owe on the day a company starts here. */
  @Allow('invoices', 'create') @Post('unpaid_invoices')
  checkInvoices(@Me() me: Ctx, @Body(new Zod(upload)) b: Upload) { return this.check(me, 'unpaid_invoices', b, (tx) => this.old(tx, 'customer')); }
  @Allow('bills', 'create') @Post('unpaid_bills')
  checkBills(@Me() me: Ctx, @Body(new Zod(upload)) b: Upload) { return this.check(me, 'unpaid_bills', b, (tx) => this.old(tx, 'supplier')); }
  @Allow('payments_received', 'create') @Post('customer_advances')
  checkCustomerAdvances(@Me() me: Ctx, @Body(new Zod(upload)) b: Upload) { return this.check(me, 'customer_advances', b, (tx) => this.old(tx, 'customer', true)); }
  @Allow('payments_made', 'create') @Post('supplier_advances')
  checkSupplierAdvances(@Me() me: Ctx, @Body(new Zod(upload)) b: Upload) { return this.check(me, 'supplier_advances', b, (tx) => this.old(tx, 'supplier', true)); }
  private async old(tx: Tx, side: 'customer' | 'supplier', advances = false) {
    const s = await settings(tx);
    const now = today(s.timezone);
    const find = { where: { deleted_at: null }, select: { id: true, code: true, name: true, payment_terms_days: true } };
    const parties = side === 'customer' ? await tx.customers.findMany(find) : await tx.suppliers.findMany(find);
    const byCode = new Map(parties.map((p) => [p.code.toLowerCase(), p]));
    const byName = names(parties);
    const first = await openDay(tx, new Date('1900-01-01')); // the first day the books still take
    const seen = new Set<string>();
    return async (r: Row): Promise<Checked> => {
      const errors: string[] = [];
      const word = (r[side] ?? '').toLowerCase();
      const party = byCode.get(word) ?? byName(word);
      if (!word) errors.push(`${side}: Required`);
      else if (!party) errors.push(`${side}: “${r[side]}” is not in your ${side}s yet`);
      else if (party === 'two') errors.push(`${side}: Two ${side}s are called “${r[side]}”. Write the code`);
      const number = (r.number ?? '').slice(0, 60);
      if (!number && !advances) errors.push('number: Required');
      const date = isoDate(r.date ?? '');
      if (!date) errors.push(`date: ${r.date ? 'Write it as year-month-day' : 'Required'}`);
      else if (day(date) > now) errors.push('date: Is in the future');
      else if (day(date) < first) errors.push('date: The books of this day are closed');
      if (advances) {
        const v = num(blank(r.amount));
        if (v === undefined || v === null) errors.push('amount: Required');
        else if (!COUNT.test(v) || Number(v) <= 0) errors.push('amount: Enter an amount, more than 0');
        else if ((v.split('.')[1]?.replace(/0+$/, '').length ?? 0) > s.decimals) errors.push(`amount: At most ${s.decimals} decimals`);
        if (errors.length) return { errors, existing: null };
        const a: Advance = { party_id: (party as { id: string }).id, doc_date: date!, amount: v!, reference: r.reference?.slice(0, 100) || null };
        const key = JSON.stringify(a);
        if (seen.has(key)) errors.push('reference: This advance is in the file twice. Write a reference on each');
        seen.add(key);
        if (await advanceExists(tx, side, a)) errors.push('amount: This advance was already entered');
        return { input: errors.length ? undefined : a, errors, existing: null };
      }
      const due = r.due_date ? isoDate(r.due_date) : date && party && party !== 'two' ? addDays(day(date), party.payment_terms_days).toISOString().slice(0, 10) : null;
      if (r.due_date && !due) errors.push('due date: Write it as year-month-day');
      if (due && date && due < date) errors.push('due date: Is before the date');
      const sum = (key: string) => { const v = num(blank(r[key])); if (v === undefined) return null; if (!COUNT.test(v) || Number(v) <= 0) errors.push(`${key.replaceAll('_', ' ')}: Enter an amount, more than 0`); else if ((v.split('.')[1]?.replace(/0+$/, '').length ?? 0) > s.decimals) errors.push(`${key.replaceAll('_', ' ')}: At most ${s.decimals} decimals`); return v; };
      const [amount, full] = [sum('amount_due'), sum('full_amount')];
      if (amount === null) errors.push('amount due: Required');
      if (amount && full && Number(full) < Number(amount)) errors.push('full amount: Is less than what is still due');
      if (!errors.length) {
        const id = (party as { id: string }).id;
        const key = side === 'customer' ? number.toLowerCase() : `${id}|${number.toLowerCase()}`;
        if (seen.has(key)) errors.push('number: Repeated in this file');
        seen.add(key);
        if (side === 'customer' ? await oldInvoiceExists(tx, number) : await oldBillExists(tx, id, number)) errors.push('number: Was already entered');
        return { input: { party_id: id, number, doc_date: date, due_date: due, amount, full_amount: full } as Old, errors, existing: null };
      }
      return { errors, existing: null };
    };
  }

  private check(me: Ctx, entity: Entity, b: Upload, prepare: (tx: Tx) => Promise<(r: Row) => Checked | Promise<Checked>>) {
    this.mayAdd(me, entity);
    if (b.on_existing === 'update' && (!may(me, entity, 'edit') || (entity === 'items' && !me.canSeeCost))) throw new ConflictException('You may add new records but not update existing ones');
    return this.db.tenant(me.companyId, async (tx) => {
      const checkRow = await prepare(tx);
      const rows = [];
      for (const [i, data] of b.rows.entries()) {
        const { input, errors, existing } = await checkRow(data);
        rows.push({ row_no: i + 2, data: { source: data, input: input ?? null, existing } as Prisma.InputJsonValue, status: errors.length ? 'error' : existing ? 'existing' : 'ok', errors: [...new Set(errors)] });
      }
      const errors = rows.filter((r) => r.status === 'error').length;
      const job = await tx.import_jobs.create({ data: { company_id: me.companyId, created_by: me.userId, entity, file_name: b.file_name, on_existing: b.on_existing, total_rows: rows.length, error_rows: errors, ok_rows: rows.length - errors } });
      await tx.import_rows.createMany({ data: rows.map((r) => ({ ...r, job_id: job.id, company_id: me.companyId })) });
      return this.describe(tx, job.id);
    });
  }

  private async describe(tx: Tx, id: string) {
    const job = await tx.import_jobs.findUniqueOrThrow({ where: { id } });
    const counts = await tx.import_rows.groupBy({ by: ['status'], where: { job_id: id }, _count: true });
    const bad = await tx.import_rows.findMany({ where: { job_id: id, status: 'error' }, orderBy: { row_no: 'asc' }, take: 200, select: { row_no: true, errors: true, data: true } });
    return { ...job, counts: Object.fromEntries(counts.map((c) => [c.status, c._count])), problems: bad.map((r) => ({ row_no: r.row_no, errors: r.errors, source: (r.data as { source: Row }).source })) };
  }

  private async mine(tx: Tx, me: Ctx, id: string, action: 'create' | 'delete') {
    await tx.$queryRaw`SELECT 1 FROM import_jobs WHERE id = ${id}::uuid FOR UPDATE`;
    const job = await tx.import_jobs.findUnique({ where: { id } });
    if (!job || !may(me, job.entity, action)) throw new NotFoundException('Import not found');
    return job;
  }

  @Member() @Get()
  list(@Me() me: Ctx) {
    const entities = ENTITIES.filter((e) => may(me, e, 'create'));
    return this.db.tenant(me.companyId, (tx) => tx.import_jobs.findMany({ where: { status: { not: 'validated' }, entity: { in: entities } }, orderBy: { created_at: 'desc' }, take: 20 }));
  }

  /** Adds the good rows, all or none of them. */
  @Member() @Post(':id/confirm')
  confirm(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const job = await this.mine(tx, me, id, 'create');
      if (job.status !== 'validated') throw new ConflictException('This import was already done');
      const rows = await tx.import_rows.findMany({ where: { job_id: id, status: { in: ['ok', 'existing'] } }, orderBy: { row_no: 'asc' } });
      let added = 0;
      let updated = 0;
      const opening: Parameters<typeof saveCount>[3]['lines'] = [];
      for (const r of rows) {
        const { input, existing } = r.data as { input: any; existing: string | null };
        if (existing && job.on_existing === 'skip') {
          await tx.import_rows.update({ where: { id: r.id }, data: { status: 'skipped' } });
          continue;
        }
        let recordId: string;
        if (job.entity === 'items') {
          const { new_category, opening: stock, variant, ...item } = input;
          if (new_category) {
            const c = (await tx.categories.findFirst({ where: { name: { equals: new_category, mode: 'insensitive' } } })) ?? (await tx.categories.create({ data: { name: new_category, company_id: me.companyId, created_by: me.userId } }));
            item.category_id = c.id;
          }
          recordId = (await saveItem(tx, me, existing, item, existing ? undefined : job.id)).item.id;
          if (variant) { const g = await groupCalled(tx, variant.of); await setVariant(tx, recordId, g?.variant_base ?? variant.of, variant.options, g?.variant_group ?? undefined); }
          if (stock && item.track_stock !== false) opening.push({ item_id: recordId, counted_quantity: stock.quantity, unit_cost: item.purchase_price, batch_number: stock.batch_number, expires_on: stock.expires_on });
        } else if (job.entity === 'customers') recordId = (await saveCustomer(tx, me, existing, input)).customer.id;
        else if (job.entity === 'suppliers') recordId = await this.supplier(tx, me, existing, input);
        else if (job.entity === 'price_lists') recordId = await this.price(tx, me, existing, input);
        else if (job.entity === 'customer_advances' || job.entity === 'supplier_advances') recordId = await advance(tx, me, job.entity === 'customer_advances' ? 'customer' : 'supplier', input);
        else recordId = await (job.entity === 'unpaid_invoices' ? oldInvoice : oldBill)(tx, me, input);
        if (existing) updated++; else added++;
        await tx.import_rows.update({ where: { id: r.id }, data: { status: 'imported', record_id: recordId } });
      }
      // One opening count per thousand items, which can be opened, checked and voided like any other.
      for (let i = 0; i < opening.length; i += 1000) await postCount(tx, me, await saveCount(tx, me, null, { kind: 'opening', reason: `Import of ${job.file_name}`, lines: opening.slice(i, i + 1000) }));
      await tx.import_jobs.update({ where: { id }, data: { status: 'imported' } });
      await audit(tx, me, 'import', job.entity, id, `Imported ${job.file_name}: ${added} added, ${updated} updated`);
      return { added, updated, skipped: rows.length - added - updated };
    }, 120_000);
  }

  /** The file does not hold the people and items of a supplier, so an update leaves those as they are. */
  private async supplier(tx: Tx, me: Ctx, id: string | null, input: z.infer<typeof supplierFields>) {
    if (id) {
      const s = await tx.suppliers.findFirst({ where: { id, deleted_at: null }, include: { contacts: true, supplier_items: true } });
      if (s) input = { ...input, contacts: s.contacts.map((c) => ({ name: c.name, designation: c.designation, email: c.email, phone: c.phone, whatsapp: c.whatsapp, is_primary: c.is_primary })), items: s.supplier_items.map((i) => ({ item_id: i.item_id, supplier_code: i.supplier_code, price: i.price?.toString() ?? null, min_quantity: i.min_quantity.toString(), is_preferred: i.is_preferred })) };
    }
    return (await saveSupplier(tx, me, id, input)).supplier.id;
  }
  private async price(tx: Tx, me: Ctx, id: string | null, { list, ...p }: { list: string; item_id: string; unit_id: string; min_quantity: string; price: string }) {
    if (id && (await tx.price_list_items.updateMany({ where: { id }, data: { price: p.price } })).count) return id;
    const own = { company_id: me.companyId, created_by: me.userId };
    const l = (await tx.price_lists.findFirst({ where: { deleted_at: null, name: { equals: list, mode: 'insensitive' } } })) ?? (await tx.price_lists.create({ data: { ...own, name: list, currency: (await settings(tx)).currency } }));
    const same = await tx.price_list_items.findFirst({ where: { price_list_id: l.id, item_id: p.item_id, unit_id: p.unit_id, min_quantity: p.min_quantity } });
    return (same ? await tx.price_list_items.update({ where: { id: same.id }, data: { price: p.price } }) : await tx.price_list_items.create({ data: { ...own, ...p, price_list_id: l.id } })).id;
  }

  /** Takes back what an import added, as long as none of it has been used. */
  @Member() @Post(':id/undo')
  undo(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const job = await this.mine(tx, me, id, 'delete');
      if (job.status !== 'imported') throw new ConflictException('This import cannot be undone');
      const rows = await tx.import_rows.findMany({ where: { job_id: id, status: 'imported' } });
      const added = rows.filter((r) => !(r.data as { existing: string | null }).existing).map((r) => r.record_id!);
      if (added.length < rows.length) throw new ConflictException('This import also updated existing records, so it cannot be undone');
      const used = { items: itemUsed, customers: customerUsed, suppliers: supplierUsed }[job.entity as string];
      if (used) for (const x of added) if (await used(tx, x)) throw new ConflictException('Some of these records are already used in documents');
      if (job.entity === 'items') await tx.items.deleteMany({ where: { id: { in: added } } });
      else if (job.entity === 'suppliers') await tx.suppliers.deleteMany({ where: { id: { in: added } } });
      else if (job.entity === 'price_lists') await tx.price_list_items.deleteMany({ where: { id: { in: added } } });
      else if (job.entity === 'unpaid_invoices' || job.entity === 'unpaid_bills') await dropOld(tx, me, job.entity === 'unpaid_invoices' ? 'invoice' : 'bill', added);
      else if (job.entity === 'customer_advances' || job.entity === 'supplier_advances') await dropAdvances(tx, me, job.entity === 'customer_advances' ? 'customer' : 'supplier', added);
      else await tx.customers.deleteMany({ where: { id: { in: added } } });
      await tx.import_jobs.update({ where: { id }, data: { status: 'undone' } });
      await audit(tx, me, 'import_undo', job.entity, id, `Undid the import of ${job.file_name} (${added.length} records)`);
      return { removed: added.length };
    }, 120_000);
  }
}
