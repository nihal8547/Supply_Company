'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AuthPage, PasswordInput } from '@/components/auth-page';
import { Button, ErrorNote, Field, primaryLink, useAction } from '@/components/ui';
import { api } from '@/lib/api';

export default function ResetPassword() {
  const { run, busy, error, fields } = useAction();
  const [token, setToken] = useState<string | null>(null);
  const [v, set] = useState({ password: '', again: '' });
  const [done, setDone] = useState(false);
  // The secret is taken out of the address at once, so it does not stay in the history.
  useEffect(() => { setToken(location.hash.slice(1)); history.replaceState(null, '', location.pathname); }, []);
  const mismatch = v.again !== '' && v.again !== v.password;
  const input = (k: keyof typeof v) => ({ autoComplete: 'new-password', required: true, value: v[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => set({ ...v, [k]: e.target.value }) });
  return (
    <AuthPage title="Choose a new password">{({ t }) => done ? <><p role="status">{t('Your password is changed. You were signed out on every device.')}</p><Link href="/login" className={`${primaryLink} w-full justify-center`}>{t('Sign in')}</Link></>
      : token === '' || error?.body.code === 'LINK_ENDED' ? <><p>{t('This link was used already or is too old. Ask for a new one.')}</p><Link href="/forgot-password" className={`${primaryLink} w-full justify-center`}>{t('Ask for a new link')}</Link></>
      : <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); if (!mismatch) void run(async () => { await api('POST', '/auth/reset', { token, password: v.password }); setDone(true); }); }}>
        <Field label={t('New password')} hint={t('At least 10 characters, with letters and numbers')} error={fields.password && t(fields.password)}>{(p) => <PasswordInput {...p} {...input('password')} t={t} autoFocus />}</Field>
        <Field label={t('New password again')} error={mismatch ? t('The two passwords are different') : undefined}>{(p) => <PasswordInput {...p} {...input('again')} t={t} />}</Field>
        {!fields.password && <ErrorNote error={error && t(error.message)} />}
        <Button type="submit" variant="primary" busy={busy} disabled={!token} className="w-full">{t('Save the new password')}</Button>
      </form>}
    </AuthPage>
  );
}
