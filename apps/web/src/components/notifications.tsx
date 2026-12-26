'use client';
import { Bell as Icon, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { say } from '@/lib/arabic';
import { useMe } from './me';
import { Button, cx } from './ui';

interface Notice { id: string; kind: string; title: string; body: string | null; link: string | null; read_at: string | null; created_at: string }

/** The bell in the top bar. What comes in while the page is open also shows for a few seconds in the corner. */
export function Bell() {
  const { t, date } = useMe();
  const router = useRouter();
  const [data, setData] = useState<{ unread: number; rows: Notice[] } | null>(null);
  const [fresh, setFresh] = useState<Notice[]>([]);
  const seen = useRef<Set<string> | null>(null);
  const box = useRef<HTMLDetailsElement>(null);
  const load = useCallback(async () => {
    const d = await api<{ unread: number; rows: Notice[] }>('GET', '/notifications').catch(() => null);
    if (!d) return;
    const news = seen.current ? d.rows.filter((n) => !n.read_at && !seen.current!.has(n.id)) : [];
    seen.current = new Set([...(seen.current ?? []), ...d.rows.map((n) => n.id)]);
    setData(d);
    if (news.length) setFresh((x) => [...news, ...x].slice(0, 3));
  }, []);
  useEffect(() => {
    void load();
    const look = () => { if (!document.hidden) void load(); };
    const h = setInterval(look, 20_000);
    document.addEventListener('visibilitychange', look);
    addEventListener('notices', look); // a page read what a notice was about
    return () => { clearInterval(h); removeEventListener('notices', look); document.removeEventListener('visibilitychange', look); };
  }, [load]);
  useEffect(() => { if (!fresh.length) return; const h = setTimeout(() => setFresh([]), 8_000); return () => clearTimeout(h); }, [fresh]);
  const read = async (ids?: string[]) => { await api('POST', '/notifications/read', ids ? { ids } : {}).catch(() => {}); await load(); };
  const open = (n: Notice) => { if (box.current) box.current.open = false; setFresh((x) => x.filter((o) => o.id !== n.id)); if (!n.read_at) void read([n.id]); if (n.link) router.push(n.link); };
  const unread = data?.unread ?? 0;
  return <>
    <details ref={box} className="menu relative shrink-0" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
      <summary aria-label={unread ? `${t('Notifications')}, ${unread} new` : t('Notifications')} title={t('Notifications')} className="relative rounded-md p-1.5 text-muted hover:bg-line/70 hover:text-ink"><Icon size={18} />{!!unread && <span aria-hidden className="absolute -end-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-red-600 px-1 text-[10px] font-semibold text-white">{unread > 99 ? '99+' : unread}</span>}</summary>
      <div className="absolute end-0 z-40 mt-2 w-88 max-w-[92vw] rounded-md border border-line bg-white shadow-lg max-md:fixed max-md:inset-x-3 max-md:top-14 max-md:w-auto">
        <div className="flex items-center border-b border-line px-4 py-2"><b className="me-auto font-semibold">{t('Notifications')}</b>{!!unread && <Button variant="quiet" onClick={() => void read()}>Mark all as read</Button>}</div>
        {data?.rows.length ? <ul className="max-h-96 divide-y divide-line overflow-y-auto">{data.rows.map((n) => <li key={n.id}><button onClick={() => open(n)} className={cx('block w-full px-4 py-2.5 text-start hover:bg-side', !n.read_at && 'bg-brand-soft/60')}><span dir="auto" className={cx('block', !n.read_at && 'font-medium')}>{say(n.title)}</span>{n.body && <span dir="auto" className="block truncate text-[13px] text-muted">{n.kind === 'message_in' ? n.body : say(n.body)}</span>}<span className="block text-xs text-muted">{date(n.created_at, true)}</span></button></li>)}</ul> : <p className="px-4 py-8 text-center text-muted">Nothing new</p>}
      </div>
    </details>
    <div aria-live="polite" className="pointer-events-none fixed end-4 bottom-22 z-50 w-80 max-w-[calc(100vw-2rem)] space-y-2 max-md:bottom-38 print:hidden">{fresh.map((n) => <div key={n.id} className="pointer-events-auto flex items-start gap-2 rounded-md border border-line bg-white py-2.5 ps-4 pe-2 shadow-lg"><button onClick={() => open(n)} className="min-w-0 flex-1 text-start"><span dir="auto" className="block font-medium">{say(n.title)}</span>{n.body && <span dir="auto" className="block truncate text-[13px] text-muted">{n.kind === 'message_in' ? n.body : say(n.body)}</span>}</button><Button variant="quiet" className="-my-1 px-1.5" aria-label={t('Close')} onClick={() => setFresh((x) => x.filter((o) => o.id !== n.id))}><X size={15} /></Button></div>)}</div>
  </>;
}
