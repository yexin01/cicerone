import { wikimediaImageCredit } from '../../../shared/links.ts';

/**
 * One of the app's own pictures, or one from Wikimedia Commons, which is where covers come from. A
 * trip file or a shared link can name any address, and loading it tells that server who is looking.
 */
export function safeImageUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/\\')) return url;
  return wikimediaImageCredit(url) ? url : undefined;
}

/** One of the eight day colours, the same for the same destination. */
export function coverNumber(destination: string): number {
  let hash = 0;
  for (const char of destination.trim().toLowerCase()) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return (hash % 8) + 1;
}

/** "New York, USA" -> "NY", "Rome" -> "R". */
export function coverInitials(destination: string): string {
  const city = destination.split(',')[0]?.trim() ?? '';
  return city
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => [...word][0]?.toUpperCase() ?? '')
    .join('');
}
