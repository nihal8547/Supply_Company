'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { after, AuthPage, PasswordInput } from '@/components/auth-page';
import { Button, ErrorNote, Field, Input, useAction } from '@/components/ui';
import { api } from '@/lib/api';

export default function Login() {
  const router = useRouter();
  const { run, busy, error } = useAction();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const enter = () => router.replace(after(location.search));
  // Someone who is signed in already has no use for this page.
  useEffect(() => { api('GET', '/auth/me').then(enter, () => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <AuthPage title="Sign in">{({ t, brand }) =>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', '/auth/login', { email: email.trim(), password }); enter(); }); }}>
        <Field label={t('Email')}>{(p) => <Input {...p} dir="ltr" type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label={t('Password')}>{(p) => <PasswordInput {...p} t={t} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        <ErrorNote error={error && t(error.message)} />
        <Button type="submit" variant="primary" busy={busy} className="w-full">{t('Sign in')}</Button>
        {brand && (brand.can_reset ? <p><Link href="/forgot-password" className="text-brand hover:underline">{t('Forgot your password?')}</Link></p> : <p className="text-muted">{t('Forgot your password? Ask your company admin to reset it.')}</p>)}
        {brand?.support_email && <p className="text-muted">{t('Need help?')} <a dir="ltr" href={`mailto:${brand.support_email}`} className="text-brand hover:underline">{brand.support_email}</a></p>}
      </form>}
    </AuthPage>
  );
}
