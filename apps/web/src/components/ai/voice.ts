'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';

export const LANGUAGES: [string, string][] = [['en-IN', 'English'], ['ml-IN', 'മലയാളം'], ['ar-QA', 'العربية'], ['hi-IN', 'हिन्दी']];
const LONGEST = 60_000;

/** The part of the browser's speech recognition that is used here; TypeScript does not know it. */
interface Recognition { lang: string; interimResults: boolean; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onerror: (e: { error: string }) => void; onend: () => void; start(): void; stop(): void; abort(): void }
const recognition = () => { const w = window as unknown as Record<string, (new () => Recognition) | undefined>; return w.SpeechRecognition ?? w.webkitSpeechRecognition; };
export const base64 = (b: Blob) => new Promise<string>((done, fail) => { const r = new FileReader(); r.onload = () => done(String(r.result).split(',')[1] ?? ''); r.onerror = () => fail(new Error('The file could not be read')); r.readAsDataURL(b); });

/** Speech into text: with the speech server of the company when there is one, otherwise with what the browser can do. */
export function useVoice(server: boolean, onText: (text: string) => void) {
  const [state, setState] = useState<'idle' | 'listening' | 'working'>('idle');
  const [error, setError] = useState('');
  const [lang, set] = useState('en-IN');
  const [possible, setPossible] = useState(false);
  const stopper = useRef<{ stop: () => void; drop: () => void } | null>(null);
  const heard = useRef(onText);
  useEffect(() => { heard.current = onText; });
  useEffect(() => { set(localStorage.getItem('voice') ?? (document.documentElement.lang === 'ar' ? 'ar-QA' : 'en-IN')); setPossible(server ? !!navigator.mediaDevices && 'MediaRecorder' in window : !!recognition()); }, [server]);
  useEffect(() => () => stopper.current?.drop(), []);
  const setLang = (l: string) => { set(l); localStorage.setItem('voice', l); };

  const start = useCallback(async () => {
    setError('');
    if (!server) {
      const r = new (recognition()!)();
      r.lang = lang; r.interimResults = true;
      r.onresult = (e) => heard.current(Array.from(e.results, (x) => x[0]!.transcript).join(' ').trim());
      r.onerror = (e) => { if (e.error !== 'aborted') setError(e.error === 'not-allowed' ? 'Allow the microphone for this site in your browser.' : e.error === 'no-speech' ? 'Nothing was heard. Try again.' : 'Listening did not work. Try again, or type.'); };
      r.onend = () => { stopper.current = null; setState('idle'); };
      stopper.current = { stop: () => r.stop(), drop: () => r.abort() };
      setState('listening');
      r.start();
      return;
    }
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { setError('Allow the microphone for this site in your browser.'); return; }
    const mime = ['audio/webm', 'audio/mp4', 'audio/ogg'].find((m) => MediaRecorder.isTypeSupported(m));
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32_000 } : undefined);
    const parts: Blob[] = [];
    let dropped = false;
    const limit = setTimeout(() => rec.stop(), LONGEST);
    rec.ondataavailable = (e) => parts.push(e.data);
    rec.onstop = async () => {
      clearTimeout(limit); stream.getTracks().forEach((t) => t.stop()); stopper.current = null;
      if (dropped) return;
      setState('working');
      try { heard.current((await api<{ text: string }>('POST', '/ai/hear', { mime: (rec.mimeType || mime || 'audio/webm').split(';')[0], data: await base64(new Blob(parts)) })).text); } catch (e) { setError((e as Error).message); }
      setState('idle');
    };
    stopper.current = { stop: () => rec.stop(), drop: () => { dropped = true; rec.stop(); } };
    setState('listening');
    rec.start();
  }, [server, lang]);
  return { state, error, lang, setLang, possible, /** The server finds out the language by itself. */ choose: !server, start, stop: () => stopper.current?.stop() };
}
