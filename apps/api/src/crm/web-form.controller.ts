import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Allow, Me, Public, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { optionalText, text, Zod } from '../common/http.js';
import { companyLogo } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { RateLimiter } from '../common/rate-limit.js';
import { config } from '../config.js';
import { Db } from '../db.js';
import { companyMail } from '../messaging/mail.js';
import { notify } from '../messaging/notify.js';

const Key = new Zod(z.string().regex(/^[0-9a-f]{48}$/));
const line = z.strictObject({ description: text(300), quantity: z.string().trim().regex(/^\d{1,9}(\.\d{1,4})?$/, 'Enter a quantity').refine((v) => Number(v) > 0, 'Enter a quantity') });
const letter = z.strictObject({
  name: text(120), company: optionalText(150), phone: z.string().trim().regex(/^\+?[\d\s()-]{7,25}$/, 'Enter a phone number').nullish().or(z.literal('').transform(() => null)),
  email: z.email('Enter an email address').max(200).nullish().or(z.literal('').transform(() => null)), message: optionalText(4000), items: z.array(line).max(50).default([]),
  /** Hidden on the page. Only a program fills it in. */
  website: z.string().max(500).optional(),
});
const secret = (s: string) => createHash('sha256').update(s).digest();

/** Enquiries from the company's own website. The key is in the address of the page, and says only for which company it is. */
@Controller('public/enquiry')
export class WebFormController {
  constructor(private readonly db: Db, private readonly limiter: RateLimiter) {}

  /** Never tells why a key does not work. */
  private open<T>(key: string, fn: (tx: Parameters<Parameters<Db['tenant']>[1]>[0], companyId: string, company: { name: string; name_ar: string | null }) => Promise<T>): Promise<T> {
    const companyId = key.slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    return this.db.tenant(companyId, async (tx) => {
      const s = await tx.company_settings.findFirst({ select: { web_form_key: true, companies: { select: { name: true, name_ar: true, status: true } } } });
      if (!s?.web_form_key || !timingSafeEqual(secret(s.web_form_key), secret(key)) || s.companies.status !== 'active' || (await tx.company_modules.count({ where: { module_key: 'enquiries', state: 'disabled' } }))) throw new NotFoundException('This page is not in use');
      return fn(tx, companyId, s.companies);
    });
  }
  @Public() @Get(':key')
  page(@Param('key', Key) key: string) { return this.open(key, async (tx, id, c) => ({ name: c.name, name_ar: c.name_ar, logo: !!(await companyLogo(tx, id)) })); }
  @Public() @Get(':key/logo')
  async logo(@Param('key', Key) key: string, @Res() res: Response) {
    const f = await this.open(key, (tx, id) => companyLogo(tx, id));
    if (!f?.content) throw new NotFoundException('No logo');
    res.set({ 'Content-Type': f.mime_type, 'Content-Disposition': 'inline' }).send(Buffer.from(f.content));
  }
  @Public() @Post(':key') @HttpCode(200)
  async send(@Param('key', Key) key: string, @Body(new Zod(letter.superRefine((b, c) => {
    if (!b.phone && !b.email) c.addIssue({ code: 'custom', path: ['phone'], message: 'Write a phone number or an email address' });
    if (!b.message && !b.items.length) c.addIssue({ code: 'custom', path: ['message'], message: 'Write what you need' });
  }))) b: z.infer<typeof letter>, @Req() req: Request) {
    await this.limiter.hit(`enquiry:ip:${req.ip ?? 'unknown'}`, 10, 3600);
    if (b.website) return { ok: true };
    return this.open(key, async (tx, companyId) => {
      await this.limiter.hit(`enquiry:company:${companyId}`, 100, 3600);
      // Nobody signed in, so what they say about themselves is noted and never linked to a customer by itself.
      const subject = (b.items.length ? `${b.items[0]!.quantity} x ${b.items[0]!.description}${b.items.length > 1 ? ` and ${b.items.length - 1} more` : ''}` : b.message!.split('\n')[0]!).slice(0, 200);
      const e = await tx.enquiries.create({ data: { company_id: companyId, number: await nextNumber(tx, 'enquiry'), contact_name: [b.name, b.company].filter(Boolean).join(', ').slice(0, 120), contact_phone: b.phone, contact_email: b.email?.toLowerCase(), source: 'website', subject, notes: b.message } });
      await tx.enquiry_items.createMany({ data: b.items.map((i, n) => ({ ...i, company_id: companyId, enquiry_id: e.id, line_no: n + 1 })) });
      await notify(tx, companyId, { kind: 'enquiry', title: `${e.contact_name} asks on the website`, body: subject, link: `/enquiries/${e.id}`, needs: 'enquiries:view' });
      return { ok: true };
    });
  }
}

/** The two ways in that a company can give out: an address for emails, and a page for its website. */
@Controller('company/ways-in')
export class WaysInController {
  constructor(private readonly db: Db) {}
  private async view(companyId: string, key: string | null | undefined) { return { mail: companyMail(companyId), form: key ? `${config.webOrigin}/enquiry/${key}` : null }; }
  @Allow('company', 'view') @Get()
  get(@Me() me: Ctx) { return this.db.tenant(me.companyId, async (tx) => this.view(me.companyId, (await tx.company_settings.findFirst({ select: { web_form_key: true } }))?.web_form_key)); }
  /** Switching it on again makes a new address, so an old one that gets spam can be thrown away. */
  @Allow('company', 'edit') @Post('form') @HttpCode(200)
  form(@Me() me: Ctx, @Body(new Zod(z.strictObject({ on: z.boolean() }))) b: { on: boolean }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const web_form_key = b.on ? me.companyId.replaceAll('-', '') + randomBytes(8).toString('hex') : null;
      await tx.company_settings.updateMany({ data: { web_form_key } });
      await audit(tx, me, 'update', 'company_settings', me.companyId, b.on ? 'Made a new enquiry page for the website' : 'Switched off the enquiry page for the website');
      return this.view(me.companyId, web_form_key);
    });
  }
}
