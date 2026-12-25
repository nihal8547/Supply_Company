'use client';
import { api } from '@/lib/api';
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
      { head: 'Number', cell: (r) => r.number }, { head: 'Date', cell: (r) => <span className="whitespace-nowrap">{date(r.doc_date)}</span> }, { head: 'Customer', cell: (r) => <span className="block max-w-72 truncate">{r.customer}</span> }, { head: 'Status', cell: status },
      ...(kind === 'invoice' ? [{ head: 'Due', cell: (r: Row) => date(r.due_date) }, { head: 'Balance', end: true, cell: (r: Row) => (r.status === 'posted' ? money(Number(r.total) - Number(r.amount_paid)) : '–') }] : []),
      { head: 'Total', end: true, cell: (r) => money(r.total) },
    ]}
    line={(r) => ({ title: r.customer, end: money(r.total), sub: `${r.number} · ${date(r.doc_date)}`, subEnd: status(r) })}
    filter={{ name: 'status', options: k.statuses.map((s) => [s, words(s)]) }}
    detail={(id, changed) => <DocumentDetail kind={kind} id={id} changed={changed} />} form={(id) => <DocumentForm key={id} kind={kind} id={id} />}
    empty={kind === 'invoice' ? 'Make one from an approved sales order or quotation, or add one here.' : `Add your first ${k.one}.`} />;
}
