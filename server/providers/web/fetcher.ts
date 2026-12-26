/**
 * SSRF-safe page fetcher and extractor for links the traveler pastes.
 *
 * `safeFetch.ts` owns the network rules, `html.ts`/`extract.ts` turn a page into plain text,
 * `platforms.ts` knows the sites that need special handling. This file picks the handler, caches by
 * normalized address and limits how much runs at once.
 */
import { anySignal } from '../../lib/abort.ts';
import { abortedError, throwIfAborted } from '../../lib/errors.ts';
import { createQueue, type Queue } from '../../lib/concurrency.ts';
import { buildUserAgent } from '../../lib/http.ts';
import { clip } from '../../lib/prompt.ts';
import { WebFetchError, type ScrapedPage, type WebFetcher } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { extractPage, MAX_PAGE_TEXT } from './extract.ts';
import { mapsPage, parseMapsUrl } from './mapsUrl.ts';
import {
  classify,
  FAILURE_TTL,
  listingHint,
  listingPage,
  loadLoginWall,
  loadOEmbed,
  loadTikTok,
  loadYouTube,
  PAGE_TTL,
  type FetchContext,
  type Loaded,
} from './platforms.ts';
import { readWithJina } from './reader.ts';
import { createSafeClient, type SafeClient, type SafeFetchOptions, type SafeResponse } from './safeFetch.ts';
import { cleanText } from './text.ts';
import { hostOf, normalizeUrl } from './urlGuard.ts';

export interface PageFetcherOptions extends Partial<SafeFetchOptions> {
  /** Time budget for one page, redirects and queueing included. */
  timeoutMs?: number;
  /** Test seam: answers requests in place of the network. */
  client?: SafeClient;
}

type CacheEntry =
  { ok: true; page: ScrapedPage } | { ok: false; code: WebFetchError['code']; message: string };

const TIMEOUT_MS = 12_000;
/** Text shorter than this usually means the page is rendered by JavaScript. */
const THIN_TEXT = 300;
const MAX_HOPS = 2;

const GOOGLE_HOST = /(?:^|\.)(?:google\.(?:com|[a-z]{2}|com?\.[a-z]{2})|goo\.gl|g\.co|share\.google)$/;

/** At most `concurrency` requests to one host at a time. Idle hosts are forgotten. */
function createHostLimiter(concurrency: number) {
  const hosts = new Map<string, { queue: Queue; users: number }>();
  return async function run<T>(host: string, task: () => Promise<T>, signal: AbortSignal): Promise<T> {
    let entry = hosts.get(host);
    if (!entry) {
      entry = { queue: createQueue({ concurrency, minIntervalMs: 0 }), users: 0 };
      hosts.set(host, entry);
    }
    entry.users++;
    try {
      return await entry.queue.run(task, signal);
    } finally {
      if (--entry.users === 0) hosts.delete(host);
    }
  };
}

export function createPageFetcher(ctx: ProviderContext, options: PageFetcherOptions = {}): WebFetcher {
  const { timeoutMs = TIMEOUT_MS, client: injected, ...net } = options;
  const client = injected ?? createSafeClient({ userAgent: buildUserAgent(ctx.env), ...net });
  const perHost = createHostLimiter(2);
  const overall = createQueue({ concurrency: 24, minIntervalMs: 0 });

  /** Short maps links: follow Google's redirects until one of them names the place. */
  async function loadShortLink(url: URL, fetching: FetchContext, hops: number): Promise<Loaded> {
    const res = await client.get(url, {
      accept: 'page',
      signal: fetching.signal,
      deadline: fetching.deadline,
      stopAt: (next) => {
        const { kind } = parseMapsUrl(next.href);
        return (kind !== 'unknown' && kind !== 'short') || !GOOGLE_HOST.test(hostOf(next));
      },
    });
    if (res.kind === 'redirect') {
      // some short links (share.google) lead to ordinary pages
      return load(normalizeUrl(res.url), fetching, hops + 1);
    }
    return { ttl: FAILURE_TTL, page: mapsPage(url.href, { kind: 'unknown' }) };
  }

  /** Adds the hosted reader's text to a page that our own extraction could not read. */
  async function withReader(page: ScrapedPage, fetching: FetchContext): Promise<ScrapedPage> {
    const key = ctx.env.jinaApiKey;
    if (!key || page.text.length >= THIN_TEXT) return page;
    try {
      const signal = fetching.signal ?? new AbortController().signal;
      const read = await readWithJina(ctx.http, key, page.url, signal);
      const better = read.text.length > page.text.length;
      // `reader` even when it did not help: the link was sent to a third party either way
      return {
        ...page,
        via: 'reader',
        title: page.title ?? read.title,
        text: better ? read.text : page.text,
      };
    } catch (err) {
      throwIfAborted(fetching.signal);
      ctx.logger.warn('page reader failed', { error: err });
      return { ...page, via: 'reader' };
    }
  }

  async function loadGeneric(url: URL, fetching: FetchContext, hops: number): Promise<Loaded> {
    let res: SafeResponse;
    try {
      res = await client.get(url, {
        accept: 'page',
        signal: fetching.signal,
        deadline: fetching.deadline,
        // a shortener can lead to a video or a map, which have better handlers
        stopAt: (next) => hops < MAX_HOPS && classify(next).kind !== 'page',
      });
    } catch (err) {
      const refused = err instanceof WebFetchError && (err.code === 'upstream' || err.code === 'not_found');
      const hint = refused ? listingHint(url) : undefined;
      if (!hint) throw err;
      return { ttl: FAILURE_TTL, page: listingPage(url, hint) };
    }
    if (res.kind === 'redirect') return load(normalizeUrl(res.url), fetching, hops + 1);

    const finalUrl = normalizeUrl(res.url);
    let page: ScrapedPage;
    if (res.contentType === 'text/plain' && !/^\s*<(?:!doctype html|!--|html|head|body)/i.test(res.text)) {
      const text = cleanText(clip(res.text, MAX_PAGE_TEXT * 4));
      page = { url: finalUrl.href, text: clip(text, MAX_PAGE_TEXT), structured: [], via: 'html' };
    } else {
      const { title, description, siteName, author, imageUrl, structured, text } = extractPage(
        res.text,
        finalUrl.href,
      );
      page = {
        url: finalUrl.href,
        title,
        description,
        siteName,
        author,
        imageUrl,
        structured,
        text,
        via: 'html',
      };
    }
    // a bot check instead of the listing says nothing, the address does
    const hint = page.text.length < THIN_TEXT ? listingHint(finalUrl) : undefined;
    if (hint) return { ttl: FAILURE_TTL, page: listingPage(finalUrl, hint) };
    page = await withReader(page, fetching);
    return { ttl: page.text ? PAGE_TTL : FAILURE_TTL, page };
  }

  function load(url: URL, fetching: FetchContext, hops: number): Promise<Loaded> {
    const maps = parseMapsUrl(url.href);
    if (maps.kind !== 'unknown' && maps.kind !== 'short') {
      return Promise.resolve({ ttl: PAGE_TTL, page: mapsPage(url.href, maps) });
    }
    const target = hops > MAX_HOPS ? { kind: 'page' as const } : classify(url);
    switch (target.kind) {
      case 'maps':
        return loadShortLink(url, fetching, hops);
      case 'youtube':
        return loadYouTube(target.videoId, fetching);
      case 'tiktok':
        return loadTikTok(url, target.short, fetching);
      case 'oembed':
        return loadOEmbed(url, target, fetching);
      case 'login_wall':
        return loadLoginWall(url, target.siteName, fetching);
      case 'page':
        return loadGeneric(url, fetching, hops);
    }
  }

  return {
    async fetchPage(input, signal) {
      throwIfAborted(signal);
      // a full maps link is decoded from the address alone: nothing to request
      const maps = parseMapsUrl(input);
      if (maps.kind !== 'unknown' && maps.kind !== 'short') return mapsPage(input, maps);

      const url = normalizeUrl(client.check(input));
      const key = `web:page:${url.href}`;
      const cached = await ctx.cache.get<CacheEntry>(key);
      if (cached) {
        if (!cached.ok) throw new WebFetchError(cached.code, cached.message);
        return structuredClone(cached.page);
      }

      const deadline = AbortSignal.timeout(timeoutMs);
      const waiting = anySignal([signal, deadline]);
      const queuedAt = performance.now();
      let waited: number | undefined;
      try {
        const { page, ttl } = await perHost(
          hostOf(url),
          () =>
            overall.run(() => {
              waited = performance.now() - queuedAt;
              return load(url, { client, signal, deadline }, 0);
            }, waiting),
          waiting,
        );
        await ctx.cache.set<CacheEntry>(key, { ok: true, page }, ttl);
        return structuredClone(page);
      } catch (err) {
        if (signal?.aborted) throw abortedError(signal.reason);
        // our own congestion says nothing about the page, so it is not remembered
        if (waited === undefined)
          throw new WebFetchError('timeout', 'Too many pages are being read right now');
        const congested = waited > timeoutMs / 4 && err instanceof WebFetchError && err.code === 'timeout';
        if (err instanceof WebFetchError && !congested) {
          ctx.logger.debug('page fetch failed', { host: hostOf(url), code: err.code });
          await ctx.cache.set<CacheEntry>(
            key,
            { ok: false, code: err.code, message: err.message },
            FAILURE_TTL,
          );
        }
        throw err;
      }
    },
  };
}
