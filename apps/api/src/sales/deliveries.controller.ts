import { Body, Controller, Delete, Get, HttpCode, Param, ParseEnumPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { Id, text, Zod } from '../common/http.js';
import { Db } from '../db.js';
import { deliveryInput, deliveryList, DeliveryNotes, signInput, type DeliveryInput } from './deliveries.js';
import { sendPdf } from './pdf.js';

const language = z.strictObject({ lang: z.enum(['en', 'ar']).optional() });
const Kind = { signature: 'signature', photo: 'photo' } as const;

@Controller()
export class DeliveryNotesController {
  constructor(private readonly notes: DeliveryNotes, private readonly db: Db) {}
  @Allow('delivery_notes', 'view') @Get('delivery-notes') list(@Me() me: Ctx, @Query(new Zod(deliveryList)) q: z.infer<typeof deliveryList>) { return this.notes.list(me, q); }
  @Allow('delivery_notes', 'create') @Get('delivery-notes/template') template(@Me() me: Ctx, @Query(new Zod(z.strictObject({ id: z.uuid() }))) q: { id: string }) { return this.notes.template(me, q.id); }
  @Allow('delivery_notes', 'view') @Get('delivery-notes/:id') one(@Me() me: Ctx, @Param('id', Id) id: string) { return this.notes.one(me, id); }
  @Allow('delivery_notes', 'view') @Get('delivery-notes/:id/pdf')
  pdf(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(language)) q: { lang?: 'en' | 'ar' }, @Res() res: Response) {
    return sendPdf(this.db, me, res, 'delivery_note', q.lang, async (tx) => ({ ...(await this.notes.full(tx, me, id)), signature: await this.notes.picture(tx, id, 'signature') }));
  }
  @Allow('delivery_notes', 'view') @Get('delivery-notes/:id/files/:kind')
  async file(@Me() me: Ctx, @Param('id', Id) id: string, @Param('kind', new ParseEnumPipe(Kind)) kind: 'signature' | 'photo', @Res() res: Response) {
    const f = await this.notes.file(me, id, kind);
    res.set({ 'Content-Type': f.mime, 'Content-Disposition': 'inline' }).send(f.content);
  }
  @Allow('delivery_notes', 'create') @Post('delivery-notes') create(@Me() me: Ctx, @Body(new Zod(deliveryInput)) b: DeliveryInput) { return this.notes.save(me, null, b); }
  @Allow('delivery_notes', 'edit') @Patch('delivery-notes/:id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(deliveryInput)) b: DeliveryInput) { return this.notes.save(me, id, b); }
  @Allow('delivery_notes', 'edit') @Post('delivery-notes/:id/dispatch') @HttpCode(200) dispatch(@Me() me: Ctx, @Param('id', Id) id: string) { return this.notes.dispatch(me, id); }
  @Allow('delivery_notes', 'edit') @Post('delivery-notes/:id/sign') @HttpCode(200) sign(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(signInput)) b: z.infer<typeof signInput>) { return this.notes.sign(me, id, b); }
  @Allow('delivery_notes', 'delete') @Post('delivery-notes/:id/void') @HttpCode(200) void(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ reason: text(500) }))) b: { reason: string }) { return this.notes.void(me, id, b.reason); }
  @Allow('delivery_notes', 'delete') @Delete('delivery-notes/:id') remove(@Me() me: Ctx, @Param('id', Id) id: string) { return this.notes.remove(me, id); }
  // Belongs to the document it creates.
  @Allow('invoices', 'create') @Post('invoices/from-delivery/:id') invoice(@Me() me: Ctx, @Param('id', Id) id: string) { return this.notes.invoice(me, id); }
}
