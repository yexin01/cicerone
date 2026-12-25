/**
 * The one rule for links that come from text we did not write (model output, imported pages,
 * provider payloads): absolute http(s) only, no embedded credentials, no control characters.
 * Returns the parsed URL, or null when it must be shown as plain text instead.
 */
export function safeExternalUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  const candidate = value.trim();
  // Require the slashes: "http:foo" would otherwise resolve relative to the current page.
  if (!/^https?:\/\//i.test(candidate)) return null;
  // eslint-disable-next-line no-control-regex -- control characters are exactly what we reject
  if (/[\u0000-\u001f\u007f]/.test(candidate)) return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password || !url.hostname) return null;
    return url;
  } catch {
    return null;
  }
}

/** Host without the "www." prefix, for showing where a link goes. */
export function displayHost(url: URL): string {
  return url.host.replace(/^www\./, '');
}
