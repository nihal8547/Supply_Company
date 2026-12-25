export type Kind = 'quotation' | 'sales_order' | 'invoice';
export const KINDS = {
  quotation: { module: 'quotations', path: '/quotations', title: 'Quotations', one: 'quotation', statuses: ['draft', 'pending_approval', 'approved', 'sent', 'accepted', 'rejected', 'converted', 'cancelled'] },
  sales_order: { module: 'sales_orders', path: '/sales-orders', title: 'Sales Orders', one: 'sales order', statuses: ['draft', 'pending_approval', 'approved', 'partially_delivered', 'delivered', 'invoiced', 'cancelled'] },
  invoice: { module: 'invoices', path: '/invoices', title: 'Invoices', one: 'invoice', statuses: ['draft', 'pending_approval', 'posted', 'overdue', 'void'] },
} as const;
export interface Line { id: string; item_id: string; unit_id: string; description: string; quantity: string; unit_price: string; discount_percent: string; tax_rate_id: string | null; tax_amount: string; line_total: string; unit: string; sku: string; name_ar: string | null; sales_order_item_id?: string | null; unit_cost?: string; invoiced_quantity?: string; delivered_quantity?: string }
export interface Row { id: string; number: string; status: string; doc_date: string; customer: string; total: string; due_date?: string; amount_paid?: string; valid_until?: string }
export interface Doc extends Omit<Row, 'customer'> {
  company: { name: string; address: string | null; phone: string | null; email: string | null; cr_number: string | null; tax_number: string | null; logo_url: string | null };
  customer: { id: string; name: string; phone: string | null; address: string | null; tax_number: string | null }; customer_id: string; branch_id: string | null; salesman_id: string | null; notes: string | null; terms: string | null; customer_reference?: string | null; delivery_date?: string | null; enquiry_id?: string | null;
  subtotal: string; discount_total: string; tax_total: string; margin_percent?: string | null; is_disputed?: boolean; void_reason?: string | null; lines: Line[]; quotation_id?: string | null; sales_order_id?: string | null;
  related: { type: Kind | 'enquiry'; id: string; number: string; status: string }[]; history: { id: string; created_at: string; user_name: string | null; summary: string }[];
  approval: { id: string; can_decide: boolean; status: string; reason: string | null; note: string | null; decided_by: string | null; rule: string | null } | null;
}
export const isOverdue = (r: { status: string; due_date?: string; total: string; amount_paid?: string }, today: string) => r.status === 'posted' && !!r.due_date && r.due_date.slice(0, 10) < today && Number(r.amount_paid) < Number(r.total);
const day = (d: string) => Math.floor(new Date(d.slice(0, 10)).getTime() / 86_400_000);
/** Days until the due date; negative once it has passed. */
export const daysLeft = (r: { due_date?: string }, today: string) => (r.due_date ? day(r.due_date) - day(today) : null);
