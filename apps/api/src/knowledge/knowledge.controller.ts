import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, page, sorted, text, Zod } from '../common/http.js';
import { RateLimiter } from '../common/rate-limit.js';
import { contains } from '../common/scope.js';
import { Db, type Prisma, type Tx } from '../db.js';
import { Knowledge, MOST, readable, stuck } from './knowledge.js';
import { tidy, WORD } from './text.js';

const isText = (b: Buffer) => { if (b.includes(0)) return false; try { new TextDecoder('utf-8', { fatal: true }).decode(b); return true; } catch { return false; } };
const START: Record<string, (b: Buffer) => boolean> = {
  'application/pdf': (b) => b.subarray(0, 1024).includes('%PDF-'), [WORD]: (b) => b.subarray(0, 4).equals(Buffer.from('PK\x03\x04', 'latin1')), 'text/plain': isText, 'text/csv': isText,
  'image/png': (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), 'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};
const file = z.strictObject({ name: text(200), mime: z.enum(Object.keys(START) as [string, ...string[]], { error: 'Use a PDF, Word (.docx), text or CSV file, or a photo' }), data: z.string().max((MOST.file * 4) / 3 + 4, 'At most 5 MB').regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Not a file') })
  .transform((f, c) => { const content = Buffer.from(f.data, 'base64'); if (!START[f.mime]!(content)) { c.addIssue({ code: 'custom', message: f.mime.startsWith('text/') ? 'Save this file as UTF-8 text' : 'The file is not what its name says' }); return z.NEVER; } return { name: f.name, mime: f.mime, content }; });
const body = z.string().transform(tidy).pipe(z.string().min(1, 'Write something').max(200_000));
const who = { audience: z.enum(['staff', 'roles', 'customers']), role_ids: z.array(z.uuid()).max(100).transform((r) => [...new Set(r)]) };
const create = z.strictObject({ title: text(200), text: body.optional(), file: file.optional(), audience: who.audience.default('staff'), role_ids: who.role_ids.default([]) }).refine((b) => !!b.text !== !!b.file, { message: 'Write a note or choose a file', path: ['text'] });
const change = z.strictObject({ title: text(200).optional(), text: body.optional(), audience: who.audience.optional(), role_ids: who.role_ids.optional(), is_active: z.boolean().optional() });
const list = page.extend({ audience: who.audience.optional(), kind: z.enum(['note', 'file']).optional(), active: z.enum(['true', 'false']).optional(), status: z.enum(['reading', 'ready', 'failed']).optional() });
const AUDIENCE = { staff: 'all staff', roles: 'chosen roles', customers: 'staff and customers' } as const;

@Controller('knowledge')
export class KnowledgeController {
  constructor(private readonly db: Db, private readonly knowledge: Knowledge, private readonly limiter: RateLimiter) {}

  @Allow('knowledge', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(list)) q: z.infer<typeof list>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const where: Prisma.knowledgeWhereInput = { AND: [readable(me), { audience: q.audience, kind: q.kind, status: q.status, is_active: q.active && q.active === 'true' }, q.q ? { OR: [{ title: contains(q.q) }, { file_name: contains(q.q) }, { knowledge_parts: { some: { body: contains(q.q) } } }] } : {}] };
      const rows = await tx.knowledge.findMany({ where, orderBy: sorted<Prisma.knowledgeOrderByWithRelationInput>(q.sort, columns('title', 'kind', 'audience', 'updated_at', 'characters'), [{ updated_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, omit: { content: true }, include: { users: { select: { name: true } } } });
      return { total: await tx.knowledge.count({ where }), rows: rows.map(({ users, company_id: _, ...d }) => ({ ...stuck(d), added_by: users.name })) };
    });
  }
  @Allow('knowledge', 'create', ['knowledge:edit']) @Get('options')
  options(@Me() me: Ctx) { return this.db.tenant(me.companyId, async (tx) => ({ roles: await tx.roles.findMany({ where: { deleted_at: null }, orderBy: { name: 'asc' }, select: { id: true, name: true } }) })); }
  /** What the AI gets when it looks something up. */
  @Allow('knowledge', 'view') @Get('search')
  async search(@Me() me: Ctx, @Query(new Zod(z.strictObject({ q: z.string().trim().min(1).max(600) }))) { q }: { q: string }) { return { rows: await this.knowledge.search(me, q) }; }
  @Allow('knowledge', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { company_id: _, ...d } = await this.knowledge.load(tx, me, id);
      const parts = await tx.knowledge_parts.findMany({ where: { knowledge_id: id }, orderBy: { position: 'asc' }, take: 400, select: { page: true, body: true } });
      const roles = d.role_ids.length ? (await tx.roles.findMany({ where: { id: { in: d.role_ids } }, orderBy: { name: 'asc' }, select: { name: true } })).map((r) => r.name) : [];
      return { ...d, parts, cut: d.characters > parts.reduce((n, p) => n + p.body.length, 0), roles, added_by: (await tx.users.findUnique({ where: { id: d.created_by }, select: { name: true } }))?.name ?? null };
    });
  }
  @Allow('knowledge', 'view') @Get(':id/file')
  async file(@Me() me: Ctx, @Param('id', Id) id: string, @Res() res: Response) {
    const f = await this.db.tenant(me.companyId, async (tx) => { await this.knowledge.load(tx, me, id); return tx.knowledge.findUniqueOrThrow({ where: { id }, select: { content: true, file_name: true, mime_type: true } }); });
    if (!f.content) throw new NotFoundException('File not found');
    res.set({ 'Content-Type': f.mime_type!.startsWith('text/') ? 'text/plain; charset=utf-8' : f.mime_type!, 'Content-Disposition': `${f.mime_type === WORD ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(f.file_name!)}` }).send(Buffer.from(f.content));
  }

  @Allow('knowledge', 'create') @Post()
  async create(@Me() me: Ctx, @Body(new Zod(create)) b: z.output<typeof create>) {
    if (me.ai) throw new BadRequestException('A person has to add documents');
    await this.limiter.hit(`knowledge:${me.companyId}`, 60, 3600);
    const f = b.file;
    const read = f ? await this.knowledge.open(f) : { pages: [b.text!], table: false };
    const id = await this.db.tenant(me.companyId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`knowledge:${me.companyId}`}))`;
      const have = await tx.knowledge.aggregate({ _count: true, _sum: { size_bytes: true } });
      if (have._count >= MOST.documents || (have._sum.size_bytes ?? 0) + (f?.content.length ?? 0) > MOST.bytes) throw new ConflictException('There is no room for more documents. Delete some first.');
      if (!read.pages) await this.knowledge.ready(tx);
      const d = await tx.knowledge.create({ data: { company_id: me.companyId, created_by: me.userId, title: b.title, kind: f ? 'file' : 'note', audience: b.audience, role_ids: await this.roles(tx, b.audience, b.role_ids), status: 'reading', updated_at: new Date(), ...(f && { file_name: f.name, mime_type: f.mime, size_bytes: f.content.length, content: new Uint8Array(f.content) }) }, select: { id: true, title: true } });
      if (read.pages) await this.knowledge.store(tx, me, d, read.pages, read.table);
      await audit(tx, me, 'create', 'knowledge', d.id, `Added ${b.title} to the knowledge of the AI, for ${AUDIENCE[b.audience]}`);
      return d.id;
    });
    if (!read.pages) void this.knowledge.transcribe(me, id);
    return { id };
  }
  /** A scan that the AI could not read the first time. */
  @Allow('knowledge', 'create') @Post(':id/read') @HttpCode(200)
  async again(@Me() me: Ctx, @Param('id', Id) id: string) {
    if (me.ai) throw new BadRequestException('A person has to add documents');
    await this.limiter.hit(`knowledge:${me.companyId}`, 60, 3600);
    await this.db.tenant(me.companyId, async (tx) => {
      const d = await this.knowledge.load(tx, me, id);
      await this.knowledge.ready(tx);
      const n = await tx.knowledge.updateMany({ where: { id, updated_at: d.updated_at, ...(d.status === 'failed' ? {} : { status: 'failed' }) }, data: { status: 'reading', problem: null, updated_at: new Date() } });
      if (!n.count) throw new ConflictException('This document is already read');
    });
    void this.knowledge.transcribe(me, id);
    return { ok: true };
  }
  @Allow('knowledge', 'edit') @Patch(':id')
  change(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(change)) { text: words, ...b }: z.output<typeof change>) {
    if (me.ai) throw new BadRequestException('A person has to change documents');
    return this.db.tenant(me.companyId, async (tx) => {
      const d = await this.knowledge.load(tx, me, id);
      if (words && d.kind !== 'note') throw new ConflictException('The text of a file cannot be changed here. Add the new file and delete this one.');
      const audience = (b.audience ?? d.audience) as keyof typeof AUDIENCE;
      await tx.knowledge.update({ where: { id }, data: { ...b, role_ids: await this.roles(tx, audience, b.role_ids ?? d.role_ids), updated_at: new Date() } });
      if (words) await this.knowledge.store(tx, me, { id, title: b.title ?? d.title }, [words]);
      else if (b.title && b.title !== d.title) await tx.knowledge_parts.updateMany({ where: { knowledge_id: id }, data: { title: b.title } });
      await audit(tx, me, 'update', 'knowledge', id, `Changed ${b.title ?? d.title} in the knowledge of the AI${audience !== d.audience ? `: now for ${AUDIENCE[audience]}` : ''}${b.is_active !== undefined && b.is_active !== d.is_active ? `: ${b.is_active ? 'used again' : 'not used any more'}` : ''}`);
      return { ok: true };
    });
  }
  /** Really gone, with its text and file, so that the AI can never answer from it again. */
  @Allow('knowledge', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    if (me.ai) throw new BadRequestException('A person has to delete documents');
    return this.db.tenant(me.companyId, async (tx) => {
      const d = await this.knowledge.load(tx, me, id);
      await tx.knowledge.delete({ where: { id } });
      await audit(tx, me, 'delete', 'knowledge', id, `Deleted ${d.title} from the knowledge of the AI`);
      return { ok: true };
    });
  }

  private async roles(tx: Tx, audience: string, ids: string[]) {
    if (audience !== 'roles') return [];
    if (!ids.length || (await tx.roles.count({ where: { id: { in: ids }, deleted_at: null } })) !== ids.length) throw new BadRequestException({ message: 'Choose at least one role', fields: [{ field: 'role_ids', message: 'Choose at least one role' }] });
    return ids;
  }
}
