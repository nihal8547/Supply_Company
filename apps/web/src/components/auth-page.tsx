'use client';
import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { translate } from '@/lib/i18n';
import { cx, Input } from './ui';

export interface Brand { product_name: string; logo_url: string | null; primary_color: string; support_email: string | null; can_reset: boolean }
type T = (s: string) => string;

/** The pages before signing in: the product's own name, logo and colour, in the language chosen on this device. */
export function AuthPage({ title, children }: { title: string; children: (p: { t: T; brand: Brand | null }) => ReactNode }) {
  const [brand, setBrand] = useState<Brand | null>(null);
  const [lang, setLang] = useState<'en' | 'ar'>('en');
  useEffect(() => {
    api<Brand>('GET', '/auth/branding').then(setBrand, () => {}); // signing in works without it
    setLang((localStorage.getItem('language') ?? navigator.language).startsWith('ar') ? 'ar' : 'en');
  }, []);
  const t: T = (s) => translate(lang, s);
  useEffect(() => {
    const html = document.documentElement;
    html.lang = lang; html.dir = lang === 'ar' ? 'rtl' : 'ltr';
    if (brand) { html.style.setProperty('--brand', brand.primary_color); document.title = `${translate(lang, title)} · ${brand.product_name}`; }
  }, [brand, lang, title]);
  const other = lang === 'ar' ? 'en' : 'ar';
  return (
    <main className="grid min-h-dvh place-items-center bg-side px-4 py-8">
      <div className="w-full max-w-sm">
        <div className="mb-5 flex h-9 items-center justify-center gap-2.5">{brand && <>{brand.logo_url ? <img src={brand.logo_url} alt="" className="size-9 rounded object-contain" /> : <span aria-hidden className="grid size-9 place-items-center rounded bg-brand text-lg font-bold text-white">{brand.product_name[0]}</span>}<span className="truncate text-lg font-semibold">{brand.product_name}</span></>}</div>
        <div className="space-y-5 rounded-lg border border-line bg-white p-7"><h1 className="text-xl font-semibold">{t(title)}</h1>{children({ t, brand })}</div>
        <p className="mt-4 text-center"><button type="button" lang={other} className="rounded px-2 py-1 text-muted hover:text-ink" onClick={() => { localStorage.setItem('language', other); setLang(other); }}>{other === 'ar' ? 'العربية' : 'English'}</button></p>
      </div>
    </main>
  );
}

/** A password that can be looked at before it is sent. */
export function PasswordInput({ className, t = (s) => s, ...p }: Omit<ComponentProps<'input'>, 'type'> & { t?: T }) {
  const [shown, setShown] = useState(false);
  const label = t(shown ? 'Hide password' : 'Show password');
  return <div className="relative"><Input {...p} dir="ltr" type={shown ? 'text' : 'password'} autoCapitalize="none" spellCheck={false} className={cx('pe-10 rtl:ps-10 rtl:pe-2.5', className)} /><button type="button" aria-label={label} title={label} aria-pressed={shown} onClick={() => setShown(!shown)} className="absolute inset-y-0 end-0 grid w-9.5 place-items-center text-muted hover:text-ink">{shown ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>;
}

/** Where to go after signing in. Only a page of this site: an address that leads elsewhere is ignored. */
export function after(search: string) {
  const next = new URLSearchParams(search).get('next') ?? '';
  try {
    const to = new URL(next, location.origin);
    if (next.startsWith('/') && to.origin === location.origin && !/^\/(login|forgot-password|reset-password|change-password|api)(\/|$)/.test(to.pathname)) return to.pathname + to.search;
  } catch { /* not an address */ }
  return '/dashboard';
}
