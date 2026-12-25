'use client';
import { useMe } from '@/components/me';
import { Empty, Loading, PageHeader, Table, Td, useLoad } from '@/components/ui';

export default function Usage() {
  const { t } = useMe();
  const { data, error } = useLoad<{ company_id: string; company: string; metric: string; quantity: string; cost: string }[]>('/platform/usage');
  return <><PageHeader title={t('Usage')} />{!data ? <Loading error={error} /> : !data.length ? <Empty title="No usage this month">AI, message and storage use appears here once companies start using them.</Empty> : <Table head={[t('Company'), 'What', 'Quantity', 'Cost']}>{data.map((r) => <tr key={r.company_id + r.metric}><Td>{r.company}</Td><Td>{r.metric.replaceAll('_', ' ')}</Td><Td className="tabular-nums">{r.quantity}</Td><Td className="tabular-nums">{r.cost}</Td></tr>)}</Table>}</>;
}
