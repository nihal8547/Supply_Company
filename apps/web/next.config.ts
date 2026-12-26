import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  output: 'standalone',
  // The browser only ever talks to this origin; the API can stay on a private network.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${process.env.API_INTERNAL_URL ?? 'http://localhost:4000'}/api/:path*` }];
  },
  async headers() {
    // Only the page for enquiries may stand inside another website.
    return [{ source: '/((?!enquiry/).*)', headers: [{ key: 'X-Frame-Options', value: 'DENY' }] }, {
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'same-origin' },
        { key: 'Permissions-Policy', value: 'camera=(self), geolocation=(self), microphone=(self)' },
        { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
      ],
    }, {
      // The address of a customer's page is its key: it goes to no other website and into no search engine.
      source: '/portal/:path*', headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }, { key: 'X-Robots-Tag', value: 'noindex, nofollow' }, { key: 'Cache-Control', value: 'private, no-store' }],
    }];
  },
};
export default config;
