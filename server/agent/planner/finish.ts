/** What generate and refine share when they hand a plan back. */
import { computeBudget } from '../../../shared/engine/index.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import {
  ItinerarySchema,
  type ActivityWarning,
  type DailyWeather,
  type Itinerary,
} from '../../../shared/schemas.ts';
import { AppError } from '../../lib/errors.ts';
import type { AppDeps } from '../../types.ts';
import { tolerate } from './async.ts';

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
  name: string,
  lang: string | undefined,
  ms: number,
  signal: AbortSignal,
): Promise<string | undefined> {
  const summary = await tolerate((s) => deps.knowledge.summary(name, lang, s), null, ms, signal);
  const url = summary?.imageUrl ?? summary?.thumbnailUrl;
  // a root-relative path is an asset of this app
  return url && (isSafeHttpUrl(url) || /^\/(?![/\\])/.test(url)) ? url : undefined;
}

/** The forecast for the trip's dates, or `undefined` when there is none to go by. */
export async function forecast(
  deps: AppDeps,
  itinerary: Itinerary,
  ms: number,
  signal: AbortSignal,
): Promise<Map<string, DailyWeather> | undefined> {
  const { center } = itinerary;
  const start = itinerary.days[0]?.date;
  const end = itinerary.days.at(-1)?.date;
  if (!center || !start || !end) return undefined;
  const days = await tolerate(
    (s) => deps.weather.getDaily({ location: center, start, end, signal: s }),
    [] as DailyWeather[],
    ms,
    signal,
  );
  return days.length > 0 ? new Map(days.map((d) => [d.date, d])) : undefined;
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
