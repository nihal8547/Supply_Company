import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, Me, SavesNothing, type Ctx } from '../auth/context.js';
import { Id, optionalText, text, Zod } from '../common/http.js';
import { Db } from '../db.js';
import { sendPdf } from '../sales/pdf.js';
import { billInput, Bills, type BillInput } from './bills.js';
import { calcInput, orderInput, purchaseList, PurchaseOrders, type OrderInput, type PurchaseList } from './orders.js';
import { GoodsReceipts, receiptInput, type ReceiptInput } from './receipts.js';

const reason = new Zod(z.strictObject({ reason: text(500) }));
const lists = new Zod(purchaseList);
const status = z.strictObject({ status: z.enum(['sent', 'cancelled', 'draft']), reason: optionalText(500) });
const from = z.strictObject({ supplier_id: z.uuid().nullish(), only_missing: z.boolean().default(true) });
const reorder = z.strictObject({ items: z.array(z.uuid()).min(1).max(300), supplier_id: z.uuid().nullish() });
const receiptFrom = z.strictObject({ from: z.enum(['purchase_order', 'bill']), id: z.uuid() });
const billFrom = z.strictObject({ from: z.enum(['purchase_order', 'goods_receipt']), id: z.uuid() });
export const language = z.strictObject({ lang: z.enum(['en', 'ar']).optional() });

@Controller('purchase-orders')
export class PurchaseOrdersController {
  constructor(private readonly orders: PurchaseOrders, private readonly db: Db) {}
  @Allow('purchase_orders', 'view') @Get() list(@Me() me: Ctx, @Query(lists) q: PurchaseList) { return this.orders.list(me, q); }
  @Allow('purchase_orders', 'view') @SavesNothing() @Post('calculate') @HttpCode(200) calculate(@Me() me: Ctx, @Body(new Zod(calcInput)) b: z.infer<typeof calcInput>) { return this.orders.calculate(me, b); }
  @Allow('purchase_orders', 'create') @Post('from-quotation/:id') fromQuotation(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(from)) b: z.infer<typeof from>) { return this.orders.fromSales(me, 'quotation', id, b); }
  @Allow('purchase_orders', 'create') @Post('from-order/:id') fromOrder(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(from)) b: z.infer<typeof from>) { return this.orders.fromSales(me, 'sales_order', id, b); }
  @Allow('purchase_orders', 'create') @Post('reorder') reorder(@Me() me: Ctx, @Body(new Zod(reorder)) b: z.infer<typeof reorder>) { return this.orders.reorder(me, b.items, b.supplier_id ?? null); }
  @Allow('purchase_orders', 'view') @Get(':id') one(@Me() me: Ctx, @Param('id', Id) id: string) { return this.orders.one(me, id); }
  @Allow('purchase_orders', 'view') @Get(':id/pdf')
  pdf(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(language)) q: { lang?: 'en' | 'ar' }, @Res() res: Response) { return sendPdf(this.db, me, res, 'purchase_order', q.lang, async (tx) => { const { supplier, ...o } = await this.orders.full(tx, me, id); return { ...o, customer: supplier }; }); }
  @Allow('purchase_orders', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(orderInput)) b: OrderInput) { return this.orders.save(me, null, b); }
  @Allow('purchase_orders', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(orderInput)) b: OrderInput) { return this.orders.save(me, id, b); }
  @Allow('purchase_orders', 'edit') @Post(':id/submit') @HttpCode(200) submit(@Me() me: Ctx, @Param('id', Id) id: string) { return this.orders.submit(me, id); }
  @Allow('purchase_orders', 'edit') @Post(':id/status') @HttpCode(200) status(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(status)) b: z.infer<typeof status>) { return this.orders.mark(me, id, b.status, b.reason); }
  @Allow('purchase_orders', 'edit') @Post(':id/revise') revise(@Me() me: Ctx, @Param('id', Id) id: string) { return this.orders.revise(me, id); }
  @Allow('purchase_orders', 'delete') @Delete(':id') remove(@Me() me: Ctx, @Param('id', Id) id: string) { return this.orders.remove(me, id); }
}

@Controller('goods-receipts')
export class GoodsReceiptsController {
  constructor(private readonly receipts: GoodsReceipts) {}
  @Allow('goods_receipts', 'view') @Get() list(@Me() me: Ctx, @Query(lists) q: PurchaseList) { return this.receipts.list(me, q); }
  @Allow('goods_receipts', 'create') @Get('template') template(@Me() me: Ctx, @Query(new Zod(receiptFrom)) q: z.infer<typeof receiptFrom>) { return this.receipts.template(me, q.from, q.id); }
  @Allow('goods_receipts', 'view') @Get(':id') one(@Me() me: Ctx, @Param('id', Id) id: string) { return this.receipts.one(me, id); }
  @Allow('goods_receipts', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(receiptInput)) b: ReceiptInput) { return this.receipts.save(me, null, b); }
  @Allow('goods_receipts', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(receiptInput)) b: ReceiptInput) { return this.receipts.save(me, id, b); }
  @Allow('goods_receipts', 'edit') @Post(':id/post') @HttpCode(200) post(@Me() me: Ctx, @Param('id', Id) id: string) { return this.receipts.post(me, id); }
  @Allow('goods_receipts', 'delete') @Post(':id/void') @HttpCode(200) void(@Me() me: Ctx, @Param('id', Id) id: string, @Body(reason) b: { reason: string }) { return this.receipts.void(me, id, b.reason); }
  @Allow('goods_receipts', 'delete') @Delete(':id') remove(@Me() me: Ctx, @Param('id', Id) id: string) { return this.receipts.remove(me, id); }
}

const accept = z.strictObject({ accept_differences: z.boolean().default(false) });
const posted = z.strictObject({ due_date: z.iso.date().optional(), notes: optionalText(2000).optional() });
@Controller('bills')
export class BillsController {
  constructor(private readonly bills: Bills, private readonly orders: PurchaseOrders) {}
  @Allow('bills', 'view') @Get() list(@Me() me: Ctx, @Query(lists) q: PurchaseList) { return this.bills.list(me, q); }
  @Allow('bills', 'view') @Get('options') options(@Me() me: Ctx) { return this.bills.options(me); }
  @Allow('bills', 'view') @SavesNothing() @Post('calculate') @HttpCode(200) calculate(@Me() me: Ctx, @Body(new Zod(calcInput)) b: z.infer<typeof calcInput>) { return this.orders.calculate(me, b); }
  @Allow('bills', 'create') @Get('template') template(@Me() me: Ctx, @Query(new Zod(billFrom)) q: z.infer<typeof billFrom>) { return this.bills.template(me, q.from, q.id); }
  @Allow('bills', 'view') @Get(':id') one(@Me() me: Ctx, @Param('id', Id) id: string) { return this.bills.one(me, id); }
  @Allow('bills', 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(billInput)) b: BillInput) { return this.bills.save(me, null, b); }
  @Allow('bills', 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(billInput)) b: BillInput) { return this.bills.save(me, id, b); }
  @Allow('bills', 'edit') @Post(':id/post') @HttpCode(200) post(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(accept)) b: { accept_differences: boolean }) { return this.bills.post(me, id, b.accept_differences); }
  @Allow('bills', 'edit') @Patch(':id/posted') posted(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(posted)) b: z.infer<typeof posted>) { return this.bills.editPosted(me, id, b); }
  @Allow('bills', 'delete') @Post(':id/void') @HttpCode(200) void(@Me() me: Ctx, @Param('id', Id) id: string, @Body(reason) b: { reason: string }) { return this.bills.void(me, id, b.reason); }
  @Allow('bills', 'delete') @Delete(':id') remove(@Me() me: Ctx, @Param('id', Id) id: string) { return this.bills.remove(me, id); }
}
export const PurchaseControllers = [PurchaseOrdersController, GoodsReceiptsController, BillsController];
