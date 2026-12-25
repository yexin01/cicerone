/**
 * Coming back from a sign-in link or a provider. It can land on any route, so what it adds to the
 * address is read and then removed: tokens and one-time codes must not stay in the history or be
 * copied along with a link. Nothing else in the address is touched (`/s#…` carries a shared trip).
 */

const QUERY_KEYS = ['code', 'sb_flow_id', 'error', 'error_code', 'error_description'];
/** Keys that mark a fragment as an auth answer rather than a shared trip or an anchor. */
const FRAGMENT_MARKERS = ['access_token', 'refresh_token', 'error_code', 'error_description'];

export interface AuthCallback {
  code: boolean;
  /** The provider's or the server's own words. */
  error: string | null;
  /** A token arrived in the fragment: not the flow this app uses. */
  implicit: boolean;
}

function fragmentOf(url: URL): URLSearchParams | null {
  const params = new URLSearchParams(url.hash.slice(1));
  return FRAGMENT_MARKERS.some((key) => params.has(key)) ? params : null;
}

export function readCallback(href: string): AuthCallback {
  const url = new URL(href);
  const fragment = fragmentOf(url);
  const get = (key: string) => url.searchParams.get(key) ?? fragment?.get(key) ?? null;
  return {
    code: url.searchParams.has('code'),
    error: get('error_description') ?? get('error_code'),
    implicit: fragment?.has('access_token') === true,
  };
}

/** The address without anything sign-in added; `null` when there is nothing to remove. */
export function cleanedUrl(href: string): string | null {
  const url = new URL(href);
  const fragment = fragmentOf(url);
  const found = QUERY_KEYS.filter((key) => url.searchParams.has(key));
  if (found.length === 0 && !fragment) return null;
  for (const key of found) url.searchParams.delete(key);
  if (fragment) url.hash = '';
  return url.toString();
}

export function removeCallbackFromAddress(): void {
  const next = cleanedUrl(window.location.href);
  if (next !== null) window.history.replaceState(window.history.state, '', next);
}

/** Where to come back to after signing in: this page, without any earlier sign-in leftovers. */
export function redirectUrl(href: string = window.location.href): string {
  const url = new URL(cleanedUrl(href) ?? href);
  // A trip shared inside the address cannot make the round trip.
  if (url.pathname === '/s') return `${url.origin}/`;
  return `${url.origin}${url.pathname}${url.search}`;
}
