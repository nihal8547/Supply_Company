'use client';
import { useState } from 'react';
import { FilterButton, FilterChips, sorting, useList, type Filter } from '@/components/filters';
import { useMe } from '@/components/me';
import { Button, Dialog, Empty, Input, Loading, PageHeader, Pager, Table, Td, useLoad } from '@/components/ui';
import type { Named } from '@/lib/types';

interface Entry { id: string; created_at: string; user_name: string | null; action: string; entity_type: string; summary: string; ip: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null }
const show = (v: unknown) => (v === null || v === undefined || v === '' ? '–' : typeof v === 'object' ? JSON.stringify(v) : String(v));
export default function AuditLog() {
  const { t, date } = useMe();
  const filters: Filter[] = [{ name: 'user_id', label: 'Who', from: { path: '/users?size=100', rows: (d: never) => (d as { rows: Named[] }).rows } }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }];
  const list = useList(filters.map((f) => f.name));
  const [q, setQ] = useState(list.q);
  const [open, setOpen] = useState<Entry | null>(null);
  const { data, error } = useLoad<{ total: number; rows: Entry[] }>(`/company/audit-log?${list.args}`);
  const changes = open ? [...new Set([...Object.keys(open.before ?? {}), ...Object.keys(open.after ?? {})])].filter((k) => k !== 'updated_at' && open.after && k in open.after && show(open.before?.[k]) !== show(open.after?.[k])) : [];
  return (
    <>
      <PageHeader title={t('Audit Log')}><form role="search" className="w-full max-w-xs max-sm:order-last" onSubmit={(e) => { e.preventDefault(); list.go({ q: q.trim() }); }}><Input type="search" aria-label={t('Search')} placeholder={t('Search')} value={q} onChange={(e) => setQ(e.target.value)} /></form><FilterButton list={list} filters={filters} sorts={[['created_at', 'When'], ['user_name', 'Who'], ['entity_type', 'What']]} /></PageHeader>
      <FilterChips list={list} filters={filters} className="border-b border-line px-5 py-3" />
      {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title="Nothing found" /> : <Table sort={sorting(list)} head={[['When', 'created_at'], ['Who', 'user_name'], ['What', 'entity_type'], 'IP address', '']}>{data.rows.map((r) => <tr key={r.id}><Td className="whitespace-nowrap">{date(r.created_at, true)}</Td><Td>{r.user_name ?? 'System'}</Td><Td>{r.summary}</Td><Td>{r.ip || '–'}</Td><Td className="text-end">{(r.before || r.after) && <Button variant="quiet" onClick={() => setOpen(r)}>Changes</Button>}</Td></tr>)}</Table>}
      {data && <Pager t={t} page={list.page} size={25} total={data.total} onPage={(n) => list.go({ page: String(n) })} />}
      {open && <Dialog wide title={open.summary} onClose={() => setOpen(null)}>{changes.length ? <Table head={['Field', 'Before', 'After']}>{changes.map((k) => <tr key={k}><Td className="font-medium">{k.replaceAll('_', ' ')}</Td><Td className="max-w-xs break-words whitespace-normal">{show(open.before?.[k])}</Td><Td className="max-w-xs break-words whitespace-normal">{show(open.after?.[k])}</Td></tr>)}</Table> : <p className="text-muted">No field was changed.</p>}</Dialog>}
    </>
  );
}
