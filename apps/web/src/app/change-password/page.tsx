'use client';
import { useRouter } from 'next/navigation';
import { PasswordForm } from '@/components/password-form';

export default function ChangePassword() {
  const router = useRouter();
  return <main className="grid min-h-dvh place-items-center bg-side px-4"><div className="w-full max-w-sm rounded-lg border border-line bg-white p-7"><h1 className="text-xl font-semibold">Choose your own password</h1><p className="mt-1 mb-5 text-muted">You signed in with a temporary password.</p><PasswordForm onDone={() => router.replace('/dashboard')} /></div></main>;
}
