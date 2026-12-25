'use client';
import { useMe } from '@/components/me';
import { Button, Empty, ErrorNote, Loading, PageHeader, Table, Td, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

export default function Trash() {
  const { t, can, date } = useMe();
  const { data, error, reload } = useLoad<{ kind: string; kind_name: string; id: string; label: string; deleted_at: string }[]>('/trash');
  const { run, busy, error: failed } = useAction();
  return <><PageHeader title={t('Trash')} />{failed && <div className="p-5 pb-0"><ErrorNote error={failed} /></div>}
    {!data ? <Loading error={error} /> : !data.length ? <Empty title="Trash is empty">Things you delete stay here for 30 days.</Empty> : <Table head={['Name', 'Kind', 'Deleted', '']}>{data.map((r) => <tr key={r.id}><Td className="font-medium">{r.label}</Td><Td>{r.kind_name}</Td><Td>{date(r.deleted_at, true)}</Td><Td className="text-end">{can('trash:edit') && <Button disabled={busy} onClick={() => run(async () => { await api('POST', `/trash/${r.kind}/${r.id}/restore`); await reload(); })}>Restore</Button>}</Td></tr>)}</Table>}</>;
}
