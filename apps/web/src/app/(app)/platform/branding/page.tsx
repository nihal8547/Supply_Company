'use client';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Button, ErrorNote, Field, Input, Loading, PageHeader, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

interface Branding { product_name: string; primary_color: string; logo_url: string | null; support_email: string | null }
export default function Page() {
  const { t } = useMe();
  const { data, error } = useLoad<Branding>('/platform/branding');
  return <><PageHeader title={t('Branding')} />{data ? <Form initial={data} /> : <Loading error={error} />}</>;
}
function Form({ initial }: { initial: Branding }) {
  const { t, reload } = useMe();
  const [v, set] = useState(initial);
  const { run, busy, error, fields } = useAction();
  return (
    <form className="max-w-md space-y-4 p-5" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PATCH', '/platform/branding', { product_name: v.product_name, primary_color: v.primary_color, logo_url: v.logo_url || null, support_email: v.support_email }); await reload(); }); }}>
      <p className="text-muted">Changes show for every company.</p>
      <Field label="Product name" required error={fields.product_name}>{(p) => <Input {...p} required value={v.product_name} onChange={(e) => set({ ...v, product_name: e.target.value })} />}</Field>
      <Field label="Colour" error={fields.primary_color}>{(p) => <Input {...p} type="color" className="w-20 p-1" value={v.primary_color} onChange={(e) => set({ ...v, primary_color: e.target.value })} />}</Field>
      <Field label="Logo link (https)" error={fields.logo_url}>{(p) => <Input {...p} type="url" value={v.logo_url ?? ''} onChange={(e) => set({ ...v, logo_url: e.target.value })} />}</Field>
      <Field label="Support email" error={fields.support_email}>{(p) => <Input {...p} type="email" value={v.support_email ?? ''} onChange={(e) => set({ ...v, support_email: e.target.value })} />}</Field>
      <ErrorNote error={error} /><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button>
    </form>
  );
}
