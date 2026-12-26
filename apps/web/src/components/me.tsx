'use client';
import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { locale, speak } from '@/lib/arabic';
import { translate } from '@/lib/i18n';
import { Button, ErrorNote, Spinner } from './ui';

export interface NavItem { key: string; name: string; path: string; phase: number }
export interface Link { key: string; label: string; kind: 'button' | 'tab' | 'card' | 'agent'; module: string }
export interface Me {
  user: { id: string; name: string; email: string; language: 'en' | 'ar'; is_platform_admin: boolean; is_owner: boolean; must_change_password: boolean };
  branding: { product_name: string; logo_url: string | null; primary_color: string; support_email: string | null };
  /** The platform's support is looking at a company that allowed it. Nothing can be changed. */
  support: boolean;
  company: { id: string; name: string; logo_url: string | null; timezone: string; paper_size: string; currency: { code: string; symbol: string; decimals: number }; /** Told to the owner when the paid time ends soon or is over. */ plan_ends_on: string | null } | null;
  sidebar: { key: string; name: string; items: NavItem[] }[];
  pages: NavItem[];
  /** Everything that is switched on, also when this person may not open it. */
  modules: string[];
  permissions: string[];
  can_see_cost?: boolean;
  links: Record<string, Link[]>;
}
interface Value extends Me {
  /** Signed in to run the platform, not to look at a company. */
  platform: boolean;
  reload: () => Promise<void>;
  can: (permission: string) => boolean;
  t: (s: string) => string;
  money: (v: string | number | null | undefined, code?: boolean, /** Another currency than the company's. */ currency?: string | null) => string;
  /** Today's date where the company is, not where this device is. */
  today: string;
  date: (d: string | Date | null | undefined, time?: boolean) => string;
  /** Hours and minutes where the company is. */
  clock: (d: string) => string;
}
const Context = createContext<Value | null>(null);
export const useMe = () => {
  const v = useContext(Context);
  if (!v) throw new Error('useMe outside MeProvider');
  return v;
};

export function MeProvider({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const router = useRouter();
  const reload = useCallback(async () => {
    try {
      const next = await api<Me>('GET', '/auth/me');
      if (next.user.must_change_password) return router.replace('/change-password');
      await speak(next.user.language);
      setMe((old) => { if (old && old.user.language !== next.user.language) location.reload(); return next; });
      setError(null);
    } catch (e) { setError(e as ApiError); }
  }, [router]);
  useEffect(() => { void reload(); }, [reload]);

  useEffect(() => {
    if (!me) return;
    const html = document.documentElement;
    localStorage.setItem('language', me.user.language); // the sign-in page speaks the same language next time
    html.lang = me.user.language;
    html.dir = me.user.language === 'ar' ? 'rtl' : 'ltr';
    html.style.setProperty('--brand', me.branding.primary_color);
    document.title = me.branding.product_name;
  }, [me]);

  const value = useMemo<Value | null>(() => {
    if (!me) return null;
    const allowed = new Set(me.permissions);
    const zone = me.company?.timezone;
    /** Keeps amounts and dates in order inside Arabic text. */
    const whole = (s: string, way = '\u2066') => (me.user.language === 'ar' ? `${way}${s}\u2069` : s);
    const { decimals = 2, code = '' } = me.company?.currency ?? {};
    return {
      ...me, reload, platform: me.user.is_platform_admin && !me.support, can: (p) => allowed.has(p), t: (s) => translate(me.user.language, s),
      today: new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date()),
      money: (v, withCode, currency) => {
        if (v == null) return '–';
        const digits = currency && currency !== code ? new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits : decimals;
        return whole(`${(Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}${withCode ? ` ${currency || code}` : ''}`);
      },
      clock: (d) => whole(new Intl.DateTimeFormat('en-GB', { timeStyle: 'short', timeZone: zone }).format(new Date(d))),
      date: (d, time) => d ? whole(new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric', ...(time && { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), timeZone: zone }).format(new Date(d)), '\u2067') : '–',
    };
  }, [me, reload]);

  if (error && !me) return <div className="mx-auto mt-32 max-w-sm px-4"><ErrorNote error={error} /></div>;
  if (!value) return <div className="grid h-dvh place-items-center"><Spinner /></div>;
  if (!value.company && !value.user.is_platform_admin) return <div className="mx-auto mt-32 max-w-sm space-y-4 px-4 text-center"><p className="text-base font-medium">{value.t('Your company’s account is paused')}</p><p className="text-muted">{value.t('Nothing is lost. Contact us to open it again.')} {value.branding.support_email && <a dir="ltr" className="text-brand" href={`mailto:${value.branding.support_email}`}>{value.branding.support_email}</a>}</p><Button onClick={async () => { await api('POST', '/auth/logout').catch(() => {}); router.replace('/login'); }}>{value.t('Sign out')}</Button></div>;
  // Pages printed straight from the browser use the company's paper too.
  return <Context value={value}><style>{`@page { size: ${value.company?.paper_size ?? 'A4'}; margin: 12mm }`}</style>{children}</Context>;
}
