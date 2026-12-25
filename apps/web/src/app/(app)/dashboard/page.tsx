'use client';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useMe } from '@/components/me';
import { PageHeader } from '@/components/ui';

const STEPS = [
  { need: 'company:edit', href: '/company', title: 'Company details', text: 'Name, CR number, currency, branches and document numbers.' },
  { need: 'users:view', href: '/users', title: 'Users & Roles', text: 'Add your team and decide what each person can see and do.' },
  { need: 'modules:edit', href: '/modules', title: 'Modules & Sidebar', text: 'Switch off what you do not use. It disappears from every page.' },
  { need: 'approval_rules:view', href: '/approval-rules', title: 'Approval Rules', text: 'Everything needs a person’s approval until you add rules here.' },
];
export default function Dashboard() {
  const { user, company, can, t } = useMe();
  const router = useRouter();
  useEffect(() => { if (user.is_platform_admin) router.replace('/platform/companies'); }, [user, router]);
  if (user.is_platform_admin) return null;
  const steps = STEPS.filter((s) => can(s.need));
  return (
    <>
      <PageHeader title={company?.name ?? t('Dashboard')} />
      <div className="max-w-3xl p-5">
        <h2 className="text-base font-semibold">{steps.length ? 'Set up your company' : `Welcome, ${user.name}`}</h2>
        {!steps.length && <p className="mt-1 text-muted">Use the menu to open the pages your role includes.</p>}
        <ul className="mt-3 divide-y divide-line border-y border-line">{steps.map((s) => <li key={s.href}><Link href={s.href} className="group flex items-center gap-4 py-4"><div className="me-auto"><p className="font-medium group-hover:text-brand">{t(s.title)}</p><p className="text-muted">{s.text}</p></div><ArrowRight size={18} className="text-muted rtl:rotate-180" /></Link></li>)}</ul>
      </div>
    </>
  );
}
