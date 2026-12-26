import type { OrderFile } from './files';
import type { Settlement, ToConfirm } from '../accounts/kinds';
import type { Event, Letterhead, Related } from '../paper';

export type Kind = 'quotation' | 'sales_order' | 'invoice';
export const KINDS = {
  quotation: { module: 'quotations', path: '/quotations', title: 'Quotations', one: 'quotation', statuses: ['draft', 'pending_approval', 'approved', 'sent', 'accepted', 'rejected', 'converted', 'cancelled'] },
  sales_order: { module: 'sales_orders', path: '/sales-orders', title: 'Sales Orders', one: 'sales order', statuses: ['draft', 'pending_approval', 'approved', 'partially_delivered', 'delivered', 'invoiced', 'cancelled'] },
  invoice: { module: 'invoices', path: '/invoices', title: 'Invoices', one: 'invoice', statuses: ['draft', 'pending_approval', 'posted', 'unpaid', 'overdue', 'partly_paid', 'paid', 'void'] },
} as const;
export interface Line { id: string; item_id: string; unit_id: string; description: string; quantity: string; unit_price: string; discount_percent: string; tax_rate_id: string | null; tax_amount: string; line_total: string; unit: string; sku: string; part_number?: string | null; warranty_months?: number | null; instead?: { id: string; name: string; free: string }[]; name_ar: string | null; sales_order_item_id?: string | null; unit_cost?: string; invoiced_quantity?: string; delivered_quantity?: string; missing?: string | null }
export interface Row { id: string; number: string; status: string; doc_date: string; customer: string; total: string; due_date?: string; amount_paid?: string; balance?: string | null; state?: string; days_left?: number | null; valid_until?: string }
export interface Doc extends Omit<Row, 'customer'> {
  company: Letterhead; warehouse_id?: string | null; warehouse?: string | null;
  customer: { id: string; name: string; phone: string | null; address: string | null; tax_number: string | null }; customer_id: string; branch_id: string | null; salesman_id: string | null; salesman: string | null; notes: string | null; terms: string | null; customer_reference?: string | null; delivery_date?: string | null; enquiry_id?: string | null;
  subtotal: string; discount_total: string; tax_total: string; margin_percent?: string | null; is_disputed?: boolean; void_reason?: string | null; lines: Line[]; quotation_id?: string | null; sales_order_id?: string | null;
  to_confirm?: ToConfirm[]; settlements?: Settlement[]; files?: OrderFile[]; related: Related[]; history: Event[];
  approval: { id: string; can_decide: boolean; status: string; reason: string | null; note: string | null; decided_by: string | null; rule: string | null } | null;
}
