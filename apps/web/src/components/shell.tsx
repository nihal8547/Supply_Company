'use client';
import { BarChart3, Bot, Building2, ChevronDown, ChevronLeft, ChevronRight, Home, Landmark, LayoutGrid, Menu, MessageSquare, Package, Plus, Search, Settings, ShoppingCart, ShoppingBag, Truck, Users, Zap, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { forget } from '@/lib/offline';
import { leaveSupport } from '@/lib/support';
import { AskBubble } from './ai/ask';
import { useMe } from './me';
import { Bell } from './notifications';
import { Button, cx, Dialog, Input, Sheet } from './ui';

const ICONS: Record<string, LucideIcon> = { home: Home, crm: Users, sales: ShoppingBag, purchases: ShoppingCart, inventory: Package, van: Truck, accounts: Landmark, reports: BarChart3, ai: Bot, automation: Zap, settings: Settings, platform: Building2 };
/** The pages a phone shows at the bottom; the others are in its menu. */
const PLATFORM_ICONS: Record<string, LucideIcon> = { Dashboard: Home, Companies: Building2, Plans: LayoutGrid, Usage: BarChart3 };
const PLATFORM = { key: 'platform', name: 'Platform', items: ['Dashboard', 'Companies', 'Plans', 'Usage', 'AI', 'Admins', 'Activity', 'Branding'].map((name) => ({ key: name, name, path: `/platform/${name.toLowerCase()}`, phase: 1 })) };

/** Lists that the search box in the top bar can search. */
const SEARCHABLE = ['customers', 'items', 'quotations', 'sales_orders', 'take_orders', 'store_orders', 'delivery_notes', 'invoices', 'enquiries', 'suppliers', 'purchase_orders', 'goods_receipts', 'bills', 'stock', 'batches', 'transfers', 'stock_counts', 'price_lists', 'payments_received', 'payments_made', 'credit_notes', 'supplier_credits', 'expenses', 'cheques', 'vehicles', 'van_loading', 'van_sales', 'van_settlement', 'routes', 'trips', 'van_reports', 'journals', 'chart_of_accounts', 'knowledge', 'ageing_reports', 'sales_reports', 'inventory_reports', 'inbox', 'message_log', 'recurring_invoices', 'recurring_journals'];
/** Pages whose new record opens as a dialog instead of a page of its own. */
const IN_DIALOG = new Set(['follow_ups', 'tasks']);
const QUICK: [string, string[]][] = [['Sales', ['take_orders', 'customers', 'quotations', 'sales_orders', 'delivery_notes', 'invoices', 'payments_received', 'credit_notes', 'recurring_invoices']], ['Purchases', ['suppliers', 'purchase_orders', 'goods_receipts', 'bills', 'payments_made', 'supplier_credits']], ['Accounts', ['expenses', 'journals', 'recurring_journals']], ['Inventory', ['items', 'transfers', 'stock_counts', 'price_lists']], ['Van & Fleet', ['van_sales', 'van_settlement', 'van_loading', 'trips', 'routes', 'vehicles']], ['CRM', ['enquiries', 'follow_ups', 'tasks']]];
const ONE: Record<string, string> = { customers: 'Customer', quotations: 'Quotation', sales_orders: 'Sales order', take_orders: 'Customer order', invoices: 'Invoice', enquiries: 'Enquiry', follow_ups: 'Follow-up', tasks: 'Task', items: 'Item', price_lists: 'Price list', delivery_notes: 'Delivery note', suppliers: 'Supplier', purchase_orders: 'Purchase order', goods_receipts: 'Goods receipt', bills: 'Bill', transfers: 'Transfer', stock_counts: 'Stock count', payments_received: 'Payment received', credit_notes: 'Credit note', payments_made: 'Payment made', supplier_credits: 'Supplier credit', expenses: 'Expense', journals: 'Journal', van_sales: 'Van sale', van_settlement: 'Settlement', van_loading: 'Van load', trips: 'Trip', routes: 'Route', vehicles: 'Vehicle', recurring_invoices: 'Recurring invoice', recurring_journals: 'Recurring journal' };

/** Pages that belong to a page of the sidebar but have their own address. */
const PART_OF: Record<string, string> = { '/drivers': '/vehicles', '/vehicle-expenses': '/vehicles' };

export function Shell({ children }: { children: React.ReactNode }) {
  const me = useMe();
  const { t } = me;
  const address = usePathname();
  const path = PART_OF[`/${address.split('/')[1]}`] ?? address;
  const router = useRouter();
  const groups = useMemo(() => (me.platform ? [PLATFORM] : me.sidebar), [me]);
  const current = groups.find((g) => g.items.some((i) => path.startsWith(i.path)))?.key;
  const [open, setOpen] = useState<string | undefined>(current);
  /** What the bar at the bottom of a phone has opened: a group's pages, the whole menu or the list of new records. */
  const [sheet, setSheet] = useState<string | null>(null);
  const [finder, setFinder] = useState(false);
  useEffect(() => { setOpen(current); setSheet(null); }, [current, address]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setFinder(true); } };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  const signOut = async () => { leaveSupport(); await api('POST', '/auth/logout').catch(() => {}); await forget(me.user.id); router.replace('/login'); };

  const [small, setSmall] = useState(false);
  useEffect(() => { setSmall(localStorage.getItem('sidebar') === 'small'); }, []);
  const resize = (v: boolean) => { setSmall(v); localStorage.setItem('sidebar', v ? 'small' : 'full'); };
  const newPath = (key: string, path: string) => (IN_DIALOG.has(key) ? `${path}?new=1` : `${path}/new`);
  const quick = QUICK.map(([name, keys]) => [name, keys.flatMap((k) => me.pages.filter((p) => p.key === k && me.can(`${k}:create`)))] as const).filter(([, list]) => list.length);
  // Van salesmen and others without sales or stock get their own two groups instead.
  const drives = me.can('van_sales:create') && !me.can('users:view');
  const tabs = [...(drives ? ['van'] : []), 'sales', 'inventory', ...(drives ? [] : ['van']), 'crm', 'purchases', 'accounts', 'reports'].flatMap((k) => groups.filter((g) => g.key === k)).slice(0, 2);
  const itemClass = (on: boolean) => cx('flex items-center rounded-md', on ? 'bg-brand font-medium text-white' : 'hover:bg-line/70');

  return (
    <div className="flex h-dvh">
      <aside className={cx('flex flex-col border-e border-line bg-side max-md:hidden print:hidden', small ? 'w-15' : 'w-64')}>
        <div className="flex h-13 shrink-0 items-center gap-2.5 px-4">
          {me.branding.logo_url ? <img src={me.branding.logo_url} alt="" className="size-7 rounded object-contain" /> : <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded bg-brand font-bold text-white">{me.branding.product_name[0]}</span>}
          <span className={cx('truncate text-[15px] font-semibold', small && 'hidden')}>{me.branding.product_name}</span>
        </div>
        <nav aria-label="Main" className="flex-1 overflow-y-auto px-2 py-2">
          {groups.map((g) => {
            const Icon = ICONS[g.key] ?? MessageSquare;
            const isOpen = open === g.key;
            return (
              <div key={g.key} className="mb-0.5">
                <button aria-expanded={isOpen} title={small ? t(g.name) : undefined} onClick={() => { if (small) { resize(false); setOpen(g.key); } else setOpen(isOpen ? undefined : g.key); }} className={cx('flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.75 hover:bg-line/70', current === g.key && (small ? 'bg-line/70' : 'font-semibold'))}>
                  <ChevronRight size={13} className={cx('shrink-0 text-muted transition-transform rtl:rotate-180', isOpen && 'rotate-90 rtl:rotate-90', small && 'hidden')} /><Icon size={16} className={cx('shrink-0', current === g.key ? 'text-brand' : 'text-muted')} /><span className={cx(small && 'hidden')}>{t(g.name)}</span>
                </button>
                {isOpen && <ul className={cx('mt-0.5 mb-1.5 space-y-px', small && 'hidden')}>{g.items.map((i) => { const on = path === i.path || path.startsWith(`${i.path}/`); const add = ONE[i.key] && me.can(`${i.key}:create`); return (
                  <li key={i.key} className={cx('group/item', itemClass(on))}><Link href={i.path} aria-current={on ? 'page' : undefined} className="min-w-0 flex-1 truncate py-1.5 ps-11.5">{t(i.name)}</Link>
                    {add && <Link href={newPath(i.key, i.path)} aria-label={`New ${ONE[i.key]!.toLowerCase()}`} title={`New ${ONE[i.key]!.toLowerCase()}`} className={cx('me-1.5 rounded p-0.5', on ? 'hover:bg-white/20' : 'text-brand opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100')}><Plus size={14} /></Link>}</li>); })}</ul>}
              </div>
            );
          })}
        </nav>
        <button aria-label={small ? 'Widen the menu' : 'Narrow the menu'} onClick={() => resize(!small)} className="h-9 shrink-0 place-items-center border-t border-line text-muted hover:bg-line/70 grid">{small ? <ChevronRight size={16} className="rtl:rotate-180" /> : <ChevronLeft size={16} className="rtl:rotate-180" />}</button>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-13 shrink-0 items-center gap-2 border-b border-line bg-side px-3 md:px-4 print:hidden">
          <Suspense><TopSearch /></Suspense>
          <span className="ms-auto" />
          <span className="max-w-48 truncate max-md:hidden">{me.company?.name ?? t('Platform')}</span>
          {!!quick.length && <details className="menu relative max-md:hidden" onClick={(e) => { if ((e.target as HTMLElement).closest('a')) e.currentTarget.open = false; }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
            <summary aria-label={t('Create new')} title={t('Create new')} className="mx-1.5 grid size-7.5 place-items-center rounded-md bg-brand text-white hover:bg-brand-dark"><Plus size={18} /></summary>
            <div className="absolute end-0 z-40 mt-2 flex w-max max-w-[92vw] flex-wrap gap-x-8 gap-y-4 rounded-md border border-line bg-white p-5 shadow-lg">{quick.map(([name, list]) => <div key={name} className="min-w-32"><p className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">{t(name)}</p>{list.map((p) => <Link key={p.key} href={newPath(p.key, p.path)} className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-brand hover:text-white"><Plus size={13} />{t(ONE[p.key]!)}</Link>)}</div>)}</div>
          </details>}
          {me.company && <Bell />}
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
        {me.support && <Notice><span className="me-auto">{t('Support view: you see this company as it is, but cannot change anything.')}</span><Button onClick={() => { leaveSupport(); location.assign('/platform/companies'); }}>{t('Leave')}</Button></Notice>}
        {me.company?.plan_ends_on && !me.support && <Notice><span>{t(me.company.plan_ends_on.slice(0, 10) < me.today ? 'Your plan ended on' : 'Your plan ends on')} <b>{me.date(`${me.company.plan_ends_on.slice(0, 10)}T12:00:00Z`)}</b>. {t('Contact us to renew it.')} {me.branding.support_email && <a dir="ltr" className="underline" href={`mailto:${me.branding.support_email}`}>{me.branding.support_email}</a>}</span></Notice>}
        <main className="flex-1 overflow-y-auto">{children}</main>
        <nav aria-label={t('Main')} className="flex shrink-0 border-t border-line bg-white pb-[env(safe-area-inset-bottom)] md:hidden print:hidden">
          {me.platform ? <>{PLATFORM.items.filter((i) => PLATFORM_ICONS[i.key]).map((i) => <Tab key={i.key} icon={PLATFORM_ICONS[i.key]!} label={t(i.name)} on={path.startsWith(i.path)} href={i.path} />)}<Tab icon={Menu} label={t('Menu')} on={path.startsWith('/platform/') && !PLATFORM.items.some((i) => PLATFORM_ICONS[i.key] && path.startsWith(i.path))} onClick={() => setSheet('menu')} /></> : <>
            <Tab icon={Home} label={t('Home')} on={path.startsWith('/dashboard') && !sheet} href="/dashboard" />
            {tabs[0] && <Tab icon={ICONS[tabs[0].key]!} label={t(tabs[0].name)} on={current === tabs[0].key} onClick={() => setSheet(tabs[0]!.key)} />}
            {!!quick.length && <button aria-label={t('Create new')} onClick={() => setSheet('new')} className="grid flex-1 place-items-center"><span className="grid size-11 place-items-center rounded-full bg-brand text-white"><Plus size={22} /></span></button>}
            {tabs[1] && <Tab icon={ICONS[tabs[1].key]!} label={t(tabs[1].name)} on={current === tabs[1].key} onClick={() => setSheet(tabs[1]!.key)} />}
            <Tab icon={Menu} label={t('Menu')} on={!!current && current !== 'home' && !tabs.some((g) => g.key === current)} onClick={() => setSheet('menu')} /></>}
        </nav>
      </div>
      {sheet && <Sheet title={sheet === 'new' ? t('Create new') : sheet === 'menu' ? t('Menu') : t(groups.find((g) => g.key === sheet)?.name ?? '')} onClose={() => setSheet(null)}>
        {sheet === 'new' ? quick.map(([name, list]) => <SheetGroup key={name} name={t(name)}>{list.map((p) => <SheetLink key={p.key} href={newPath(p.key, p.path)} onClick={() => setSheet(null)}><Plus size={15} className="text-brand" />{t(ONE[p.key]!)}</SheetLink>)}</SheetGroup>)
          : groups.filter((g) => sheet === 'menu' || g.key === sheet).map((g) => <SheetGroup key={g.key} name={sheet === 'menu' ? t(g.name) : undefined}>{g.items.map((i) => <SheetLink key={i.key} href={i.path} on={path === i.path || path.startsWith(`${i.path}/`)} onClick={() => setSheet(null)}>{t(i.name)}</SheetLink>)}</SheetGroup>)}
      </Sheet>}
      <AskBubble />
      {finder && <Finder onClose={() => setFinder(false)} pages={me.platform ? PLATFORM.items : me.pages} />}
    </div>
  );
}

const Notice = ({ children }: { children: React.ReactNode }) => <div role="status" className="flex shrink-0 items-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-amber-900 print:hidden">{children}</div>;

function Tab({ icon: Icon, label, on, href, onClick }: { icon: LucideIcon; label: string; on: boolean; href?: string; onClick?: () => void }) {
  const className = cx('flex min-w-0 flex-1 flex-col items-center gap-0.5 px-1 pt-2 pb-1.5 text-[11px]', on ? 'font-medium text-brand' : 'text-muted');
  const body = <><Icon size={21} /><span className="max-w-full truncate">{label}</span></>;
  return href ? <Link href={href} aria-current={on ? 'page' : undefined} className={className}>{body}</Link> : <button aria-haspopup="dialog" onClick={onClick} className={className}>{body}</button>;
}
const SheetGroup = ({ name, children }: { name?: string; children: React.ReactNode }) => <section className="mb-4 last:mb-0">{name && <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">{name}</h3>}<div className="grid grid-cols-2 gap-2">{children}</div></section>;
const SheetLink = ({ on, ...p }: React.ComponentProps<typeof Link> & { on?: boolean }) => <Link {...p} aria-current={on ? 'page' : undefined} className={cx('flex min-h-11 items-center gap-2 rounded-md border px-3 py-2', on ? 'border-brand bg-brand-soft font-medium' : 'border-line')} />;

/** Searches one list at a time: the one on screen, or another chosen from the arrow. Pressing / jumps here. */
function TopSearch() {
  const me = useMe();
  const { t } = me;
  const router = useRouter();
  const address = usePathname();
  const path = PART_OF[`/${address.split('/')[1]}`] ?? address;
  const lists = me.pages.filter((p) => SEARCHABLE.includes(p.key));
  const here = lists.find((p) => path === p.path || path.startsWith(`${p.path}/`));
  const [key, setKey] = useState(here?.key ?? (lists.find((p) => p.key === 'customers') ?? lists[0])?.key);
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
    <form role="search" className="flex h-8.5 w-full min-w-0 max-w-sm items-center rounded-md border border-control bg-white focus-within:border-brand focus-within:ring-3 focus-within:ring-brand/15" onSubmit={(e) => { e.preventDefault(); router.push(`${here && here.key === list.key ? `/${address.split('/')[1]}` : list.path}${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`); }}>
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
