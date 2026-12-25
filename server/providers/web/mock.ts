/** Demo page fetcher: a canned travel article for any public URL, and errors for private ones. */
import { WebFetchError, type ScrapedPage, type WebFetcher } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { findCityInText } from '../geocoding/cities.ts';
import { DEMO_PLACES } from '../places/gazetteer.ts';

function isPrivateHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (host === 'localhost' || /\.(localhost|local|internal)$/.test(host)) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a = 0, b = 0] = host.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  return host.includes(':') && /^(::$|::1$|::ffff:|f[cd]|fe[89ab])/.test(host);
}

function article(url: URL): ScrapedPage {
  const found = findCityInText(decodeURIComponent(url.href).replace(/[-_/.]+/g, ' '));
  const city = found ?? { key: 'rome', name: 'Rome' };
  const places = DEMO_PLACES.filter((p) => p.city === city.key);
  const picks = [0, 3, 8, 11, 15].flatMap((i) => places[i] ?? []);
  return {
    url: url.href,
    title: `Three perfect days in ${city.name}`,
    description: `A demo article about ${city.name}.`,
    siteName: 'Demo Travel Journal',
    author: 'Demo Writer',
    imageUrl: '/demo/city.svg',
    text: [
      `Three perfect days in ${city.name}.`,
      ...picks.map((p) => `Do not miss ${p.name}. ${p.blurb}`),
    ].join('\n\n'),
    structured: [],
    via: 'html',
  };
}

export function createMockWebFetcher(_ctx?: ProviderContext): WebFetcher {
  return {
    fetchPage(input) {
      let url: URL;
      try {
        url = new URL(input);
      } catch {
        return Promise.reject(new WebFetchError('unsupported', 'Not a URL'));
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return Promise.reject(new WebFetchError('unsupported', 'Only http and https pages can be read'));
      }
      if (isPrivateHost(url.hostname)) {
        return Promise.reject(new WebFetchError('blocked_url', 'Private addresses are not allowed'));
      }
      return Promise.resolve(article(url));
    },
  };
}
