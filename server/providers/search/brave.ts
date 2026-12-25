/**
 * Brave web search (`GET /res/v1/web/search`). Implemented from documentation (the request shapes of
 * Brave's published MCP server), unverified live: check with `scripts/smoke/facts.ts` once a key is
 * configured.
 */
import { z } from 'zod';
import { AppError } from '../../lib/errors.ts';
import type { WebSearchProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { freshSince, searchWith } from './results.ts';

const URL_SEARCH = 'https://api.search.brave.com/res/v1/web/search';

/** The values the two filters accept; anything else is rejected with 422, so it is left out. */
const COUNTRIES = new Set(
  'AR AU AT BE BR CA CL DK FI FR DE HK IN ID IT JP KR MY MX NL NZ NO CN PL PT PH RU SA ZA ES SE CH TW TR GB US'.split(
    ' ',
  ),
);
const LANGUAGES = new Set(
  (
    'ar eu bn bg ca zh-hans zh-hant hr cs da nl en en-gb et fi fr gl de el gu he hi hu is it jp kn ko lv ' +
    'lt ms ml mr nb pl pt-br pt-pt pa ro ru sr sk sl es sv ta te th tr uk vi'
  ).split(' '),
);
const LANGUAGE_ALIASES: Record<string, string> = {
  ja: 'jp',
  no: 'nb',
  pt: 'pt-pt',
  zh: 'zh-hans',
  'zh-cn': 'zh-hans',
  'zh-hk': 'zh-hant',
  'zh-tw': 'zh-hant',
};

function searchLanguage(code: string | undefined): string | undefined {
  const tag = code?.trim().toLowerCase().replace('_', '-') ?? '';
  const [primary = ''] = tag.split('-');
  return [tag, LANGUAGE_ALIASES[tag], LANGUAGE_ALIASES[primary], primary].find(
    (value) => value !== undefined && LANGUAGES.has(value),
  );
}

const Response = z.object({
  type: z.string().optional(),
  // absent when there are no web results at all
  web: z
    .object({
      results: z.array(
        z.object({
          title: z.unknown().optional(),
          url: z.unknown().optional(),
          description: z.unknown().optional(),
          page_age: z.unknown().optional(),
        }),
      ),
    })
    .optional(),
});

export function createBraveSearch(ctx: ProviderContext): WebSearchProvider {
  return {
    id: 'brave',
    search: (q) =>
      searchWith(ctx, 'brave', q, async (query, maxResults) => {
        const country = q.countryCode?.toUpperCase();
        const since = freshSince(ctx.now(), q.freshnessDays);
        const body = Response.safeParse(
          await ctx.http.fetchJson<unknown>(URL_SEARCH, {
            headers: {
              accept: 'application/json',
              'x-subscription-token': ctx.env.braveSearchApiKey ?? '',
            },
            query: {
              q: query,
              count: maxResults,
              country: country && COUNTRIES.has(country) ? country : undefined,
              search_lang: searchLanguage(q.languageCode),
              freshness: since && `${since}to${ctx.now().toISOString().slice(0, 10)}`,
              safesearch: 'moderate',
              text_decorations: false,
              result_filter: 'web',
            },
            signal: q.signal,
            timeoutMs: 10_000,
            retries: 1,
            label: 'brave.search',
          }),
        );
        // an error object also parses as "no web results" unless its type is checked
        if (!body.success || (body.data.type !== undefined && body.data.type !== 'search')) {
          throw new AppError('upstream_error', 'Brave answered in an unexpected shape.', {
            cause: body.error,
          });
        }
        return (body.data.web?.results ?? []).map((r) => ({
          title: r.title,
          url: r.url,
          snippet: r.description,
          publishedAt: r.page_age,
        }));
      }),
  };
}
