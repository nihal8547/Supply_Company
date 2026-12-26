'use client';
import { Check, Eye, EyeOff, FileText, Globe, ReceiptText, Truck, Wallet } from 'lucide-react';
import { useEffect, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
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
    <main className="flex min-h-dvh flex-col bg-(--panel) lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:bg-white after:hidden!" style={{ '--panel': 'color-mix(in srgb, var(--color-brand) 58%, #04110f)' } as CSSProperties}>
      <section className="relative isolate flex flex-col overflow-hidden px-6 pt-7 pb-14 text-white lg:bg-(--panel) lg:p-12 xl:px-16">
        <Box />
        <div className="flex h-10 min-w-0 items-center gap-3">{brand && <>{brand.logo_url ? <img src={brand.logo_url} alt="" className="size-10 rounded-lg bg-white object-contain p-0.5" /> : <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-lg bg-white text-xl font-bold text-brand-dark">{brand.product_name[0]}</span>}<span className="truncate text-[18px] font-semibold">{brand.product_name}</span></>}</div>
        <div className="mt-6 lg:my-auto lg:py-10">
          <p className="max-w-[17em] text-[22px] leading-tight font-semibold text-balance lg:text-[34px]">{t('Your whole supply business, in one place')}</p>
          <ol className="mt-10 hidden lg:block">{STEPS.map(([Icon, what, state], i) => (
            <li key={what} className="relative w-[290px] pb-4 last:pb-0" style={{ marginInlineStart: i * 34 }}>
              {i > 0 && <span aria-hidden className="absolute -start-[17px] -top-4 h-[45px] w-[17px] rounded-es-lg border-s-2 border-b-2 border-white/35" />}
              <div className="flex items-center gap-3 rounded-lg bg-white px-3.5 py-3 text-ink shadow-lg shadow-black/15">
                <span className="grid size-9 shrink-0 place-items-center rounded-md bg-brand-soft text-brand-dark"><Icon size={19} /></span>
                <span className="min-w-0 flex-1 text-[14px] leading-snug"><b className="block font-semibold">{t(what)}</b><span className="text-[13px] text-muted">{t(state)}</span></span>
                <Check size={17} strokeWidth={2.75} className="text-brand" aria-hidden />
              </div>
            </li>))}</ol>
        </div>
      </section>
      <section className="relative -mt-7 flex flex-1 flex-col rounded-t-3xl bg-white px-6 pt-8 pb-6 lg:mt-0 lg:rounded-none lg:p-12">
        {/* The fields are larger here than in the app. */}
        <div className="mx-auto w-full max-w-[380px] space-y-6 text-[14px] text-pretty lg:my-auto [&_.bg-brand]:h-11 [&_.bg-brand]:w-full [&_.bg-brand]:text-[15px] [&_form]:max-w-none [&_input]:h-11 [&_input]:px-3 [&_input]:text-[15px]"><h1 className="text-[26px] leading-tight font-semibold">{t(title)}</h1>{children({ t, brand })}</div>
        <p className="mt-auto pt-8 text-center lg:absolute lg:end-8 lg:top-8 lg:mt-0 lg:pt-0"><button type="button" lang={other} className="inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-[14px] text-muted hover:bg-side hover:text-ink" onClick={() => { localStorage.setItem('language', other); setLang(other); }}><Globe size={16} aria-hidden />{other === 'ar' ? 'العربية' : 'English'}</button></p>
      </section>
    </main>
  );
}

/** How a sale goes through the software. */
const STEPS = [[FileText, 'Quotation', 'Approved'], [Truck, 'Delivery Note', 'Signed by the customer'], [ReceiptText, 'Invoice', 'Sent'], [Wallet, 'Payment', 'Checked and received']] as const;

/** The carton of the app icon, large and faint behind the words. */
const Box = () => <svg aria-hidden viewBox="112 96 288 320" className="absolute -end-24 -top-28 -z-10 w-72 text-white/8 lg:-end-40 lg:top-auto lg:-bottom-40 lg:w-[560px]" fill="none" stroke="currentColor" strokeWidth="14" strokeLinejoin="round"><path d="M256 112 384 176v160l-128 64-128-64V176zM128 176l128 64 128-64M256 240v160M192 144l128 64v52" /></svg>;

/** A password that can be looked at before it is sent. */
export function PasswordInput({ className, t = (s) => s, ...p }: Omit<ComponentProps<'input'>, 'type'> & { t?: T }) {
  const [shown, setShown] = useState(false);
  const label = t(shown ? 'Hide password' : 'Show password');
  return <div className="relative"><Input {...p} dir="ltr" type={shown ? 'text' : 'password'} autoCapitalize="none" spellCheck={false} className={cx('pe-10! rtl:ps-10! rtl:pe-3!', className)} /><button type="button" aria-label={label} title={label} aria-pressed={shown} onClick={() => setShown(!shown)} className="absolute inset-y-0 end-0 grid w-9.5 place-items-center text-muted hover:text-ink">{shown ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>;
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
