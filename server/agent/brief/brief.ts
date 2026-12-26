/**
 * The destination brief. Facts come from data providers, judgement from one model call, fresh news
 * from a grounded answer kept apart. Every source is optional and on a time budget, so the answer
 * degrades section by section instead of failing.
 */
import type { BriefRequest, BriefResponse } from '../../../shared/api.ts';
import { addDays, diffDays, formatDate } from '../../../shared/engine/time.ts';
import { renderProfileForPrompt } from '../../../shared/personalization.ts';
import {
  DestinationBriefSchema,
  type DestinationBrief,
  type SourceRef,
  type TripEvent,
} from '../../../shared/schemas.ts';
import { throwIfAborted } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import type { AppDeps } from '../../types.ts';
import { firstPlace, isCitable, outputLanguage } from './common.ts';
import { compose, guideText, type ComposeInput, type Composed, type SearchPlan } from './compose.ts';
import { attempt } from './deadline.ts';
import {
  BUDGET_MS,
  eventsWithin,
  factsAcrossBorders,
  gatherFacts,
  locate,
  tripWindow,
  type TripWindow,
} from './facts.ts';
import { fetchLive, GROUNDING_OK_KEY } from './live.ts';
import {
  cleanEntryNote,
  cleanList,
  cleanPacking,
  cleanProse,
  factsInCommon,
  plain,
  type KnownFacts,
} from './text.ts';
import { articleTitles } from './titles.ts';
import { packingWeather } from './weather.ts';

/** What the traveler may have to wait in all; the model gets whatever the data lookups left. */
const BRIEF_BUDGET_MS = 50_000;
const COMPOSE_MS = 40_000;
const LIVE_MS = 30_000;
/** A refusal to ground comes back quickly; after this long we assume grounding is working. */
const GROUNDING_DECISION_MS = 10_000;
/** Weather providers take at most a month at a time. */
const WEATHER_DAYS = 31;

/** The value of `promise`, or `undefined` if it is not there within `ms`. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The first answer to any of the `tries`, all within one budget. */
function firstFound<T>(
  deps: AppDeps,
  source: string,
  ms: number,
  signal: AbortSignal,
  tries: ((signal: AbortSignal) => Promise<T | null>)[],
): Promise<T | undefined> {
  return attempt(deps.logger, source, ms, signal, async (s) => {
    for (const get of tries) {
      const found = await get(s);
      if (found) return found;
      throwIfAborted(s);
    }
    return undefined;
  });
}

// English Wikivoyage is by far the most complete; the model writes in the traveler's language
const findGuide = (deps: AppDeps, titles: string[], signal: AbortSignal) =>
  firstFound(
    deps,
    'guide',
    BUDGET_MS.guide,
    signal,
    titles.map((title) => (s: AbortSignal) => deps.knowledge.travelGuide(title, 'en', s)),
  );

function sourceFor(title: string, url: string, kind: SourceRef['kind']): SourceRef | undefined {
  if (!isCitable(url)) return undefined;
  return { title: clip(title, 200), url, domain: new URL(url).hostname.replace(/^www\./, ''), kind };
}

/** The summary when there is no model (or it wrote nothing usable): the encyclopedia's own words. */
async function encyclopedia(
  deps: AppDeps,
  destination: string,
  titles: string[],
  language: string,
  signal: AbortSignal,
): Promise<{ summary: string; source?: SourceRef }> {
  const languages = [...new Set([language.split('-')[0] ?? 'en', 'en'])];
  const tries = languages.flatMap((lang) =>
    titles.map((title) => (s: AbortSignal) => deps.knowledge.summary(title, lang, s)),
  );
  const article = await firstFound(deps, 'summary', BUDGET_MS.summary, signal, tries);
  const extract = plain(article?.extract, 600);
  if (!article || !extract) return { summary: `Practical facts for ${firstPlace(destination)}.` };
  return { summary: extract, source: sourceFor(`Wikipedia: ${article.title}`, article.url, 'wikipedia') };
}

function searchPlan(place: string, countryCode: string | undefined, month: string): SearchPlan {
  return {
    queries: [
      { query: `${place} closures renovations strikes ${month}`, freshnessDays: 90 },
      { query: `${place} events festivals ${month}` },
    ],
    countryCode,
  };
}

/** Events the model read in search results. Their links are ours: the URL of the result it cites. */
function reportedEvents({ draft, pages }: Composed): TripEvent[] {
  return (draft.events ?? []).flatMap(({ name, date, endDate, venue, source }) => {
    const page = pages[source - 1];
    const label = plain(name, 160);
    if (!page || !label) return [];
    return [{ name: label, date, endDate, venue: plain(venue, 120), url: page.url }];
  });
}

/** A language tag in its usual form; `undefined` for a name ("Italian") or anything else. */
function languageTag(value: string | undefined): string | undefined {
  if (!value || !/^[a-z]{2,3}(?:-|$)/i.test(value)) return undefined;
  try {
    return Intl.getCanonicalLocales(value)[0];
  } catch {
    return undefined;
  }
}

/** The model's prose, with anything it must not say removed. Fields are picked one by one. */
function judgement(composed: Composed, facts: KnownFacts, language: string) {
  const { draft } = composed;
  const phrases = (draft.phrases ?? []).flatMap((entry) => {
    const phrase = plain(entry.phrase, 120);
    const translation = plain(entry.translation, 160);
    if (!phrase || !translation) return [];
    return [{ phrase, translation, pronunciation: plain(entry.pronunciation, 120) }];
  });
  const spoken = languageTag(draft.phrasesLanguage);
  // nobody needs phrases in their own language
  const foreign = spoken?.split('-')[0] !== language.toLowerCase().split('-')[0];
  const bestAreas = (draft.bestAreas ?? []).flatMap((area) => {
    const name = plain(area.name, 80);
    const why = cleanProse(area.why, facts, 240);
    return name && why ? [{ name, why }] : [];
  });
  return {
    tipping: cleanProse(draft.tipping, facts, 400),
    transportTips: cleanList(draft.transportTips, facts, 5, 240),
    safetyTips: cleanList(draft.safetyTips, facts, 6, 240),
    etiquette: cleanList(draft.etiquette, facts, 5, 240),
    ...(foreign && phrases.length > 0 ? { phrases: phrases.slice(0, 10), phrasesLanguage: spoken } : {}),
    packing: cleanPacking(draft.packing, facts),
    bestAreas: bestAreas.length > 0 ? bestAreas.slice(0, 5) : undefined,
    entryNote: cleanEntryNote(draft.entryNote, facts, language),
  };
}

export async function buildBrief(
  deps: AppDeps,
  req: BriefRequest,
  signal: AbortSignal,
): Promise<BriefResponse> {
  const started = Date.now();
  const left = (cap: number) => Math.max(1, Math.min(cap, BRIEF_BUDGET_MS - (Date.now() - started)));
  const { llm, logger } = deps;
  const destination = req.destination.trim();
  const window: TripWindow | undefined = tripWindow(req);
  const language = outputLanguage(req.language, req.profile);
  const today = deps.now().toISOString().slice(0, 10);
  // nothing is "coming up" for a trip that is over (a day of slack for time zones)
  const past = window ? window.end < addDays(today, -1) : false;
  throwIfAborted(signal);

  const place = await locate(deps, req, signal);
  throwIfAborted(signal);
  const titlesPromise = articleTitles(deps, destination, place, signal);

  const live =
    llm && deps.env.geminiSearchGrounding && !past
      ? fetchLive(
          deps,
          llm,
          { destination, countryCode: place.countryCode, window, language },
          left(LIVE_MS),
          signal,
        )
      : undefined;

  const { location, area } = place;
  const [facts, guide, weather] = await Promise.all([
    gatherFacts(deps, destination, place, window, req.homeCurrency ?? req.profile?.homeCurrency, signal),
    titlesPromise.then((titles) => findGuide(deps, titles, signal)),
    llm && location && window && !past
      ? attempt(logger, 'weather', BUDGET_MS.weather, signal, (s) => {
          const last = addDays(window.start, WEATHER_DAYS - 1);
          const end = diffDays(window.end, last) > 0 ? window.end : last;
          return deps.weather.getDaily({ location, area, start: window.start, end, signal: s });
        })
      : undefined,
  ]);
  throwIfAborted(signal);

  // Without live grounding, third-party search results go to the model instead. Whether that is
  // needed is known at once if grounding is off, else when the live call has had time to refuse.
  let search: SearchPlan | undefined;
  if (llm && deps.search && !past) {
    let needed = !live;
    if (live && !(await deps.cache.get<boolean>(GROUNDING_OK_KEY))) {
      needed = (await within(live, left(GROUNDING_DECISION_MS)))?.unavailable === true;
      throwIfAborted(signal);
    }
    const month = formatDate(window?.start ?? today, 'en-US', { month: 'long', year: 'numeric' });
    // the traveler's own words: a geocoder's short name would search for the wrong Paris
    if (needed) search = searchPlan(destination, place.countryCode, month);
  }

  let composed: Composed | undefined;
  if (llm) {
    const passport = req.passportCountry;
    const hints = (req.activityHints ?? []).map((hint) => plain(hint, 120)).filter((h) => h !== undefined);
    const input: ComposeInput = {
      destination,
      countryName: facts.countryName,
      month: window ? formatDate(window.start, 'en-US', { month: 'long', year: 'numeric' }) : undefined,
      tripDays: window ? diffDays(window.start, window.end) + 1 : undefined,
      tripDates: search ? window : undefined,
      language,
      passportCountry: passport && /^[a-z]{2}$/i.test(passport) ? passport.toUpperCase() : undefined,
      facts: {
        languages: facts.languages,
        currencyCode: facts.currency?.code,
        plugTypes: facts.plugTypes,
        drivingSide: facts.drivingSide,
      },
      weather: weather ? packingWeather(weather) : undefined,
      traveler: req.profile
        ? renderProfileForPrompt(req.profile, { language }, { maxMemories: 8 }) || undefined
        : undefined,
      // sorted, so that reordering the days does not ask for new advice
      activities: hints.length > 0 ? [...new Set(hints)].sort() : undefined,
      unconfirmed: !location && !facts.countryCode && !guide ? true : undefined,
    };
    composed = await compose(
      deps,
      llm,
      { input, guide: guide ? guideText(guide.sections) : '', search },
      left(COMPOSE_MS),
      signal,
    );
    throwIfAborted(signal);
  }

  const otherCountries = await factsAcrossBorders(
    deps,
    composed?.draft.otherCountries,
    facts.countryCode,
    signal,
  );
  const known = factsInCommon(facts, otherCountries);
  const written = composed ? cleanProse(composed.draft.summary, known, 700) : undefined;
  const fallback = written
    ? undefined
    : await encyclopedia(deps, destination, await titlesPromise, language, signal);
  const answer = live ? (await live).answer : undefined;
  throwIfAborted(signal);

  const reported = composed && window ? reportedEvents(composed) : [];
  const events =
    window && reported.length > 0
      ? eventsWithin([...(facts.events ?? []), ...reported], window)
      : facts.events;

  const sources = [
    guide ? sourceFor(`Wikivoyage: ${guide.title}`, guide.url, 'web') : undefined,
    fallback?.source,
    ...(composed?.pages ?? []).map((page) => sourceFor(page.title, page.url, 'web')),
  ].filter((source) => source !== undefined);

  const brief: DestinationBrief = DestinationBriefSchema.parse({
    ...(composed
      ? judgement(composed, known, language)
      : { entryNote: cleanEntryNote(undefined, known, language) }),
    ...facts,
    ...(otherCountries.length > 0 ? { otherCountries } : {}),
    events,
    destination,
    summary: written ?? fallback?.summary ?? '',
    sources,
    generatedAt: deps.now().toISOString(),
  });

  return { brief, advice: composed ? 'written' : 'unavailable', ...(answer ? { live: answer } : {}) };
}
