'use client';
import { FileText } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { useMe } from './me';
import { cx, Fact, Menu, Status, words } from './ui';

export interface Letterhead { name: string; address: string | null; phone: string | null; email: string | null; cr_number: string | null; tax_number: string | null; logo_url: string | null }
export interface Party { id: string; name: string; phone?: string | null; address?: string | null; tax_number?: string | null }
export interface Event { id: string; created_at: string; user_name: string | null; summary: string }
export interface Related { type: string; id: string; number: string; status: string }
const PATHS: Record<string, string> = { statement: '/customers', enquiry: '/enquiries', quotation: '/quotations', sales_order: '/sales-orders', delivery_note: '/delivery-notes', invoice: '/invoices', purchase_order: '/purchase-orders', goods_receipt: '/goods-receipts', bill: '/bills', payment_received: '/payments-received', payment_made: '/payments-made', credit_note: '/credit-notes', supplier_credit: '/supplier-credits', expense: '/expenses', journal: '/journals', stock_transfer: '/transfers', stock_count: '/stock-counts', van_load: '/van-loading', van_settlement: '/van-settlement', trip: '/trips', message: '/message-log' };
/** Where a document of this type opens. */
export const pathOf = (type: string, id: string) => (PATHS[type] ? `${PATHS[type]}/${id}` : null);

const RIBBON: Record<string, string> = { draft: 'bg-slate-400', pending_approval: 'bg-amber-600', cancelled: 'bg-red-600', void: 'bg-red-600', rejected: 'bg-red-600' };
/** A document on screen, laid out like its printed page. */
/** The small line below an item: its codes and warranty. */
export const under = (l: { sku: string; part_number?: string | null; warranty_months?: number | null }) => [l.sku, l.part_number && `Part no. ${l.part_number}`, l.warranty_months && `Warranty: ${l.warranty_months} months`].filter(Boolean).join('  ·  ');
export function Paper({ company, one, number, status, late, party, partyLabel, partyPath, facts, heads, rows, total, notes, terms, children }: {
  company: Letterhead | null; one: string; number: string; status: string; /** Text of the ribbon when it is overdue or late. */ late?: string | false; party?: Party; partyLabel?: string; partyPath?: string;
  facts: [string, ReactNode][]; /** Text at the start; everything after the second column at the end. */ heads: string[]; rows: ReactNode; total?: ReactNode; notes?: string | null; terms?: string | null; children?: ReactNode;
}) {
  return (
    <article className="paper" aria-label={`${words(one)} ${number}`}>
      <div aria-hidden className="ribbon"><span className={late ? 'bg-orange-600' : (RIBBON[status] ?? 'bg-emerald-600')}>{late || (status === 'pending_approval' ? 'Pending' : words(status))}</span></div>
      <div className="flex flex-wrap justify-between gap-6 ps-14 sm:ps-16">
        <div>{company && <>{company.logo_url && <img src={company.logo_url} alt="" className="mb-3 max-h-14" />}<p className="text-base font-semibold">{company.name}</p><p className="whitespace-pre-line text-muted [unicode-bidi:plaintext] rtl:text-right">{[company.address, [company.phone, company.email].filter(Boolean).join(' · '), company.cr_number && `CR ${company.cr_number}`, company.tax_number && `Tax no. ${company.tax_number}`].filter(Boolean).join('\n')}</p></>}</div>
        <div className="text-end"><p className="text-3xl font-light uppercase">{one}</p><p className="font-semibold">{number}</p></div>
      </div>
      <div className="mt-10 flex flex-wrap items-end justify-between gap-6">
        <div>{party && <><p className="text-muted">{partyLabel}</p><Link href={`${partyPath}/${party.id}`} className="font-semibold text-brand hover:underline">{party.name}</Link><p className="whitespace-pre-line text-muted [unicode-bidi:plaintext] rtl:text-right">{[party.address, party.phone, party.tax_number && `Tax no. ${party.tax_number}`].filter(Boolean).join('\n')}</p></>}</div>
        <dl className="space-y-1">{facts.map(([label, v]) => v && <div key={label} className="flex justify-end gap-6"><dt className="text-muted">{label}</dt><dd className="min-w-28 text-end">{v}</dd></div>)}</dl>
      </div>
      <div className="mt-6 overflow-x-auto"><table className="w-full"><thead className="bg-ink text-white"><tr>{heads.map((h, i) => <th key={h} scope="col" className={cx('px-3 py-2 font-normal', i < 2 ? 'text-start' : 'text-end')}>{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-line border-b border-line [&>tr]:align-top [&>tr>td]:px-3 [&>tr>td]:py-2.5">{rows}</tbody></table></div>
      {total && <div className="mt-4 flex justify-end">{total}</div>}
      {children}
      {notes && <div className="mt-8"><p className="text-muted">Notes</p><p className="whitespace-pre-line">{notes}</p></div>}{terms && <div className="mt-5"><p className="text-muted">Terms</p><p className="whitespace-pre-line">{terms}</p></div>}
    </article>
  );
}
/** Subtotal, discount, tax and total, with what is paid and still open once there is any. */
export function Totals({ d }: { d: { subtotal: string; discount_total: string; tax_total: string; total: string; amount_paid?: string; balance?: string | null; currency?: string | null } }) {
  const { money } = useMe();
  const row = (label: string, v: string | number, bold = false) => <div className={bold ? 'flex justify-between rounded bg-side px-3 py-2 font-semibold' : 'flex justify-between px-3'}><dt>{label}</dt><dd className="tabular-nums">{money(v, bold, d.currency)}</dd></div>;
  return <dl className="w-72 space-y-2">{row('Subtotal', d.subtotal)}{Number(d.discount_total) > 0 && row('Discount', `-${d.discount_total}`)}{Number(d.tax_total) > 0 && row('Tax', d.tax_total)}{row('Total', d.total, true)}{Number(d.amount_paid) > 0 && d.balance != null && <>{row('Paid', d.amount_paid!)}{row('Balance due', d.balance, true)}</>}</dl>;
}
export function History({ events }: { events: Event[] }) {
  const { date } = useMe();
  return <section className="mx-auto max-w-3xl px-5 pt-8 sm:px-0"><h2 className="font-semibold">History</h2><ul className="mt-3 space-y-3 border-s border-line ps-5">{events.map((h) => <li key={h.id} className="relative before:absolute before:-start-[23px] before:top-1.5 before:size-1.5 before:rounded-full before:bg-brand"><p>{h.summary}</p><p className="text-xs text-muted">{h.user_name} · {date(h.created_at, true)}</p></li>)}</ul></section>;
}
/** The line of facts above a document, ending with the documents before and after it. */
export function DocFacts({ related, children }: { related: Related[]; children?: ReactNode }) {
  return <dl className="mx-auto flex max-w-3xl flex-wrap gap-x-10 gap-y-3 px-5 py-5">{children}{related.map((r) => <Fact key={r.id} label={words(r.type)}><Link className="text-brand hover:underline" href={pathOf(r.type, r.id)!}>{r.number}</Link> <Status value={r.status} /></Fact>)}</dl>;
}
export const PdfMenu = ({ url, query }: { url: string; query?: string }) => <Menu label={<><FileText size={15} />PDF / Print</>}><a href={`/api/v1${url}/pdf?lang=en${query ? `&${query}` : ''}`} target="_blank" rel="noopener">English</a><a href={`/api/v1${url}/pdf?lang=ar${query ? `&${query}` : ''}`} target="_blank" rel="noopener">Arabic</a></Menu>;
/** Why a document is not valid any more, or was sent back. */
export const Stopped = ({ children }: { children: ReactNode }) => <p className="mx-5 mt-4 rounded-md bg-red-50 px-4 py-3 text-red-800">{children}</p>;
