import type { secureHeaders } from 'hono/secure-headers';

type Options = NonNullable<Parameters<typeof secureHeaders>[0]>;

const google = [
  'https://*.googleapis.com',
  'https://*.gstatic.com',
  'https://*.google.com',
  'https://*.ggpht.com',
  'https://*.googleusercontent.com',
];

/**
 * Headers for HTML/static responses. Google's guide for the Maps JavaScript API lists
 * `'unsafe-eval'`, so a server that shows a Google map allows it and no other does. vercel.json is
 * static and mirrors the Google variant (see security.test.ts).
 */
export const securityHeaders = ({ googleMap }: { googleMap: boolean }): Options => ({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", ...google, "'wasm-unsafe-eval'", ...(googleMap ? ["'unsafe-eval'"] : []), 'blob:'],
    styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
    fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
    imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
    connectSrc: [
      "'self'",
      'data:',
      'blob:',
      ...google,
      'https://*.supabase.co',
      'wss://*.supabase.co',
      'https://tile.openstreetmap.org',
    ],
    frameSrc: ['https://*.google.com'],
    workerSrc: ["'self'", 'blob:'],
    manifestSrc: ["'self'"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    frameAncestors: ["'none'"],
  },
  // NOT the Hono default (no-referrer): OSM tiles and Maps key referrer restrictions need it.
  referrerPolicy: 'strict-origin-when-cross-origin',
  crossOriginOpenerPolicy: 'same-origin-allow-popups',
  strictTransportSecurity: 'max-age=63072000; includeSubDomains',
  xFrameOptions: 'DENY',
  permissionsPolicy: { geolocation: ['self'], microphone: ['self'], camera: [], payment: [] },
});
