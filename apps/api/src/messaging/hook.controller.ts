import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Machine } from '../auth/context.js';
import { Zod } from '../common/http.js';
import { config } from '../config.js';
import { hookInput, Inbound, mailInput } from './inbound.js';

const hash = (s: string) => createHash('sha256').update(s).digest();
/** Checked before the body is read, so a stranger cannot make the server read large requests. */
export function hookKey(req: Request, res: Response, next: NextFunction) {
  const given = /^Bearer (.{1,200})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
  if (config.hookKey.length < 32 || !timingSafeEqual(hash(given), hash(config.hookKey))) return void res.status(401).json({ message: 'Unknown sender' });
  next();
}

/** n8n hands over what Evolution API tells it, and the emails from its mailbox. */
@Controller('hooks')
export class HookController {
  constructor(private readonly inbound: Inbound) {}
  @Machine() @Post('whatsapp') @HttpCode(200)
  whatsapp(@Body(new Zod(hookInput)) b: z.infer<typeof hookInput>) { return this.inbound.receive(b); }
  @Machine() @Post('email') @HttpCode(200)
  email(@Body(new Zod(mailInput)) b: z.infer<typeof mailInput>) { return this.inbound.email(b); }
}
