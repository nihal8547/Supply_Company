'use client';
import { useMe } from '@/components/me';
import { Empty, Loading, PageHeader, Table, Td, useLoad, words } from '@/components/ui';

export default function Usage() {
  const { t } = useMe();
  const { data, error } = useLoad<{ company_id: string; company: string; metric: string; quantity: string; cost: string }[]>('/platform/usage');
  return <><PageHeader title={t('Usage')} />{!data ? <Loading error={error} /> : !data.length ? <Empty title="No usage this month">AI, message and storage use appears here once companies start using them.</Empty> : <Table head={[t('Company'), 'What', 'Quantity', 'Cost']}>{data.map((r) => <tr key={r.company_id + r.metric}><Td>{r.company}</Td><Td>{r.metric === 'ai' ? 'AI (tokens)' : words(r.metric)}</Td><Td className="tabular-nums">{Number(r.quantity).toLocaleString('en-US')}</Td><Td className="tabular-nums">{Number(r.cost) ? `$${Number(r.cost).toFixed(2)}` : '–'}</Td></tr>)}</Table>}</>;
}
