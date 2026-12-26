import { randomUUID } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, Me, Member, ownerOnly, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { companyLogo } from '../common/links.js';
import { columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { Db, Prisma } from '../db.js';
import { amount } from '../purchases/costing.js';
import { picture } from '../sales/deliveries.js';
import { PAPER } from '../sales/pdf.js';
import { GCC } from '../platform/platform.controller.js';

const company = z.strictObject({
  name: text(150), name_ar: optionalText(150), cr_number: optionalText(50), tax_number: optionalText(50),
  email: z.union([z.email(), z.literal('').transform(() => null)]).nullish(), phone: optionalText(40), address: optionalText(500),
}).partial();
const logo = z.strictObject({ logo: picture(140) });
const settings = z.strictObject({
  timezone: z.string().refine((t) => { try { new Intl.DateTimeFormat('en', { timeZone: t }); return true; } catch { return false; } }, 'Unknown time zone'),
  fiscal_year_start_month: z.int().min(1).max(12), document_language: z.enum(['en', 'ar']),
  location_retention_days: z.int().min(1).max(365), location_interval_seconds: z.int().min(10).max(600),
  van_offline_credit_limit: amount,
}).partial();
const templates = z.strictObject({ document_language: z.enum(['en', 'ar']), paper_size: z.enum(PAPER), quotation_terms: optionalText(5000), invoice_terms: optionalText(5000), document_footer: optionalText(160), quotation_valid_days: z.int().min(1).max(365) }).partial();
const taxRate = z.strictObject({ name: text(60), percent: z.string().regex(/^\d{1,2}(\.\d{1,4})?$/, 'Enter a percentage below 100'), is_default: z.boolean().default(false), is_active: z.boolean().default(true) });
const branch = z.strictObject({ name: text(100), code: text(20).toUpperCase(), address: optionalText(300), phone: optionalText(40), is_default: z.boolean().default(false) });
const sequence = z.strictObject({ prefix: z.string().trim().max(12).regex(/^[A-Za-z0-9/_-]*$/, 'Letters, numbers, / - _ only'), next_number: z.int().min(1).max(2_000_000_000), padding: z.int().min(1).max(10) }).partial();
const currency = z.strictObject({ currency: z.enum(GCC), rate: z.string().regex(/^\d{1,8}(\.\d{1,8})?$/, 'Enter a rate').optional(), effective_on: z.iso.date().optional() });
const support = z.strictObject({ reason: text(300), hours: z.int().min(1).max(72) });

@Controller('company')
export class CompanyController {
  constructor(private readonly db: Db) {}

  @Allow('company', 'view') @Get()
  get(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => ({
      company: await tx.companies.findUnique({ where: { id: me.companyId } }),
      settings: await tx.company_settings.findFirst(),
      branches: await tx.branches.findMany({ where: { deleted_at: null }, orderBy: { created_at: 'asc' } }),
      sequences: await tx.number_sequences.findMany({ orderBy: { document_type: 'asc' } }),
      currencies: await tx.currencies.findMany({ where: { is_gcc: true }, orderBy: { code: 'asc' } }),
      currency_locked: await this.hasTransactions(tx),
      support: await tx.support_access.findFirst({ where: { revoked_at: null, expires_at: { gt: new Date() } } }),
    }));
  }

  @Allow('company', 'edit') @Patch()
  update(@Me() me: Ctx, @Body(new Zod(company)) data: z.infer<typeof company>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await tx.companies.findUnique({ where: { id: me.companyId } });
      const after = await tx.companies.update({ where: { id: me.companyId }, data });
      await audit(tx, me, 'update', 'company', me.companyId, 'Changed company details', { before, after });
      return after;
    });
  }

  /** The logo is kept here and never fetched from another site: every document made needs it. */
  @Member() @Get('logo')
  async logo(@Me() me: Ctx, @Res() res: Response) {
    const f = await this.db.tenant(me.companyId, (tx) => companyLogo(tx, me.companyId));
    if (!f?.content) throw new NotFoundException('No logo yet');
    res.set({ 'Content-Type': f.mime_type, 'Content-Disposition': 'inline' }).send(Buffer.from(f.content));
  }
  @Allow('company', 'edit') @Put('logo')
  setLogo(@Me() me: Ctx, @Body(new Zod(logo)) b: z.infer<typeof logo>) { return this.changeLogo(me, b.logo); }
  @Allow('company', 'edit') @Delete('logo')
  removeLogo(@Me() me: Ctx) { return this.changeLogo(me, null); }
  private changeLogo(me: Ctx, p: { mime: string; content: Buffer } | null) {
    return this.db.tenant(me.companyId, async (tx) => {
      await tx.attachments.updateMany({ where: { entity_type: 'company', file_name: 'logo', deleted_at: null }, data: { deleted_at: new Date(), content: null } });
      const kept = p && (await tx.attachments.create({ data: { company_id: me.companyId, created_by: me.userId, entity_type: 'company', entity_id: me.companyId, file_name: 'logo', mime_type: p.mime, size_bytes: p.content.length, storage_key: `db:${randomUUID()}`, content: new Uint8Array(p.content) } }));
      const logo_url = kept && `/api/v1/company/logo?v=${kept.id}`;
      await tx.companies.update({ where: { id: me.companyId }, data: { logo_url } });
      await audit(tx, me, 'update', 'company', me.companyId, p ? 'Changed the logo' : 'Removed the logo', {});
      return { logo_url };
    });
  }

  @Allow('templates', 'view') @Get('templates')
  templates(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, (tx) => tx.company_settings.findFirst({ select: { document_language: true, paper_size: true, quotation_terms: true, invoice_terms: true, document_footer: true, quotation_valid_days: true } }));
  }
  @Allow('templates', 'edit') @Patch('templates')
  editTemplates(@Me() me: Ctx, @Body(new Zod(templates)) data: z.infer<typeof templates>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await tx.company_settings.findFirstOrThrow();
      const after = await tx.company_settings.update({ where: { id: before.id }, data });
      await audit(tx, me, 'update', 'templates', before.id, 'Changed document texts', { before, after });
      return { ok: true };
    });
  }

  @Allow('company', 'edit') @Patch('settings')
  updateSettings(@Me() me: Ctx, @Body(new Zod(settings)) data: z.infer<typeof settings>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await tx.company_settings.findFirstOrThrow();
      const after = await tx.company_settings.update({ where: { id: before.id }, data });
      await audit(tx, me, 'update', 'company_settings', before.id, 'Changed company settings', { before, after });
      return after;
    });
  }

  private async hasTransactions(tx: Prisma.TransactionClient) {
    const [row] = await tx.$queryRaw<{ found: boolean }[]>`SELECT EXISTS (SELECT 1 FROM journals) OR EXISTS (SELECT 1 FROM quotations) OR EXISTS (SELECT 1 FROM sales_orders)
      OR EXISTS (SELECT 1 FROM invoices) OR EXISTS (SELECT 1 FROM purchase_orders) OR EXISTS (SELECT 1 FROM bills) AS found`;
    return !!row?.found;
  }

  /** Converts prices and credit limits. Documents keep the currency they were issued in. */
  @Member() @Post('currency')
  changeCurrency(@Me() me: Ctx, @Body(new Zod(currency)) b: z.infer<typeof currency>) {
    ownerOnly(me);
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await tx.company_settings.findFirstOrThrow();
      if (s.currency === b.currency) return s;
      if (await tx.journals.findFirst({ select: { id: true } })) {
        throw new ConflictException('This company already has ledger entries. Changing currency needs a balance conversion, which is not available yet.');
      }
      if ((await this.hasTransactions(tx)) && !(b.rate && b.effective_on)) throw new BadRequestException('Transactions exist: enter the exchange rate and the date it applies from');
      const rate = new Prisma.Decimal(b.rate ?? 1);
      if (rate.lte(0)) throw new BadRequestException('The rate must be more than 0');
      if (!rate.eq(1)) {
        const { decimals } = await tx.currencies.findUniqueOrThrow({ where: { code: b.currency } });
        // A positive price must stay positive after rounding.
        const least = new Prisma.Decimal(10).pow(-decimals);
        await tx.$executeRaw`UPDATE items SET selling_price = greatest(round(selling_price * ${rate}, ${decimals}::int), ${least}), purchase_price = greatest(round(purchase_price * ${rate}, ${decimals}::int), ${least}), average_cost = average_cost * ${rate}`;
        await tx.$executeRaw`UPDATE item_variants SET selling_price = greatest(round(selling_price * ${rate}, ${decimals}::int), ${least}), purchase_price = greatest(round(purchase_price * ${rate}, ${decimals}::int), ${least})`;
        await tx.$executeRaw`UPDATE item_unit_prices SET selling_price = greatest(round(selling_price * ${rate}, ${decimals}::int), ${least})`;
        await tx.$executeRaw`UPDATE price_list_items SET price = greatest(round(price * ${rate}, ${decimals}::int), ${least})`;
        await tx.$executeRaw`UPDATE customers SET credit_limit = round(credit_limit * ${rate}, ${decimals}::int)`;
        await tx.$executeRaw`UPDATE roles SET approve_limit = round(approve_limit * ${rate}, ${decimals}::int)`;
      }
      await tx.price_lists.updateMany({ data: { currency: b.currency } });
      const after = await tx.company_settings.update({ where: { id: s.id }, data: { currency: b.currency } });
      await tx.currency_changes.create({ data: { company_id: me.companyId, created_by: me.userId, from_currency: s.currency, to_currency: b.currency, rate, effective_on: new Date(b.effective_on ?? new Date().toISOString().slice(0, 10)) } });
      await audit(tx, me, 'update', 'company_settings', s.id, `Changed currency from ${s.currency} to ${b.currency} at ${rate}`);
      return after;
    });
  }

  @Allow('company', 'view') @Get('tax-rates')
  taxRates(@Me() me: Ctx) { return this.db.tenant(me.companyId, (tx) => tx.tax_rates.findMany({ where: { deleted_at: null }, orderBy: [{ is_default: 'desc' }, { name: 'asc' }] })); }
  @Allow('company', 'edit') @Post('tax-rates') addTax(@Me() me: Ctx, @Body(new Zod(taxRate)) b: z.infer<typeof taxRate>) { return this.saveTax(me, null, b); }
  /** Documents keep the percentage they were made with, so a change is for new ones only. */
  @Allow('company', 'edit') @Patch('tax-rates/:id') editTax(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(taxRate)) b: z.infer<typeof taxRate>) { return this.saveTax(me, id, b); }
  private saveTax(me: Ctx, id: string | null, b: z.infer<typeof taxRate>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = id ? await tx.tax_rates.findFirstOrThrow({ where: { id, deleted_at: null } }) : null;
      if (before?.is_default && (!b.is_default || !b.is_active)) throw new ConflictException('Make another tax the default first');
      if (b.is_default && !b.is_active) throw new BadRequestException('The default tax has to be active');
      if (b.is_default) await tx.tax_rates.updateMany({ where: { is_default: true }, data: { is_default: false } });
      const row = id ? await tx.tax_rates.update({ where: { id }, data: b }) : await tx.tax_rates.create({ data: { ...b, company_id: me.companyId, created_by: me.userId } });
      await audit(tx, me, id ? 'update' : 'create', 'tax_rate', row.id, `${id ? 'Changed' : 'Added'} tax ${row.name}`, { before, after: row });
      return row;
    });
  }

  @Allow('company', 'edit') @Post('branches')
  addBranch(@Me() me: Ctx, @Body(new Zod(branch)) data: z.infer<typeof branch>) {
    return this.db.tenant(me.companyId, async (tx) => {
      if (data.is_default) await tx.branches.updateMany({ where: { is_default: true }, data: { is_default: false } });
      const row = await tx.branches.create({ data: { ...data, company_id: me.companyId, created_by: me.userId } });
      await audit(tx, me, 'create', 'branch', row.id, `Added branch ${row.name}`, { after: row });
      return row;
    });
  }

  @Allow('company', 'edit') @Patch('branches/:id')
  editBranch(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(branch.partial())) data: Partial<z.infer<typeof branch>>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await tx.branches.findUniqueOrThrow({ where: { id } });
      if (before.is_default && data.is_default === false) throw new BadRequestException('Make another branch the default first');
      if (data.is_default) await tx.branches.updateMany({ where: { is_default: true }, data: { is_default: false } });
      const after = await tx.branches.update({ where: { id }, data });
      await audit(tx, me, 'update', 'branch', id, `Changed branch ${after.name}`, { before, after });
      return after;
    });
  }

  @Allow('company', 'edit') @Delete('branches/:id')
  removeBranch(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const b = await tx.branches.findUniqueOrThrow({ where: { id } });
      if (b.is_default) throw new ConflictException('The default branch cannot be deleted');
      await tx.branches.update({ where: { id }, data: { deleted_at: new Date(), code: `${b.code}~${id.slice(0, 8)}` } });
      await audit(tx, me, 'delete', 'branch', id, `Deleted branch ${b.name}`, { before: b });
      return { ok: true };
    });
  }

  @Allow('company', 'edit') @Patch('sequences/:id')
  editSequence(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(sequence)) data: z.infer<typeof sequence>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await tx.number_sequences.findUniqueOrThrow({ where: { id } });
      if (data.next_number && data.next_number < before.next_number) throw new BadRequestException(`The next number cannot go back below ${before.next_number}`);
      const after = await tx.number_sequences.update({ where: { id }, data });
      await audit(tx, me, 'update', 'number_sequence', id, `Changed numbering of ${before.document_type}`, { before, after });
      return after;
    });
  }

  @Member() @Post('support-access')
  grantSupport(@Me() me: Ctx, @Body(new Zod(support)) b: z.infer<typeof support>) {
    ownerOnly(me);
    return this.db.tenant(me.companyId, async (tx) => {
      const row = await tx.support_access.create({ data: { company_id: me.companyId, created_by: me.userId, granted_by: me.userId, reason: b.reason, expires_at: new Date(Date.now() + b.hours * 3_600_000) } });
      await audit(tx, me, 'support_grant', 'company', me.companyId, `Allowed platform support to view for ${b.hours} hours: ${b.reason}`);
      return row;
    });
  }
  @Member() @Delete('support-access')
  revokeSupport(@Me() me: Ctx) {
    ownerOnly(me);
    return this.db.tenant(me.companyId, async (tx) => {
      await tx.support_access.updateMany({ where: { revoked_at: null }, data: { revoked_at: new Date() } });
      await audit(tx, me, 'support_revoke', 'company', me.companyId, 'Ended platform support access');
      return { ok: true };
    });
  }

  @Allow('audit_log', 'view') @Get('audit-log')
  auditLog(@Me() me: Ctx, @Query(new Zod(page.extend({ entity: z.string().max(50).optional(), user_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() }))) q: { q?: string; page: number; size: number; sort?: string; entity?: string; user_id?: string; from?: string; to?: string }) {
    const where: Prisma.audit_logsWhereInput = { entity_type: q.entity, user_id: q.user_id, created_at: { gte: q.from ? new Date(q.from) : undefined, lt: q.to ? new Date(+new Date(q.to) + 86_400_000) : undefined }, ...(q.q && { summary: { contains: q.q, mode: 'insensitive' } }) };
    return this.db.tenant(me.companyId, async (tx) => ({
      total: await tx.audit_logs.count({ where }),
      rows: await tx.audit_logs.findMany({ where, orderBy: sorted<Prisma.audit_logsOrderByWithRelationInput>(q.sort, columns('created_at', 'user_name', 'entity_type'), [{ created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size }),
    }));
  }
}
