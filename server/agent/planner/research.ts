/**
 * The research stage: where the destination is, and what the world knows about the travel dates.
 * Every source is optional and time-boxed; the plan is made with whatever answered.
 */
import type { GroundingInfo } from '../../../shared/api.ts';
import { formatDate, haversineMeters } from '../../../shared/engine/index.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import type { DailyWeather, SourceRef } from '../../../shared/schemas.ts';
import { knownTimeZone } from '../../../shared/storage.ts';
import { clip } from '../../lib/prompt.ts';
import type { AppDeps, CountryFacts, PublicHoliday, WebSearchResult, WikiSummary } from '../../types.ts';
import {
  CITY_RADIUS_METERS,
  DAY_TRIP_METERS,
  locateDestination,
  type Destination,
  type FindArea,
} from './areas.ts';
import { tolerate } from './async.ts';
import type { TripRequest } from './context.ts';
import { languageCode } from './context.ts';
import { CAPS, type Limits } from './limits.ts';
import { groundedResearchPrompt, type ResearchNotes } from './prompts.ts';
import { cleanName, fold } from './text.ts';

export interface Research {
  destination: Destination;
  /** The country whose money and rules apply: the first one, when there are several. */
  country: CountryFacts | null;
  timeZone?: string;
  holidays: PublicHoliday[];
  /** At the destination's centre; empty when that says little about where the days are spent. */
  weather: Map<string, DailyWeather>;
  guide: { title: string; url: string; sections: Record<string, string> } | null;
  search: WebSearchResult[];
  /** Names of notable things near the centre, from an encyclopaedia rather than the places service. */
  nearby: string[];
  grounded?: { text: string; grounding: GroundingInfo };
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
      .filter((r) => isSafeHttpUrl(r.url))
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
  { name, center, wide }: Destination,
  lang: string | undefined,
  ms: number,
  signal: AbortSignal,
): Promise<string[]> {
  if (!center || wide) return [];
  const own = fold(name.split(',')[0] ?? name);
  const pages = await tolerate(
    (s) => deps.knowledge.search({ query: 'sights', near: center, lang, limit: 20, signal: s }),
    [] as WikiSummary[],
    ms,
    signal,
  );
  const titles = pages
    .filter((page) => page.location && haversineMeters(center, page.location) <= CITY_RADIUS_METERS)
    .map((page) => cleanName(page.title, 80))
    .filter((title) => title && fold(title) !== own);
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

/** A whole country's holidays; in a trip through several, each one says where it is kept. */
async function holidaysIn(
  deps: AppDeps,
  countries: (CountryFacts | null)[],
  codes: string[],
  start: string,
  end: string,
  ms: number,
  signal: AbortSignal,
): Promise<PublicHoliday[]> {
  const found = await Promise.all(
    codes.map(async (countryCode, i) => {
      const days = await tolerate(
        (s) => deps.facts.holidays({ countryCode, start, end, signal: s }),
        null,
        ms,
        signal,
      );
      const where = codes.length > 1 ? ` in ${countries[i]?.name ?? countryCode}` : '';
      return (days ?? []).map((day) => ({ ...day, name: `${day.name}${where}` }));
    }),
  );
  return found.flat().filter((h) => h.date >= start && h.date <= end);
}

export async function researchTrip(
  deps: AppDeps,
  asked: TripRequest,
  dates: string[],
  find: FindArea,
  limits: Limits,
  signal: AbortSignal,
): Promise<Research> {
  const ms = limits.researchMs;
  const lang = languageCode(asked.preferences)?.slice(0, 2);
  const destination = await locateDestination(deps, asked, find, { limits, signal, lang });
  const { center, area, countryCodes: codes } = destination;
  // a namesake is called by its full name from here on
  const request = { ...asked, destination: destination.name };
  const start = dates[0] ?? request.input.startDate;
  const end = dates.at(-1) ?? start;
  // the middle of a country has weather of its own
  const hub = area.radiusMeters <= DAY_TRIP_METERS ? area.center : undefined;
  const countries = Promise.all(
    codes.map((code) => tolerate(() => deps.facts.country(code), null, ms, signal)),
  );

  const [[country = null], timeZone, guide, holidays, weather, search, grounded, nearby] = await Promise.all([
    countries,
    center ? tolerate((s) => deps.geocoding.timeZone(center, s), null, ms, signal) : null,
    tolerate(
      (s) => deps.knowledge.travelGuide(destination.places[0]?.name ?? destination.name, lang, s),
      null,
      ms,
      signal,
    ),
    countries.then((facts) => holidaysIn(deps, facts, codes, start, end, ms, signal)),
    hub
      ? tolerate(
          (s) => deps.weather.getDaily({ location: hub, area: destination.box, start, end, signal: s }),
          [] as DailyWeather[],
          ms,
          signal,
        )
      : [],
    webResearch(deps, request, codes[0], ms, signal),
    groundedResearch(deps, request, dates, ms * 2, signal),
    nearbyPages(deps, destination, lang, ms, signal),
  ]);

  return {
    destination,
    country,
    timeZone: knownTimeZone(timeZone ?? undefined),
    guide,
    holidays,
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
  if (research.guide && researchNotes(research).guide && isSafeHttpUrl(research.guide.url)) {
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
