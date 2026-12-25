'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Button, ErrorNote, Field, Input, useAction } from './ui';

export function PasswordForm({ onDone }: { onDone: () => void }) {
  const [v, set] = useState({ current: '', password: '', again: '' });
  const { run, busy, error, fields } = useAction();
  const mismatch = v.again !== '' && v.again !== v.password;
  const input = (k: keyof typeof v, autoComplete: string) => ({ type: 'password', autoComplete, required: true, value: v[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => set({ ...v, [k]: e.target.value }) });
  return (
    <form className="max-w-sm space-y-4" onSubmit={(e) => { e.preventDefault(); if (!mismatch) void run(async () => { await api('POST', '/auth/password', { current: v.current, password: v.password }); set({ current: '', password: '', again: '' }); onDone(); }); }}>
      <Field label="Current password">{(p) => <Input {...p} {...input('current', 'current-password')} />}</Field>
      <Field label="New password" hint="At least 10 characters, with letters and numbers" error={fields.password}>{(p) => <Input {...p} {...input('password', 'new-password')} />}</Field>
      <Field label="New password again" error={mismatch ? 'The two passwords are different' : undefined}>{(p) => <Input {...p} {...input('again', 'new-password')} />}</Field>
      {!fields.password && <ErrorNote error={error} />}
      <Button type="submit" variant="primary" busy={busy}>Change password</Button>
    </form>
  );
}
