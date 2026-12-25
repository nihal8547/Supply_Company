'use client';
import { BarChart3, Bot, Building2, ChevronDown, Home, Landmark, Menu, MessageSquare, Package, Search, Settings, ShoppingCart, Tag, Truck, Users, X, Zap, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from './me';
import { Button, cx, Dialog, Input } from './ui';

const ICONS: Record<string, LucideIcon> = { home: Home, crm: Users, sales: Tag, purchases: ShoppingCart, inventory: Package, van: Truck, accounts: Landmark, reports: BarChart3, ai: Bot, automation: Zap, settings: Settings, platform: Building2 };
const PLATFORM = { key: 'platform', name: 'Platform', items: ['Companies', 'Plans', 'Usage', 'Branding'].map((name) => ({ key: name, name, path: `/platform/${name.toLowerCase()}`, phase: 1 })) };

export function Shell({ children }: { children: React.ReactNode }) {
  const me = useMe();
  const { t } = me;
  const path = usePathname();
  const router = useRouter();
  const groups = useMemo(() => (me.user.is_platform_admin ? [PLATFORM] : me.sidebar), [me]);
  const current = groups.find((g) => g.items.some((i) => path.startsWith(i.path)))?.key;
  const [open, setOpen] = useState<string | undefined>(current);
  const [drawer, setDrawer] = useState(false);
  const [finder, setFinder] = useState(false);
  useEffect(() => { setOpen(current); setDrawer(false); }, [current, path]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setFinder(true); } };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  const signOut = async () => { await api('POST', '/auth/logout').catch(() => {}); router.replace('/login'); };

  return (
    <div className="flex h-dvh">
      {drawer && <button aria-label={t('Close')} className="fixed inset-0 z-20 bg-black/40 md:hidden" onClick={() => setDrawer(false)} />}
      <aside className={cx('fixed inset-y-0 start-0 z-30 flex w-60 flex-col border-e border-line bg-side md:static', !drawer && 'max-md:hidden')}>
        <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-line px-4">
          {me.branding.logo_url ? <img src={me.branding.logo_url} alt="" className="size-7 rounded object-contain" /> : <span aria-hidden className="grid size-7 place-items-center rounded bg-brand font-bold text-white">{me.branding.product_name[0]}</span>}
          <span className="truncate text-base font-semibold">{me.branding.product_name}</span>
          <Button variant="quiet" className="ms-auto md:hidden" aria-label={t('Close')} onClick={() => setDrawer(false)}><X size={18} /></Button>
        </div>
        <nav aria-label="Main" className="flex-1 overflow-y-auto px-2 py-3">
          {groups.map((g) => {
            const Icon = ICONS[g.key] ?? MessageSquare;
            const isOpen = open === g.key;
            return (
              <div key={g.key} className="mb-0.5">
                <button aria-expanded={isOpen} onClick={() => setOpen(isOpen ? undefined : g.key)} className={cx('flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 hover:bg-black/5', current === g.key && 'font-semibold')}>
                  <Icon size={17} className={current === g.key ? 'text-brand' : 'text-muted'} /><span>{t(g.name)}</span><ChevronDown size={15} className={cx('ms-auto text-muted transition-transform', !isOpen && '-rotate-90 rtl:rotate-90')} />
                </button>
                {isOpen && <ul className="mt-0.5 mb-1.5">{g.items.map((i) => { const on = path === i.path || path.startsWith(`${i.path}/`); return <li key={i.key}><Link href={i.path} aria-current={on ? 'page' : undefined} className={cx('block rounded-md py-1.5 ps-9.5 pe-2', on ? 'bg-brand font-medium text-white' : 'hover:bg-black/5')}>{t(i.name)}</Link></li>; })}</ul>}
              </div>
            );
          })}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-white px-3 md:px-5">
          <Button variant="quiet" className="md:hidden" aria-label="Menu" onClick={() => setDrawer(true)}><Menu size={20} /></Button>
          <button onClick={() => setFinder(true)} className="flex h-9 w-full max-w-sm items-center gap-2 rounded-md border border-line bg-side px-3 text-muted hover:border-slate-300"><Search size={16} /><span className="truncate">{t('Search pages')}</span><kbd dir="ltr" className="ms-auto text-xs max-sm:hidden">Ctrl K</kbd></button>
          <details className="relative ms-auto" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
            <summary className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-side"><span className="max-w-44 truncate font-medium max-sm:hidden">{me.company?.name ?? t('Platform')}</span><span aria-hidden className="grid size-8 place-items-center rounded-full bg-brand-soft font-semibold text-brand-dark">{me.user.name[0]?.toUpperCase()}</span><span className="sr-only">{t('My account')}</span></summary>
            <div className="absolute end-0 z-40 mt-1 w-60 rounded-md border border-line bg-white p-1.5 shadow-lg">
              <div className="mb-1 border-b border-line px-2.5 pt-1 pb-2.5"><p className="font-medium">{me.user.name}</p><p className="truncate text-xs text-muted">{me.user.email}</p></div>
              <Link href="/account" className="block rounded px-2.5 py-2 hover:bg-side">{t('My account')}</Link>
              <button onClick={signOut} className="block w-full rounded px-2.5 py-2 text-start hover:bg-side">{t('Sign out')}</button>
            </div>
          </details>
        </div>
        <main className="flex-1 overflow-y-auto">{children}</main>
      </div>
      {finder && <Finder onClose={() => setFinder(false)} pages={me.user.is_platform_admin ? PLATFORM.items : me.pages} />}
    </div>
  );
}

function Finder({ onClose, pages }: { onClose: () => void; pages: { key: string; name: string; path: string }[] }) {
  const { t } = useMe();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const found = pages.filter((p) => `${p.name} ${t(p.name)}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 9);
  const go = (path?: string) => { if (path) { router.push(path); onClose(); } };
  return (
    <Dialog title={t('Go to page')} onClose={onClose}>
      <Input autoFocus aria-label={t('Search pages')} value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }} onKeyDown={(e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(i + 1, found.length - 1)); }
        if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
        if (e.key === 'Enter') go(found[at]?.path);
      }} />
      <ul className="mt-3">{found.map((p, i) => <li key={p.key}><button onClick={() => go(p.path)} onMouseEnter={() => setAt(i)} className={cx('w-full rounded px-3 py-2 text-start', i === at && 'bg-brand-soft')}>{t(p.name)}</button></li>)}{!found.length && <li className="px-3 py-2 text-muted">No page with this name</li>}</ul>
    </Dialog>
  );
}
