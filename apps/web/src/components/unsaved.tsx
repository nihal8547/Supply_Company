'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { work } from '@/lib/api';
import { useMe } from './me';
import { Button, Dialog } from './ui';

/** Around a form page: asks before typed work is lost by a link, the Back button, or closing the window. */
export function Unsaved({ children, className }: { children: ReactNode; className?: string }) {
  const { t } = useMe();
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const [leave, setLeave] = useState<{ go: () => void; stay?: () => void } | null>(null);
  const stay = () => { leave?.stay?.(); setLeave(null); };
  useEffect(() => {
    const el = box.current!;
    // The Back button cannot be stopped. So the page stands twice in the history once something is typed: Back then lands on the same page, which asks.
    const again = () => history.pushState(history.state, '', location.href);
    let doubled = false;
    const typed = (e: Event) => { if (!(e.target as HTMLElement).closest('form')) return; work.unsaved = true; if (!doubled) { doubled = true; again(); } };
    const link = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest?.('a');
      if (!work.unsaved || !a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || a.target === '_blank' || a.hasAttribute('download') || a.origin !== location.origin || a.pathname.startsWith('/api/')) return;
      e.preventDefault(); e.stopPropagation();
      setLeave({ go: () => router.push(a.pathname + a.search) });
    };
    const back = () => {
      if (!doubled) return;
      doubled = false;
      if (!work.unsaved) { router.back(); return; }
      setLeave({ go: () => router.back(), stay: () => { doubled = true; again(); } });
    };
    const close = (e: BeforeUnloadEvent) => { if (work.unsaved) e.preventDefault(); };
    el.addEventListener('input', typed); el.addEventListener('change', typed);
    document.addEventListener('click', link, true); window.addEventListener('popstate', back); window.addEventListener('beforeunload', close);
    return () => {
      work.unsaved = false;
      el.removeEventListener('input', typed); el.removeEventListener('change', typed);
      document.removeEventListener('click', link, true); window.removeEventListener('popstate', back); window.removeEventListener('beforeunload', close);
    };
  }, [router]);
  return <div ref={box} className={className}>{children}
    {leave && <Dialog title="Leave without saving?" onClose={stay}><p className="mb-4 text-muted">What you changed on this page is not saved.</p><div className="flex justify-end gap-2"><Button onClick={stay}>Stay here</Button><Button variant="danger" onClick={() => { work.unsaved = false; const { go } = leave; setLeave(null); go(); }}>{t('Leave')}</Button></div></Dialog>}
  </div>;
}
