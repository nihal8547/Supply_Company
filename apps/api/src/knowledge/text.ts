import { Worker } from 'node:worker_threads';

export const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SECONDS = 20;
/** The text of a PDF by page, or of a Word file. Throws an Error that says what is wrong in words for the person. */
export function textOf(mime: string, content: Buffer): Promise<string[]> {
  return new Promise((done, fail) => {
    const w = new Worker(new URL('./read-worker.js', import.meta.url), { workerData: { mime, content: new Uint8Array(content) }, resourceLimits: { maxOldGenerationSizeMb: 256 }, stdout: true, stderr: true });
    const end = (f: () => void) => { clearTimeout(timer); void w.terminate(); f(); };
    const timer = setTimeout(() => end(() => fail(new Error('This file takes too long to read. Save it again as a simpler PDF, or split it.'))), SECONDS * 1000);
    w.once('message', (m: { pages?: string[]; error?: string }) => end(() => (m.pages ? done(m.pages.map(tidy)) : fail(new Error(m.error === 'locked' ? 'This PDF has a password. Save it without one and add it again.' : 'This file cannot be opened. It may be damaged.')))));
    w.once('error', () => end(() => fail(new Error('This file is too large to read. Split it into smaller files.'))));
  });
}
export const tidy = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f\ufeff]/g, ' ').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

export interface Part { page: number | null; body: string }
const SIZE = 1200;
/** Cuts a text where it has a break, into pieces that each still make sense. In a table of rows, every piece begins with the heading. */
export function cut(pages: string[], table = false): Part[] {
  const out: Part[] = [];
  pages.forEach((text, i) => {
    const page = pages.length > 1 ? i + 1 : null;
    const head = table ? text.split('\n', 1)[0]!.slice(0, 400) : '';
    let now = '';
    const flush = () => { const body = now.trim(); if (body && body !== head) out.push({ page, body }); now = head ? `${head}\n` : ''; };
    for (const p of text.split(table ? /\n/ : /\n\n/)) {
      // One long paragraph is cut at the end of a line or a sentence.
      const bits = p.length <= SIZE ? [p] : (p.match(new RegExp(`[\\s\\S]{1,${SIZE}}(?:(?<=[\\n.!?؟।])|\\s|$)|[\\s\\S]{1,${SIZE}}`, 'g')) ?? []);
      for (const b of bits) { if (now.length + b.length > SIZE && now.trim()) flush(); now += `${b}${table ? '\n' : '\n\n'}`; }
    }
    flush();
  });
  return out;
}
