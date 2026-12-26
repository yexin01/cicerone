/**
 * Re-verifying a stored trip, without a model: places lacking an id or coordinates are resolved
 * again, hours are fetched for the scheduled dates and the validator runs over the result.
 */
import type { ActivityCheck, VerifyRequest, VerifyResponse } from '../../../shared/api.ts';
import { checkOpen, describeHoursForDate, formatDate, timelineStarts } from '../../../shared/engine/index.ts';
import { activityMapsUrl } from '../../../shared/links.ts';
import { mergePreferences } from '../../../shared/personalization.ts';
import type { Activity, DayPlan, Itinerary, OpeningHours, PlaceDetails } from '../../../shared/schemas.ts';
import { anySignal } from '../../lib/abort.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import type { AppDeps } from '../../types.ts';
import { CITY_RADIUS_METERS, createAreaFinder, storedAreas } from './areas.ts';
import { runClock, tolerate } from './async.ts';
import { languageCode, pinnedPlaces, requireRealDates } from './context.ts';
import { forecast, namesUnconfirmed, providerWarnings } from './finish.ts';
import { judge, type Unconfirmed } from './judge.ts';
import { CAPS, LIMITS, type Limits } from './limits.ts';
import { createResolver, createStopFinder, placeRef, type Resolver, type Whereabouts } from './resolve.ts';
import { locateStay, townOfStay } from './stay.ts';

/** Entries of the traveler's own that name no place, unless a place was picked for them. */
const NOT_A_PLACE = new Set<Activity['type']>(['logistics', 'blocked', 'transport', 'custom']);

interface Looked {
  activity: Activity;
  details: PlaceDetails | null;
  unconfirmed?: Unconfirmed;
  /** The place was looked up and answered in this run. */
  checked: boolean;
}

async function lookAt(
  deps: AppDeps,
  resolver: Resolver,
  where: ReturnType<typeof storedAreas> & Pick<Whereabouts, 'pinned'>,
  itinerary: Itinerary,
  day: DayPlan,
  activity: Activity,
): Promise<Looked> {
  const { place } = activity;
  const unchanged = { activity, details: null, checked: false };
  if (!place && NOT_A_PLACE.has(activity.type)) return unchanged;

  if (place && place.provider === deps.places.id) {
    const details = await resolver.details(place.id, activity.title, day.date);
    if (details === undefined) return unchanged;
    if (details) {
      // stored coordinates of Google places expire, so the fresh ones replace them
      const coordinates =
        place.provider === 'google' || !activity.coordinates ? details.location : activity.coordinates;
      return {
        activity: {
          ...activity,
          ...(coordinates ? { coordinates } : {}),
          // reading the same place again says it exists, not that it is the one meant
          verification: activity.verification === 'ambiguous' ? 'ambiguous' : 'verified',
        },
        details,
        checked: true,
      };
    }
  }

  const { destination } = itinerary;
  const city = clip(day.city ?? destination, 100);
  // a client's title has no length limit, and this one goes into a search and its cache key
  const title = clip(activity.title, 200);
  const findStop = createStopFinder(resolver, {
    destination,
    home: activity.coordinates
      ? { center: activity.coordinates, radiusMeters: CITY_RADIUS_METERS }
      : await where.areaOf(day),
    locateTown: where.locateTown,
    pinned: where.pinned,
  });
  const found = await findStop(
    { name: title, query: `${title}, ${city}`, type: activity.type },
    { city, date: day.date },
  );
  switch (found.status) {
    case 'matched':
      return {
        activity: {
          ...activity,
          place: placeRef(found.place, activity.title),
          coordinates: found.place.location,
          verification: found.confidence === 'verified' ? 'verified' : 'ambiguous',
          // that it could not be found, or not be looked up, was true until now
          warnings: activity.warnings?.filter((w) => w.code !== 'unverified_place'),
        },
        details: found.details,
        unconfirmed: found.confidence === 'ambiguous' ? 'ambiguous' : undefined,
        checked: true,
      };
    case 'failed':
      // nothing was learnt, so nothing changes
      return unchanged;
    case 'closed_permanently':
      return {
        activity,
        details: { ...found.place, businessStatus: 'closed_permanently' },
        checked: false,
      };
    default:
      return {
        activity: { ...activity, verification: 'unverified' },
        details: null,
        unconfirmed: 'not_found',
        checked: false,
      };
  }
}

export async function verifyTrip(
  deps: AppDeps,
  req: VerifyRequest,
  signal: AbortSignal,
  limits: Limits = LIMITS,
): Promise<VerifyResponse> {
  const { itinerary } = req;
  const asked = req.activityIds && new Set(req.activityIds);
  const isAsked = (activity: Activity) => !asked || asked.has(activity.id);
  const within = runClock(limits.recheckMs);
  requireRealDates(itinerary.days.map((d) => d.date));
  const preferences = mergePreferences(undefined, itinerary.preferences);
  const lang = languageCode(preferences);
  const lookups = {
    // one lookup for every stop, and nothing else to spend the time on
    limits: { ...limits, verifyStageMs: limits.recheckMs },
    signal,
    languageCode: lang,
    left: () => within(Infinity, limits.finishMs),
  };
  const resolver = createResolver(deps, lookups);
  const where = {
    ...storedAreas(createAreaFinder(deps, lookups), itinerary),
    pinned: pinnedPlaces(itinerary.wishlist, deps.places.id),
  };

  const stops = itinerary.days.flatMap((day) =>
    day.activities.filter(isAsked).map((activity) => ({ day, activity })),
  );
  await resolver.prefetch(
    stops
      .slice(0, CAPS.verifyActivities)
      .flatMap(({ activity: { place } }) => (place?.provider === deps.places.id ? [place.id] : [])),
  );
  const { accommodation } = itinerary.logistics;
  const [looked, stay] = await Promise.all([
    mapLimit(
      stops,
      CAPS.lookupConcurrency,
      ({ day, activity }, i) =>
        i < CAPS.verifyActivities
          ? lookAt(deps, resolver, where, itinerary, day, activity)
          : Promise.resolve<Looked>({ activity, details: null, checked: false }),
      signal,
    ),
    asked && !req.stay
      ? accommodation
      : locateStay(deps, resolver, accommodation, {
          destination: townOfStay(itinerary),
          near: itinerary.center,
          signal: anySignal([signal, AbortSignal.timeout(lookups.left())]),
        }),
  ]);
  if (resolver.failures() > 0 && !looked.some((l) => l.checked)) {
    throw new AppError('provider_unavailable', 'Places could not be checked right now. Please try again.', {
      retryable: true,
    });
  }

  const byId = new Map(looked.map((l) => [l.activity.id, l]));
  const hours: Record<string, OpeningHours> = {};
  const unconfirmed = new Map<string, Unconfirmed>();
  for (const { activity, details, unconfirmed: reason } of looked) {
    if (activity.place && details?.openingHours) hours[activity.place.id] = details.openingHours;
    if (reason) unconfirmed.set(activity.id, reason);
  }

  const refreshed: Itinerary = {
    ...itinerary,
    days: itinerary.days.map((day) => ({
      ...day,
      activities: day.activities.map((a) => byId.get(a.id)?.activity ?? a),
    })),
  };
  const judged = judge(refreshed, {
    hours,
    preferences,
    unconfirmed,
    weather: await tolerate(
      (s) => forecast(deps, refreshed, limits.researchMs, s),
      undefined,
      within(limits.finishMs),
      signal,
    ),
  });

  const checks = judged.itinerary.days.flatMap((day) => {
    const starts = timelineStarts(day.activities);
    const weekday = formatDate(day.date, 'en-US', { weekday: 'short' });
    return day.activities.flatMap((activity, i): ActivityCheck[] => {
      if (!isAsked(activity)) return [];
      const found = byId.get(activity.id);
      const gone = found?.details?.businessStatus === 'closed_permanently';
      const open = activity.place ? hours[activity.place.id] : undefined;
      const start = starts[i];
      const warnings = [...(activity.warnings ?? [])].filter((w) => !(gone && w.code === 'closed'));
      if (gone) {
        warnings.push({
          code: 'closed',
          severity: 'error',
          message: `"${clip(activity.title, 80)}" has closed permanently.`,
        });
      }
      const url = found?.checked ? activityMapsUrl(activity, judged.itinerary) : null;
      return [
        {
          activityId: activity.id,
          verification: activity.verification ?? 'unverified',
          warnings,
          ...(found?.checked && activity.place ? { place: activity.place } : {}),
          ...(found?.checked && activity.coordinates ? { coordinates: activity.coordinates } : {}),
          ...(url ? { googleMapsUrl: url } : {}),
          ...(gone
            ? { openAtScheduledTime: false }
            : open && start !== null && start !== undefined
              ? {
                  openAtScheduledTime:
                    checkOpen(open, day.date, start, activity.durationMinutes).status === 'open',
                  hoursForDay: `${weekday} ${describeHoursForDate(open, day.date, 'en-US')}`,
                }
              : {}),
        },
      ];
    });
  });

  // only a run that looked up every place may date the trip's stored place data
  const placed = looked.filter((l) => l.activity.place);
  const stayCoordinates = stay === accommodation ? undefined : stay.coordinates;
  const complete =
    !asked &&
    placed.length > 0 &&
    placed.every((l) => l.checked) &&
    (accommodation.place?.provider !== 'google' || stayCoordinates !== undefined);
  const checkedAt = deps.now().toISOString();
  return {
    checks,
    tripWarnings: [
      ...judged.tripWarnings,
      ...providerWarnings(
        resolver.failures() + Math.max(0, stops.length - CAPS.verifyActivities),
        0,
        namesUnconfirmed(deps.places.content, itinerary),
      ),
    ],
    checkedAt,
    ...(complete ? { verifiedAt: checkedAt } : {}),
    ...(stayCoordinates ? { stayCoordinates } : {}),
    ...(stay.place && stay.place !== accommodation.place ? { stayPlace: stay.place } : {}),
    provider: deps.places.id,
  };
}
