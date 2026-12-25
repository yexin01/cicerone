import type { LatLng } from '../../../../shared/schemas.ts';
import { haversineMeters } from '../../../../shared/engine/geo.ts';
/** Stand-ins for the model, the web and the places provider in import tests. */
import type { PlaceSummary, SourceRef } from '../../../../shared/schemas.ts';
import {
  LlmError,
  WebFetchError,
  type LlmObjectRequest,
  type LlmObjectResult,
  type LlmProvider,
  type PlacesProvider,
  type ScrapedPage,
  type WebFetcher,
} from '../../../types.ts';

export type Answer = (request: LlmObjectRequest<unknown>) => unknown;

/** A model that records what it was asked and replies with `answer`, validated like the real one. */
export function stubLlm(answer: Answer, sources: SourceRef[] = []) {
  const calls: LlmObjectRequest<unknown>[] = [];
  const unused = () => {
    throw new Error('the import agents only ask for objects');
  };
  const llm: LlmProvider = {
    id: 'gemini',
    async generateObject<T>(request: LlmObjectRequest<T>): Promise<LlmObjectResult<T>> {
      calls.push(request);
      const value = await answer(request);
      // tests script only what they are about; the schemas ignore the lists that do not apply
      const lists = { places: [], segments: [], stays: [], rentals: [], activities: [] };
      const object = request.schema.parse({ ...lists, ...(value as object) });
      return { object, rawText: '', sources, places: [], model: 'stub' };
    },
    generateText: unused,
    streamText: unused,
    runAgent: unused,
    describe: () => Promise.resolve({ smart: 'stub', fast: 'stub' }),
  };
  return { llm, calls };
}

export const failingLlm = (code: LlmError['code'], retryable?: boolean) =>
  stubLlm(() => {
    throw new LlmError(code, 'upstream detail that must not reach the traveler', { retryable });
  });

/** Serves the pages by address; anything else fails the way an unreachable site does. */
export function stubWeb(pages: Record<string, Partial<ScrapedPage> | WebFetchError['code']>) {
  const requested: string[] = [];
  const web: WebFetcher = {
    fetchPage(url) {
      requested.push(url);
      const page = pages[url];
      if (page === undefined) return Promise.reject(new WebFetchError('upstream', 'no such page'));
      if (typeof page === 'string') return Promise.reject(new WebFetchError(page, 'stub'));
      return Promise.resolve({ url, text: '', structured: [], via: 'html', ...page });
    },
  };
  return { web, requested };
}

/** A places provider that answers every search with `find(query)`. */
export function stubPlaces(
  find: (query: string) => Partial<PlaceSummary>[],
  opts: { id?: PlacesProvider['id']; content?: PlacesProvider['content'] } = {},
) {
  const queries: string[] = [];
  const places: PlacesProvider = {
    id: opts.id ?? 'mock',
    content: opts.content ?? 'full',
    searchText({ query, near, radiusMeters }) {
      queries.push(query);
      const found = find(query).map((p, i) => ({
        provider: opts.id ?? 'mock',
        id: `p${i}`,
        name: query,
        ...p,
      }));
      // as the real providers do: a radius is a hard limit, a bare position only a preference
      const within = (at: LatLng | undefined) =>
        !near || !radiusMeters || !at || haversineMeters(near, at) <= radiusMeters;
      return Promise.resolve(found.filter((place) => within(place.location)));
    },
    getDetails: () => Promise.resolve(null),
    autocomplete: () => Promise.resolve([]),
    resolvePhoto: () => Promise.resolve(null),
    attributions: () => [],
  };
  return { places, queries };
}
