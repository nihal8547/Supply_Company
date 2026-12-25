import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import './globals.css';

export const metadata: Metadata = { title: 'Webbea Supply', robots: { index: false, follow: false } };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await headers(); // rendered per request, so the scripts carry that request's CSP nonce
  return <html lang="en" suppressHydrationWarning><body>{children}</body></html>;
}
