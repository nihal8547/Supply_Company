import {
  ArgumentsHost, BadRequestException, Catch, ExceptionFilter, HttpException, Logger, ParseUUIDPipe, PipeTransform,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../generated/prisma/client.js';

/** Validates input against a schema. Unknown fields are rejected, never silently stored. */
export class Zod<T extends z.ZodType> implements PipeTransform {
  constructor(private readonly schema: T) {}
  transform(value: unknown): z.infer<T> {
    const r = this.schema.safeParse(value ?? {});
    if (r.success) return r.data;
    throw new BadRequestException({
      message: 'Some fields need attention',
      fields: r.error.issues.map((i) => ({ field: i.path.join('.') || i.code, message: i.message })),
    });
  }
}
export const Id = new ParseUUIDPipe();

export const page = z.strictObject({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  size: z.coerce.number().int().min(1).max(100).default(25),
  /** A column name, with "-" in front for the largest or latest first. */
  sort: z.string().regex(/^-?[a-z_]{1,40}$/).optional(),
});
type Dir = 'asc' | 'desc';
/** Turns the asked sort into an order the list allows; anything else gives the list's own order. The id keeps pages stable. */
export function sorted<T extends object>(sort: string | undefined, allowed: Record<string, (d: Dir) => T>, fallback: T[]): (T | { id: Dir })[] {
  const key = sort?.replace('-', '') ?? '';
  const by = Object.hasOwn(allowed, key) ? allowed[key] : undefined;
  return [...(by ? [by(sort!.startsWith('-') ? 'desc' : 'asc')] : fallback), { id: 'asc' }];
}
/** Orders a list that was put together from several tables. */
export function arrange<T extends object>(rows: T[], sort: string | undefined, allowed: Record<string, keyof T>): T[] {
  const name = sort?.replace('-', '') ?? '';
  if (!Object.hasOwn(allowed, name)) return rows;
  const key = allowed[name]!;
  const d = sort!.startsWith('-') ? -1 : 1;
  const plain = (v: unknown) => (v instanceof Date ? v.getTime() : Prisma.Decimal.isDecimal(v) || typeof v === 'boolean' ? Number(v) : v);
  return [...rows].sort((a, b) => { const [x, y] = [plain(a[key]), plain(b[key])]; if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1; return d * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true })); });
}
/** Sorts by the table's own columns. */
export const columns = (...names: string[]) => Object.fromEntries(names.map((n) => [n, (d: Dir) => ({ [n]: d })])) as Record<string, (d: Dir) => object>;
export const text = (max = 200) => z.string().trim().min(1, 'Required').max(max);
export const optionalText = (max = 200) => z.string().trim().max(max).nullish().transform((v) => v || null);

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('Api');
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest<Request>();
    if (res.headersSent) return;
    if (error instanceof HttpException) {
      const body = error.getResponse();
      return void res.status(error.getStatus()).json(typeof body === 'string' ? { message: body } : body);
    }
    const known = this.database(error);
    if (known) return void res.status(known.status).json({ message: known.message });
    const status = (error as { status?: number })?.status;
    if (status && status >= 400 && status < 500) return void res.status(status).json({ message: 'The request could not be read' });
    // The details stay in the server log; the client only gets a reference to quote.
    const reference = randomUUID();
    this.log.error(`${reference} ${req.method} ${req.path.replace(/[0-9a-f]{40,}/g, '…')}`, error instanceof Error ? error.stack : String(error));
    res.status(500).json({ message: 'Something went wrong on our side', reference });
  }

  private database(error: unknown) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') return { status: 409, message: 'A record with the same code, name or number already exists' };
      if (error.code === 'P2003') return { status: 409, message: 'This record is linked to another record that does not exist or still uses it' };
      if (error.code === 'P2025') return { status: 404, message: 'Not found' };
    }
    const text = String((error as Error)?.message ?? '');
    if (/is not balanced|period for .* is locked|The day \S+ is closed|Posted journals cannot/.test(text)) {
      return { status: 409, message: /(Journal \S+ is not balanced|The accounting period for \S+ is locked|The day \S+ is closed|Posted journals cannot be changed; reverse them instead)/.exec(text)?.[1] ?? 'Not allowed by accounting rules' };
    }
    return null;
  }
}
