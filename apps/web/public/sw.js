// Keeps the pages for van sales and for taking orders usable without a connection. Data of the company is not kept here:
// the page itself holds it for its own user, and signing out removes it.
const CACHE = 'van-1';
const OFFLINE_PAGES = ['/van-sales/new', '/van-sales', '/take-orders/new', '/take-orders'];
const ME = '/api/v1/auth/me';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => { for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k); await self.clients.claim(); })()));
self.addEventListener('message', (e) => {
  if (e.data === 'keep') e.waitUntil(keep());
  if (e.data === 'forget') e.waitUntil(caches.delete(CACHE));
});

async function keep() {
  const cache = await caches.open(CACHE);
  for (const page of OFFLINE_PAGES) {
    const r = await fetch(page, { credentials: 'same-origin' }).catch(() => null);
    if (!r?.ok || r.redirected) continue;
    const html = await r.clone().text();
    await cache.put(page, r);
    const files = new Set([...html.matchAll(/\/_next\/static\/[^"'\\\s)]+/g)].map((m) => m[0]));
    await Promise.all([...files].map(async (f) => { if (!(await cache.match(f))) { const x = await fetch(f).catch(() => null); if (x?.ok) await cache.put(f, x); } }));
  }
  const me = await fetch(ME, { credentials: 'same-origin' }).catch(() => null);
  if (me?.ok) await cache.put(ME, me);
}

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/_next/static/')) {
    // Names of these files change with their content, so a kept one is always right.
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const kept = await cache.match(request);
      if (kept) return kept;
      const r = await fetch(request);
      if (r.ok) await cache.put(request, r.clone());
      return r;
    })());
  } else if (request.mode === 'navigate' && OFFLINE_PAGES.some((p) => url.pathname.startsWith(p))) {
    const page = url.pathname.startsWith('/take-orders') ? '/take-orders' : '/van-sales';
    e.respondWith(fetch(request).catch(async () => (await caches.match(url.pathname === page ? page : `${page}/new`)) ?? Response.error()));
  } else if (url.pathname === ME) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const r = await fetch(request);
        if (r.ok && (await cache.match(ME))) await cache.put(ME, r.clone());
        if (r.status === 401) await cache.delete(ME);
        return r;
      } catch { return (await cache.match(ME)) ?? Response.error(); }
    })());
  }
});
