/** Recognising a pasted Google Maps link. The import endpoint does the reading; this only routes. */

const GOOGLE_HOST = /^(?:(?:www|maps)\.)?google\.(?:com|cat|[a-z]{2}|com?\.[a-z]{2})$/;
const SHORT_LINK = /^(?:maps\.app\.goo\.gl\/|goo\.gl\/maps\/|g\.co\/kgs\/|share\.google\/)[\w-]+/;
const URL_IN_TEXT = /(?:https?:\/\/)?(?:[\w-]+\.)+[a-z]{2,}\/\S+/i;

/**
 * The Google Maps link in `text`, or null. "Share" in the Maps app copies a name and then the link,
 * so the link may follow other words.
 */
export function findMapsLink(text: string): string | null {
  const candidate = URL_IN_TEXT.exec(text.trim())?.[0];
  if (!candidate || candidate.length > 2000) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`);
    const host = url.hostname.toLowerCase();
    if (SHORT_LINK.test(`${host}${url.pathname}`)) return url.href;
    if (!GOOGLE_HOST.test(host)) return null;
    return host.startsWith('maps.') || url.pathname.startsWith('/maps') ? url.href : null;
  } catch {
    return null;
  }
}
