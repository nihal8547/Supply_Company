import { Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { Id, text, Zod } from '../common/http.js';
import { Db } from '../db.js';
import { SalesDocuments } from './documents.js';
import { filesOf } from './order-files.js';

const START: Record<string, (b: Buffer) => boolean> = {
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};
const MOST = 5; // files on one order, and MB in one file
/** The content is checked, not only what it says it is. */
const fileInput = z.strictObject({ name: text(150), mime: z.enum(Object.keys(START) as [string, ...string[]], { error: 'Only PDF files and photos' }), data: z.string().max((MOST * 1024 * 1024 * 4) / 3 + 4, `At most ${MOST} MB`).regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Not a file') })
  .transform((f, c) => {
    const content = Buffer.from(f.data, 'base64');
    if (!START[f.mime]!(content)) { c.addIssue({ code: 'custom', path: ['data'], message: 'The file is not what its name says' }); return z.NEVER; }
    return { name: f.name, mime: f.mime, content };
  });

/** The customer's own purchase order (LPO), kept with the sales order it belongs to. */
@Controller('sales-orders/:id/files')
export class OrderFilesController {
  constructor(private readonly db: Db, private readonly docs: SalesDocuments) {}

  @Allow('sales_orders', 'edit') @Post()
  add(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(fileInput)) b: z.output<typeof fileInput>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const o = await this.docs.load(tx, me, 'sales_order', id, true);
      if (o.status === 'cancelled') throw new ConflictException('This sales order is cancelled');
      if ((await tx.attachments.count({ where: filesOf(id) })) >= MOST) throw new ConflictException(`At most ${MOST} files on one order`);
      const f = await tx.attachments.create({ data: { company_id: me.companyId, created_by: me.userId, entity_type: 'sales_order', entity_id: id, file_name: b.name, mime_type: b.mime, size_bytes: b.content.length, storage_key: `db:${randomUUID()}`, content: new Uint8Array(b.content) } });
      await audit(tx, me, 'update', 'sales_order', id, `Attached ${b.name}`);
      return { id: f.id, file_name: f.file_name };
    });
  }
  @Allow('sales_orders', 'view') @Get(':file')
  async open(@Me() me: Ctx, @Param('id', Id) id: string, @Param('file', Id) file: string, @Res() res: Response) {
    const f = await this.db.tenant(me.companyId, async (tx) => { await this.docs.load(tx, me, 'sales_order', id); return tx.attachments.findFirst({ where: { ...filesOf(id), id: file } }); });
    if (!f?.content) throw new NotFoundException('File not found');
    res.set({ 'Content-Type': f.mime_type, 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.file_name)}` }).send(Buffer.from(f.content));
  }
  @Allow('sales_orders', 'edit') @Delete(':file')
  remove(@Me() me: Ctx, @Param('id', Id) id: string, @Param('file', Id) file: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      await this.docs.load(tx, me, 'sales_order', id, true);
      const f = await tx.attachments.findFirst({ where: { ...filesOf(id), id: file }, select: { file_name: true } });
      if (!f) throw new NotFoundException('File not found');
      await tx.attachments.update({ where: { id: file }, data: { deleted_at: new Date(), content: null } });
      await audit(tx, me, 'update', 'sales_order', id, `Removed ${f.file_name}`);
      return { ok: true };
    });
  }
}
