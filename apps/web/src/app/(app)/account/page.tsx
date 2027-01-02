'use client';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { MyWhatsApp } from '@/components/messaging/own-number';
import { PasswordForm } from '@/components/password-form';
import { Badge, Button, ErrorNote, Field, Input, Loading, PageHeader, Section, Select, Table, Td, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

interface Session { id: string; ip: string; user_agent: string; created_at: string; last_seen_at: string; revoked_at: string | null; expires_at: string; current: boolean }
export default function Account() {
  const me = useMe();
  const { t, date } = me;
  const [name, setName] = useState(me.user.name);
  const [language, setLanguage] = useState(me.user.language);
  const [changed, setChanged] = useState(false);
  const save = useAction();
  const end = useAction();
  const sessions = useLoad<Session[]>('/auth/sessions');
  return (
    <>
      <PageHeader title={t('My account')} />
      <Section title="Profile">
        <form className="max-w-sm space-y-4" onSubmit={(e) => { e.preventDefault(); void save.run(async () => { await api('PATCH', '/auth/profile', { name, language }); await me.reload(); }); }}>
          <Field label={t('Name')} required error={save.fields.name}>{(p) => <Input {...p} required value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="Language">{(p) => <Select {...p} value={language} onChange={(e) => setLanguage(e.target.value as 'en' | 'ar')}><option value="en">English</option><option value="ar">العربية</option></Select>}</Field>
          <ErrorNote error={save.error} /><Button type="submit" variant="primary" busy={save.busy}>{t('Save')}</Button>
        </form>
      </Section>
      <MyWhatsApp />
      <Section title={t('Password')} description="Changing it signs you out on every other device.">{changed && <p role="status" className="mb-3 text-emerald-800">Password changed.</p>}<PasswordForm onDone={() => { setChanged(true); void sessions.reload(); }} /></Section>
      <Section title="Sign-ins">
        <ErrorNote error={end.error} />
        {!sessions.data ? <Loading error={sessions.error} /> : <div className="-mx-5"><Table head={['Device', 'IP address', 'Signed in', 'Last used', '']}>{sessions.data.map((s) => <tr key={s.id}><Td className="max-w-xs truncate" title={s.user_agent}>{device(s.user_agent)}</Td><Td>{s.ip}</Td><Td>{date(s.created_at, true)}</Td><Td>{date(s.last_seen_at, true)}</Td><Td className="text-end">{s.current ? <Badge tone="green">This device</Badge> : s.revoked_at || new Date(s.expires_at) < new Date() ? <Badge>Ended</Badge> : <Button disabled={end.busy} onClick={() => end.run(async () => { await api('DELETE', `/auth/sessions/${s.id}`); await sessions.reload(); })}>{t('Sign out')}</Button>}</Td></tr>)}</Table></div>}
      </Section>
    </>
  );
}
const device = (ua: string) => `${/Edg/.test(ua) ? 'Edge' : /Chrome/.test(ua) ? 'Chrome' : /Firefox/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : 'Other app'}${/Android/.test(ua) ? ', Android' : /iPhone|iPad/.test(ua) ? ', iOS' : /Windows/.test(ua) ? ', Windows' : /Mac/.test(ua) ? ', Mac' : /Linux/.test(ua) ? ', Linux' : ''}`;
