/** Static checks on a URL before anything is resolved or requested, and the cache normalization. */
import { isIP } from 'node:net';
import { WebFetchError } from '../../types.ts';
import { isPublicAddress } from './address.ts';

export interface UrlPolicy {
  /** Test seam. Production uses `isPublicAddress`; never wire this to request input. */
  isAllowedAddress?: (address: string) => boolean;
  /** Test seam. `''` is the scheme's default port. */
  allowedPorts?: readonly string[];
}

const DEFAULT_PORTS: readonly string[] = ['', '80', '443'];
const MAX_URL_LENGTH = 4000;

// names that only mean something inside somebody's network
const INTERNAL_SUFFIX =
  /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|private|arpa|onion|test|invalid|alt|consul|svc)$/;

const blocked = (reason: string) => new WebFetchError('blocked_url', reason);

/** The bare host of a URL: no IPv6 brackets, no trailing dots. */
export function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

/**
 * Parses and vets a URL. The WHATWG parser has already turned decimal, octal, hex and full-width
 * spellings of an IPv4 address into the dotted form, so checking the parsed host covers them.
 */
export function assertSafeUrl(input: string | URL, policy: UrlPolicy = {}): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new WebFetchError('unsupported', 'Not a URL');
  }
  if (url.href.length > MAX_URL_LENGTH) throw new WebFetchError('unsupported', 'The address is too long');
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WebFetchError('unsupported', 'Only http and https pages can be read');
  }
  if (url.username || url.password) throw blocked('Addresses with credentials are not allowed');
  if (!(policy.allowedPorts ?? DEFAULT_PORTS).includes(url.port))
    throw blocked('Only ports 80 and 443 are allowed');

  const host = hostOf(url);
  if (!host) throw blocked('The address has no host');
  const allowed = policy.isAllowedAddress ?? isPublicAddress;
  if (isIP(host)) {
    // IP literals never reach the DNS lookup of the socket, so this is their check
    if (!allowed(host)) throw blocked('Private addresses are not allowed');
  } else if (!host.includes('.') || INTERNAL_SUFFIX.test(host)) {
    throw blocked('Internal host names are not allowed');
  }
  if (url.hostname.endsWith('.') && !isIP(host)) url.hostname = host;
  return url;
}

/** A vetted image or page URL to hand to the browser, or undefined. */
export function publicHttpUrl(input: string | undefined, base?: string | URL): string | undefined {
  if (!input || input.length > 2000) return undefined;
  try {
    return assertSafeUrl(new URL(input, base)).href;
  } catch {
    return undefined;
  }
}

const TRACKING =
  /^(?:utm_[\w-]*|fbclid|gclid|gclsrc|dclid|msclkid|yclid|twclid|ttclid|igsh|igshid|mc_cid|mc_eid|_ga|_gl)$/i;

const HOST_TRACKING: readonly [host: RegExp, params: RegExp][] = [
  [/(?:^|\.)(?:youtube\.com|youtu\.be)$/, /^(?:si|feature|pp)$/],
  [/(?:^|\.)tiktok\.com$/, /^(?:_r|_t|is_from_webapp|sender_device|is_copy_url)$/],
  [/(?:^|\.)(?:google\.[a-z.]+|goo\.gl)$/, /^(?:entry|g_ep|g_st|coh)$/],
  [/(?:^|\.)(?:spotify\.com|x\.com|twitter\.com)$/, /^(?:si|s|t)$/],
];

/**
 * The form of a URL used as cache key and sent to the site: no fragment and no tracking parameters.
 * The remaining query is kept byte for byte, because re-encoding it can change its meaning.
 */
export function normalizeUrl(url: URL): URL {
  const out = new URL(url.href);
  out.hash = '';
  if (out.search) {
    const host = hostOf(out);
    const extra = HOST_TRACKING.find(([pattern]) => pattern.test(host))?.[1];
    const kept = out.search
      .slice(1)
      .split('&')
      .filter((pair) => {
        const name = pair.split('=', 1)[0] ?? '';
        return pair !== '' && !TRACKING.test(name) && !extra?.test(name);
      });
    out.search = kept.join('&');
  }
  return out;
}
