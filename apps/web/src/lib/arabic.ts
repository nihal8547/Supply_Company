import { arabic } from './i18n';

/**
 * Arabic for every page. `ar.json` holds the English text of the pages and of the server's messages; `{}` stands for a name, number or amount.
 * The JSX runtime in `lib/jsx` passes every text on a page through `say`, so pages are written in plain English and need nothing more.
 */
interface Pattern { test: RegExp; order: string; /** What it holds has to be a number or a known word, so that "New Zealand Milk" stays a name. */ strict: boolean }
let words: Map<string, string> | null = null;
let starts = new Map<string, Pattern[]>();
let loose: Pattern[] = [];
let known = new Map<string, string>();
let on = false;
/** For the names of months and days. Numbers stay 1, 2, 3. */
export const locale = () => (on ? 'ar-EG-u-nu-latn' : 'en-GB');

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export async function speak(language: string) {
  on = language === 'ar';
  if (!on || words) return;
  const all: Record<string, string> = { ...(await import('./ar.json')).default, ...arabic };
  const plain = new Map<string, string>();
  const rows: [string, Pattern][] = [];
  for (const [en, ar] of Object.entries(all)) {
    if (!en.includes('{}')) { plain.set(en.toLowerCase(), ar); continue; }
    const letters = en.replace(/[^A-Za-z]/g, '').length;
    rows.push([en, { test: new RegExp(`^${en.split('{}').map(escape).join('(.*?)')}$`, 's'), order: ar, strict: letters < 4 || /^(New|All|Quotation|Order|Invoice|Bill|Reply|Payment|Refund|Trip|Transfer) \{\}$/.test(en) }]);
  }
  // The pattern with the most words of its own says it best.
  rows.sort(([a], [b]) => b.length - a.length);
  for (const [en, p] of rows) {
    const first = /^[^\s{]+(?=\s)/.exec(en)?.[0];
    if (first) starts.set(first, [...(starts.get(first) ?? []), p]); else loose.push(p);
  }
  words = plain;
}

function find(s: string): string | null {
  const exact = words!.get(s.toLowerCase());
  if (exact !== undefined) return exact;
  if (s.startsWith('· ')) return `· ${say(s.slice(2))}`;
  if (s.includes(' · ')) return s.split(' · ').map(say).join(' · ');
  const list = s.split(', ');
  if (list.length > 1 && list.every((x) => words!.has(x.toLowerCase()))) return list.map(say).join('، ');
  for (const p of [...(starts.get(s.split(/\s/, 1)[0]!) ?? []), ...loose]) {
    const m = p.test.exec(s);
    if (!m) continue;
    const held = m.slice(1);
    if (p.strict && !held.every((h) => !/[A-Za-z]/.test(h) || /^[A-Z]+-[\d.,\s]+$/.test(h) || words!.has(h.trim().toLowerCase()))) continue;
    let i = 0;
    return p.order.replace(/\{\}/g, () => say(held[i++] ?? ''));
  }
  return s.endsWith('.') && s.length > 4 ? (words!.has(s.slice(0, -1).toLowerCase()) ? `${words!.get(s.slice(0, -1).toLowerCase())}.` : null) : null;
}
/** The Arabic for a text, or the text itself. The spaces around it stay. */
export function say(s: string): string {
  if (!on || !words || s.length > 900 || !/[A-Za-z]/.test(s)) return s;
  const before = known.get(s);
  if (before !== undefined) return before;
  const inside = s.replace(/\s+/g, ' ').trim();
  const found = find(inside);
  const out = found === null ? s : `${/^\s/.test(s) ? ' ' : ''}${found}${/\s$/.test(s) ? ' ' : ''}`;
  if (known.size > 5000) known = new Map();
  known.set(s, out);
  return out;
}

/** A name or a line in English that starts or ends with a number or a sign keeps its order on a page that reads from the right. */
const shown = (s: string) => { const v = say(s); return v === s && /[A-Za-z]/.test(s) && !/[\u0600-\u06ff\u2066-\u2069]/.test(s) && /^\s*[^A-Za-z\s]|[^A-Za-z\s]\s*$/.test(s) ? s.replace(/^(\s*)(.*?)(\s*)$/s, '$1\u2066$2\u2069$3') : v; };

const NAMES = ['placeholder', 'title', 'aria-label', 'alt'] as const;
const SILENT = new Set<unknown>(['textarea', 'style', 'script', 'code', 'pre']);
type Props = Record<string, unknown>;
/** What people wrote themselves is shown as they wrote it: messages, notes and addresses are marked in one of these ways. */
const written = (p: Props) => p.translate === 'no' || p.dir === 'auto' || (typeof p.className === 'string' && p.className.includes('whitespace-pre'));
/** What an element shows, in the language of the reader. */
export function spoken(type: unknown, props: Props): Props {
  if (!on || !props || written(props) || SILENT.has(type)) return props;
  let changed: Props | null = null;
  const set = (k: string, v: unknown) => { changed ??= { ...props }; changed[k] = v; };
  const { children } = props;
  if (typeof children === 'string') { const v = type === 'option' ? say(children) : shown(children); if (v !== children) set('children', v); }
  else if (Array.isArray(children) && children.some((c) => typeof c === 'string')) set('children', children.map((c) => (typeof c === 'string' ? shown(c) : c)));
  // A component's own title can be part of a longer text, or something it looks up: only a link hands its names on as they are.
  for (const n of typeof type === 'string' || 'href' in props ? NAMES : []) { const v = props[n]; if (typeof v === 'string') { const x = say(v); if (x !== v) set(n, x); } }
  return changed ?? props;
}
