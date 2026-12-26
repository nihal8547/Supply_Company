import type { MetadataRoute } from 'next';

/** Lets people put the app on the home screen of their phone. */
export default function manifest(): MetadataRoute.Manifest {
  return { name: 'Webbea Supply', short_name: 'Supply', start_url: '/dashboard', display: 'standalone', background_color: '#ffffff', theme_color: '#0f766e', icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }] };
}
