'use client';
import { ArrowLeft, SquarePen, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from '../me';
import { Button, Confirm, cx, Empty, ErrorNote, Input, Loading, Pager, useDebounced, useLoad } from '../ui';
import { Talk, useAsk } from './ask';

export function AskPage() {
  const ask = useAsk();
  const { t, date } = useMe();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState(false);
  const [remove, setRemove] = useState<{ id: string; title: string } | null>(null);
  const words = useDebounced(q.trim());
  const { data, error, reload } = useLoad<{ total: number; rows: { id: string; title: string; updated_at: string }[] }>(`/ai/chats?page=${page}${words ? `&q=${encodeURIComponent(words)}` : ''}`);
  const version = ask?.version;
  useEffect(() => { void reload(); }, [version, reload]);
  useEffect(() => setPage(1), [words]);
  if (!ask) return <Loading />;
  const open = (id: string | null) => { ask.show(id); setList(false); };
  return <div className="flex h-full">
    <aside aria-label="Your chats" className={cx('w-full shrink-0 flex-col border-e border-line lg:flex lg:w-76', list ? 'flex' : 'hidden')}>
      <div className="flex h-15 shrink-0 items-center gap-2 border-b border-line px-4"><h1 className="me-auto text-[15px] font-semibold">{t('Ask')}</h1><Button variant="primary" className="px-2" aria-label="New chat" title="New chat" onClick={() => open(null)}><SquarePen size={16} /></Button></div>
      <div className="border-b border-line p-3"><Input type="search" aria-label="Search your chats" placeholder="Search your chats" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title={words ? 'Nothing found' : 'No chats yet'} /> : <ul className="flex-1 divide-y divide-line overflow-y-auto">{data.rows.map((c) => <li key={c.id} className={cx('group flex items-center', c.id === ask.chat ? 'bg-line/60' : 'hover:bg-side')}><button aria-current={c.id === ask.chat || undefined} onClick={() => open(c.id)} className="min-w-0 flex-1 px-4 py-3 text-start"><span dir="auto" className="block truncate font-medium">{c.title}</span><span className="block text-xs text-muted">{date(c.updated_at, true)}</span></button><Button variant="quiet" className="me-2 lg:opacity-0 lg:group-hover:opacity-100 lg:focus-visible:opacity-100" aria-label={`Delete ${c.title}`} onClick={() => setRemove(c)}><Trash2 size={15} /></Button></li>)}</ul>}
      {data && <Pager t={t} page={page} size={25} total={data.total} onPage={setPage} />}
    </aside>
    <section aria-label={ask.title || 'New chat'} className={cx('min-w-0 flex-1 flex-col lg:flex', list ? 'hidden' : 'flex')}>
      <header className="flex h-15 shrink-0 items-center gap-2 border-b border-line px-4"><Button variant="quiet" className="lg:hidden" onClick={() => setList(true)}><ArrowLeft size={17} className="rtl:rotate-180" />Your chats</Button><h2 dir="auto" className="me-auto truncate text-base font-semibold max-lg:text-end">{ask.title || 'New chat'}</h2><Button variant="quiet" className="lg:hidden" aria-label="New chat" onClick={() => open(null)}><SquarePen size={17} /></Button></header>
      {error && data && <div className="p-3"><ErrorNote error={error} /></div>}
      <Talk wide />
    </section>
    {remove && <Confirm t={t} danger title="Delete this chat?" action={t('Delete')} onClose={() => setRemove(null)} onConfirm={async () => { await api('DELETE', `/ai/chats/${remove.id}`); if (ask.chat === remove.id) ask.show(null); await reload(); }}>“{remove.title}” is deleted. What was made in it stays.</Confirm>}
  </div>;
}
