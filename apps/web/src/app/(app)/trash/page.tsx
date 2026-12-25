'use client';
import { FilterButton, FilterChips, sorting, useList, type Filter } from '@/components/filters';
import { useMe } from '@/components/me';
import { Button, Empty, ErrorNote, Loading, PageHeader, Table, Td, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

interface Row { kind: string; kind_name: string; id: string; label: string; deleted_at: string }
export default function Trash() {
  const { t, can, date } = useMe();
  const list = useList(['kind']);
  const { data, error, reload } = useLoad<{ kinds: [string, string][]; rows: Row[] }>(`/trash?${new URLSearchParams(['sort', 'kind'].flatMap((k) => (list.value(k) ? [[k, list.value(k)]] : [])))}`);
  const filters: Filter[] = [{ name: 'kind', label: 'Kind', options: data?.kinds ?? [] }];
  const { run, busy, error: failed } = useAction();
  return <><PageHeader title={t('Trash')}><FilterButton list={list} filters={filters} sorts={[['deleted_at', 'Deleted'], ['label', 'Name'], ['kind', 'Kind']]} /></PageHeader><FilterChips list={list} filters={filters} className="px-5 py-3" />{failed && <div className="p-5 pb-0"><ErrorNote error={failed} /></div>}
    {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title={list.value('kind') ? 'Nothing found' : 'Trash is empty'}>{list.value('kind') ? 'Take off the filter to see the rest.' : 'Things you delete stay here for 30 days.'}</Empty> : <Table sort={sorting(list)} head={[['Name', 'label'], ['Kind', 'kind'], ['Deleted', 'deleted_at'], '']}>{data.rows.map((r) => <tr key={r.id}><Td className="font-medium">{r.label}</Td><Td>{r.kind_name}</Td><Td>{date(r.deleted_at, true)}</Td><Td className="text-end">{can('trash:edit') && <Button disabled={busy} onClick={() => run(async () => { await api('POST', `/trash/${r.kind}/${r.id}/restore`); await reload(); })}>Restore</Button>}</Td></tr>)}</Table>}</>;
}
