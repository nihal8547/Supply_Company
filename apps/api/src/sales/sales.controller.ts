import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Res, type Type } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, Me, SavesNothing, type Ctx } from '../auth/context.js';
import { Id, optionalText, page, text, Zod } from '../common/http.js';
import { Db } from '../db.js';
import { calcInput, docInput, listDocs, SALES, SalesDocuments, type DocInput, type SalesDoc } from './documents.js';
import { OrderFilesController } from './files.js';
import { sendPdf } from './pdf.js';

const language = z.strictObject({ lang: z.enum(['en', 'ar']).optional() });
const waitingList = page.extend({ type: z.enum(['quotation', 'sales_order', 'purchase_order', 'invoice', 'van_settlement', 'message']).optional(), mine: z.enum(['true']).optional() });
const statusInput = z.strictObject({ status: z.enum(['sent', 'accepted', 'rejected', 'cancelled', 'draft']), reason: optionalText(500) });

/** Quotations, sales orders and invoices share these routes. */
function documentRoutes(type: SalesDoc, path: string): Type {
  const { module } = SALES[type];
  @Controller(path)
  class Routes {
    constructor(readonly docs: SalesDocuments, readonly db: Db) {}
    @Allow(module, 'view') @Get()
    list(@Me() me: Ctx, @Query(new Zod(listDocs)) q: z.infer<typeof listDocs>) { return this.docs.list(me, type, q); }
    /** Prices and totals while someone is still typing. Saves nothing. */
    @Allow(module, 'view') @SavesNothing() @Post('calculate') @HttpCode(200)
    calculate(@Me() me: Ctx, @Body(new Zod(calcInput)) b: z.infer<typeof calcInput>) { return this.docs.calculate(me, b); }
    @Allow(module, 'view') @Get(':id')
    one(@Me() me: Ctx, @Param('id', Id) id: string) { return this.docs.one(me, type, id); }
    @Allow(module, 'view') @Get(':id/pdf')
    pdf(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(language)) q: { lang?: 'en' | 'ar' }, @Res() res: Response) { return sendPdf(this.db, me, res, type, q.lang, (tx) => this.docs.full(tx, me, type, id)); }
    @Allow(module, 'create') @Post()
    create(@Me() me: Ctx, @Body(new Zod(docInput)) b: DocInput) { return this.docs.save(me, type, null, b); }
    @Allow(module, 'edit') @Patch(':id')
    edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(docInput)) b: DocInput) { return this.docs.save(me, type, id, b); }
    @Allow(module, 'edit') @Post(':id/submit') @HttpCode(200)
    submit(@Me() me: Ctx, @Param('id', Id) id: string) { return this.docs.submit(me, type, id); }
    @Allow(module, 'edit') @Post(':id/status') @HttpCode(200)
    status(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(statusInput)) b: z.infer<typeof statusInput>) { return this.docs.mark(me, type, id, b.status, b.reason); }
    @Allow(module, 'delete') @Delete(':id')
    remove(@Me() me: Ctx, @Param('id', Id) id: string) { return this.docs.remove(me, type, id); }
  }
  Object.defineProperty(Routes, 'name', { value: `${type}Controller` });
  return Routes;
}

// The conversion routes belong to the document they create: they need its "create" right and its module.
@Controller()
export class ConversionsController {
  constructor(private readonly docs: SalesDocuments) {}
  @Allow('sales_orders', 'create') @Post('sales-orders/from-quotation/:id')
  order(@Me() me: Ctx, @Param('id', Id) id: string) { return this.docs.convert(me, 'quotation', id, 'sales_order'); }
  @Allow('invoices', 'create') @Post('invoices/from-quotation/:id')
  invoice(@Me() me: Ctx, @Param('id', Id) id: string) { return this.docs.convert(me, 'quotation', id, 'invoice'); }
  @Allow('invoices', 'create') @Post('invoices/from-order/:id')
  billOrder(@Me() me: Ctx, @Param('id', Id) id: string) { return this.docs.convert(me, 'sales_order', id, 'invoice'); }
  @Allow('quotations', 'edit') @Post('quotations/:id/revise')
  revise(@Me() me: Ctx, @Param('id', Id) id: string) { return this.docs.revise(me, id); }
  @Allow('invoices', 'delete') @Post('invoices/:id/void') @HttpCode(200)
  void(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ reason: text(500) }))) b: { reason: string }) { return this.docs.voidInvoice(me, id, b.reason); }
  @Allow('invoices', 'edit') @Patch('invoices/:id/posted')
  posted(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ due_date: z.iso.date().optional(), notes: optionalText(2000).optional(), is_disputed: z.boolean().optional(), salesman_id: z.uuid().optional() }))) b: { due_date?: string; notes?: string | null; is_disputed?: boolean; salesman_id?: string }) { return this.docs.editPosted(me, id, b); }

  @Allow('approvals', 'view') @Get('approvals')
  approvals(@Me() me: Ctx, @Query(new Zod(waitingList)) q: z.infer<typeof waitingList>) { return this.docs.approvals(me, q); }
  @Allow('approvals', 'approve') @Post('approvals/:id') @HttpCode(200)
  decide(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ approve: z.boolean(), note: optionalText(500) }))) b: { approve: boolean; note: string | null }) { return this.docs.decide(me, id, b.approve, b.note); }
}

export const SalesControllers = [ConversionsController, OrderFilesController, documentRoutes('quotation', 'quotations'), documentRoutes('sales_order', 'sales-orders'), documentRoutes('invoice', 'invoices')];
