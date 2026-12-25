import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Res, type Type } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { Id, optionalText, text, Zod } from '../common/http.js';
import { Db } from '../db.js';
import { sendPdf } from '../sales/pdf.js';
import { creditInput, creditList, Credits, type CreditInput } from './credits.js';
import { paymentInput, paymentList, Payments, refundInput, shares, type PaymentInput } from './payments.js';
import { SIDES, type Side } from './settle.js';

const reason = z.strictObject({ reason: text(500) });
const notes = z.strictObject({ reference: optionalText(100), notes: optionalText(2000) });
const language = z.strictObject({ lang: z.enum(['en', 'ar']).optional() });
const path = (module: string) => module.replaceAll('_', '-');

/** Payments received and payments made share these routes. */
function paymentRoutes(side: Side): Type {
  const module = SIDES[side].payments;
  @Controller(path(module))
  class Routes {
    constructor(readonly payments: Payments, readonly db: Db) {}
    @Allow(module, 'view') @Get() list(@Me() me: Ctx, @Query(new Zod(paymentList)) q: z.infer<typeof paymentList>) { return this.payments.list(me, side, q); }
    @Allow(module, 'view') @Get('options') options(@Me() me: Ctx) { return this.payments.options(me); }
    @Allow(module, 'view') @Get('open') open(@Me() me: Ctx, @Query(new Zod(z.strictObject({ party: z.uuid() }))) q: { party: string }) { return this.payments.open(me, side, q.party); }
    @Allow(module, 'view') @Get(':id') one(@Me() me: Ctx, @Param('id', Id) id: string) { return this.payments.one(me, side, id); }
    @Allow(module, 'view') @Get(':id/pdf')
    pdf(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(language)) q: { lang?: 'en' | 'ar' }, @Res() res: Response) {
      return sendPdf(this.db, me, res, side === 'customer' ? 'receipt' : 'payment_voucher', q.lang, async (tx) => { const p = await this.payments.full(tx, me, side, id); return { ...p, customer: p.party, doc_date: p.payment_date }; });
    }
    @Allow(module, 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(paymentInput)) b: PaymentInput) { return this.payments.save(me, side, null, b); }
    @Allow(module, 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(paymentInput)) b: PaymentInput) { return this.payments.save(me, side, id, b); }
    /** Someone checked that the money of a draft really came. */
    @Allow(module, 'edit') @Post(':id/post') @HttpCode(200) post(@Me() me: Ctx, @Param('id', Id) id: string) { return this.payments.post(me, side, id); }
    @Allow(module, 'edit') @Post(':id/allocations') @HttpCode(200) allocate(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(shares)) b: z.infer<typeof shares>) { return this.payments.allocate(me, side, id, b); }
    @Allow(module, 'edit') @Patch(':id/notes') notes(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(notes)) b: z.infer<typeof notes>) { return this.payments.edit(me, side, id, b); }
    @Allow(module, 'approve') @Post(':id/refunds') refund(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(refundInput)) b: z.infer<typeof refundInput>) { return this.payments.refundPayment(me, side, id, b); }
    @Allow(module, 'approve') @Post('refunds/:id/void') @HttpCode(200) voidRefund(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(reason)) b: { reason: string }) { return this.payments.voidRefund(me, side, id, b.reason); }
    @Allow(module, 'delete') @Post(':id/void') @HttpCode(200) void(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(reason)) b: { reason: string }) { return this.payments.void(me, side, id, b.reason); }
    @Allow(module, 'delete') @Delete(':id') remove(@Me() me: Ctx, @Param('id', Id) id: string) { return this.payments.remove(me, side, id); }
  }
  Object.defineProperty(Routes, 'name', { value: `${module}Controller` });
  return Routes;
}

/** Credit notes and supplier credits share these routes. */
function creditRoutes(side: Side): Type {
  const x = SIDES[side];
  const module = x.credits;
  @Controller(path(module))
  class Routes {
    constructor(readonly credits: Credits, readonly payments: Payments, readonly db: Db) {}
    @Allow(module, 'view') @Get() list(@Me() me: Ctx, @Query(new Zod(creditList)) q: z.infer<typeof creditList>) { return this.credits.list(me, side, q); }
    @Allow(module, 'view') @Get('from/:id') template(@Me() me: Ctx, @Param('id', Id) id: string) { return this.credits.template(me, side, id); }
    @Allow(module, 'view') @Get('open') open(@Me() me: Ctx, @Query(new Zod(z.strictObject({ party: z.uuid() }))) q: { party: string }) { return this.payments.open(me, side, q.party); }
    @Allow(module, 'view') @Get('options') options(@Me() me: Ctx) { return this.payments.options(me); }
    @Allow(module, 'view') @Get(':id') one(@Me() me: Ctx, @Param('id', Id) id: string) { return this.credits.one(me, side, id); }
    @Allow(module, 'view') @Get(':id/pdf')
    pdf(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(language)) q: { lang?: 'en' | 'ar' }, @Res() res: Response) { return sendPdf(this.db, me, res, x.creditType, q.lang, async (tx) => { const c = await this.credits.full(tx, me, side, id); return { ...c, customer: c.party }; }); }
    @Allow(module, 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(creditInput)) b: CreditInput) { return this.credits.save(me, side, null, b); }
    @Allow(module, 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(creditInput)) b: CreditInput) { return this.credits.save(me, side, id, b); }
    @Allow(module, 'approve') @Post(':id/post') @HttpCode(200) post(@Me() me: Ctx, @Param('id', Id) id: string) { return this.credits.post(me, side, id); }
    @Allow(module, 'edit') @Post(':id/allocations') @HttpCode(200) allocate(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(shares)) b: z.infer<typeof shares>) { return this.credits.allocate(me, side, id, b); }
    @Allow(module, 'approve') @Post(':id/refunds') refund(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(refundInput)) b: z.infer<typeof refundInput>) { return this.credits.refund(me, side, id, b); }
    @Allow(module, 'approve') @Post('refunds/:id/void') @HttpCode(200) voidRefund(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(reason)) b: { reason: string }) { return this.payments.voidRefund(me, side, id, b.reason); }
    @Allow(module, 'delete') @Post(':id/void') @HttpCode(200) void(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(reason)) b: { reason: string }) { return this.credits.void(me, side, id, b.reason); }
    @Allow(module, 'delete') @Delete(':id') remove(@Me() me: Ctx, @Param('id', Id) id: string) { return this.credits.remove(me, side, id); }
  }
  Object.defineProperty(Routes, 'name', { value: `${module}Controller` });
  return Routes;
}

export const MoneyControllers = [paymentRoutes('customer'), paymentRoutes('supplier'), creditRoutes('customer'), creditRoutes('supplier')];
