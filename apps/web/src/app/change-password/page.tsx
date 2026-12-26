'use client';
import { useRouter } from 'next/navigation';
import { AuthPage } from '@/components/auth-page';
import { PasswordForm } from '@/components/password-form';
import { api } from '@/lib/api';

export default function ChangePassword() {
  const router = useRouter();
  return <AuthPage title="Choose your own password">{({ t }) => <><p className="text-muted">{t('You signed in with a temporary password.')}</p><PasswordForm t={t} onDone={() => router.replace('/dashboard')} /><p><button type="button" className="text-brand hover:underline" onClick={async () => { await api('POST', '/auth/logout').catch(() => {}); router.replace('/login'); }}>{t('Sign out')}</button></p></>}</AuthPage>;
}
