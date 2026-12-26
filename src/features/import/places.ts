/**
 * The places of an import: which to keep, how one becomes a saved item or a stop, and which day of
 * a trip suits it. Names and addresses from Google never leave this view: what is kept is the name
 * the source used, the place id and coordinates.
 */

import { destinationNow } from '../../lib/trip/selectors.ts';
import { bestDayForPlace, sameName } from '../../../shared/engine/bestDay.ts';
import { haversineMeters } from '../../../shared/engine/geo.ts';
import { applyOps } from '../../../shared/engine/ops.ts';
import { insertActivityAtBestSlot } from '../../../shared/engine/schedule.ts';
import { isSafeHttpUrl } from '../../../shared/links.ts';
import type { ItineraryOp, NewActivity } from '../../../shared/ops.ts';
import type {
  ActivityType,
  ExtractedPlace,
  Itinerary,
  LatLng,
  PlaceSummary,
  WishlistItem,
} from '../../../shared/schemas.ts';

/** The traveler's choice of the place behind a row that was not found. */
export function withMatch(extracted: ExtractedPlace, chosen: PlaceSummary): ExtractedPlace {
  // Google's name and address may be shown while choosing, not kept: the source's name stays
  const place: PlaceSummary =
    chosen.provider === 'google'
      ? {
          provider: chosen.provider,
          id: chosen.id,
          name: extracted.name,
          ...(chosen.location ? { location: chosen.location } : {}),
        }
      : chosen;
  const matched = { ...extracted, place };
  // the match says where it is now, not the source's own pin
  delete matched.location;
  delete matched.around;
  return matched;
}

export const coordinatesOf = (extracted: ExtractedPlace) => extracted.place?.location ?? extracted.location;

/** Whether two rows mean the same place. */
function samePlace(a: ExtractedPlace, b: ExtractedPlace): boolean {
  if (a.place && b.place) return a.place.id === b.place.id;
  return sameName(a.name, b.name) && (!a.city || !b.city || sameName(a.city, b.city));
}

/** The day of the trip that already has this place, if any. */
export function dayWith(trip: Itinerary, extracted: ExtractedPlace): number | null {
  const day = trip.days.find((d) =>
    d.activities.some(
      (a) => (extracted.place && a.place?.id === extracted.place.id) || sameName(a.title, extracted.name),
    ),
  );
  return day?.dayNumber ?? null;
}

export function isSaved(wishlist: readonly WishlistItem[], extracted: ExtractedPlace): boolean {
  return wishlist.some((item) => item.places?.some((place) => samePlace(place, extracted)) ?? false);
}

/** Further than this from every stop of a trip is another journey. */
const ELSEWHERE_METERS = 300_000;

/** Tells places of other journeys apart: people keep all their maps favorites in one list. */
function elsewhere(trip: Itinerary | undefined): (extracted: ExtractedPlace) => boolean {
  const stops = (trip?.days ?? []).flatMap((day) => day.activities.flatMap((a) => a.coordinates ?? []));
  return (extracted) => {
    const at: LatLng | undefined = coordinatesOf(extracted) ?? extracted.around;
    if (!at || stops.length === 0) return false;
    return stops.every((stop) => haversineMeters(stop, at) > ELSEWHERE_METERS);
  };
}

export interface ReviewRow {
  row: number;
  /** With the traveler's own match applied. */
  extracted: ExtractedPlace;
  chosen: boolean;
  /** Why it starts unticked. */
  already?: { kind: 'saved' } | { kind: 'planned'; day: number };
  /** Nowhere near this trip: starts unticked as well. */
  far: boolean;
}

export function reviewRows(
  item: WishlistItem,
  edits: { choices: Readonly<Record<number, boolean>>; fixed: Readonly<Record<number, PlaceSummary>> },
  trip?: Itinerary,
): ReviewRow[] {
  const isFar = elsewhere(trip);
  return (item.places ?? []).map((original, row) => {
    const match = edits.fixed[row];
    const extracted = match ? withMatch(original, match) : original;
    const day = trip ? dayWith(trip, extracted) : null;
    const already: ReviewRow['already'] =
      day !== null
        ? { kind: 'planned', day }
        : trip && isSaved(trip.wishlist, extracted)
          ? { kind: 'saved' }
          : undefined;
    const far = already === undefined && isFar(extracted);
    // a choice made stays made, whichever trip it is then compared with
    const chosen = edits.choices[row] ?? !(already || far);
    return { row, extracted, chosen, far, ...(already ? { already } : {}) };
  });
}

/* Becoming a stop ----------------------------------------------------------------------------- */

const MINUTES: Partial<Record<ActivityType, number>> = {
  culture: 90,
  food: 75,
  nature: 90,
  leisure: 90,
  nightlife: 120,
};

/** The page something came from, when it may be linked to. */
export function sourceLink(item: WishlistItem): { url: string; label: string } | undefined {
  const url = [item.source?.url, item.type === 'url' ? item.content : undefined].find(isSafeHttpUrl);
  if (!url) return undefined;
  const label = item.source?.siteName || new URL(url).hostname.replace(/^www\./, '');
  return { url, label };
}

export function activityFor(extracted: ExtractedPlace, item: WishlistItem): NewActivity {
  const type = extracted.category ?? 'custom';
  const { place } = extracted;
  const address = place && place.provider !== 'google' ? place.address : undefined;
  const coordinates = coordinatesOf(extracted);
  const source = sourceLink(item);
  return {
    title: extracted.name.trim().slice(0, 200) || 'Saved place',
    type,
    durationMinutes: MINUTES[type] ?? 60,
    ...(extracted.note ? { description: extracted.note.slice(0, 2000) } : {}),
    ...(address ? { location: address.slice(0, 300) } : {}),
    ...(place ? { place: { provider: place.provider, id: place.id } } : {}),
    ...(coordinates ? { coordinates } : {}),
    ...(source ? { links: [{ kind: 'info', label: source.label, url: source.url }] } : {}),
  };
}

/** The day that suits a place (see the engine's `bestDayForPlace`). */
export function bestDayFor(trip: Itinerary, extracted: ExtractedPlace): number | null {
  const wanted = { city: extracted.city, coordinates: coordinatesOf(extracted) };
  const best = bestDayForPlace(trip, wanted, destinationNow(trip).date);
  return best?.dayNumber ?? null;
}

export interface PlannedStops {
  ops: ItineraryOp[];
  /** Day numbers that receive something, ascending. */
  days: number[];
}

/** The operations that put these places into the plan, each on the day asked for or the best one. */
export function planStops(
  trip: Itinerary,
  places: readonly ExtractedPlace[],
  item: WishlistItem,
  where: number | 'best',
): PlannedStops {
  const ops: ItineraryOp[] = [];
  const days = new Set<number>();
  // each choice sees what the ones before it did to the plan
  let draft = trip;
  for (const extracted of places) {
    const dayNumber = where === 'best' ? bestDayFor(draft, extracted) : where;
    const day = draft.days.find((d) => d.dayNumber === dayNumber);
    if (!day) continue;
    const activity = activityFor(extracted, item);
    const { index } = insertActivityAtBestSlot(day, {
      description: '',
      location: '',
      estimatedCost: 0,
      isLocked: false,
      feedback: 'neutral',
      ...activity,
      id: `candidate-${ops.length}`,
    });
    const op: ItineraryOp = { op: 'add_activity', dayNumber: day.dayNumber, index, activity };
    ops.push(op);
    days.add(day.dayNumber);
    draft = applyOps(draft, [op]).itinerary;
  }
  return { ops, days: [...days].sort((a, b) => a - b) };
}
