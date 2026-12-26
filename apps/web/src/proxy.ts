import { NextResponse, type NextRequest } from 'next/server';

/** A fresh nonce for every page: only our own scripts run, even if someone manages to inject HTML. */
export function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const dev = process.env.NODE_ENV === 'development';
  const csp = [
    "default-src 'self'", `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`, "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data: blob:", "font-src 'self'", `connect-src 'self'${dev ? ' ws:' : ''}`, "object-src 'none'", "base-uri 'none'", "worker-src 'self'", "form-action 'self'", `frame-ancestors ${request.nextUrl.pathname.startsWith('/enquiry/') ? '*' : "'none'"}`,
  ].join('; ');
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}
export const config = { matcher: ['/((?!api|_next/static|_next/image|favicon.ico|sw.js|manifest.webmanifest|icon.svg).*)'] };
