import { Fragment, type ReactNode } from 'react';

/** Bold words and code inside a line. */
const inline = (s: string): ReactNode[] => s.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((x, i) => (x.startsWith('**') && x.length > 4 ? <b key={i} className="font-semibold">{x.slice(2, -2)}</b> : x.startsWith('`') && x.length > 2 ? <code key={i}>{x.slice(1, -1)}</code> : <Fragment key={i}>{x}</Fragment>));
const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const isRow = (l?: string) => !!l && l.trim().startsWith('|');
const number = /^[-+]?[A-Z]{0,3} ?[\d,.]+ ?%?( [A-Z]{3})?$/;

/** Shows an answer of the AI: paragraphs, lists and tables. Everything stays text, so nothing in it can run or load. */
export function Answer({ text }: { text: string }) {
  const lines = text.split('\n');
  const out: ReactNode[] = [];
  for (let i = 0; i < lines.length;) {
    const l = lines[i]!;
    if (!l.trim()) { i++; continue; }
    if (isRow(l) && /^[\s|:-]+$/.test(lines[i + 1] ?? '')) {
      const head = cells(l);
      const rows: string[][] = [];
      for (i += 2; isRow(lines[i]); i++) rows.push(cells(lines[i]!));
      out.push(<div key={i} className="overflow-x-auto rounded-md border border-line bg-white"><table className="w-full text-[0.93em]"><thead className="border-b border-line bg-side"><tr>{head.map((h, k) => <th key={k} scope="col" className={`px-2.5 py-1.5 font-semibold whitespace-nowrap ${rows.length && rows.every((r) => number.test(r[k] ?? '')) ? 'text-end' : 'text-start'}`}>{inline(h)}</th>)}</tr></thead><tbody className="divide-y divide-line">{rows.map((r, n) => <tr key={n}>{r.map((c, k) => <td key={k} dir="auto" className={number.test(c) ? 'px-2.5 py-1.5 text-end whitespace-nowrap tabular-nums' : 'px-2.5 py-1.5'}>{inline(c)}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    const kind = /^\s*([-*•])\s/.test(l) ? 'ul' : /^\s*\d+[.)]\s/.test(l) ? 'ol' : null;
    if (kind) {
      const mark = kind === 'ul' ? /^\s*[-*•]\s+/ : /^\s*\d+[.)]\s+/;
      const list: string[] = [];
      for (; mark.test(lines[i] ?? ''); i++) list.push(lines[i]!.replace(mark, ''));
      const items = list.map((x, k) => <li key={k} dir="auto">{inline(x)}</li>);
      out.push(kind === 'ul' ? <ul key={i} className="list-disc space-y-0.5 ps-5">{items}</ul> : <ol key={i} className="list-decimal space-y-0.5 ps-5">{items}</ol>);
      continue;
    }
    const title = /^#{1,4}\s+(.*)/.exec(l);
    out.push(<p key={i} dir="auto" className={title ? 'font-semibold' : undefined}>{inline(title ? title[1]! : l)}</p>);
    i++;
  }
  return <div className="space-y-2 break-words">{out}</div>;
}
