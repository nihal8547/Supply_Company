import type { Event, Letterhead, Party, Related } from '../paper';

export type Side = 'customer' | 'supplier';
/** Payments and credits work the same way with customers and suppliers; only names and addresses differ. */
export const SIDES = {
  customer: { payments: { module: 'payments_received', path: '/payments-received', title: 'Payments Received', one: 'payment' }, credits: { module: 'credit_notes', path: '/credit-notes', title: 'Credit Notes', one: 'credit note' }, party: 'Customer', parties: '/customers', doc: 'invoice', docs: '/invoices' },
  supplier: { payments: { module: 'payments_made', path: '/payments-made', title: 'Payments Made', one: 'payment' }, credits: { module: 'supplier_credits', path: '/supplier-credits', title: 'Supplier Credits', one: 'supplier credit' }, party: 'Supplier', parties: '/suppliers', doc: 'bill', docs: '/bills' },
} as const;
export const METHODS: [string, string][] = [['cash', 'Cash'], ['bank', 'Bank transfer'], ['card', 'Card'], ['cheque', 'Cheque']];
/** Paid in advance before the company started here. It only comes from an import. */
export const OPENING: [string, string] = ['opening', 'Opening balance'];
export const method = (m: string) => [...METHODS, OPENING].find(([k]) => k === m)?.[1] ?? m;

export interface Account { id: string; name: string; kind: string }
export interface OpenDoc { id: string; number: string; doc_date: string; due_date: string; total: string; balance: string; reference: string | null }
export interface Used { id: string; number: string; amount: string; total: string }
export interface Refund { id: string; number: string; refund_date: string; method: string; amount: string; bank_amount?: string | null; status: string }
/** For suppliers in another currency. */
interface Foreign { currency: string; exchange_rate?: string; foreign_amount?: string | null; foreign_unused?: string | null; foreign_total?: string | null }
export interface PaymentRow extends Foreign { id: string; number: string; payment_date: string; method: string; amount: string; status: string; reference: string | null; party: string; account: string | null; cheque: { cheque_number: string; status: string; due_on: string } | null; unused: string }
export interface Payment extends Foreign { id: string; number: string; payment_date: string; method: string; amount: string; status: string; reference: string | null; notes: string | null; void_reason?: string | null; bank_account_id: string | null; account: string | null; salesman_id?: string | null; salesman: string | null; collector: string | null; company: Letterhead; party: Party; cheque: { cheque_number: string; bank_name: string; due_on: string; status: string } | null; unused: string; allocations: Used[]; refunds: Refund[]; history: Event[] }
export interface CreditRow extends Foreign { id: string; number: string; doc_date: string; status: string; reason: string | null; total: string; party: string; document: string | null; unused: string }
export interface CreditLine { id: string; source_line_id: string | null; item_id: string | null; unit_id: string | null; account_id?: string | null; account: string | null; batch_id: string | null; batch_number: string | null; description: string; quantity: string; unit_price: string; discount_percent: string; tax_rate_id: string | null; line_total: string; foreign_price?: string | null; unit: string; sku: string }
export interface Credit extends Foreign { id: string; number: string; doc_date: string; status: string; reason: string; notes: string | null; void_reason?: string | null; subtotal: string; discount_total: string; tax_total: string; total: string; goods: boolean; warehouse_id: string | null; warehouse: string | null; document_id: string | null; document: string | null; company: Letterhead; party: Party; unused: string; lines: CreditLine[]; allocations: Used[]; refunds: Refund[]; related: Related[]; history: Event[] }
/** Payments that are waiting for someone to confirm them. */
export interface ToConfirm { id: string; number: string; payment_date: string; method: string; reference: string | null; notes: string | null; amount: string; invoice: { id: string; number: string } | null }
export interface Settlement { type: string; id: string | null; number: string; date: string; method: string | null; status: string; amount: string }
