/**
 * Wikipedia and Wikivoyage, and the freely licensed picture of an article.
 *
 * Etiquette: the shared HTTP client sends our identifying User-Agent, requests are queued (at most
 * three at a time and about 200 a minute), and answers are cached for a week. Everything returned is
 * third-party text under CC BY-SA: plain, bounded, and to be shown with its source link.
 */
import { z } from 'zod';
import { commonsImage, isValidCoordinates } from '../../../shared/links.ts';
import type { LatLng } from '../../../shared/schemas.ts';
import { createQueue } from '../../lib/concurrency.ts';
import { AppError } from '../../lib/errors.ts';
import type { HttpInit } from '../../lib/http.ts';
import type { KnowledgeProvider, WikiSummary } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { haversineMeters } from '../routing/estimate.ts';
import {
  foldWords,
  guideTitles,
  HEADINGS,
  mentionsQualifier,
  parseDestination,
  parseGuide,
  type Destination,
} from './guide.ts';
import { httpUrl, plainText } from './text.ts';
import { cachedLookup } from './upstream.ts';

const WEEK = 7 * 86_400;
const FAILURE_TTL = 600;
const EXTRACT_CHARS = 600;
/** Wikimedia serves other sites a few widths only; this one is enough for a cover. */
const COVER_WIDTH = 960;
const SEARCH_MAX = 20;
/** How far from `near` a geotagged search hit may be. */
const NEAR_METERS = 50_000;
/** The largest radius geosearch accepts. */
const GEOSEARCH_RADIUS = 10_000;

/** "Things to do", "what to see"...: nothing a text search could rank by. */
const GENERIC_WORDS = new Set(
  (
    'a and around at attraction attractions best do here highlights in interest interesting is landmark ' +
    'landmarks me must near nearby of place places point points popular see sight sights sightseeing the ' +
    'there thing things to top tourist visit what'
  ).split(' '),
);

const LANGUAGE_ALIASES: Record<string, string> = {
  fil: 'tl',
  in: 'id',
  iw: 'he',
  ji: 'yi',
  nb: 'no',
};

/** The subdomain for a BCP 47 tag. Only two or three letters ever reach the host name. */
function wikiLanguage(tag: string | undefined): string {
  const primary = tag?.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  const code = LANGUAGE_ALIASES[primary] ?? primary;
  return /^[a-z]{2,3}$/.test(code) ? code : 'en';
}

const isGeneric = (query: string) =>
  foldWords(query)
    .split(' ')
    .every((word) => word === '' || GENERIC_WORDS.has(word));

/** A title the REST API can take in its path, or `undefined`. */
function pageTitle(input: string): string | undefined {
  const title = input.replace(/\s+/g, ' ').trim();
  // "." and ".." would be read as path segments even when percent-encoded
  if (!title || title.length > 250 || title === '.' || title === '..') return undefined;
  return /[#<>[\]{}|]/.test(title) ? undefined : title;
}

/**
 * The free picture of an article, small and as wide as a cover. The article itself links the largest
 * copy there is, which can be tens of megabytes.
 */
function picturesOf({ thumbnail, originalimage: original }: z.infer<typeof RestSummary>) {
  const small = commonsImage(thumbnail?.source);
  if (!small || !original?.width) return { thumbnailUrl: small, imageUrl: small };
  const large =
    original.width > COVER_WIDTH
      ? small.replace(/\/\d+px-(?=[^/?]+(?:\?|$))/, `/${COVER_WIDTH}px-`)
      : commonsImage(original.source);
  return { thumbnailUrl: small, imageUrl: large };
}

function articleUrl(listed: string | undefined, host: string, title: string): string {
  const url = httpUrl(listed);
  if (url?.startsWith(`https://${host}/`)) return url;
  return `https://${host}/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`;
}

const location = (point: { lat: number; lon: number } | undefined): LatLng | undefined => {
  const value = point && { lat: point.lat, lng: point.lon };
  return isValidCoordinates(value) ? value : undefined;
};

/* ------------------------------------------------------------------ */
/* Response shapes (only what is read)                                 */
/* ------------------------------------------------------------------ */

const Image = z.object({ source: z.string(), width: z.number().optional() }).optional();

const RestSummary = z.object({
  type: z.string().optional(),
  title: z.string(),
  extract: z.string().optional(),
  thumbnail: Image,
  originalimage: Image,
  coordinates: z.object({ lat: z.number(), lon: z.number() }).optional(),
  content_urls: z.object({ desktop: z.object({ page: z.string() }).optional() }).optional(),
});

const Page = z.object({
  title: z.string(),
  index: z.number().optional(),
  missing: z.boolean().optional(),
  invalid: z.boolean().optional(),
  extract: z.string().optional(),
  canonicalurl: z.string().optional(),
  coordinates: z
    .array(z.object({ lat: z.number(), lon: z.number(), globe: z.string().optional() }))
    .optional(),
  pageprops: z.object({ disambiguation: z.string().optional() }).optional(),
});
type Page = z.infer<typeof Page>;

const Rename = z.array(z.object({ from: z.string(), to: z.string() })).default([]);

const ActionResponse = z.object({
  error: z.object({ code: z.string().optional() }).optional(),
  query: z
    .object({
      normalized: Rename,
      redirects: Rename,
      pages: z.array(Page).default([]),
      search: z.array(z.object({ title: z.string(), redirecttitle: z.string().optional() })).default([]),
    })
    .optional(),
});

function parseUpstream<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  throw new AppError('upstream_error', 'Wikimedia answered in an unexpected shape.', { cause: parsed.error });
}

const isDisambiguation = (page: Page) => page.pageprops?.disambiguation !== undefined;

type Guide = NonNullable<Awaited<ReturnType<KnowledgeProvider['travelGuide']>>>;

export function createWikimediaKnowledge(
  ctx: ProviderContext,
  opts: { minIntervalMs?: number } = {},
): KnowledgeProvider {
  const queue = createQueue({ concurrency: 3, minIntervalMs: opts.minIntervalMs ?? 300 });
  if (!ctx.env.mock && !ctx.env.contact && !ctx.env.siteUrl) {
    ctx.logger.warn('Wikimedia asks for a contact in the User-Agent: set CICERONE_CONTACT');
  }

  /** `null` for a 404. The body is read inside the queue slot, so that slots bound open requests. */
  const get = (url: string, init: HttpInit): Promise<unknown> =>
    queue.run(async () => {
      const res = await ctx.http.fetchRaw(url, { timeoutMs: 8_000, retries: 1, okStatuses: [404], ...init });
      return res.status === 404 ? null : res.json();
    }, init.signal);

  /** An Action API query. It reports its own errors with status 200. */
  const action = async (
    host: string,
    params: Record<string, string | number>,
    label: string,
    signal: AbortSignal | undefined,
  ) => {
    const body = await get(`https://${host}/w/api.php`, {
      query: { action: 'query', format: 'json', formatversion: 2, ...params },
      signal,
      label,
    });
    const data = parseUpstream(ActionResponse, body);
    if (data.error) {
      throw new AppError('upstream_error', 'Wikimedia refused the query.', { details: data.error });
    }
    return data.query ?? { normalized: [], redirects: [], pages: [], search: [] };
  };

  const lookup = <T>(
    key: string,
    fallback: T,
    signal: AbortSignal | undefined,
    load: () => Promise<T>,
  ): Promise<T> =>
    cachedLookup(
      ctx,
      {
        key,
        fallback,
        signal,
        ttlSeconds: WEEK,
        failureTtlSeconds: FAILURE_TTL,
        // the kind of lookup, without what was looked up
        label: key.split(':', 2).join('.'),
      },
      load,
    );

  function summary(title: string, lang?: string, signal?: AbortSignal): Promise<WikiSummary | null> {
    const wiki = wikiLanguage(lang);
    const name = pageTitle(title);
    if (!name) return Promise.resolve(null);
    const host = `${wiki}.wikipedia.org`;
    return lookup<WikiSummary | null>(`wiki:summary:${wiki}:${name}`, null, signal, async () => {
      const path = encodeURIComponent(name.replaceAll(' ', '_'));
      const body = await get(`https://${host}/api/rest_v1/page/summary/${path}`, {
        signal,
        label: 'wikipedia.summary',
      });
      if (body === null) return null;
      const page = parseUpstream(RestSummary, body);
      // "disambiguation", "no-extract" and "mainpage" are not an article about the thing asked for
      if (page.type !== undefined && page.type !== 'standard') return null;
      const extract = plainText(page.extract, EXTRACT_CHARS);
      if (!extract) return null;
      return {
        title: plainText(page.title, 250),
        extract,
        url: articleUrl(page.content_urls?.desktop?.page, host, page.title),
        lang: wiki,
        ...picturesOf(page),
        location: location(page.coordinates),
      };
    });
  }

  function search(q: Parameters<KnowledgeProvider['search']>[0]): Promise<WikiSummary[]> {
    const { signal } = q;
    const wiki = wikiLanguage(q.lang);
    const host = `${wiki}.wikipedia.org`;
    const text = plainText(q.query, 300);
    const near = isValidCoordinates(q.near) ? q.near : undefined;
    const limit = Math.min(SEARCH_MAX, Math.max(1, Math.floor(q.limit ?? 5) || 1));
    const nearby = near !== undefined && isGeneric(text);
    if (!nearby && !text) return Promise.resolve([]);

    const at = near ? `${near.lat.toFixed(3)},${near.lng.toFixed(3)}` : '';
    const key = `wiki:search:${wiki}:${at}:${limit}:${nearby ? '' : text.toLowerCase()}`;
    return lookup<WikiSummary[]>(key, [], signal, async () => {
      const generator: Record<string, string | number> = nearby
        ? {
            generator: 'geosearch',
            ggscoord: `${near.lat}|${near.lng}`,
            ggsradius: GEOSEARCH_RADIUS,
            ggslimit: Math.min(SEARCH_MAX, limit * 2),
            ggsnamespace: 0,
          }
        : {
            generator: 'search',
            gsrsearch: text,
            // spare hits, for the ones that turn out to be somewhere else
            gsrlimit: near ? Math.min(SEARCH_MAX, limit * 3) : limit,
            gsrnamespace: 0,
          };
      const found = await action(
        host,
        {
          ...generator,
          prop: 'extracts|coordinates|pageprops|info',
          exintro: 1,
          explaintext: 1,
          exsentences: 3,
          exlimit: 'max',
          colimit: 'max',
          ppprop: 'disambiguation',
          inprop: 'url',
        },
        'wikipedia.search',
        signal,
      );

      const hits = found.pages.flatMap((page) => {
        const extract = plainText(page.extract, EXTRACT_CHARS);
        if (!extract || isDisambiguation(page)) return [];
        const point = location(page.coordinates?.find((c) => (c.globe ?? 'earth') === 'earth'));
        const meters = near && point ? haversineMeters(near, point) : undefined;
        if (meters !== undefined && meters > NEAR_METERS) return [];
        const hit: WikiSummary = {
          title: plainText(page.title, 250),
          extract,
          url: articleUrl(page.canonicalurl, host, page.title),
          lang: wiki,
          location: point,
        };
        return [{ hit, rank: nearby ? (meters ?? Infinity) : (page.index ?? Infinity) }];
      });
      return hits
        .sort((a, b) => a.rank - b.rank)
        .slice(0, limit)
        .map((h) => h.hit);
    });
  }

  /** The page to read for a destination: an exact title if there is one, else a namesake-safe hit. */
  async function resolveGuideTitle(
    wiki: string,
    place: Destination,
    signal: AbortSignal | undefined,
  ): Promise<{ title: string; qualified: boolean } | null> {
    const host = `${wiki}.wikivoyage.org`;
    const candidates = guideTitles(place, wiki);
    const found = await action(
      host,
      {
        titles: candidates.map((c) => c.title).join('|'),
        redirects: 1,
        prop: 'pageprops',
        ppprop: 'disambiguation',
      },
      'wikivoyage.titles',
      signal,
    );
    const renamed = (title: string, renames: { from: string; to: string }[]) =>
      renames.find((r) => r.from === title)?.to ?? title;
    for (const candidate of candidates) {
      const title = renamed(renamed(candidate.title, found.normalized), found.redirects);
      const page = found.pages.find((p) => p.title === title);
      if (page && !page.missing && !page.invalid && !isDisambiguation(page)) {
        return { title, qualified: candidate.qualified };
      }
    }

    // the search finds other spellings ("Zurich" for "Zürich"), but only the same name is accepted
    const { search: results } = await action(
      host,
      {
        list: 'search',
        srsearch: place.primary,
        srlimit: 10,
        srnamespace: 0,
        srprop: 'redirecttitle',
      },
      'wikivoyage.search',
      signal,
    );
    const wanted = foldWords(place.primary);
    const hit = results.find(
      (r) => foldWords(r.title) === wanted || (r.redirecttitle && foldWords(r.redirecttitle) === wanted),
    );
    if (!hit || candidates.some((c) => c.title === hit.title)) return null;
    return { title: hit.title, qualified: place.qualifiers.length === 0 };
  }

  function guideIn(wiki: string, place: Destination, signal: AbortSignal | undefined): Promise<Guide | null> {
    const host = `${wiki}.wikivoyage.org`;
    const key = `voyage:guide:${wiki}:${place.full.toLowerCase()}`;
    return lookup<Guide | null>(key, null, signal, async () => {
      const target = await resolveGuideTitle(wiki, place, signal);
      if (!target) return null;
      const { pages } = await action(
        host,
        {
          titles: target.title,
          redirects: 1,
          prop: 'extracts|pageprops|info',
          explaintext: 1,
          exsectionformat: 'wiki',
          ppprop: 'disambiguation',
          inprop: 'url',
        },
        'wikivoyage.page',
        signal,
      );
      const page = pages[0];
      if (!page?.extract || page.missing || isDisambiguation(page)) return null;
      const guide = parseGuide(page.extract, wiki);
      // "Paris, Tennessee" must not be answered with the guide to Paris, France
      if (!target.qualified && !mentionsQualifier(guide, place.qualifiers, wiki)) return null;

      const sections: Record<string, string> = { ...guide.sections };
      if (!sections.understand && guide.lead) sections.understand = guide.lead;
      // a localized stub is worth less than the English guide
      if (Object.keys(sections).length < (wiki === 'en' ? 1 : 3)) return null;
      return {
        title: plainText(page.title, 250),
        url: articleUrl(page.canonicalurl, host, page.title),
        sections,
      };
    });
  }

  async function travelGuide(
    destination: string,
    lang?: string,
    signal?: AbortSignal,
  ): Promise<Guide | null> {
    const place = parseDestination(destination);
    if (!place) return null;
    const wiki = wikiLanguage(lang);
    if (wiki !== 'en' && HEADINGS.has(wiki)) {
      const localized = await guideIn(wiki, place, signal);
      if (localized) return localized;
    }
    return guideIn('en', place, signal);
  }

  return { summary, search, travelGuide };
}
