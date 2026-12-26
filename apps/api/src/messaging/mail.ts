import { createHmac } from 'node:crypto';
import { config } from '../config.js';

/** Every company has an address of its own in the one mailbox. The end of it is signed, so nobody can guess another company's. */
const sign = (companyId: string) => createHmac('sha256', `mail:${config.hookKey}`).update(companyId).digest('hex').slice(0, 10);
export function companyMail(companyId: string): string | null {
  const [name, domain] = config.mailInbox.toLowerCase().split('@');
  return name && domain && config.hookKey.length >= 32 ? `${name}+${companyId.replaceAll('-', '')}${sign(companyId)}@${domain}` : null;
}
export function companyOfMail(to: string): string | null {
  const hex = /\+([0-9a-f]{32})[0-9a-f]{10}@/i.exec(to)?.[1]?.toLowerCase();
  const id = hex?.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  const mine = id && companyMail(id);
  return mine && to.toLowerCase().includes(mine) ? id : null;
}
/** What was written now, without the letters below it that it answers. */
export function newPart(text: string): string {
  const t = text.replaceAll('\r', '').trim();
  const at = [/^[ \t]*(On|Le|Am|El) [^\n]{5,200}(\n[^\n]{0,120})?(wrote|écrit|schrieb|escribió) ?:[ \t]*$/m, /^[^\n]{0,80}كتب[^\n]{0,80}:[ \t]*$/m, /^-{2,}[ \t]*(Original Message|Forwarded message)[ \t]*-{2,}/im, /^_{10,}[ \t]*\n[ \t]*From: /m, /^From: [^\n]+\n(Sent|Date): /m, /^>/m].map((r) => t.search(r)).filter((i) => i > 0);
  return (at.length ? t.slice(0, Math.min(...at)).trim() : '') || t;
}
