import type { Ctx } from '../auth/context.js';
import type { Tx } from '../db.js';
import { inBranch, visible } from './scope.js';

/** Every kind of document that can be made from another one. */
export const LINKED: Record<string, { table: string; module: string; owner: 'salesman_id' | 'assigned_to' | null; branch: 'own' | 'warehouse' | null }> = {
  enquiry: { table: 'enquiries', module: 'enquiries', owner: 'assigned_to', branch: null },
  quotation: { table: 'quotations', module: 'quotations', owner: 'salesman_id', branch: 'own' },
  sales_order: { table: 'sales_orders', module: 'sales_orders', owner: 'salesman_id', branch: 'own' },
  delivery_note: { table: 'delivery_notes', module: 'delivery_notes', owner: null, branch: 'warehouse' },
  invoice: { table: 'invoices', module: 'invoices', owner: 'salesman_id', branch: 'own' },
  purchase_order: { table: 'purchase_orders', module: 'purchase_orders', owner: null, branch: 'own' },
  goods_receipt: { table: 'goods_receipts', module: 'goods_receipts', owner: null, branch: 'warehouse' },
  credit_note: { table: 'credit_notes', module: 'credit_notes', owner: null, branch: 'own' },
  supplier_credit: { table: 'supplier_credits', module: 'supplier_credits', owner: null, branch: 'own' },
  bill: { table: 'bills', module: 'bills', owner: null, branch: 'own' },
};
export const link = (tx: Tx, me: Pick<Ctx, 'companyId' | 'userId'>, from_type: string, from_id: string, to_type: string, to_id: string) =>
  tx.document_links.create({ data: { company_id: me.companyId, created_by: me.userId, from_type, from_id, to_type, to_id } });

/** The documents before and after this one that the person may see. */
export async function related(tx: Tx, me: Ctx, type: string, id: string) {
  const links = await tx.document_links.findMany({ where: { OR: [{ from_type: type, from_id: id }, { to_type: type, to_id: id }] }, orderBy: { created_at: 'asc' } });
  const result: { type: string; id: string; number: string; status: string }[] = [];
  for (const l of links) {
    const other = l.from_id === id ? { type: l.to_type, id: l.to_id } : { type: l.from_type, id: l.from_id };
    const def = LINKED[other.type];
    if (!def || !me.permissions.has(`${def.module}:view`)) continue;
    const row = await (tx as any)[def.table].findFirst({ where: { id: other.id, AND: visible(me, def.owner, def.branch === 'own'), ...(def.branch === 'warehouse' && inBranch(me)) } });
    if (row) result.push({ ...other, number: row.number, status: row.status });
  }
  return result;
}
export const history = (tx: Tx, type: string, id: string) =>
  tx.audit_logs.findMany({ where: { entity_type: type, entity_id: id }, orderBy: { created_at: 'desc' }, take: 50, select: { id: true, created_at: true, user_name: true, summary: true } });
export async function settings(tx: Tx) {
  const s = await tx.company_settings.findFirstOrThrow({ include: { currencies: true } });
  return { ...s, decimals: s.currencies.decimals };
}
export const companyLogo = (tx: Tx, companyId: string) => tx.attachments.findFirst({ where: { entity_type: 'company', entity_id: companyId, file_name: 'logo', deleted_at: null }, orderBy: { created_at: 'desc' }, select: { mime_type: true, content: true } });
/** The company as printed on its documents. */
export const letterhead = (tx: Tx, me: Ctx) => tx.companies.findUniqueOrThrow({ where: { id: me.companyId }, select: { name: true, address: true, phone: true, email: true, cr_number: true, tax_number: true, logo_url: true } });
