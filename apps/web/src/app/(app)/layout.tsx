import { Suspense } from 'react';
import { AskProvider } from '@/components/ai/ask';
import { MeProvider } from '@/components/me';
import { Shell } from '@/components/shell';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <MeProvider><AskProvider><Shell><Suspense>{children}</Suspense></Shell></AskProvider></MeProvider>;
}
