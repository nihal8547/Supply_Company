import { Body, Controller, Get, HttpCode, Logger, Post, Req, UnprocessableEntityException } from '@nestjs/common';
import type { Request } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { audit } from '../common/audit.js';
import { Zod } from '../common/http.js';
import { RateLimiter } from '../common/rate-limit.js';
import { config } from '../config.js';
import { Db } from '../db.js';
import { Gateway } from '../messaging/gateway.js';
import { Public } from './context.js';
import { hashPassword, newPassword } from './passwords.js';

const HOURS = 1;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const forgot = z.strictObject({ email: z.email().max(200).toLowerCase() });
const reset = z.strictObject({ token: z.string().regex(/^[\w-]{43}$/, 'This link is not complete'), password: newPassword });
const LETTER = {
  en: (name: string, product: string, link: string) => ({ subject: `Choose a new password for ${product}`, text: `Hello ${name},\n\nOpen this link to choose a new password:\n${link}\n\nIt works once, within an hour. If you did not ask for it, you can ignore this email: your password stays as it is.\n\n${product}` }),
  ar: (name: string, product: string, link: string) => ({ subject: `اختر كلمة مرور جديدة لـ ${product}`, text: `مرحباً ${name}،\n\nافتح هذا الرابط لاختيار كلمة مرور جديدة:\n${link}\n\nيعمل الرابط مرة واحدة خلال ساعة. إذا لم تطلبه فتجاهل هذه الرسالة، وستبقى كلمة مرورك كما هي.\n\n${product}` }),
};

/** What the sign-in pages show, and a new password for someone who forgot the old one. */
@Controller('auth')
export class ResetController {
  private readonly log = new Logger('Reset');
  constructor(private readonly db: Db, private readonly gateway: Gateway, private readonly limiter: RateLimiter) {}

  @Public() @Get('branding')
  async branding() {
    const b = await this.db.platform((tx) => tx.platform_settings.findUniqueOrThrow({ where: { id: 1 } }));
    return { product_name: b.product_name, logo_url: b.logo_url, primary_color: b.primary_color, support_email: b.support_email, can_reset: this.gateway.ready };
  }

  /** The answer is the same for every address, and comes before the work: it must not tell which emails have an account. */
  @Public() @Post('forgot') @HttpCode(200)
  async forgot(@Body(new Zod(forgot)) { email }: z.infer<typeof forgot>, @Req() req: Request) {
    await this.limiter.hit(`forgot:ip:${req.ip ?? 'unknown'}`, 20, 3600);
    await this.limiter.hit(`forgot:email:${hash(email)}`, 3, 3600);
    if (!this.gateway.ready) throw new UnprocessableEntityException('Emails are not set up yet. Ask your company admin to reset your password.');
    void this.send(email).catch((e) => this.log.error(`The email could not be sent: ${(e as Error).message}`));
    return { ok: true };
  }
  private async send(email: string) {
    const token = randomBytes(32).toString('base64url');
    const found = await this.db.platform(async (tx) => {
      const user = await tx.users.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, status: 'active', deleted_at: null }, include: { companies: { select: { status: true } } } });
      if (!user || (user.companies && user.companies.status !== 'active')) return null;
      await tx.password_resets.deleteMany({ where: { user_id: user.id } }); // only the newest link works
      await tx.password_resets.create({ data: { user_id: user.id, token_hash: hash(token), expires_at: new Date(Date.now() + HOURS * 3_600_000) } });
      return { user, brand: await tx.platform_settings.findUniqueOrThrow({ where: { id: 1 } }) };
    });
    if (!found) return;
    const { user, brand } = found;
    // After the "#", so that the link's secret never reaches a server log.
    const letter = LETTER[user.language === 'ar' ? 'ar' : 'en'](user.name, brand.product_name, `${config.webOrigin}/reset-password#${token}`);
    await this.gateway.call('send_email', { from_name: brand.product_name, reply_to: brand.support_email, to: user.email, ...letter });
  }

  @Public() @Post('reset') @HttpCode(200)
  async reset(@Body(new Zod(reset)) b: z.infer<typeof reset>, @Req() req: Request) {
    await this.limiter.hit(`reset:ip:${req.ip ?? 'unknown'}`, 20, 900);
    const used = () => new UnprocessableEntityException({ message: 'This link was used already or is too old. Ask for a new one.', code: 'LINK_ENDED' });
    // Looked up before the slow hashing, so made-up links cost nothing.
    if (!(await this.db.platform((tx) => tx.password_resets.count({ where: { token_hash: hash(b.token), used_at: null, expires_at: { gt: new Date() } } })))) throw used();
    const password_hash = await hashPassword(b.password);
    const user = await this.db.platform(async (tx) => {
      const taken = await tx.password_resets.updateMany({ where: { token_hash: hash(b.token), used_at: null, expires_at: { gt: new Date() } }, data: { used_at: new Date() } });
      if (!taken.count) throw used();
      const { user_id } = await tx.password_resets.findUniqueOrThrow({ where: { token_hash: hash(b.token) } });
      if (!(await tx.users.count({ where: { id: user_id, status: 'active', deleted_at: null } }))) throw used();
      const u = await tx.users.update({ where: { id: user_id }, data: { password_hash, must_change_password: false, failed_logins: 0, locked_until: null } });
      await tx.sessions.updateMany({ where: { user_id, revoked_at: null }, data: { revoked_at: new Date() } });
      if (!u.company_id) await tx.platform_logs.create({ data: { user_id, user_name: u.name, action: 'password', summary: 'Chose a new password with an email link', ip: req.ip } });
      return u;
    });
    if (user.company_id) await this.db.tenant(user.company_id, (tx) => audit(tx, { companyId: user.company_id!, userId: user.id, userName: user.name, ip: req.ip ?? '' }, 'reset_password', 'user', user.id, `${user.name} chose a new password with an email link`));
    return { ok: true };
  }
}
