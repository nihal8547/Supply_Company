import type { Tx } from '../db.js';

export const filesOf = (order: string) => ({ entity_type: 'sales_order', entity_id: order, deleted_at: null });
/** The files on an order, without their content. */
export const orderFiles = (tx: Tx, order: string) => tx.attachments.findMany({ where: filesOf(order), orderBy: { created_at: 'asc' }, select: { id: true, file_name: true, mime_type: true, size_bytes: true, created_at: true } });
