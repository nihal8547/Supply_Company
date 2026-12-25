'use client';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Button, Dialog, Empty, Input, Loading, PageHeader, Pager, Table, Td, useDebounced, useLoad } from '@/components/ui';

interface Entry { id: string; created_at: string; user_name: string | null; action: string; entity_type: string; summary: string; ip: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null }
const show = (v: unknown) => (v === null || v === undefined || v === '' ? '–' : typeof v === 'object' ? JSON.stringify(v) : String(v));
export default function AuditLog() {
  const { t, date } = useMe();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const search = useDebounced(q);
  const [open, setOpen] = useState<Entry | null>(null);
  const { data, error } = useLoad<{ total: number; rows: Entry[] }>(`/company/audit-log?page=${page}&q=${encodeURIComponent(search)}`);
  const changes = open ? [...new Set([...Object.keys(open.before ?? {}), ...Object.keys(open.after ?? {})])].filter((k) => k !== 'updated_at' && open.after && k in open.after && show(open.before?.[k]) !== show(open.after?.[k])) : [];
  return (
    <>
      <PageHeader title={t('Audit Log')}><Input aria-label={t('Search')} placeholder={t('Search')} className="max-w-xs" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></PageHeader>
      {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title="Nothing found" /> : <Table head={['When', 'Who', 'What', 'IP address', '']}>{data.rows.map((r) => <tr key={r.id}><Td className="whitespace-nowrap">{date(r.created_at, true)}</Td><Td>{r.user_name ?? 'System'}</Td><Td>{r.summary}</Td><Td>{r.ip || '–'}</Td><Td className="text-end">{(r.before || r.after) && <Button variant="quiet" onClick={() => setOpen(r)}>Changes</Button>}</Td></tr>)}</Table>}
      {data && <Pager t={t} page={page} size={25} total={data.total} onPage={setPage} />}
      {open && <Dialog wide title={open.summary} onClose={() => setOpen(null)}>{changes.length ? <Table head={['Field', 'Before', 'After']}>{changes.map((k) => <tr key={k}><Td className="font-medium">{k.replaceAll('_', ' ')}</Td><Td className="max-w-xs break-words whitespace-normal">{show(open.before?.[k])}</Td><Td className="max-w-xs break-words whitespace-normal">{show(open.after?.[k])}</Td></tr>)}</Table> : <p className="text-muted">No field was changed.</p>}</Dialog>}
    </>
  );
}
