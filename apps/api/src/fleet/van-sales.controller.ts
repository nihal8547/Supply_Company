import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, Me, SavesNothing, type Ctx } from '../auth/context.js';
import { Id, Zod } from '../common/http.js';
import { Db } from '../db.js';
import { sendPdf } from '../sales/pdf.js';
import { checkInput, collectInput, returnInput, saleInput, saleList, VanSales, type SaleInput } from './van-sales.js';

const van = z.strictObject({ vehicle_id: z.uuid().optional() });
@Controller('van-sales')
export class VanSalesController {
  constructor(private readonly sales: VanSales, private readonly db: Db) {}
  @Allow('van_sales', 'view') @Get() list(@Me() me: Ctx, @Query(new Zod(saleList)) q: z.infer<typeof saleList>) { return this.sales.list(me, q); }
  @Allow('van_sales', 'create') @Get('day') day(@Me() me: Ctx, @Query(new Zod(van)) q: { vehicle_id?: string }) { return this.sales.day(me, q.vehicle_id); }
  @Allow('van_sales', 'view') @Get('summary') summary(@Me() me: Ctx, @Query(new Zod(van)) q: { vehicle_id?: string }) { return this.sales.summary(me, q.vehicle_id); }
  @Allow('van_sales', 'create') @Get('returnable/:id') returnable(@Me() me: Ctx, @Param('id', Id) id: string) { return this.sales.returnable(me, id); }
  @Allow('van_sales', 'view') @SavesNothing() @Post('check') @HttpCode(200) check(@Me() me: Ctx, @Body(new Zod(checkInput)) b: z.infer<typeof checkInput>) { return this.sales.check(me, b); }
  @Allow('van_sales', 'create') @Post() sell(@Me() me: Ctx, @Body(new Zod(saleInput)) b: SaleInput) { return this.sales.sell(me, b); }
  @Allow('van_sales', 'create') @Post('payments') collect(@Me() me: Ctx, @Body(new Zod(collectInput)) b: z.infer<typeof collectInput>) { return this.sales.collect(me, b); }
  @Allow('van_sales', 'create') @Post('returns') giveBack(@Me() me: Ctx, @Body(new Zod(returnInput)) b: z.infer<typeof returnInput>) { return this.sales.giveBack(me, b); }
  @Allow('van_sales', 'view') @Get(':id') one(@Me() me: Ctx, @Param('id', Id) id: string) { return this.sales.one(me, id); }
  @Allow('van_sales', 'view') @Get(':id/pdf')
  pdf(@Me() me: Ctx, @Param('id', Id) id: string, @Query(new Zod(z.strictObject({ lang: z.enum(['en', 'ar']).optional() }))) q: { lang?: 'en' | 'ar' }, @Res() res: Response) { return sendPdf(this.db, me, res, 'invoice', q.lang, (tx) => this.sales.full(tx, me, id)); }
  @Allow('van_sales', 'view') @Get(':id/signature')
  async signature(@Me() me: Ctx, @Param('id', Id) id: string, @Res() res: Response) { const f = await this.sales.signature(me, id); res.set({ 'Content-Type': f.mime, 'Content-Disposition': 'inline' }).send(f.content); }
  @Allow('van_sales', 'edit') @Post(':id/submit') @HttpCode(200) submit(@Me() me: Ctx, @Param('id', Id) id: string) { return this.sales.submit(me, id); }
  @Allow('van_sales', 'edit') @Delete(':id') remove(@Me() me: Ctx, @Param('id', Id) id: string) { return this.sales.remove(me, id); }
}
