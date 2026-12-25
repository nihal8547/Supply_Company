import { Body, ConflictException, Controller, Get, NotFoundException, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { Id, text, Zod } from '../common/http.js';
import { customerFields, customerUsed, saveCustomer } from '../crm/customers.controller.js';
import { Db, Prisma, type Tx } from '../db.js';
import { itemFields, itemUsed, saveItem } from './items.controller.js';

const cell = z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]).transform((v) => (v === null ? '' : String(v).trim()));
const upload = z.strictObject({ file_name: text(200), on_existing: z.enum(['skip', 'update']), rows: z.array(z.record(z.string().max(60), cell)).min(1, 'The file has no rows').max(2000, 'Import at most 2,000 rows at a time') });
type Upload = z.infer<typeof upload>;
type Row = Record<string, string>;
type Checked = { input?: unknown; errors: string[]; existing: string | null };
const yes = (v: string | undefined) => /^(yes|y|true|1)$/i.test(v ?? '');
/** Accepts "1,250.50" as people type it in Excel. */
const num = (v: string | undefined) => (v ? v.replaceAll(',', '') : undefined);
const blank = (v: string | undefined) => v || undefined;
const problems = (e: z.ZodError) => e.issues.map((i) => `${String(i.path[0] ?? 'row').replaceAll('_', ' ')}: ${i.message}`);

@Controller('imports')
export class ImportsController {
  constructor(private readonly db: Db) {}

  /** Checks every row and stores the result. Nothing is added until the import is confirmed. */
  @Allow('items', 'create') @Post('items')
  checkItems(@Me() me: Ctx, @Body(new Zod(upload)) b: Upload) {
    return this.check(me, 'items', b, async (tx) => {
      const units = await tx.units.findMany({ where: { deleted_at: null } });
      const categories = await tx.categories.findMany({ where: { deleted_at: null } });
      const known = new Map((await tx.items.findMany({ where: { deleted_at: null }, select: { id: true, sku: true } })).map((i) => [i.sku.toLowerCase(), i.id]));
      const codes = new Map((await tx.item_barcodes.findMany({ select: { barcode: true, item_id: true } })).map((x) => [x.barcode, x.item_id]));
      const seen = new Set<string>();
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
          origin_country: blank(r.origin_country?.toUpperCase()), hs_code: r.hs_code, barcodes: r.barcode ? [{ barcode: r.barcode }] : [],
          packs: pack && r.pack_quantity ? [{ unit_id: pack.id, factor: num(r.pack_quantity), selling_price: num(blank(r.pack_price)) }] : [],
        });
        if (!p.success) errors.push(...problems(p.error));
        // A category we do not know yet is created when the import runs.
        return { input: p.success ? { ...p.data, new_category: category ? undefined : r.category } : undefined, errors, existing };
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

  private check(me: Ctx, entity: 'items' | 'customers', b: Upload, prepare: (tx: Tx) => Promise<(r: Row) => Checked>) {
    if (b.on_existing === 'update' && (!me.permissions.has(`${entity}:edit`) || (entity === 'items' && !me.canSeeCost))) throw new ConflictException('You may add new records but not update existing ones');
    return this.db.tenant(me.companyId, async (tx) => {
      const checkRow = await prepare(tx);
      const rows = b.rows.map((data, i) => {
        const { input, errors, existing } = checkRow(data);
        return { row_no: i + 2, data: { source: data, input: input ?? null, existing } as Prisma.InputJsonValue, status: errors.length ? 'error' : existing ? 'existing' : 'ok', errors: [...new Set(errors)] };
      });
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
    if (!job || !me.permissions.has(`${job.entity}:${action}`)) throw new NotFoundException('Import not found');
    return job;
  }

  @Allow('items', 'view') @Get()
  list(@Me() me: Ctx) {
    const entities = ['items', 'customers'].filter((e) => me.permissions.has(`${e}:create`));
    return this.db.tenant(me.companyId, (tx) => tx.import_jobs.findMany({ where: { status: { not: 'validated' }, entity: { in: entities } }, orderBy: { created_at: 'desc' }, take: 20 }));
  }

  /** Adds the good rows, all or none of them. */
  @Allow('items', 'view') @Post(':id/confirm')
  confirm(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const job = await this.mine(tx, me, id, 'create');
      if (job.status !== 'validated') throw new ConflictException('This import was already done');
      const rows = await tx.import_rows.findMany({ where: { job_id: id, status: { in: ['ok', 'existing'] } }, orderBy: { row_no: 'asc' } });
      let added = 0;
      let updated = 0;
      for (const r of rows) {
        const { input, existing } = r.data as { input: any; existing: string | null };
        if (existing && job.on_existing === 'skip') {
          await tx.import_rows.update({ where: { id: r.id }, data: { status: 'skipped' } });
          continue;
        }
        let recordId: string;
        if (job.entity === 'items') {
          const { new_category, ...item } = input;
          if (new_category) {
            const c = (await tx.categories.findFirst({ where: { name: { equals: new_category, mode: 'insensitive' } } })) ?? (await tx.categories.create({ data: { name: new_category, company_id: me.companyId, created_by: me.userId } }));
            item.category_id = c.id;
          }
          recordId = (await saveItem(tx, me, existing, item, existing ? undefined : job.id)).item.id;
        } else recordId = (await saveCustomer(tx, me, existing, input)).customer.id;
        if (existing) updated++; else added++;
        await tx.import_rows.update({ where: { id: r.id }, data: { status: 'imported', record_id: recordId } });
      }
      await tx.import_jobs.update({ where: { id }, data: { status: 'imported' } });
      await audit(tx, me, 'import', job.entity, id, `Imported ${job.file_name}: ${added} added, ${updated} updated`);
      return { added, updated, skipped: rows.length - added - updated };
    }, 120_000);
  }

  /** Takes back what an import added, as long as none of it has been used. */
  @Allow('items', 'view') @Post(':id/undo')
  undo(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const job = await this.mine(tx, me, id, 'delete');
      if (job.status !== 'imported') throw new ConflictException('This import cannot be undone');
      const rows = await tx.import_rows.findMany({ where: { job_id: id, status: 'imported' } });
      const added = rows.filter((r) => !(r.data as { existing: string | null }).existing).map((r) => r.record_id!);
      if (added.length < rows.length) throw new ConflictException('This import also updated existing records, so it cannot be undone');
      for (const x of added) if (await (job.entity === 'items' ? itemUsed(tx, x) : customerUsed(tx, x))) throw new ConflictException('Some of these records are already used in documents');
      if (job.entity === 'items') await tx.items.deleteMany({ where: { id: { in: added } } });
      else await tx.customers.deleteMany({ where: { id: { in: added } } });
      await tx.import_jobs.update({ where: { id }, data: { status: 'undone' } });
      await audit(tx, me, 'import_undo', job.entity, id, `Undid the import of ${job.file_name} (${added.length} records)`);
      return { removed: added.length };
    }, 120_000);
  }
}
