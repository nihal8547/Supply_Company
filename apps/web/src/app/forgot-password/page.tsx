'use client';
import Link from 'next/link';
import { useState } from 'react';
import { AuthPage } from '@/components/auth-page';
import { Button, ErrorNote, Field, Input, useAction } from '@/components/ui';
import { api } from '@/lib/api';

export default function ForgotPassword() {
  const { run, busy, error } = useAction();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  return (
    <AuthPage title="Forgot your password?">{({ t }) => <>
      {sent ? <p role="status">{t('If this email has an account, a link to choose a new password is on its way. It works for one hour. Look in the spam folder too.')}</p> :
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', '/auth/forgot', { email: email.trim() }); setSent(true); }); }}>
          <p className="text-muted">{t('Write the email you sign in with. We send you a link to choose a new password.')}</p>
          <Field label={t('Email')}>{(p) => <Input {...p} dir="ltr" type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <ErrorNote error={error && t(error.message)} />
          <Button type="submit" variant="primary" busy={busy} className="w-full">{t('Send the link')}</Button>
        </form>}
      <p><Link href="/login" className="text-brand hover:underline">{t('Back to sign in')}</Link></p></>}
    </AuthPage>
  );
}
