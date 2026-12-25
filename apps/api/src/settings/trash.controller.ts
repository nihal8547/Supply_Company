import { ConflictException, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { arrange, Id, page, Zod } from '../common/http.js';
import { contains } from '../common/scope.js';
import { Db, type Tx } from '../db.js';

const KINDS = {
  item: { table: 'items', module: 'items', label: 'name', name: 'Item' }, customer: { table: 'customers', module: 'customers', label: 'name', name: 'Customer' }, price_list: { table: 'price_lists', module: 'price_lists', label: 'name', name: 'Price list' },
  enquiry: { table: 'enquiries', module: 'enquiries', label: 'number', name: 'Enquiry' }, quotation: { table: 'quotations', module: 'quotations', label: 'number', name: 'Quotation' }, sales_order: { table: 'sales_orders', module: 'sales_orders', label: 'number', name: 'Sales order' },
  supplier: { table: 'suppliers', module: 'suppliers', label: 'name', name: 'Supplier' }, purchase_order: { table: 'purchase_orders', module: 'purchase_orders', label: 'number', name: 'Purchase order' }, delivery_note: { table: 'delivery_notes', module: 'delivery_notes', label: 'number', name: 'Delivery note' },
  goods_receipt: { table: 'goods_receipts', module: 'goods_receipts', label: 'number', name: 'Goods receipt' }, bill: { table: 'bills', module: 'bills', label: 'number', name: 'Bill' }, stock_transfer: { table: 'stock_transfers', module: 'transfers', label: 'number', name: 'Transfer' }, stock_count: { table: 'stock_counts', module: 'stock_counts', label: 'number', name: 'Stock count' },
  payment_received: { table: 'payments_received', module: 'payments_received', label: 'number', name: 'Payment received' }, payment_made: { table: 'payments_made', module: 'payments_made', label: 'number', name: 'Payment made' },
  credit_note: { table: 'credit_notes', module: 'credit_notes', label: 'number', name: 'Credit note' }, supplier_credit: { table: 'supplier_credits', module: 'supplier_credits', label: 'number', name: 'Supplier credit' }, journal: { table: 'journals', module: 'journals', label: 'number', name: 'Journal' },
  task: { table: 'tasks', module: 'tasks', label: 'title', name: 'Task' },
} as const;
const model = (tx: Tx, t: string) => (tx as any)[t];
const since = () => new Date(Date.now() - 30 * 86_400_000);

/** Deleted drafts and records, for 30 days. Deleted invoices are left out: their quantities went back to the order. */
@Controller('trash')
export class TrashController {
  constructor(private readonly db: Db) {}
  @Allow('trash', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(page.extend({ kind: z.enum(Object.keys(KINDS) as [string, ...string[]]).optional() }))) q: { kind?: string; sort?: string; q?: string }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const rows: { kind: string; kind_name: string; id: string; label: string; deleted_at: Date }[] = [];
      for (const [kind, k] of Object.entries(KINDS)) {
        if (!me.permissions.has(`${k.module}:delete`) || (q.kind && q.kind !== kind)) continue;
        for (const r of await model(tx, k.table).findMany({ where: { deleted_at: { gt: since() }, ...(q.q && { [k.label]: contains(q.q) }) }, orderBy: { deleted_at: 'desc' }, take: 100 })) rows.push({ kind, kind_name: k.name, id: r.id, label: r[k.label], deleted_at: r.deleted_at });
      }
      return { kinds: Object.entries(KINDS).filter(([, k]) => me.permissions.has(`${k.module}:delete`)).map(([kind, k]) => [kind, k.name]), rows: arrange(rows.sort((a, b) => +b.deleted_at - +a.deleted_at), q.sort, { label: 'label', kind: 'kind_name', deleted_at: 'deleted_at' }) };
    });
  }
  @Allow('trash', 'edit') @Post(':kind/:id/restore')
  restore(@Me() me: Ctx, @Param('kind') kind: string, @Param('id', Id) id: string) {
    const k = Object.hasOwn(KINDS, kind) ? KINDS[kind as keyof typeof KINDS] : undefined;
    if (!k || !me.permissions.has(`${k.module}:delete`)) throw new NotFoundException();
    return this.db.tenant(me.companyId, async (tx) => {
      const r = await model(tx, k.table).findFirst({ where: { id, deleted_at: { gt: since() } } });
      if (!r) throw new NotFoundException('Not in Trash');
      if (kind === 'sales_order' && r.quotation_id) {
        // Deleting the order reopened its quotation; take it back, unless it became something else meanwhile.
        const n = await tx.quotations.updateMany({ where: { id: r.quotation_id, status: 'accepted' }, data: { status: 'converted' } });
        if (!n.count) throw new ConflictException('The quotation of this order was used again meanwhile');
      }
      await model(tx, k.table).update({ where: { id }, data: { deleted_at: null } });
      await audit(tx, me, 'restore', kind, id, `Restored ${k.name.toLowerCase()} ${r[k.label]}`);
      return { ok: true };
    });
  }
}
