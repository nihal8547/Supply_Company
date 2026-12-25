'use client';
import { useMe } from '../me';
import { Field, Select, useLoad } from '../ui';

/** Who the sale or payment counts for. Hidden for people who only sell for themselves. */
export function SalespersonField({ value, name, onChange, error, none = 'The customer’s salesperson' }: { none?: string; value: string; /** Shown while it is chosen, also for someone who left. */ name?: string | null; onChange: (id: string) => void; error?: string }) {
  const { t } = useMe();
  const { data } = useLoad<{ salesmen: { id: string; name: string }[]; locked: boolean }>('/customers/options');
  if (data?.locked) return null;
  const list = data?.salesmen ?? [];
  return <Field label={t('Salesperson')} error={error}>{(p) => <Select {...p} value={value} onChange={(e) => onChange(e.target.value)}><option value="">{none}</option>{value && !list.some((x) => x.id === value) && <option value={value}>{name ?? ''}</option>}{list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}</Field>;
}
