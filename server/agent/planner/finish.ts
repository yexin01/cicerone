/** What generate and refine share when they hand a plan back. */
import { computeBudget, haversineMeters } from '../../../shared/engine/index.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import {
  ItinerarySchema,
  type Activity,
  type ActivityWarning,
  type DailyWeather,
  type DayPlan,
  type Itinerary,
  type LatLng,
} from '../../../shared/schemas.ts';
import { knownTimeZone } from '../../../shared/storage.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import type { AppDeps, WikiSummary } from '../../types.ts';
import { centralStop, DAY_TRIP_METERS, townLocator, type Destination, type FindArea } from './areas.ts';
import { tolerate } from './async.ts';
import { CAPS } from './limits.ts';
import { nameKey, withoutStops } from './text.ts';

/** Whether places were matched by a provider that gives no names (Google strict mode). */
export const namesUnconfirmed = (content: 'full' | 'reference', itinerary: Itinerary): boolean =>
  content === 'reference' &&
  itinerary.days.some((day) => day.activities.some((a) => a.place?.provider === 'google'));

/** Problems with the providers, worth telling the traveler about. */
export function providerWarnings(
  unchecked: number,
  estimatedLegs: number,
  unnamedMatches = false,
): ActivityWarning[] {
  const warnings: ActivityWarning[] = [];
  if (unnamedMatches) {
    warnings.push({
      code: 'unverified_place',
      severity: 'info',
      message:
        'Places were located on Google Maps, but their names cannot be compared on this setup. ' +
        'Open each place to check that it is the one meant.',
    });
  }
  if (unchecked > 0) {
    warnings.push({
      code: 'unverified_place',
      severity: 'warn',
      message: 'Some places could not be checked: the places service did not answer in time.',
    });
  }
  if (estimatedLegs > 0) {
    warnings.push({
      code: 'tight_connection',
      severity: 'info',
      message: 'Some travel times are estimates from the map.',
    });
  }
  return warnings;
}

const roundUp = (amount: number) => {
  if (amount <= 0) return 0;
  const step = 10 ** Math.max(1, Math.floor(Math.log10(amount)) - 1);
  return Math.ceil(amount / step) * step;
};

/** The traveler's budget; otherwise the model's proposal when it covers the plan and is plausible. */
export function chooseBudget(
  given: number | undefined,
  proposed: number | undefined,
  planned: number,
): number {
  if (given !== undefined) return given;
  if (proposed !== undefined && proposed >= planned && proposed <= planned * 3 + 100)
    return Math.round(proposed);
  return roundUp(planned * 1.1);
}

export const plannedCost = (itinerary: Itinerary) => computeBudget(itinerary).total;

/** A picture of the destination, from the knowledge provider only. */
export async function coverImage(
  deps: AppDeps,
  { name, center, places, wide }: Destination,
  lang: string | undefined,
  ms: number,
  signal: AbortSignal,
): Promise<string | undefined> {
  // pages are found by exact title: "Rome, Italy" has none, "Rome" does
  const [title = '', region] = (places[0]?.name ?? name).split(',').map((part) => part.trim());
  const read = (page: string) => tolerate((s) => deps.knowledge.summary(page, lang, s), null, ms, signal);
  // the page called "Paris" is not about the one in Texas
  const isNamesake = (page: WikiSummary | null) =>
    Boolean(!wide && center && page?.location && haversineMeters(page.location, center) > DAY_TRIP_METERS);
  let page = await read(title);
  if (isNamesake(page)) page = region ? await read(`${title}, ${region}`) : null;
  const url = isNamesake(page) ? undefined : (page?.imageUrl ?? page?.thumbnailUrl);
  // a root-relative path is an asset of this app
  return url && (isSafeHttpUrl(url) || /^\/(?![/\\])/.test(url)) ? url : undefined;
}

/** Where some of the days are spent: close enough together to share a forecast. */
interface Base {
  location: LatLng;
  city?: string;
  dates: string[];
}

const SAME_WEATHER_METERS = 60_000;
const SAME_TOWN_METERS = 10_000;

/**
 * Where the days are spent, most of them first. A day nothing says that of is spent where the last
 * one was.
 */
function basesOf(days: readonly DayPlan[], center: LatLng | undefined): Base[] {
  const stops = days.map(centralStop);
  const bases: Base[] = [];
  let last = stops.find((stop) => stop) ?? center;
  days.forEach((day, i) => {
    last = stops[i] ?? last;
    if (!last) return;
    const location = last;
    const base = bases.find((b) => haversineMeters(b.location, location) <= SAME_WEATHER_METERS);
    if (base) base.dates.push(day.date);
    else bases.push({ location, city: day.city, dates: [day.date] });
  });
  return bases.sort((a, b) => b.dates.length - a.dates.length);
}

/** The weather of each day where it is spent, or `undefined` when there is none to go by. */
export async function forecast(
  deps: AppDeps,
  { days, center }: Pick<Itinerary, 'days' | 'center'>,
  ms: number,
  signal: AbortSignal,
  /** The days it is wanted for; all of them when absent. */
  only?: ReadonlySet<number>,
): Promise<Map<string, DailyWeather> | undefined> {
  const wanted = new Set(days.filter((d) => !only || only.has(d.dayNumber)).map((d) => d.date));
  const found = await mapLimit(
    basesOf(days, center)
      .map((base) => ({ ...base, dates: base.dates.filter((date) => wanted.has(date)).sort() }))
      .filter((base) => base.dates.length > 0)
      .slice(0, CAPS.forecasts),
    CAPS.lookupConcurrency,
    async ({ location: stop, dates }) => {
      const [start = '', end = start] = [dates[0], dates.at(-1)];
      // the weather of the town has been asked for before, and typical weather takes ten requests
      const location = center && haversineMeters(center, stop) <= SAME_TOWN_METERS ? center : stop;
      const daily = await tolerate(
        (s) => deps.weather.getDaily({ location, start, end, signal: s }),
        [] as DailyWeather[],
        ms,
        signal,
      );
      return daily.filter((d) => dates.includes(d.date));
    },
    signal,
  );
  const weather = found.flat();
  return weather.length > 0 ? new Map(weather.map((d) => [d.date, d])) : undefined;
}

/**
 * The centre, time zone and country a trip goes by. A trip through a country or a region, or to a
 * place the map is not sure of, goes by where most of its days are spent.
 */
export async function whereabouts(
  deps: AppDeps,
  trip: { destination: Destination; findArea: FindArea; timeZone?: string },
  days: readonly DayPlan[],
  ms: number,
  signal: AbortSignal,
): Promise<Pick<Itinerary, 'center' | 'timeZone' | 'countryCode'>> {
  const { destination, findArea, timeZone } = trip;
  const { name, places, center, wide, sure, box, countryCodes } = destination;
  const [countryCode] = countryCodes;
  const [base] = basesOf(days, undefined);
  const within = (point: LatLng | undefined) =>
    base && point && haversineMeters(point, base.location) <= DAY_TRIP_METERS ? point : undefined;
  if (!base || (!wide && !box && within(center))) return { center, timeZone, countryCode };

  // a day named after the whole region, or after all the towns, says nothing about where in it
  const whole = places.length > 1 ? [name] : box ? [name, name.split(',')[0] ?? ''] : [];
  const city = base.city ?? '';
  const vague = whole.map(nameKey).includes(nameKey(city));
  const town = vague ? undefined : await townLocator(findArea, destination)(city);
  // Google positions expire, and so does the middle of several of them
  const location = within(town?.center) ?? (deps.places.id === 'google' ? center : base.location);
  const [zone, place] = await Promise.all([
    tolerate((s) => deps.geocoding.timeZone(base.location, s), null, ms, signal),
    sure && countryCodes.length < 2
      ? null
      : tolerate((s) => deps.geocoding.reverse({ location: base.location, signal: s }), null, ms, signal),
  ]);
  return {
    center: location,
    timeZone: knownTimeZone(zone ?? undefined) ?? timeZone,
    countryCode: place?.countryCode ?? countryCode,
  };
}

export const tripTitle = (days: number, destination: string) =>
  `${days} ${days === 1 ? 'day' : 'days'} in ${destination}`;
export const dayTitle = (dayNumber: number, city: string) => `Day ${dayNumber} in ${city}`;

/**
 * A plan's own words were written for the stops it had then. A title or a sentence that names one
 * which has been moved away or left out since is no longer true, so it goes.
 */
export function withTrueWords<T extends { title?: string; summary?: string }>(
  written: T,
  { then, now, title }: { then: readonly string[]; now: readonly DayPlan[]; title: string },
): T {
  const stops = new Set(now.flatMap((day) => day.activities.map((a) => nameKey(a.title))));
  const gone = then.filter((name) => !stops.has(nameKey(name)));
  if (gone.length === 0) return written;
  // where nothing is planned any more, no word about it is true
  const kept = (text: string) => (stops.size > 0 ? withoutStops(text, gone) : '');
  return {
    ...written,
    ...(written.title && !kept(written.title) ? { title } : {}),
    ...(written.summary ? { summary: kept(written.summary) } : {}),
  };
}

/**
 * What is closed at the time the plan has it, in the words of the warning on the stop: who asked for a
 * place reads first of all what became of it.
 */
export const closedNotes = (days: readonly DayPlan[], about = (_stop: Activity): boolean => true): string[] =>
  days.flatMap(({ dayNumber, activities }) =>
    activities.filter(about).flatMap(({ warnings, isMandatory }) => {
      const shut = warnings?.find((w) => w.code === 'closed' && w.severity === 'error');
      const why = isMandatory ? ' You asked for it, so it is still in the plan.' : '';
      return shut ? [`Day ${dayNumber}: ${shut.message}${why}`] : [];
    }),
  );

const MAX_SUMMARY = 1200;

/**
 * What was done, in whole sentences: when there are too many of them, how many more there are. What
 * comes `last` is always told.
 */
export function inBrief(done: Iterable<string>, last: Iterable<string> = []): string {
  const lines = [...new Set(done)];
  const end = [...new Set(last)];
  const text = (count: number) => {
    const left = lines.length - count;
    const more = left > 0 ? [`And ${left} more ${left === 1 ? 'change' : 'changes'}.`] : [];
    return [...lines.slice(0, count), ...more, ...end].join(' ');
  };
  let count = lines.length;
  while (count > 0 && text(count).length > MAX_SUMMARY) count--;
  return clip(text(count), MAX_SUMMARY);
}

/** Last check before a plan leaves the server. */
export function sealItinerary(itinerary: Itinerary): Itinerary {
  const parsed = ItinerarySchema.safeParse(itinerary);
  if (!parsed.success) {
    throw new AppError('internal', 'The plan could not be completed. Please try again.', {
      retryable: true,
      cause: parsed.error,
    });
  }
  return parsed.data;
}
