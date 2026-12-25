'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorNote, Field, Input, useAction } from '@/components/ui';
import { api } from '@/lib/api';

export default function Login() {
  const router = useRouter();
  const { run, busy, error } = useAction();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return (
    <main className="grid min-h-dvh place-items-center bg-side px-4">
      <form className="w-full max-w-sm space-y-5 rounded-lg border border-line bg-white p-7" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', '/auth/login', { email, password }); router.replace('/dashboard'); }); }}>
        <h1 className="text-xl font-semibold">Sign in</h1>
        <Field label="Email">{(p) => <Input {...p} type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label="Password">{(p) => <Input {...p} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        <ErrorNote error={error} />
        <Button type="submit" variant="primary" busy={busy} className="w-full">Sign in</Button>
        <p className="text-muted">Forgot your password? Ask your company admin to reset it.</p>
      </form>
    </main>
  );
}
