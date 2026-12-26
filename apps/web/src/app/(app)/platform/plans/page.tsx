'use client';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Badge, Button, Checkbox, Confirm, Dialog, ErrorNote, Field, Input, Loading, PageHeader, Table, Td, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

interface Plan { id?: string; name: string; module_keys: string[]; max_users: number; max_whatsapp_numbers: number; monthly_ai_budget: number; is_active: boolean; _count?: { subscriptions: number } }
interface Module { key: string; name: string; group: string }
const BLANK: Plan = { name: '', module_keys: [], max_users: 10, max_whatsapp_numbers: 1, monthly_ai_budget: 0, is_active: true };
export default function Plans() {
  const { t } = useMe();
  const { data, error, reload } = useLoad<Plan[]>('/platform/plans');
  const options = useLoad<{ modules: Module[] }>('/platform/options');
  const [v, set] = useState<Plan | null>(null);
  const [gone, setGone] = useState<Plan | null>(null);
  const { run, busy, error: failed, fields } = useAction();
  const number = (k: 'max_users' | 'max_whatsapp_numbers' | 'monthly_ai_budget', label: string) => <Field label={t(label)} error={fields[k]}>{(p) => <Input {...p} type="number" min={0} required value={v![k]} onChange={(e) => set({ ...v!, [k]: Number(e.target.value) })} />}</Field>;
  return (
    <>
      <PageHeader title={t('Plans')}><Button variant="primary" onClick={() => set(BLANK)}>{t('New plan')}</Button></PageHeader>
      {!data ? <Loading error={error} /> : <Table head={[t('Name'), t('Modules'), t('Users'), t('WhatsApp numbers'), t('AI budget a month'), t('Companies'), '']}>{data.map((p) => <tr key={p.id}><Td className="font-medium">{p.name} {!p.is_active && <Badge>{t('Not offered')}</Badge>}</Td><Td>{p.module_keys.length ? `${p.module_keys.length} ${t('chosen')}` : t('All')}</Td><Td>{p.max_users}</Td><Td>{p.max_whatsapp_numbers}</Td><Td>${Number(p.monthly_ai_budget)}</Td><Td>{p._count?.subscriptions}</Td><Td className="text-end"><Button variant="quiet" onClick={() => set({ ...p, monthly_ai_budget: Number(p.monthly_ai_budget) })}>{t('Edit')}</Button>{!p._count?.subscriptions && <Button variant="quiet" onClick={() => setGone(p)}>{t('Delete')}</Button>}</Td></tr>)}</Table>}
      {gone && <Confirm t={t} danger title={`${t('Delete')} ${gone.name}?`} action={t('Delete')} onClose={() => setGone(null)} onConfirm={async () => { await api('DELETE', `/platform/plans/${gone.id}`); await reload(); }}>{t('No company uses this plan.')}</Confirm>}
      {v && <Dialog wide title={v.id ? `${t('Edit')} ${v.name}` : t('New plan')} onClose={() => set(null)}><form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void run(async () => { const { name, module_keys, max_users, max_whatsapp_numbers, monthly_ai_budget, is_active } = v; const body = { name, module_keys, max_users, max_whatsapp_numbers, monthly_ai_budget, is_active }; await (v.id ? api('PATCH', `/platform/plans/${v.id}`, body) : api('POST', '/platform/plans', body)); await reload(); set(null); }); }}>
        <div className="grid gap-4 sm:grid-cols-2"><Field label={t('Name')} required error={fields.name}>{(p) => <Input {...p} required value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} />}</Field>{number('max_users', 'Users')}{number('max_whatsapp_numbers', 'WhatsApp numbers')}{number('monthly_ai_budget', 'AI budget a month')}</div>
        <fieldset><legend className="mb-2 font-medium">{t('Modules (none ticked means all)')}</legend><div className="grid gap-2 sm:grid-cols-3">{options.data?.modules.map((m) => <Checkbox key={m.key} label={t(m.name)} checked={v.module_keys.includes(m.key)} onChange={(e) => set({ ...v, module_keys: e.target.checked ? [...v.module_keys, m.key] : v.module_keys.filter((k) => k !== m.key) })} />)}</div></fieldset>
        <Checkbox label={t('Offer to new companies')} checked={v.is_active} onChange={(e) => set({ ...v, is_active: e.target.checked })} /><ErrorNote error={failed} /><div className="flex justify-end gap-2"><Button onClick={() => set(null)}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>}
    </>
  );
}
