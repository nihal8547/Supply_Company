'use client';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { LoginGiven, type NewLogin } from '@/components/platform';
import { Badge, Button, Confirm, Dialog, ErrorNote, Field, Input, Loading, PageHeader, Table, Td, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

interface Admin { id: string; name: string; email: string; status: string; last_login_at: string | null; you: boolean }
export default function Admins() {
  const { t, date } = useMe();
  const { data, error, reload } = useLoad<Admin[]>('/platform/admins');
  const [adding, setAdding] = useState(false);
  const [ask, setAsk] = useState<{ what: 'block' | 'reset'; who: Admin } | null>(null);
  const [login, setLogin] = useState<NewLogin | null>(null);
  const change = useAction();
  const set = async (a: Admin, status: string) => { await api('PATCH', `/platform/admins/${a.id}`, { status }); await reload(); };
  return (
    <>
      <PageHeader title={t('Admins')}><Button variant="primary" onClick={() => setAdding(true)}>{t('New admin')}</Button></PageHeader>
      <p className="border-b border-line px-5 py-3 text-muted">{t('Admins run the platform: companies, plans and branding. They cannot open a company unless its owner allows it.')}</p>
      {change.error && <div className="p-5"><ErrorNote error={change.error} /></div>}
      {!data ? <Loading error={error} /> : <Table head={[t('Name'), t('Email'), t('Status'), t('Last sign-in'), '']}>{data.map((a) => <tr key={a.id}><Td className="font-medium">{a.name}{a.you && <span className="ms-1.5"><Badge>{t('You')}</Badge></span>}</Td><Td>{a.email}</Td><Td>{a.status === 'active' ? <Badge tone="green">{t('Active')}</Badge> : <Badge tone="red">{t('Blocked')}</Badge>}</Td><Td>{a.last_login_at ? date(a.last_login_at, true) : t('Never')}</Td>
        <Td className="text-end">{!a.you && <><Button variant="quiet" onClick={() => setAsk({ what: 'reset', who: a })}>{t('New password')}</Button>{a.status === 'active' ? <Button variant="quiet" onClick={() => setAsk({ what: 'block', who: a })}>{t('Block')}</Button> : <Button variant="quiet" disabled={change.busy} onClick={() => change.run(() => set(a, 'active'))}>{t('Unblock')}</Button>}</>}</Td></tr>)}</Table>}
      {adding && <Add onClose={() => setAdding(false)} onSaved={async (r) => { setAdding(false); setLogin({ title: t('Admin added'), ...r }); await reload(); }} />}
      {ask?.what === 'block' && <Confirm t={t} danger title={`${t('Block')} ${ask.who.name}?`} action={t('Block')} onClose={() => setAsk(null)} onConfirm={() => set(ask.who, 'blocked')}>{t('They are signed out at once and cannot sign in until you unblock them.')}</Confirm>}
      {ask?.what === 'reset' && <Confirm t={t} title={t('New temporary password')} action={t('Make a temporary password')} onClose={() => setAsk(null)} onConfirm={async () => setLogin({ title: t('New temporary password'), ...(await api<{ email: string; temporary_password: string }>('POST', `/platform/admins/${ask.who.id}/reset-password`)) })}>{ask.who.name} ({ask.who.email}): {t('the old password stops working and every device is signed out.')}</Confirm>}
      {login && <LoginGiven login={login} onClose={() => setLogin(null)} />}
    </>
  );
}
function Add({ onClose, onSaved }: { onClose: () => void; onSaved: (r: { email: string; temporary_password: string }) => Promise<void> }) {
  const { t } = useMe();
  const [v, set] = useState({ name: '', email: '' });
  const { run, busy, error, fields } = useAction();
  return <Dialog title={t('New admin')} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => onSaved(await api('POST', '/platform/admins', v))); }}><Field label={t('Name')} required error={fields.name}>{(p) => <Input {...p} required value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} />}</Field><Field label={t('Email')} required error={fields.email}>{(p) => <Input {...p} type="email" required value={v.email} onChange={(e) => set({ ...v, email: e.target.value })} />}</Field><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Add')}</Button></div></form></Dialog>;
}
