'use client';
import { api } from '@/lib/api';
import { useMe } from '../me';
import { Records } from '../records';
import { DocStatus } from '../sales/detail';
import { Status } from '../ui';
import { PurchaseDetail } from './detail';
import { PurchaseForm } from './form';
import { KINDS, type Kind, type Row } from './kinds';

export function PurchasePage({ kind }: { kind: Kind }) {
  const { money, date, company } = useMe();
  /** What the supplier's paper says, with the amount in the books under it. */
  const both = (r: Row, home: string | null | undefined, foreign: string | null | undefined) => (r.currency !== company?.currency.code && foreign ? <>{money(foreign, true, r.currency)}<span className="block text-xs font-normal text-muted">{money(home)}</span></> : money(home));
  const k = KINDS[kind];
  const bill = kind === 'bill';
  const status = (r: Row) => (bill ? <DocStatus r={r} /> : <Status value={r.late ? 'overdue' : r.status}>{r.late ? 'Late' : undefined}</Status>);
  return <Records<Row> module={k.module} path={k.path} title={k.title} one={k.one} name={(r) => r.number}
    bulk={[
      { label: bill ? 'Post' : 'Submit for approval', need: `${k.module}:edit`, fits: (r) => r.status === 'draft', run: (r) => api('POST', `${k.path}/${r.id}/${bill ? 'post' : 'submit'}`, bill ? {} : undefined) },
      { label: 'Delete', need: `${k.module}:delete`, danger: true, fits: (r) => r.status === 'draft', run: (r) => api('DELETE', `${k.path}/${r.id}`) },
    ]}
    columns={[
      { head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'doc_date', cell: (r) => date(r.doc_date) }, { head: 'Supplier', sort: 'supplier', cell: (r) => <span className="block max-w-72 truncate">{r.supplier}</span> },
      ...(bill ? [{ head: 'Supplier’s invoice', sort: 'supplier_invoice_number', cell: (r: Row) => r.supplier_invoice_number }] : []), { head: 'Status', sort: 'status', cell: status },
      ...(bill ? [{ head: 'Due', sort: 'due_date', cell: (r: Row) => date(r.due_date) }, { head: 'Balance', end: true, cell: (r: Row) => (r.balance == null ? '–' : both(r, r.balance, r.foreign_balance)) }] : [{ head: 'Expected', sort: 'expected_on', cell: (r: Row) => date(r.expected_on) }]),
      { head: 'Total', sort: 'total', end: true, cell: (r) => both(r, r.total, r.foreign_total) },
    ]}
    line={(r) => ({ title: r.supplier, end: money(r.foreign_total ?? r.total, !!r.foreign_total, r.currency), sub: `${r.number} · ${date(r.doc_date)}`, subEnd: status(r) })}
    filter={{ name: 'status', options: k.views.map(([a, b]) => [a, b]) }}
    filters={[{ name: 'supplier_id', label: 'Supplier', pick: '/suppliers' }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <PurchaseDetail kind={kind} id={id} changed={changed} />} form={(id) => <PurchaseForm key={id} kind={kind} id={id} />}
    empty={bill ? 'Enter the invoices your suppliers send you. Start from a purchase order or goods receipt to fill in the lines.' : 'Order from a supplier here, or from a quotation, a sales order or the items that run low.'} />;
}
