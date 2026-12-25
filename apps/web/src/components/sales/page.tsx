'use client';
import { api } from '@/lib/api';
import type { Named } from '@/lib/types';
import { useMe } from '../me';
import { Records } from '../records';
import { words } from '../ui';
import { DocStatus, DocumentDetail } from './detail';
import { DocumentForm } from './form';
import { KINDS, type Kind, type Row } from './kinds';

export function SalesPage({ kind }: { kind: Kind }) {
  const { money, date } = useMe();
  const k = KINDS[kind];
  const status = (r: Row) => <DocStatus r={r} />;
  return <Records<Row> module={k.module} path={k.path} title={k.title} one={k.one} name={(r) => r.number}
    bulk={[
      { label: kind === 'invoice' ? 'Post' : 'Submit for approval', need: `${k.module}:edit`, fits: (r) => r.status === 'draft', run: (r) => api('POST', `${k.path}/${r.id}/submit`) },
      { label: 'Delete', need: `${k.module}:delete`, danger: true, fits: (r) => r.status === 'draft', run: (r) => api('DELETE', `${k.path}/${r.id}`) },
    ]}
    columns={[
      { head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'doc_date', cell: (r) => <span className="whitespace-nowrap">{date(r.doc_date)}</span> }, { head: 'Customer', sort: 'customer', cell: (r) => <span className="block max-w-72 truncate">{r.customer}</span> }, { head: 'Status', sort: 'status', cell: status },
      ...(kind === 'invoice' ? [{ head: 'Due', sort: 'due_date', cell: (r: Row) => date(r.due_date) }, { head: 'Balance', end: true, cell: (r: Row) => (r.status === 'posted' ? money(Number(r.total) - Number(r.amount_paid)) : '–') }] : []),
      { head: 'Total', sort: 'total', end: true, cell: (r) => money(r.total) },
    ]}
    line={(r) => ({ title: r.customer, end: money(r.total), sub: `${r.number} · ${date(r.doc_date)}`, subEnd: status(r) })}
    filter={{ name: 'status', options: k.statuses.map((s) => [s, words(s)]) }}
    filters={[{ name: 'customer_id', label: 'Customer', pick: '/customers' }, { name: 'salesman_id', label: 'Salesman', from: { path: '/customers/options', rows: (d: never) => (d as { salesmen: Named[] }).salesmen } }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <DocumentDetail kind={kind} id={id} changed={changed} />} form={(id) => <DocumentForm key={id} kind={kind} id={id} />}
    empty={kind === 'invoice' ? 'Make one from an approved sales order or quotation, or add one here.' : `Add your first ${k.one}.`} />;
}
