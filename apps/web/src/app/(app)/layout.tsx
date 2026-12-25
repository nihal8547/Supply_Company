import { Suspense } from 'react';
import { MeProvider } from '@/components/me';
import { Shell } from '@/components/shell';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <MeProvider><Shell><Suspense>{children}</Suspense></Shell></MeProvider>;
}
