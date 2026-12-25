/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * What may be persisted. Provider terms allow storing a Google place id indefinitely and Google
 * coordinates for 30 days, but not route results or opening-hours content, so every save goes
 * through `sanitizeForStorage` and every load through `needsRehydration`.
 */

import { API_PATHS } from './api.ts';
import type { Activity, ActivityWarningCode, Itinerary, PlaceRef } from './schemas.ts';
import { addDays, isValidDate, todayInTimeZone } from './engine/time.ts';
import { getSelectedOption } from './engine/transport.ts';

export const GOOGLE_COORDINATE_TTL_DAYS = 30;

export interface RehydrationNeeds {
  /** Travel legs between located stops are missing. */
  legs: boolean;
  /** Some Google places have no coordinates (never resolved, or expired). */
  coordinates: boolean;
  /** Places and opening hours should be re-checked. */
  verification: boolean;
}

const VERIFICATION_MAX_AGE_DAYS = 7;
const MS_PER_DAY = 86_400_000;

/** Verdicts drawn from a Google place's opening hours. */
const HOURS_WARNINGS: ReadonlySet<ActivityWarningCode> = new Set<ActivityWarningCode>([
  'closed',
  'hours_unknown',
]);
/** Their messages quote the travel time of the leg that arrives at the stop. */
const ROUTE_WARNINGS: ReadonlySet<ActivityWarningCode> = new Set<ActivityWarningCode>([
  'tight_connection',
  'far_from_previous',
  'locked_conflict',
]);

const GOOGLE_HOST =
  /(^|\.)(google\.(com|cat|[a-z]{2}|com?\.[a-z]{2})|googleapis\.com|googleusercontent\.com|ggpht\.com|gstatic\.com|goo\.gl)\.?$/i;
/** Proxy photo refs that are explicitly from another provider. Anything else counts as Google. */
const NON_GOOGLE_PHOTO_REF = /^(osm|wiki|wikipedia|wikimedia|commons|mock):/i;

function isGoogleImageUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value, 'https://relative.invalid');
  } catch {
    return false;
  }
  if (GOOGLE_HOST.test(url.hostname)) return true;
  return (
    url.pathname.endsWith(API_PATHS.placesPhoto) &&
    !NON_GOOGLE_PHOTO_REF.test(url.searchParams.get('ref') ?? '')
  );
}

/** The zone id if this runtime can use it. */
export function knownTimeZone(timeZone: string | undefined): string | undefined {
  // Offsets such as "+01:00" are accepted by `Intl` but are not zone ids.
  if (!timeZone || !/^[A-Za-z][\w+-]*(\/[\w+-]+)*$/.test(timeZone)) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return undefined;
  }
}

/** Unreadable timestamps count as old, and so does one more than a day in the future. */
function isRecent(timestamp: string | undefined, now: string, maxAgeDays: number): boolean {
  const age = Date.parse(now) - Date.parse(timestamp ?? '');
  return age <= maxAgeDays * MS_PER_DAY && age >= -MS_PER_DAY;
}

export function isGooglePlace(ref: PlaceRef | undefined): boolean {
  return ref?.provider === 'google';
}

/** Whether anything in the trip came from Google Maps Platform (and so must stay off other maps). */
export function hasGoogleContent(itinerary: Itinerary): boolean {
  const googleImage = (url: string | undefined) => url !== undefined && isGoogleImageUrl(url);
  return (
    isGooglePlace(itinerary.logistics.accommodation.place) ||
    googleImage(itinerary.coverImageUrl) ||
    itinerary.days.some((day) =>
      day.activities.some(
        (a) =>
          isGooglePlace(a.place) ||
          googleImage(a.imageUrl) ||
          (a.leg?.options.some((o) => o.source === 'google') ?? false),
      ),
    ) ||
    itinerary.wishlist.some((item) => item.places?.some((p) => p.place?.provider === 'google') ?? false)
  );
}

/** A Google ref keeps only its id: names and addresses may not be stored. */
const idOnly = (ref: PlaceRef): PlaceRef => ({ provider: ref.provider, id: ref.id });

function stripActivity(activity: Activity, keepCoordinates: boolean): void {
  const { leg } = activity;
  if (leg?.options.some((o) => o.source === 'google')) {
    // A leg that loses options is incomplete, so none are kept and the next open fetches the full
    // set again. The mode the traveler chose is their own data: it stays so it can be restored.
    if (leg.preferredMode) activity.leg = { options: [], preferredMode: leg.preferredMode };
    else delete activity.leg;
  }
  if (activity.imageUrl !== undefined && isGoogleImageUrl(activity.imageUrl)) delete activity.imageUrl;

  if (activity.place?.provider !== 'google') return;
  activity.place = idOnly(activity.place);
  // Rebuildable from the place id at view time, see `links.ts`.
  delete activity.googleMapsUrl;
  if (!keepCoordinates) delete activity.coordinates;
  dropWarnings(activity, HOURS_WARNINGS);
}

function dropWarnings(activity: Activity, codes: ReadonlySet<ActivityWarningCode>): void {
  if (!activity.warnings?.some((w) => codes.has(w.code))) return;
  activity.warnings = activity.warnings.filter((w) => !codes.has(w.code));
  if (activity.warnings.length === 0) delete activity.warnings;
}

/**
 * `isFresh` decides whether Google coordinates fetched at the given time may still be kept.
 */
function strip(itinerary: Itinerary, isFresh: (fetchedAt: string | undefined) => boolean): Itinerary {
  const copy = structuredClone(itinerary);
  const keepCoordinates = isFresh(copy.verifiedAt);

  for (const day of copy.days) {
    const arrivesByGoogleRoute = day.activities.map(
      (_, i) => getSelectedOption(day.activities[i - 1]?.leg)?.source === 'google',
    );
    day.activities.forEach((activity, i) => {
      if (arrivesByGoogleRoute[i]) dropWarnings(activity, ROUTE_WARNINGS);
      stripActivity(activity, keepCoordinates);
    });
  }

  const stay = copy.logistics.accommodation;
  if (stay.place?.provider === 'google') {
    stay.place = idOnly(stay.place);
    if (!keepCoordinates) delete stay.coordinates;
  }

  if (copy.coverImageUrl !== undefined && isGoogleImageUrl(copy.coverImageUrl)) delete copy.coverImageUrl;

  for (const item of copy.wishlist) {
    const thumbnail = item.source?.thumbnailUrl;
    if (thumbnail !== undefined && isGoogleImageUrl(thumbnail)) delete item.source?.thumbnailUrl;
    for (const extracted of item.places ?? []) {
      const { place } = extracted;
      if (place?.provider === 'google') {
        extracted.place = {
          provider: place.provider,
          id: place.id,
          // The name the imported source used, not Google's.
          name: extracted.name,
          ...(place.location && isFresh(item.createdAt) ? { location: place.location } : {}),
        };
      } else if (place?.photo && isGoogleImageUrl(place.photo.url)) {
        delete place.photo;
      }
    }
  }
  return copy;
}

/**
 * Returns a copy that is safe to write to localStorage or a database. `now` is an ISO timestamp.
 *
 * Removes every leg that holds Google route options (keeping only the traveler's chosen mode),
 * opening-hours and route warnings of Google origin, Google images and the names and addresses of Google places. Coordinates of Google
 * places survive only while `verifiedAt` is at most `GOOGLE_COORDINATE_TTL_DAYS` old. Our own text,
 * times, costs, notes and open data are untouched.
 */
export function sanitizeForStorage(itinerary: Itinerary, opts: { now: string }): Itinerary {
  return strip(itinerary, (fetchedAt) => isRecent(fetchedAt, opts.now, GOOGLE_COORDINATE_TTL_DAYS));
}

/**
 * The same rules for a copy that leaves this account. A share link or file can outlive any expiry
 * date, so Google coordinates are dropped however fresh they are.
 */
export function sanitizeForSharing(itinerary: Itinerary): Itinerary {
  return strip(itinerary, () => false);
}

function lastDate(itinerary: Itinerary): string | undefined {
  const last = itinerary.days
    .map((day) => day.date)
    .filter(isValidDate)
    .sort()
    .at(-1);
  if (last) return last;
  const { startDate, durationDays } = itinerary;
  return startDate && isValidDate(startDate) ? addDays(startDate, (durationDays ?? 1) - 1) : undefined;
}

function isOver(itinerary: Itinerary, now: string): boolean {
  const instant = new Date(now);
  const last = lastDate(itinerary);
  if (!last || Number.isNaN(instant.getTime())) return false;
  // Without a destination zone, UTC keeps the answer the same on every machine.
  return last < todayInTimeZone(knownTimeZone(itinerary.timeZone) ?? 'UTC', instant);
}

/** What the client should refresh when it opens a stored trip. `now` is an ISO timestamp. */
export function needsRehydration(itinerary: Itinerary, now: string): RehydrationNeeds {
  // A Google place can be routed by its id even before its coordinates are back.
  const located = (a: Activity) => a.coordinates !== undefined || isGooglePlace(a.place);
  const legs = itinerary.days.some((day) =>
    day.activities.some((activity, i) => {
      const next = day.activities[i + 1];
      return next !== undefined && located(activity) && located(next) && !activity.leg?.options.length;
    }),
  );
  const stay = itinerary.logistics.accommodation;
  const coordinates =
    (isGooglePlace(stay.place) && !stay.coordinates) ||
    itinerary.days.some((day) => day.activities.some((a) => isGooglePlace(a.place) && !a.coordinates));
  const verification =
    !isOver(itinerary, now) && !isRecent(itinerary.verifiedAt, now, VERIFICATION_MAX_AGE_DAYS);
  return { legs, coordinates, verification };
}
