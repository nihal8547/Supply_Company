'use client';
import { ArrowUpRight, Check, FileText, LoaderCircle, Maximize2, MessageCircle, Mic, Paperclip, SendHorizontal, Sparkles, Square, SquarePen, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useMe } from '../me';
import { Button, cx, ErrorNote, Spinner, useLoad } from '../ui';
import { Answer } from './answer';
import { base64, LANGUAGES, useVoice } from './voice';

interface Action { id: string; title: string | null; link: string | null; status: string; reasoning?: string | null }
interface Turn { id: string; question: string; files: string[]; answer: string | null; error: string | null; running?: boolean; actions: Action[]; /** What it is doing right now. */ step?: string }
interface State { ask: boolean; voice: boolean; ready: boolean; reason: string | null }
interface Upload { name: string; mime: string; data: string }
interface Value { state: State; chat: string | null; title: string; turns: Turn[] | null; busy: boolean; error: string; /** Counts up when the list of chats changed. */ version: number; send: (text: string, files: Upload[]) => Promise<boolean>; decide: (id: string, accept: boolean) => Promise<void>; show: (chat: string | null) => void; shown: boolean; setShown: (v: boolean) => void }
const Context = createContext<Value | null>(null);
export const useAsk = () => useContext(Context);

const STEPS: Record<string, string> = { list_records: 'Looking through the records', open_record: 'Reading a record', report: 'Working out the report', find_items: 'Looking for the items', create_sales_document: 'Preparing the document', change_sales_document: 'Changing the document', submit_for_approval: 'Handing it in for approval', create_customer: 'Adding the customer', create_enquiry: 'Noting the enquiry', create_task: 'Adding the task', plan_follow_up: 'Planning the follow-up', create_purchase_order: 'Preparing the purchase order', create_bill: 'Preparing the bill', record_expense: 'Preparing the expense', expense_choices: 'Looking at the expense accounts' };

/** Keeps the talk with the AI alive while the person moves between pages. */
export function AskProvider({ children }: { children: React.ReactNode }) {
  const me = useMe();
  const path = usePathname();
  const { data: state, reload } = useLoad<State>(me.company && me.can('ask:view') ? '/ai/state' : null);
  const [chat, setChat] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [turns, setTurns] = useState<Turn[] | null>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [shown, setShown] = useState(false);
  const [made, setMade] = useState<Action[]>([]);
  /** Goes up when another chat is opened, so that a late answer is not written into it. */
  const round = useRef(0);

  const show = useCallback((id: string | null) => {
    const mine = ++round.current;
    setChat(id); setTitle(''); setError(''); setBusy(false); setTurns(id ? null : []);
    if (!id) return;
    const load = async (): Promise<void> => {
      try {
        const c = await api<{ title: string; turns: Turn[] }>('GET', `/ai/chats/${id}`);
        if (round.current !== mine) return;
        setTitle(c.title); setTurns(c.turns);
        const working = !!c.turns.at(-1)?.running;
        setBusy(working);
        if (working) setTimeout(() => { if (round.current === mine) void load(); }, 2_500);
      } catch (e) { if (round.current === mine) { setError((e as Error).message); setTurns([]); } }
    };
    void load();
  }, []);

  const send = useCallback(async (text: string, files: Upload[]) => {
    const mine = round.current;
    const now = () => round.current === mine;
    const id = crypto.randomUUID();
    const patch = (f: (t: Turn) => Partial<Turn>) => { if (now()) setTurns((l) => (l ?? []).map((t) => (t.id === id ? { ...t, ...f(t) } : t))); };
    setBusy(true); setError('');
    setTurns((l) => [...(l ?? []), { id, question: text, files: files.map((f) => f.name), answer: null, error: null, running: true, actions: [] }]);
    let known = chat;
    let ended = false;
    try {
      const r = await fetch('/api/v1/ai/ask', { method: 'POST', headers: { 'x-requested-with': 'webbea', 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, files, page: /^\/[\w/-]{0,120}$/.test(path) ? path : undefined }) });
      if (!r.ok || !r.body) {
        const b = (await r.json().catch(() => ({}))) as { message?: string; fields?: { message: string }[] };
        if (r.status === 401) location.assign('/login');
        throw new ApiError(r.status, b.fields?.[0]?.message ?? b.message ?? 'The server did not answer properly. Try again.');
      }
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let rest = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (rest + value).split('\n');
        rest = lines.pop()!;
        for (const l of lines) {
          const e = JSON.parse(l) as { type: string; chat_id: string; title: string; text: string; tool: string; id: string; link: string; why: string | null; answer: string; message: string };
          if (e.type === 'start') { known = e.chat_id; if (now()) { setChat(e.chat_id); setTitle(e.title); } setVersion((v) => v + 1); }
          else if (e.type === 'text') patch((t) => ({ answer: (t.answer ?? '') + e.text, step: undefined }));
          // What it said before it went on looking was not the answer yet.
          else if (e.type === 'step') patch(() => ({ step: STEPS[e.tool] ?? 'Working', answer: null }));
          else if (e.type === 'made') { const a = { id: e.id, title: e.title, link: e.link, status: 'done' }; patch((t) => ({ actions: [...t.actions, a] })); setMade((x) => [a, ...x].slice(0, 3)); }
          else if (e.type === 'confirm') patch((t) => ({ actions: [...t.actions, { id: e.id, title: e.title, link: null, status: 'proposed', reasoning: e.why }] }));
          else if (e.type === 'done') { ended = true; patch(() => ({ answer: e.answer, running: false, step: undefined })); }
          else if (e.type === 'error') { ended = true; patch(() => ({ error: e.message, running: false, step: undefined })); }
        }
      }
      if (!ended) throw new ApiError(0, 'The connection was lost');
      return true;
    } catch (e) {
      if (!now()) return true;
      // The server goes on without us: once the question arrived, its answer can be picked up.
      if (known && known !== chat) { show(known); return true; }
      if (known && !(e instanceof ApiError && e.status >= 400)) { show(known); return true; }
      setTurns((l) => (l ?? []).filter((t) => t.id !== id));
      setError(e instanceof ApiError ? e.message : 'No connection. Check your internet and try again.');
      if (e instanceof ApiError && e.status === 409) void reload();
      return false;
    } finally { if (now()) setBusy(false); }
  }, [chat, path, show, reload]);

  const decide = useCallback(async (id: string, accept: boolean) => {
    setError('');
    try {
      const r = await api<{ title?: string; link?: string | null }>('POST', `/ai/actions/${id}`, { accept });
      setTurns((l) => (l ?? []).map((t) => ({ ...t, actions: t.actions.map((a) => (a.id === id ? { ...a, status: accept ? 'done' : 'dismissed', title: r.title ?? a.title, link: r.link ?? null } : a)) })));
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => setMade([]), [path]);
  useEffect(() => { if (!made.length) return; const h = setTimeout(() => setMade([]), 7_000); return () => clearTimeout(h); }, [made]);

  const value = useMemo(() => (state?.ask ? { state, chat, title, turns, busy, error, version, send, decide, show, shown, setShown } : null), [state, chat, title, turns, busy, error, version, send, decide, show, shown]);
  return <Context value={value}>{children}
    <div aria-live="polite" className="pointer-events-none fixed end-4 top-16 z-50 w-80 max-w-[calc(100vw-2rem)] space-y-2 print:hidden">{made.map((a) => <div key={a.id} className="pointer-events-auto flex items-center gap-2.5 rounded-md border border-line bg-white py-2 ps-3 pe-2 shadow-lg"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-emerald-50 text-emerald-700"><Check size={14} /></span><Link href={a.link ?? '#'} className="min-w-0 flex-1" onClick={() => setMade((x) => x.filter((o) => o.id !== a.id))}><span className="block text-xs text-muted">{a.title?.startsWith('Purchase') || a.link?.match(/^\/(quotations|sales-orders|invoices|delivery-notes|bills)/) ? 'Draft created' : 'Created'}</span><span dir="auto" className="block truncate font-medium">{a.title}</span></Link><Button variant="quiet" className="-my-1 px-1.5" aria-label={me.t('Close')} onClick={() => setMade((x) => x.filter((o) => o.id !== a.id))}><X size={15} /></Button></div>)}</div>
  </Context>;
}

/** The round button at the side of every page, and the chat that it opens. */
export function AskBubble() {
  const ask = useAsk();
  const { t } = useMe();
  const path = usePathname();
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const shown = !!ask?.shown && path !== '/ask';
  useEffect(() => { if (shown) panel.current?.querySelector('textarea')?.focus(); }, [shown]);
  if (!ask || path === '/ask') return null;
  const close = () => { ask.setShown(false); button.current?.focus(); };
  // A chat with a customer has its own Send button in the corner.
  const high = path.startsWith('/inbox/');
  return <>
    {shown && <div ref={panel} role="dialog" aria-label={t('Ask AI')} onKeyDown={(e) => { if (e.key === 'Escape') close(); }} className="fixed z-40 flex flex-col overflow-hidden bg-white shadow-2xl max-md:inset-0 max-md:z-50 md:end-5 md:bottom-22 md:h-[min(38rem,calc(100dvh-9rem))] md:w-100 md:rounded-xl md:border md:border-line print:hidden">
      <header className="flex h-13 shrink-0 items-center gap-1 bg-brand ps-4 pe-2 text-white"><Sparkles size={17} /><b dir="auto" className="ms-1.5 me-auto truncate font-semibold">{ask.title || t('Ask AI')}</b>
        <button aria-label="New chat" title="New chat" onClick={() => ask.show(null)} className="rounded-md p-2 hover:bg-white/15"><SquarePen size={16} /></button><Link href="/ask" aria-label="Open as a page" title="Open as a page" onClick={() => ask.setShown(false)} className="rounded-md p-2 hover:bg-white/15"><Maximize2 size={16} /></Link><button aria-label={t('Close')} onClick={close} className="rounded-md p-2 hover:bg-white/15"><X size={18} /></button></header>
      <Talk />
    </div>}
    <button ref={button} aria-label={t('Ask AI')} title={t('Ask AI')} aria-expanded={shown} onClick={() => ask.setShown(!shown)} className={cx('ask-button fixed end-4 z-30 grid size-13 place-items-center rounded-full bg-brand text-white shadow-lg transition-transform hover:scale-105 hover:bg-brand-dark md:end-5 print:hidden', high ? 'bottom-24 max-md:bottom-36' : 'bottom-5 max-md:bottom-[calc(5.25rem+env(safe-area-inset-bottom))]')}>
      {shown ? <X size={22} /> : <><MessageCircle size={27} /><Sparkles size={11} className="absolute" /></>}{ask.busy && !shown && <span aria-hidden className="absolute inset-0 animate-ping rounded-full border-2 border-brand" />}</button>
  </>;
}

/** The talk itself: used in the bubble and on the page Ask. */
export function Talk({ wide }: { wide?: boolean }) {
  const ask = useAsk()!;
  const { can } = useMe();
  const box = useRef<HTMLDivElement>(null);
  const low = useRef(true);
  const last = ask.turns?.at(-1);
  useLayoutEffect(() => { if (low.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [ask.turns]);
  const ideas = [can('quotations:create') && 'Make a quotation for a customer', can('sales_performance:view') && 'How are my sales this month?', can('invoices:view') && 'Who has not paid yet?', can('stock:view') && 'Which items run low?', can('expenses:create') && 'Note an expense'].filter((x): x is string => !!x).slice(0, 4);
  const input = useRef<(s: string) => void>(() => {});
  return <>
    <div ref={box} onScroll={(e) => { const x = e.currentTarget; low.current = x.scrollHeight - x.scrollTop - x.clientHeight < 60; }} className="flex-1 overflow-y-auto bg-side/60"><div className={cx('space-y-4 px-4 py-4', wide && 'mx-auto max-w-3xl')}>
      {!ask.turns ? <div className="grid place-items-center py-16"><Spinner /></div> : !ask.turns.length && <div className="py-6"><p className="text-base font-medium">What do you need?</p><p className="mt-1 text-muted">Ask about your business, or say what to prepare. Write or speak in your own language.</p><div className="mt-4 flex flex-wrap gap-2">{ideas.map((x) => <button key={x} onClick={() => input.current(x)} className="rounded-full border border-control bg-white px-3 py-1.5 hover:border-brand hover:text-brand">{x}</button>)}</div></div>}
      {ask.turns?.map((t) => <div key={t.id} className="space-y-2">
        <div className="flex justify-end"><div className="max-w-[85%] rounded-lg bg-brand-soft px-3 py-2">{t.files.map((f, i) => <p key={i} className="flex items-center gap-1.5 text-[13px]"><FileText size={14} className="shrink-0" /><span className="truncate">{f}</span></p>)}<p dir="auto" className="break-words whitespace-pre-wrap">{t.question}</p></div></div>
        {(t.answer || t.actions.length > 0 || t.error) && <div className="max-w-[92%] space-y-2.5 rounded-lg bg-white px-3 py-2.5 shadow-xs">
          {t.answer && <Answer text={t.answer} />}{t.actions.map((a) => <Made key={a.id} a={a} />)}{t.error && <ErrorNote error={t.error} />}</div>}
        {t.running && (!t.answer || t.step) && <p role="status" className="flex items-center gap-2 text-muted"><LoaderCircle size={15} className="animate-spin" />{t.step ?? 'Thinking'}…</p>}
      </div>)}
    </div></div>
    <Write wide={wide} fill={input} waiting={!!last?.running} onSend={() => { low.current = true; }} />
  </>;
}
function Made({ a }: { a: Action }) {
  const ask = useAsk()!;
  const [busy, setBusy] = useState(false);
  const act = async (yes: boolean) => { setBusy(true); await ask.decide(a.id, yes); setBusy(false); };
  if (a.status === 'proposed' || a.status === 'working') return <div className="rounded-md border border-line p-3"><p dir="auto" className="font-medium">{a.title}</p>{a.reasoning && <p dir="auto" className="mt-0.5 text-[13px] text-muted">{a.reasoning}</p>}<div className="mt-2.5 flex gap-2"><Button variant="primary" busy={busy} onClick={() => act(true)}>Save</Button><Button busy={busy} onClick={() => act(false)}>No</Button></div></div>;
  if (a.status === 'dismissed') return <p dir="auto" className="text-muted"><s>{a.title}</s> Not saved</p>;
  return <Link href={a.link ?? '#'} onClick={() => { if (matchMedia('(width < 48rem)').matches) ask.setShown(false); }} className="flex items-center gap-2 rounded-md border border-line px-3 py-2 hover:border-brand"><FileText size={16} className="shrink-0 text-brand" /><span dir="auto" className="min-w-0 flex-1 font-medium break-words">{a.title}</span><ArrowUpRight size={15} className="shrink-0 text-muted rtl:-scale-x-100" /></Link>;
}

const KINDS = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
/** Photos of a phone are far larger than what is needed to read them. */
async function shrink(f: File): Promise<Upload> {
  if (!f.type.startsWith('image/') || f.size < 700_000) return { name: f.name, mime: f.type, data: await base64(f) };
  const img = await createImageBitmap(f);
  const by = Math.min(1, 2000 / Math.max(img.width, img.height));
  const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * by), height: Math.round(img.height * by) });
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  const b = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.85));
  return { name: f.name, mime: 'image/jpeg', data: await base64(b!) };
}

function Write({ wide, fill, waiting, onSend }: { wide?: boolean; fill: React.RefObject<(s: string) => void>; waiting: boolean; onSend: () => void }) {
  const ask = useAsk()!;
  const { t } = useMe();
  const [text, setText] = useState(() => sessionStorage.getItem('ask') ?? '');
  const [files, setFiles] = useState<Upload[]>([]);
  const [problem, setProblem] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const type = useCallback((s: string) => { setText(s); sessionStorage.setItem('ask', s); }, []);
  useEffect(() => { fill.current = (s) => { type(s); area.current?.focus(); }; }, [fill, type]);
  // What was typed before stays in front of what is said.
  const before = useRef('');
  const voice = useVoice(ask.state.voice, (s) => type([before.current, s].filter(Boolean).join(' ')));
  const add = async (list: FileList | null) => {
    setProblem('');
    for (const f of Array.from(list ?? []).slice(0, 3 - files.length)) {
      if (!KINDS.includes(f.type)) { setProblem('Only photos and PDF files can be read.'); continue; }
      try { const u = await shrink(f); if (u.data.length > 6_600_000) setProblem(`${f.name} is larger than 5 MB.`); else setFiles((x) => [...x, u]); } catch { setProblem(`${f.name} could not be read.`); }
    }
    if (picker.current) picker.current.value = '';
  };
  const send = async () => {
    const [q, sent] = [text.trim(), files];
    if ((!q && !sent.length) || waiting || ask.busy) return;
    onSend(); type(''); setFiles([]);
    if (!(await ask.send(q, sent))) { type(q); setFiles(sent); }
  };
  if (!ask.state.ready) return <p className="border-t border-line px-4 py-4 text-muted">{ask.state.reason}</p>;
  const off = voice.state !== 'idle';
  return <form className="shrink-0 border-t border-line bg-white pb-[env(safe-area-inset-bottom)]" onSubmit={(e) => { e.preventDefault(); void send(); }}><div className={cx('p-3', wide && 'mx-auto max-w-3xl')}>
    {(ask.error || problem || voice.error) && <div className="mb-2"><ErrorNote error={ask.error || problem || voice.error} /></div>}
    {!!files.length && <ul className="mb-2 flex flex-wrap gap-2">{files.map((f, i) => <li key={i} className="flex max-w-full items-center gap-1.5 rounded-md border border-line bg-side py-1 ps-2.5 pe-1"><FileText size={14} className="shrink-0" /><span className="truncate">{f.name}</span><button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, k) => k !== i))} className="p-1 text-muted hover:text-ink"><X size={13} /></button></li>)}</ul>}
    <textarea ref={area} aria-label="Your question" placeholder={voice.state === 'listening' ? 'Listening…' : voice.state === 'working' ? 'Writing down what you said…' : 'Ask, or say what to prepare'} rows={Math.min(5, Math.max(1, text.split('\n').length, Math.ceil(text.length / (wide ? 95 : 42))))} dir="auto" maxLength={4000} value={text} onChange={(e) => type(e.target.value)} onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void add(e.clipboardData.files); } }}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); void send(); } }} className="block w-full resize-none bg-transparent px-1 py-1 outline-none placeholder:text-muted/80" />
    <div className="mt-1.5 flex items-center gap-1"><input ref={picker} type="file" hidden multiple accept={KINDS.join(',')} onChange={(e) => void add(e.target.files)} /><Button variant="quiet" aria-label="Add a photo or PDF" title="Add a photo or PDF" disabled={files.length >= 3} onClick={() => picker.current?.click()}><Paperclip size={17} /></Button>
      {voice.possible && voice.choose && <select aria-label="Language you speak" value={voice.lang} disabled={off} onChange={(e) => voice.setLang(e.target.value)} className="ms-auto h-8.5 rounded-md bg-transparent px-1.5 text-muted hover:text-ink">{LANGUAGES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
      {voice.possible && <button type="button" aria-label={voice.state === 'listening' ? 'Stop listening' : 'Speak'} title={voice.state === 'listening' ? 'Stop listening' : 'Speak'} disabled={voice.state === 'working'} onClick={() => { if (voice.state === 'listening') voice.stop(); else { before.current = text.trim(); void voice.start(); } }} className={cx('grid size-9 max-md:size-10 shrink-0 place-items-center rounded-full', !voice.choose && 'ms-auto', voice.state === 'listening' ? 'animate-pulse bg-red-600 text-white' : 'text-brand hover:bg-brand-soft')}>{voice.state === 'listening' ? <Square size={14} fill="currentColor" /> : voice.state === 'working' ? <LoaderCircle size={17} className="animate-spin" /> : <Mic size={18} />}</button>}
      <button type="submit" aria-label={t('Send')} disabled={waiting || ask.busy || off || (!text.trim() && !files.length)} className={cx('grid size-9 max-md:size-10 shrink-0 place-items-center rounded-full bg-brand text-white hover:bg-brand-dark disabled:opacity-40', !voice.possible && 'ms-auto')}><SendHorizontal size={16} className="rtl:rotate-180" /></button></div>
  </div></form>;
}
