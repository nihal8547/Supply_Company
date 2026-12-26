'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { PasswordInput } from './auth-page';
import { Button, ErrorNote, Field, useAction } from './ui';

export function PasswordForm({ onDone, t = (s) => s }: { onDone: () => void; t?: (s: string) => string }) {
  const [v, set] = useState({ current: '', password: '', again: '' });
  const { run, busy, error, fields } = useAction();
  const mismatch = v.again !== '' && v.again !== v.password;
  const input = (k: keyof typeof v, autoComplete: string) => ({ t, autoComplete, required: true, value: v[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => set({ ...v, [k]: e.target.value }) });
  return (
    <form className="max-w-sm space-y-4" onSubmit={(e) => { e.preventDefault(); if (!mismatch) void run(async () => { await api('POST', '/auth/password', { current: v.current, password: v.password }); set({ current: '', password: '', again: '' }); onDone(); }); }}>
      <Field label={t('Current password')}>{(p) => <PasswordInput {...p} {...input('current', 'current-password')} />}</Field>
      <Field label={t('New password')} hint={t('At least 10 characters, with letters and numbers')} error={fields.password && t(fields.password)}>{(p) => <PasswordInput {...p} {...input('password', 'new-password')} />}</Field>
      <Field label={t('New password again')} error={mismatch ? t('The two passwords are different') : undefined}>{(p) => <PasswordInput {...p} {...input('again', 'new-password')} />}</Field>
      {!fields.password && <ErrorNote error={error && t(error.message)} />}
      <Button type="submit" variant="primary" busy={busy}>{t('Change password')}</Button>
    </form>
  );
}
