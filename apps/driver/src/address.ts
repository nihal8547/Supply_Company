/** The address of the company's Webbea Supply, or null when it cannot be one. Plain http is for a developer's own network only. */
export function toOrigin(typed: string, dev: boolean): string | null {
  const s = typed.trim();
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (u.username || u.password || !u.hostname.includes('.') && !dev) return null;
    return u.protocol === 'https:' || dev ? u.origin : null;
  } catch { return null; }
}

export type Goes = 'stay' | 'file' | 'phone' | 'no';
/** Where a link leads: on in the app, a document to share or print, another app of the phone, or nowhere. */
export function goes(url: string, origin: string): Goes {
  if (url === 'about:blank' || url.startsWith('blob:' + origin)) return 'stay';
  let u: URL;
  try { u = new URL(url); } catch { return 'no'; }
  if (u.origin === origin) return /^\/api\/v1\/.+\/(pdf|receipt)$/.test(u.pathname) ? 'file' : 'stay';
  return ['https:', 'tel:', 'mailto:', 'geo:', 'maps:', 'whatsapp:'].includes(u.protocol) ? 'phone' : 'no';
}
