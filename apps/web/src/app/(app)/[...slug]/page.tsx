'use client';
import { usePathname } from 'next/navigation';
import { useMe } from '@/components/me';
import { Empty, PageHeader } from '@/components/ui';

/** Pages of later build phases, and links that lead nowhere for this user. */
export default function Other() {
  const { pages, t } = useMe();
  const path = usePathname();
  const page = pages.find((p) => p.path === path);
  if (!page) return <Empty title="This page is not available">It may be switched off for your company, or your role does not include it.</Empty>;
  return <><PageHeader title={t(page.name)} /><Empty title="Not built yet">{t(page.name)} comes in phase {page.phase}. You can already hide it, disable it or set who may use it.</Empty></>;
}
