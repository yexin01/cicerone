/**
 * The research stage: where the destination is, and what the world knows about the travel dates.
 * Every source is optional and time-boxed; the plan is made with whatever answered.
 */
import type { GroundingInfo } from '../../../shared/api.ts';
import { formatDate, haversineMeters } from '../../../shared/engine/index.ts';
import type { DailyWeather, LatLng, SourceRef } from '../../../shared/schemas.ts';
import { clip } from '../../lib/prompt.ts';
import type {
  AppDeps,
  CountryFacts,
  GeocodeResult,
  PublicHoliday,
  WebSearchResult,
  WikiSummary,
} from '../../types.ts';
import { tolerate } from './async.ts';
import type { TripRequest } from './context.ts';
import { languageCode } from './context.ts';
import { CAPS, type Limits } from './limits.ts';
import { groundedResearchPrompt, type ResearchNotes } from './prompts.ts';
import { cleanName, fold } from './text.ts';

export const CITY_RADIUS_METERS = 75_000;
const REGION_RADIUS_METERS = 2_000_000;

export interface Area {
  center?: LatLng;
  /** Places further from the centre are not in the destination. */
  radiusMeters: number;
  countryCode?: string;
}

export interface Research extends Area {
  /** The destination is a whole country or region, so its cities may be far apart. */
  wide: boolean;
  country: CountryFacts | null;
  timeZone?: string;
  holidays: PublicHoliday[];
  weather: Map<string, DailyWeather>;
  guide: { title: string; url: string; sections: Record<string, string> } | null;
  search: WebSearchResult[];
  /** Names of notable things near the centre, from an encyclopaedia rather than the places service. */
  nearby: string[];
  grounded?: { text: string; grounding: GroundingInfo };
}

export const isHttpUrl = (url: string) => /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(url);

function countryCode(value: string | undefined): string | undefined {
  const code = value?.trim().toUpperCase();
  return code && /^[A-Z]{2}$/.test(code) ? code : undefined;
}

function validZone(zone: string | null): string | undefined {
  if (!zone) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone;
  } catch {
    return undefined;
  }
}

/** The first of several destinations in one string ("Rome, Florence and Venice"). */
const firstPart = (destination: string) =>
  destination.split(/\s*(?:[,;&+/]|\band\b|\bthen\b|→|->)\s*/i)[0]?.trim();

async function locate(deps: AppDeps, request: TripRequest, ms: number, signal: AbortSignal) {
  const picked = request.input.destinationPlace;
  const geocode = (query: string) =>
    tolerate(
      (s) => deps.geocoding.geocode({ query, limit: 1, signal: s }),
      [] as GeocodeResult[],
      ms,
      signal,
    ).then((found) => found[0]);

  let found = await geocode(request.destination);
  const first = firstPart(request.destination);
  if (!found && !picked?.location && first && first !== request.destination) found = await geocode(first);

  const center = picked?.location ?? found?.location;
  const isCountry = await tolerate(() => deps.facts.findCountry(request.destination), null, ms, signal);
  // a geocoder's box only counts when it describes the same spot the traveler picked
  const box =
    found && center && haversineMeters(found.location, center) < 100_000 ? found.boundingBox : undefined;
  const halfDiagonal = box
    ? haversineMeters({ lat: box.south, lng: box.west }, { lat: box.north, lng: box.east }) / 2
    : 0;
  const wide =
    Boolean(isCountry) ||
    ['country', 'state', 'region'].includes(found?.kind ?? '') ||
    halfDiagonal > 150_000;
  const radiusMeters = isCountry
    ? REGION_RADIUS_METERS
    : Math.min(REGION_RADIUS_METERS, Math.max(CITY_RADIUS_METERS, halfDiagonal * 1.2, wide ? 300_000 : 0));

  return {
    center,
    radiusMeters,
    wide,
    countryCode: countryCode(picked?.countryCode ?? isCountry?.code ?? found?.countryCode),
  };
}

async function webResearch(
  deps: AppDeps,
  request: TripRequest,
  code: string | undefined,
  ms: number,
  signal: AbortSignal,
): Promise<WebSearchResult[]> {
  const { search } = deps;
  if (!search) return [];
  const month = formatDate(request.input.startDate, 'en-US', { month: 'long', year: 'numeric' });
  const queries = ['closures and strikes', 'events and festivals', 'visitor tips'].map(
    (topic) => `${request.destination} ${topic} ${month}`,
  );
  const results = await Promise.all(
    queries.map((query) =>
      tolerate(
        (s) =>
          search.search({
            query,
            maxResults: 4,
            countryCode: code,
            languageCode: languageCode(request.preferences),
            signal: s,
          }),
        [] as WebSearchResult[],
        ms,
        signal,
      ),
    ),
  );
  const unique = new Map(
    results
      .flat()
      .filter((r) => isHttpUrl(r.url))
      .map((r) => [r.url, r]),
  );
  return [...unique.values()].slice(0, CAPS.sources);
}

/**
 * Candidate material that may be shown whatever the places provider returns: with Google in
 * reference mode a category search only echoes the query, so it is never used for this. A query as
 * general as this one asks the encyclopaedia for whatever has a page around the centre.
 */
async function nearbyPages(
  deps: AppDeps,
  name: string,
  area: Area,
  lang: string | undefined,
  ms: number,
  signal: AbortSignal,
): Promise<string[]> {
  const { center, radiusMeters } = area;
  if (!center || !name) return [];
  const pages = await tolerate(
    (s) => deps.knowledge.search({ query: 'sights', near: center, lang, limit: 20, signal: s }),
    [] as WikiSummary[],
    ms,
    signal,
  );
  const titles = pages
    .filter((page) => page.location && haversineMeters(center, page.location) <= radiusMeters)
    .map((page) => cleanName(page.title, 80))
    .filter((title) => title && fold(title) !== fold(name));
  return [...new Set(titles)];
}

/** Opt-in only: a Search-grounded look at the dates. Its sources are shown, never stored. */
async function groundedResearch(
  deps: AppDeps,
  request: TripRequest,
  dates: string[],
  ms: number,
  signal: AbortSignal,
): Promise<Research['grounded']> {
  const { llm } = deps;
  if (!deps.env.plannerGoogleGrounding || !llm) return undefined;
  const { system, prompt } = groundedResearchPrompt(
    request.destination,
    dates[0] ?? request.input.startDate,
    dates.at(-1) ?? request.input.startDate,
  );
  return tolerate(
    async (s) => {
      const answer = await llm.generateText({
        tier: 'fast',
        purpose: 'planner.research',
        system,
        prompt,
        grounding: { googleSearch: true, languageCode: languageCode(request.preferences) },
        signal: s,
      });
      return {
        text: answer.text,
        grounding: {
          sources: answer.sources,
          searchQueries: answer.searchQueries,
          searchEntryPointHtml: answer.searchEntryPointHtml,
        },
      };
    },
    undefined,
    ms,
    signal,
  );
}

export async function researchTrip(
  deps: AppDeps,
  request: TripRequest,
  dates: string[],
  limits: Limits,
  signal: AbortSignal,
): Promise<Research> {
  const ms = limits.researchMs;
  const place = await locate(deps, request, ms, signal);
  const { center, countryCode: code } = place;
  const start = dates[0] ?? request.input.startDate;
  const end = dates.at(-1) ?? start;
  const lang = languageCode(request.preferences)?.slice(0, 2);
  const guideFor = cleanName(request.input.destinationPlace?.name) || firstPart(request.destination) || '';

  const [country, timeZone, guide, holidays, weather, search, grounded, nearby] = await Promise.all([
    code ? tolerate(() => deps.facts.country(code), null, ms, signal) : null,
    center ? tolerate((s) => deps.geocoding.timeZone(center, s), null, ms, signal) : null,
    tolerate((s) => deps.knowledge.travelGuide(guideFor, lang, s), null, ms, signal),
    code
      ? tolerate(
          (s) => deps.facts.holidays({ countryCode: code, start, end, signal: s }),
          null as PublicHoliday[] | null,
          ms,
          signal,
        )
      : null,
    center
      ? tolerate(
          (s) => deps.weather.getDaily({ location: center, start, end, signal: s }),
          [] as DailyWeather[],
          ms,
          signal,
        )
      : [],
    webResearch(deps, request, code, ms, signal),
    groundedResearch(deps, request, dates, ms * 2, signal),
    nearbyPages(deps, guideFor, place, lang, ms, signal),
  ]);

  return {
    ...place,
    country,
    timeZone: validZone(timeZone),
    guide,
    holidays: (holidays ?? []).filter((h) => h.date >= start && h.date <= end),
    weather: new Map(weather.map((day) => [day.date, day])),
    search,
    grounded,
    nearby,
  };
}

/** The guide sections that help plan days, by their key, with the heading the model reads. */
const GUIDE_HEADINGS: Readonly<Record<string, string>> = {
  understand: 'Understand',
  see: 'See',
  do: 'Do',
  eat: 'Eat',
  get_around: 'Get around',
  stay_safe: 'Stay safe',
  respect: 'Respect',
};
/** Keys are lower snake case by contract; "Get around" is read the same way. */
const headingFor = (name: string) => GUIDE_HEADINGS[fold(name).trim().replace(/\s+/g, '_')];

/** The research as prompt input, trimmed. */
export function researchNotes(research: Research): ResearchNotes {
  const sections = Object.entries(research.guide?.sections ?? {}).flatMap(([name, text]) => {
    const heading = headingFor(name);
    return heading ? [[heading, clip(text, 1200)] as const] : [];
  });
  return {
    guide: sections.length > 0 ? Object.fromEntries(sections) : undefined,
    nearby: research.nearby.length > 0 ? research.nearby : undefined,
    search: research.search.length
      ? research.search.map((r) => ({ title: clip(r.title, 160), snippet: clip(r.snippet, 400) }))
      : undefined,
    liveResearch: research.grounded ? clip(research.grounded.text, 3000) : undefined,
  };
}

/** Pages the plan relied on. Grounded sources are view-time content and are not among them. */
export function researchSources(research: Research): SourceRef[] {
  const sources: SourceRef[] = [];
  if (research.guide && researchNotes(research).guide && isHttpUrl(research.guide.url)) {
    sources.push({
      title: `Wikivoyage: ${research.guide.title}`,
      url: research.guide.url,
      kind: 'wikipedia',
    });
  }
  for (const result of research.search) {
    sources.push({
      title: clip(cleanName(result.title, 160) || result.url, 160),
      url: result.url,
      domain: domainOf(result.url),
      kind: 'web',
    });
  }
  return sources.slice(0, CAPS.sources);
}

function domainOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}
