import type { Settlement } from '../accounts/kinds';
import type { Event, Letterhead, Party, Related } from '../paper';

export type Kind = 'purchase_order' | 'bill';
export const KINDS = {
  purchase_order: { module: 'purchase_orders', path: '/purchase-orders', title: 'Purchase Orders', one: 'purchase order', views: [['draft', 'Draft'], ['pending_approval', 'Pending approval'], ['open', 'Open'], ['late', 'Late'], ['received', 'Received'], ['billed', 'Billed'], ['cancelled', 'Cancelled']] },
  bill: { module: 'bills', path: '/bills', title: 'Bills', one: 'bill', views: [['draft', 'Draft'], ['unpaid', 'Unpaid'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['posted', 'Posted'], ['void', 'Void']] },
} as const;
/** Amounts in the supplier's currency, when that is not the company's. */
interface Foreign { currency: string; exchange_rate: string; foreign_total?: string | null; foreign_balance?: string | null }
export interface Line {
  foreign_price?: string | null; foreign_total?: string | null; id: string; item_id: string | null; unit_id: string | null; account_id?: string | null; account?: string | null; description: string; quantity: string; unit_price: string; discount_percent: string; tax_rate_id: string | null; line_total: string; unit: string; sku: string; track_stock?: boolean;
  received_quantity?: string; billed_quantity?: string; purchase_order_item_id?: string | null; goods_receipt_item_id?: string | null;
}
export interface Row extends Foreign { id: string; number: string; status: string; doc_date: string; supplier: string; total: string; expected_on?: string | null; late?: boolean; due_date?: string; amount_paid?: string; balance?: string | null; state?: string; days_left?: number | null; supplier_invoice_number?: string | null }
export interface Doc extends Omit<Row, 'supplier'> {
  supplier: Party & { email: string | null }; supplier_id: string; company?: Letterhead; branch_id: string | null; warehouse_id?: string | null; warehouse?: string | null; purchase_order_id?: string | null; goods_receipt_id?: string | null;
  notes: string | null; terms?: string | null; subtotal: string; discount_total: string; tax_total: string; void_reason?: string | null; lines: Line[]; settlements?: Settlement[]; related: Related[]; history: Event[];
  approval?: { id: string; can_decide: boolean; status: string; reason: string | null; note: string | null; decided_by: string | null } | null;
  awaiting_goods?: boolean; problems?: { line_no: number; message: string }[];
}
export interface Receipt {
  id: string; number: string; status: string; doc_date: string; supplier_reference: string | null; supplier: Party; warehouse_id: string; warehouse: string; purchase_order_id: string | null; landed_cost?: string; goods_value?: string; notes: string | null; billed: boolean; related: Related[]; history: Event[];
  lines: { id: string; item_id: string; unit_id: string; unit: string; description: string; sku: string; track_expiry: boolean; quantity: string; damaged_quantity: string; unit_cost?: string; purchase_order_item_id: string | null; batch_number: string | null; expires_on: string | null; manufactured_on: string | null }[];
}
