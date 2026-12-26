'use client';
import { useState } from 'react';
import { FilterButton, FilterChips, sorting, useList, type Filter } from '@/components/filters';
import { useMe } from '@/components/me';
import { Empty, Input, Loading, PageHeader, Pager, Table, Td, useLoad } from '@/components/ui';

export default function Activity() {
  const { t, date } = useMe();
  const filters: Filter[] = [{ name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }];
  const list = useList(filters.map((f) => f.name));
  const [q, setQ] = useState(list.q);
  const { data, error } = useLoad<{ total: number; rows: { id: string; user_name: string; summary: string; ip: string | null; created_at: string }[] }>(`/platform/activity?${list.args}`);
  return (
    <>
      <PageHeader title={t('Activity')}><form role="search" className="w-full max-w-xs max-sm:order-last" onSubmit={(e) => { e.preventDefault(); list.go({ q: q.trim() }); }}><Input type="search" aria-label={t('Search')} placeholder={t('Search')} value={q} onChange={(e) => setQ(e.target.value)} /></form><FilterButton list={list} filters={filters} sorts={[['created_at', 'When'], ['user_name', 'Who']]} /></PageHeader>
      <FilterChips list={list} filters={filters} className="border-b border-line px-5 py-3" />
      {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title={t('Nothing found')} /> : <Table sort={sorting(list)} head={[[t('When'), 'created_at'], [t('Who'), 'user_name'], t('What'), t('IP address')]}>{data.rows.map((r) => <tr key={r.id}><Td className="whitespace-nowrap">{date(r.created_at, true)}</Td><Td>{r.user_name}</Td><Td>{r.summary}</Td><Td dir="ltr">{r.ip || '–'}</Td></tr>)}</Table>}
      {data && <Pager t={t} page={list.page} size={25} total={data.total} onPage={(n) => list.go({ page: String(n) })} />}
    </>
  );
}
