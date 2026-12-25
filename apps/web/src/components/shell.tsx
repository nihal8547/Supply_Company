'use client';
import { BarChart3, Bot, Building2, ChevronDown, ChevronLeft, ChevronRight, Home, Landmark, LayoutGrid, Menu, MessageSquare, Package, Plus, Search, Settings, ShoppingCart, ShoppingBag, Truck, Users, X, Zap, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from './me';
import { Button, cx, Dialog, Input } from './ui';

const ICONS: Record<string, LucideIcon> = { home: Home, crm: Users, sales: ShoppingBag, purchases: ShoppingCart, inventory: Package, van: Truck, accounts: Landmark, reports: BarChart3, ai: Bot, automation: Zap, settings: Settings, platform: Building2 };
const PLATFORM = { key: 'platform', name: 'Platform', items: ['Companies', 'Plans', 'Usage', 'Branding'].map((name) => ({ key: name, name, path: `/platform/${name.toLowerCase()}`, phase: 1 })) };

/** Lists that the search box in the top bar can search. */
const SEARCHABLE = ['customers', 'items', 'quotations', 'sales_orders', 'invoices', 'enquiries', 'price_lists'];
const HAS_FORM = new Set(SEARCHABLE);
const QUICK: [string, string[]][] = [['Sales', ['customers', 'quotations', 'sales_orders', 'invoices']], ['CRM', ['enquiries', 'follow_ups', 'tasks']], ['Inventory', ['items', 'price_lists']]];
const ONE: Record<string, string> = { customers: 'Customer', quotations: 'Quotation', sales_orders: 'Sales order', invoices: 'Invoice', enquiries: 'Enquiry', follow_ups: 'Follow-up', tasks: 'Task', items: 'Item', price_lists: 'Price list' };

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

  const [small, setSmall] = useState(false);
  useEffect(() => { setSmall(localStorage.getItem('sidebar') === 'small'); }, []);
  const resize = (v: boolean) => { setSmall(v); localStorage.setItem('sidebar', v ? 'small' : 'full'); };
  const newPath = (key: string, path: string) => (HAS_FORM.has(key) ? `${path}/new` : `${path}?new=1`);
  const quick = QUICK.map(([name, keys]) => [name, keys.flatMap((k) => me.pages.filter((p) => p.key === k && me.can(`${k}:create`)))] as const).filter(([, list]) => list.length);
  const itemClass = (on: boolean) => cx('flex items-center rounded-md', on ? 'bg-brand font-medium text-white' : 'hover:bg-line/70');

  return (
    <div className="flex h-dvh">
      {drawer && <button aria-label={t('Close')} className="fixed inset-0 z-20 bg-black/40 md:hidden" onClick={() => setDrawer(false)} />}
      <aside className={cx('fixed inset-y-0 start-0 z-30 flex w-56 flex-col border-e border-line bg-side md:static', small && 'md:w-15', !drawer && 'max-md:hidden')}>
        <div className="flex h-13 shrink-0 items-center gap-2.5 px-4">
          {me.branding.logo_url ? <img src={me.branding.logo_url} alt="" className="size-7 rounded object-contain" /> : <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded bg-brand font-bold text-white">{me.branding.product_name[0]}</span>}
          <span className={cx('truncate text-[15px] font-semibold', small && 'md:hidden')}>{me.branding.product_name}</span>
          <Button variant="quiet" className="ms-auto md:hidden" aria-label={t('Close')} onClick={() => setDrawer(false)}><X size={18} /></Button>
        </div>
        <nav aria-label="Main" className="flex-1 overflow-y-auto px-2 py-2">
          {groups.map((g) => {
            const Icon = ICONS[g.key] ?? MessageSquare;
            const isOpen = open === g.key;
            return (
              <div key={g.key} className="mb-0.5">
                <button aria-expanded={isOpen} title={small ? t(g.name) : undefined} onClick={() => { if (small && innerWidth >= 768) { resize(false); setOpen(g.key); } else setOpen(isOpen ? undefined : g.key); }} className={cx('flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.75 hover:bg-line/70', current === g.key && (small ? 'bg-line/70' : 'font-semibold'))}>
                  <ChevronRight size={13} className={cx('shrink-0 text-muted transition-transform rtl:rotate-180', isOpen && 'rotate-90 rtl:rotate-90', small && 'md:hidden')} /><Icon size={16} className={cx('shrink-0', current === g.key ? 'text-brand' : 'text-muted')} /><span className={cx(small && 'md:hidden')}>{t(g.name)}</span>
                </button>
                {isOpen && <ul className={cx('mt-0.5 mb-1.5 space-y-px', small && 'md:hidden')}>{g.items.map((i) => { const on = path === i.path || path.startsWith(`${i.path}/`); const add = ONE[i.key] && me.can(`${i.key}:create`); return (
                  <li key={i.key} className={cx('group/item', itemClass(on))}><Link href={i.path} aria-current={on ? 'page' : undefined} className="min-w-0 flex-1 truncate py-1.5 ps-11.5">{t(i.name)}</Link>
                    {add && <Link href={newPath(i.key, i.path)} aria-label={`New ${ONE[i.key]!.toLowerCase()}`} title={`New ${ONE[i.key]!.toLowerCase()}`} className={cx('me-1.5 rounded p-0.5', on ? 'hover:bg-white/20' : 'text-brand opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100')}><Plus size={14} /></Link>}</li>); })}</ul>}
              </div>
            );
          })}
        </nav>
        <button aria-label={small ? 'Widen the menu' : 'Narrow the menu'} onClick={() => resize(!small)} className="hidden h-9 shrink-0 place-items-center border-t border-line text-muted hover:bg-line/70 md:grid">{small ? <ChevronRight size={16} className="rtl:rotate-180" /> : <ChevronLeft size={16} className="rtl:rotate-180" />}</button>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-13 shrink-0 items-center gap-2 border-b border-line bg-side px-3 md:px-4">
          <Button variant="quiet" className="md:hidden" aria-label="Menu" onClick={() => setDrawer(true)}><Menu size={20} /></Button>
          <Suspense><TopSearch /></Suspense>
          <span className="ms-auto" />
          <span className="max-w-48 truncate max-md:hidden">{me.company?.name ?? t('Platform')}</span>
          {!!quick.length && <details className="menu relative" onClick={(e) => { if ((e.target as HTMLElement).closest('a')) e.currentTarget.open = false; }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
            <summary aria-label="Create new" title="Create new" className="mx-1.5 grid size-7.5 place-items-center rounded-md bg-brand text-white hover:bg-brand-dark"><Plus size={18} /></summary>
            <div className="absolute end-0 z-40 mt-2 flex w-max max-w-[92vw] flex-wrap gap-x-8 gap-y-4 rounded-md border border-line bg-white p-5 shadow-lg">{quick.map(([name, list]) => <div key={name} className="min-w-32"><p className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">{t(name)}</p>{list.map((p) => <Link key={p.key} href={newPath(p.key, p.path)} className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-brand hover:text-white"><Plus size={13} />{ONE[p.key]}</Link>)}</div>)}</div>
          </details>}
          {me.can('company:view') && <Link href="/company" aria-label={t('Settings')} title={t('Settings')} className="rounded-md max-sm:hidden p-1.5 text-muted hover:bg-line/70 hover:text-ink"><Settings size={18} /></Link>}
          <button aria-label={t('Go to page')} title={`${t('Go to page')} (Ctrl K)`} onClick={() => setFinder(true)} className="rounded-md max-sm:hidden p-1.5 text-muted hover:bg-line/70 hover:text-ink"><LayoutGrid size={18} /></button>
          <details className="relative shrink-0" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
            <summary className="rounded-full p-1"><span aria-hidden className="grid size-7.5 place-items-center rounded-full bg-brand-soft font-semibold text-brand-dark">{me.user.name[0]?.toUpperCase()}</span><span className="sr-only">{t('My account')}</span></summary>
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

/** Searches one list at a time: the one on screen, or another chosen from the arrow. Pressing / jumps here. */
function TopSearch() {
  const me = useMe();
  const { t } = me;
  const router = useRouter();
  const path = usePathname();
  const lists = me.pages.filter((p) => SEARCHABLE.includes(p.key));
  const here = lists.find((p) => path === p.path || path.startsWith(`${p.path}/`));
  const [key, setKey] = useState(here?.key ?? lists[0]?.key);
  const asked = useSearchParams().get('q') ?? '';
  const [q, setQ] = useState(asked);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (here) setKey(here.key); }, [here]);
  useEffect(() => { setQ(asked); }, [asked, path]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === '/' && !(e.target as HTMLElement).closest('input,textarea,select,dialog')) { e.preventDefault(); input.current?.focus(); } };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  const list = lists.find((p) => p.key === key);
  if (!list) return null;
  return (
    <form role="search" className="flex h-8.5 w-full min-w-0 max-w-sm items-center rounded-md border border-control bg-white focus-within:border-brand focus-within:ring-3 focus-within:ring-brand/15" onSubmit={(e) => { e.preventDefault(); router.push(`${list.path}${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`); }}>
      <span className="relative flex h-full items-center gap-0.5 border-e border-line ps-2.5 pe-1.5 text-muted"><Search size={15} /><ChevronDown size={12} />
        <select aria-label="Search in" value={key} onChange={(e) => { setKey(e.target.value); input.current?.focus(); }} className="absolute inset-0 cursor-pointer opacity-0">{lists.map((p) => <option key={p.key} value={p.key}>{t(p.name)}</option>)}</select></span>
      <input ref={input} type="search" aria-label={`Search in ${list.name}`} placeholder={`${t('Search in')} ${t(list.name)} ( / )`} value={q} onChange={(e) => setQ(e.target.value)} className="h-full min-w-0 flex-1 bg-transparent px-2.5 outline-none placeholder:text-muted/80" />
    </form>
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
