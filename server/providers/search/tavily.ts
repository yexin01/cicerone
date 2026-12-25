/**
 * Tavily web search (`POST /search`). Implemented from documentation (the request shapes of Tavily's
 * published SDKs), unverified live: check with `scripts/smoke/facts.ts` once a key is configured.
 */
import { z } from 'zod';
import { AppError } from '../../lib/errors.ts';
import type { WebSearchProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { freshSince, searchWith, type SearchQuery } from './results.ts';

const URL_SEARCH = 'https://api.tavily.com/search';

/** Tavily takes English country names, not codes; these are the places people most often travel. */
const COUNTRIES: Record<string, string> = Object.fromEntries(
  (
    'AE:united arab emirates,AR:argentina,AT:austria,AU:australia,BE:belgium,BG:bulgaria,BR:brazil,' +
    'CA:canada,CH:switzerland,CL:chile,CN:china,CO:colombia,CR:costa rica,CU:cuba,CY:cyprus,' +
    'CZ:czech republic,DE:germany,DK:denmark,DO:dominican republic,EE:estonia,EG:egypt,ES:spain,' +
    'FI:finland,FR:france,GB:united kingdom,GE:georgia,GR:greece,HR:croatia,HU:hungary,ID:indonesia,' +
    'IE:ireland,IL:israel,IN:india,IS:iceland,IT:italy,JM:jamaica,JO:jordan,JP:japan,KE:kenya,' +
    'KR:south korea,LK:sri lanka,LT:lithuania,LU:luxembourg,LV:latvia,MA:morocco,MT:malta,' +
    'MV:maldives,MX:mexico,MY:malaysia,NL:netherlands,NO:norway,NP:nepal,NZ:new zealand,PA:panama,' +
    'PE:peru,PH:philippines,PL:poland,PT:portugal,RO:romania,RS:serbia,SE:sweden,SG:singapore,' +
    'SI:slovenia,SK:slovakia,TH:thailand,TN:tunisia,TR:turkey,TW:taiwan,TZ:tanzania,US:united states,' +
    'UY:uruguay,VN:vietnam,ZA:south africa'
  )
    .split(',')
    .map((entry) => entry.split(':') as [string, string]),
);

const languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });

/** `fr-CA` becomes `french`; unknown codes are left out. */
function languageName(code: string | undefined): string | undefined {
  const primary = code?.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  if (!/^[a-z]{2,3}$/.test(primary)) return undefined;
  return languageNames.of(primary === 'nb' ? 'no' : primary)?.toLowerCase();
}

const Response = z.object({
  results: z.array(
    z.object({
      title: z.unknown().optional(),
      url: z.unknown().optional(),
      content: z.unknown().optional(),
      published_date: z.unknown().optional(),
    }),
  ),
});

export function createTavilySearch(ctx: ProviderContext): WebSearchProvider {
  const post = async (body: object, signal: AbortSignal | undefined) =>
    ctx.http.fetchJson<unknown>(URL_SEARCH, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ctx.env.tavilyApiKey ?? ''}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
      timeoutMs: 10_000,
      retries: 1,
      label: 'tavily.search',
    });

  async function request(q: SearchQuery, query: string, maxResults: number) {
    const basics = {
      query,
      max_results: maxResults,
      search_depth: 'basic',
      topic: 'general',
      include_answer: false,
      include_raw_content: false,
      include_images: false,
      start_date: freshSince(ctx.now(), q.freshnessDays),
    };
    const country = COUNTRIES[q.countryCode?.toUpperCase() ?? ''];
    const language = languageName(q.languageCode);
    try {
      return await post({ ...basics, country, language }, q.signal);
    } catch (err) {
      // a country or language Tavily does not know must not cost the whole search
      const details = err instanceof AppError ? (err.details as { upstreamStatus?: number }) : undefined;
      const status = details?.upstreamStatus;
      if ((status !== 400 && status !== 422) || !(country || language)) throw err;
      return post(basics, q.signal);
    }
  }

  return {
    id: 'tavily',
    search: (q) =>
      searchWith(ctx, 'tavily', q, async (query, maxResults) => {
        const body = Response.safeParse(await request(q, query, maxResults));
        if (!body.success) {
          throw new AppError('upstream_error', 'Tavily answered in an unexpected shape.', {
            cause: body.error,
          });
        }
        return body.data.results.map((r) => ({
          title: r.title,
          url: r.url,
          snippet: r.content,
          publishedAt: r.published_date,
        }));
      }),
  };
}
