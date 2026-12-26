import { type CallHandler, ConflictException, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { catchError, from, mergeMap, type Observable, of, throwError } from 'rxjs';
import { type AuthedRequest, SAVES_NOTHING } from '../auth/context.js';
import { Db, Prisma } from '../db.js';

/** Records that people open, change for a while and then save. */
const TABLES: Record<string, string> = {
  customers: 'customers', suppliers: 'suppliers', items: 'items', 'price-lists': 'price_lists', enquiries: 'enquiries', tasks: 'tasks',
  quotations: 'quotations', 'sales-orders': 'sales_orders', invoices: 'invoices', 'delivery-notes': 'delivery_notes',
  'purchase-orders': 'purchase_orders', 'goods-receipts': 'goods_receipts', bills: 'bills',
  'payments-received': 'payments_received', 'payments-made': 'payments_made', 'credit-notes': 'credit_notes', 'supplier-credits': 'supplier_credits',
  expenses: 'expenses', journals: 'journals', banking: 'bank_accounts', 'chart-of-accounts': 'accounts', warehouses: 'warehouses', transfers: 'stock_transfers', 'stock-counts': 'stock_counts',
  'van-loading': 'van_loads', vehicles: 'vehicles', drivers: 'drivers', routes: 'routes',
};
const RECORD = /^\/api\/v1\/([a-z-]+)\/([0-9a-f-]{36})(\/(posted|notes))?$/;
const KEY = /^[A-Za-z0-9-]{16,64}$/;

/**
 * Keeps saves from getting lost or doubled.
 * `X-Seen` on a change is the `updated_at` the person had on the screen: if someone else saved in the meantime, the change is refused.
 * `Idempotency-Key` on a new record: the same key again gives back what the first request made.
 */
@Injectable()
export class SafeSaves implements NestInterceptor {
  constructor(private readonly db: Db, private readonly reflector: Reflector) {}
  async intercept(c: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = c.switchToHttp().getRequest<AuthedRequest>();
    const me = req.ctx;
    if (!me) return next.handle();
    const seen = req.headers['x-seen'];
    if (req.method === 'PATCH' && typeof seen === 'string') {
      const [, path, id] = RECORD.exec(req.path) ?? [];
      const table = path && Object.hasOwn(TABLES, path) ? TABLES[path] : undefined;
      if (table) {
        const [row] = await this.db.tenant(me.companyId, (tx) => tx.$queryRaw<{ updated_at: Date }[]>`SELECT updated_at FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid`);
        if (row && row.updated_at.getTime() !== new Date(seen).getTime()) {
          throw new ConflictException({ message: 'This was changed after you opened it, by someone else or in another window. Your changes are not saved yet. Press Save again to keep yours, or open it again to see the other change.', code: 'CHANGED' });
        }
      }
    }
    const key = req.headers['idempotency-key'];
    if (req.method !== 'POST' || typeof key !== 'string' || !KEY.test(key) || this.reflector.get<boolean | undefined>(SAVES_NOTHING, c.getHandler())) return next.handle();
    const where = { company_id: me.companyId, user_id: me.userId, key };
    const first = await this.db.tenant(me.companyId, (tx) => tx.$executeRaw`INSERT INTO saved_requests (company_id, user_id, key, path) VALUES (${me.companyId}::uuid, ${me.userId}::uuid, ${key}, ${req.path}) ON CONFLICT DO NOTHING`);
    if (!first) {
      const known = await this.db.tenant(me.companyId, (tx) => tx.saved_requests.findFirst({ where }));
      if (known?.path !== req.path) throw new ConflictException('This key was used for something else');
      if (!known.answer) throw new ConflictException({ message: 'This is already being saved. Wait a moment, then look in the list before you try again.', code: 'SAVING' });
      return of(known.answer);
    }
    return next.handle().pipe(
      mergeMap((made) => from((async () => {
        const { id, number } = (made ?? {}) as { id?: unknown; number?: unknown };
        const answer = { ...(typeof id === 'string' && { id }), ...(typeof number === 'string' && { number }) };
        await this.db.tenant(me.companyId, (tx) => tx.saved_requests.updateMany({ where, data: { answer } }));
        return made;
      })())),
      // Nothing was saved, so the next try is a first try.
      catchError((e: unknown) => from(this.db.tenant(me.companyId, (tx) => tx.saved_requests.deleteMany({ where })).catch(() => {})).pipe(mergeMap(() => throwError(() => e)))),
    );
  }
}
