/**
 * What the web search providers share. A result is text from an arbitrary web page: it is reduced to
 * a short plain title and snippet with an http(s) link, and stays untrusted data.
 */
import { isValidDate } from '../../../shared/engine/time.ts';
import type { WebSearchProvider, WebSearchResult } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { httpUrl, plainText } from '../knowledge/text.ts';
import { cachedLookup } from '../knowledge/upstream.ts';

export type SearchQuery = Parameters<WebSearchProvider['search']>[0];

const CACHE_SECONDS = 600;
/** Both services cap the query at 400 characters, Brave also at 50 words. */
const QUERY_CHARS = 400;
const QUERY_WORDS = 50;

/** The query in the form both services accept, or `''` when nothing is left to search for. */
export function cleanQuery(query: string): string {
  const words = plainText(query, QUERY_CHARS * 2)
    .split(' ')
    .slice(0, QUERY_WORDS)
    .join(' ');
  // cutting may have split a surrogate pair; a lone half cannot be put in a URL
  return words
    .slice(0, QUERY_CHARS)
    .replace(/\p{Cs}/gu, '')
    .trim();
}

export const clampMax = (max: number | undefined) => Math.min(20, Math.max(1, Math.floor(max ?? 5) || 5));

/** `YYYY-MM-DD` from an ISO or an HTTP date; anything vaguer is left out rather than guessed. */
export function publishedDate(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  let date = /^\d{4}-\d{2}-\d{2}/.exec(input)?.[0];
  if (!date && /\b(GMT|UTC)$/.test(input)) {
    const time = Date.parse(input);
    if (!Number.isNaN(time)) date = new Date(time).toISOString().slice(0, 10);
  }
  return date && isValidDate(date) ? date : undefined;
}

export interface RawResult {
  title?: unknown;
  url?: unknown;
  snippet?: unknown;
  publishedAt?: unknown;
}

export function toResults(raw: RawResult[], max: number): WebSearchResult[] {
  const results = new Map<string, WebSearchResult>();
  for (const item of raw) {
    if (results.size >= max) break;
    const url = httpUrl(item.url);
    if (!url || results.has(url)) continue;
    // from the link itself: a name the page chose could claim to be anyone
    const siteName = new URL(url).hostname.replace(/^www\./, '');
    results.set(url, {
      title: plainText(item.title, 200) || siteName,
      url,
      snippet: plainText(item.snippet, 500),
      publishedAt: publishedDate(item.publishedAt),
      siteName,
    });
  }
  return [...results.values()];
}

/** Runs a search through the cache; a failing service means no results, never an error. */
export function searchWith(
  ctx: ProviderContext,
  id: 'tavily' | 'brave',
  q: SearchQuery,
  run: (query: string, maxResults: number) => Promise<RawResult[]>,
): Promise<WebSearchResult[]> {
  const query = cleanQuery(q.query);
  const max = clampMax(q.maxResults);
  if (!query) return Promise.resolve([]);
  const key = JSON.stringify([query, max, q.freshnessDays, q.languageCode, q.countryCode]);
  return cachedLookup<WebSearchResult[]>(
    ctx,
    {
      key: `search:${id}:${key}`,
      ttlSeconds: CACHE_SECONDS,
      failureTtlSeconds: 0,
      fallback: [],
      label: `search.${id}`,
      signal: q.signal,
    },
    async () => toResults(await run(query, max), max),
  );
}

/** The first day that still counts as fresh, or `undefined` without a usable limit. */
export function freshSince(now: Date, days: number | undefined): string | undefined {
  if (days === undefined || !Number.isFinite(days) || days < 1) return undefined;
  return new Date(now.getTime() - Math.min(Math.floor(days), 3650) * 86_400_000).toISOString().slice(0, 10);
}
