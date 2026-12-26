/**
 * What a map draws for a trip, independent of the map library: pins, route lines and what could not
 * be drawn. Both implementations are fed from here, so they behave the same.
 */

import { boundsOf, decodePolyline, haversineMeters } from '../../../shared/engine/geo.ts';
import { getSelectedOption } from '../../../shared/engine/transport.ts';
import { isValidCoordinates } from '../../../shared/links.ts';
import type { NewActivity } from '../../../shared/ops.ts';
import type { Activity, ExtractedPlace, Itinerary, LatLng, PlaceSummary } from '../../../shared/schemas.ts';
import { isGooglePlace } from '../../../shared/storage.ts';
import type { PreviewPlaces } from '../../lib/stores/ui.ts';
import { allStops, dayColorNumber, type Stop } from '../../lib/trip/selectors.ts';
import { stopFromPlace } from '../../lib/trip/stopFromPlace.ts';

export type PinKind = 'stop' | 'transfer' | 'stay' | 'saved' | 'preview';
export type LineMode = 'walk' | 'transit' | 'drive' | 'bicycle' | 'taxi' | 'other';

interface PinBase {
  /** Unique among all pins. For stops this is the activity id. */
  key: string;
  at: LatLng;
  /** Accessible name of the pin. */
  name: string;
  title: string;
}

export interface StopPin extends PinBase {
  kind: 'stop' | 'transfer';
  activity: Activity;
  dayNumber: number;
  date: string;
  /** Position in the day, from 1: the number the list shows. */
  number: number;
  /** 1..8, the day colour. */
  color: number;
  /** Not confirmed as a real place. */
  hollow: boolean;
  /** Belongs to another day than the one being looked at. */
  faint: boolean;
}

export interface StayPin extends PinBase {
  kind: 'stay';
}

export interface SavedPin extends PinBase {
  kind: 'saved';
  saved: ExtractedPlace;
}

export interface PreviewPin extends PinBase {
  kind: 'preview';
  /** Missing where nothing on the map was matched to it. */
  place?: PlaceSummary;
  source: PreviewPlaces['source'];
  /** What it was searched with. */
  searched?: string;
  /** The one its source is pointing at. */
  active: boolean;
}

export type MapPin = StopPin | StayPin | SavedPin | PreviewPin;

/**
 * What a pin is called in words that may be kept. A name of Google's may not; what strict mode calls
 * a suggestion (`ownLabels`) and what the traveler pasted may.
 */
export const keptTitle = (pin: PreviewPin | SavedPin, ownLabels: boolean): string | undefined =>
  pin.kind === 'preview' && pin.place?.provider === 'google' && !ownLabels ? undefined : pin.title;

/** The stop that a suggestion or a saved place becomes. */
export function stopFromPin(pin: PreviewPin | SavedPin, title: string | undefined): NewActivity {
  const known =
    pin.kind === 'saved' ? { type: pin.saved.category } : pin.searched ? { searched: pin.searched } : {};
  const place = pin.kind === 'saved' ? pin.saved.place : pin.place;
  return { ...stopFromPlace(place, { title, ...known }), coordinates: pin.at };
}

export const isStopPin = (pin: MapPin): pin is StopPin => pin.kind === 'stop' || pin.kind === 'transfer';

export interface MapLine {
  key: string;
  dayNumber: number;
  color: number;
  /** The stops this leg joins. */
  fromId: string;
  toId: string;
  path: LatLng[];
  /** A straight line between the two stops, not a route anyone measured. */
  estimated: boolean;
  mode: LineMode;
  emphasis: 'normal' | 'strong' | 'faint';
}

/** A stop that is in the plan but not on this map. */
export interface UnplacedStop {
  activityId: string;
  dayNumber: number;
  number: number;
  title: string;
  activity: Activity;
  /** `google`: it has a position, which may only be shown on a Google map. */
  reason: 'no-position' | 'google';
}

export interface MapModel {
  pins: MapPin[];
  lines: MapLine[];
  /** Stops of the days in view that are not drawn, in plan order. */
  unplaced: UnplacedStop[];
  /** Places other than stops (stay, saved, suggestions) left off because they are Google's. */
  hiddenElsewhere: number;
  /** Saved places that could be drawn, whether or not they are shown. */
  savedCount: number;
  /** What "fit day" (or the first view) should show. */
  viewPoints: LatLng[];
  /** What "fit trip" should show. */
  tripPoints: LatLng[];
  /** The day in view; `null` when all days are. */
  dayNumber: number | null;
}

export interface MapModelOptions {
  selectedDay: number | null;
  /** On any map that is not Google's: leave out everything that came from Google. */
  withholdGoogle: boolean;
  showSaved: boolean;
  preview: PreviewPlaces | null;
}

/** A saved place this close to a planned stop is that stop. */
const SAME_SPOT_METERS = 40;

const EMPTY_PATH: LatLng[] = [];

const transferTypes = new Set<Activity['type']>(['logistics', 'transport']);

export function stopName(stop: { dayNumber: number; number: number; title: string }): string {
  return `Day ${stop.dayNumber}, stop ${stop.number}: ${stop.title}`;
}

function drawable(stop: Stop, withholdGoogle: boolean): LatLng | null {
  if (withholdGoogle && isGooglePlace(stop.activity.place)) return null;
  return isValidCoordinates(stop.activity.coordinates) ? stop.activity.coordinates : null;
}

/** The route of a leg: the measured geometry when there is one, otherwise a straight line. */
function legPath(
  from: Activity,
  ends: [LatLng, LatLng],
  withholdGoogle: boolean,
): { path: LatLng[]; estimated: boolean; mode: LineMode } {
  const option = getSelectedOption(from.leg);
  const mode: LineMode = option?.mode ?? from.leg?.preferredMode ?? 'other';
  const measured =
    option?.polyline &&
    (option.source === 'google' || option.source === 'osrm' || option.source === 'valhalla') &&
    !(withholdGoogle && option.source === 'google')
      ? decodePolyline(option.polyline)
      : EMPTY_PATH;
  if (measured.length > 1 && measured.every((p) => isValidCoordinates(p))) {
    return { path: measured, estimated: false, mode };
  }
  return { path: ends, estimated: true, mode };
}

function placeKey(place: { provider: string; id: string }): string {
  return `${place.provider}:${place.id}`;
}

function stopPins(trip: Itinerary, day: number | null, withholdGoogle: boolean) {
  const pins: StopPin[] = [];
  const unplaced: UnplacedStop[] = [];
  for (const stop of allStops(trip)) {
    const { activity, dayNumber, number } = stop;
    const inView = day === null || dayNumber === day;
    const at = drawable(stop, withholdGoogle);
    if (!at) {
      if (inView) {
        unplaced.push({
          activityId: activity.id,
          dayNumber,
          number,
          title: activity.title,
          activity,
          reason: isValidCoordinates(activity.coordinates) ? 'google' : 'no-position',
        });
      }
      continue;
    }
    const kind = transferTypes.has(activity.type) ? 'transfer' : 'stop';
    // Without a verdict, only a stop matched to a place counts as confirmed.
    const hollow =
      activity.verification === 'unverified' ||
      (activity.verification === undefined && !activity.place && kind === 'stop');
    pins.push({
      key: activity.id,
      kind,
      at,
      title: activity.title,
      name: stopName({ dayNumber, number, title: activity.title }),
      activity,
      dayNumber,
      date: stop.date,
      number,
      color: dayColorNumber(dayNumber),
      hollow,
      faint: !inView,
    });
  }
  return { pins, unplaced };
}

function routeLines(
  trip: Itinerary,
  day: number | null,
  pins: StopPin[],
  withholdGoogle: boolean,
): MapLine[] {
  const at = new Map(pins.map((pin) => [pin.key, pin.at]));
  return trip.days.flatMap((plan) =>
    plan.activities.slice(1).flatMap((to, index): MapLine[] => {
      const from = plan.activities[index];
      if (!from) return [];
      // Only neighbours: a stop that cannot be drawn leaves a gap rather than an invented route.
      const start = at.get(from.id);
      const end = at.get(to.id);
      if (!start || !end) return [];
      return [
        {
          key: `${from.id}>${to.id}`,
          dayNumber: plan.dayNumber,
          color: dayColorNumber(plan.dayNumber),
          fromId: from.id,
          toId: to.id,
          ...legPath(from, [start, end], withholdGoogle),
          emphasis: day === null ? 'normal' : plan.dayNumber === day ? 'strong' : 'faint',
        },
      ];
    }),
  );
}

function savedPins(trip: Itinerary, stops: StopPin[], withholdGoogle: boolean) {
  const pins: SavedPin[] = [];
  let hidden = 0;
  const planned = new Set(
    allStops(trip).flatMap((s) => (s.activity.place ? [placeKey(s.activity.place)] : [])),
  );
  const seen = new Set<string>();
  for (const item of trip.wishlist) {
    if (item.addedToPlan) continue;
    for (const [index, saved] of (item.places ?? []).entries()) {
      const at = saved.place?.location ?? saved.location;
      if (!isValidCoordinates(at)) continue;
      const id = saved.place ? placeKey(saved.place) : `${saved.name.toLowerCase()}@${at.lat},${at.lng}`;
      if (planned.has(id) || seen.has(id)) continue;
      seen.add(id);
      if (stops.some((stop) => haversineMeters(stop.at, at) <= SAME_SPOT_METERS)) continue;
      if (withholdGoogle && isGooglePlace(saved.place)) {
        hidden += 1;
        continue;
      }
      pins.push({
        key: `saved:${item.id}:${index}`,
        kind: 'saved',
        at,
        title: saved.name,
        name: `Saved place: ${saved.name}`,
        saved,
      });
    }
  }
  return { pins, hidden };
}

const PREVIEW_PREFIX: Record<PreviewPlaces['source'], string> = {
  chat: 'Suggested in chat',
  search: 'Search result',
  alternatives: 'Alternative',
  wishlist: 'Saved place',
  import: 'Imported place',
};

function previewPins(preview: PreviewPlaces | null, withholdGoogle: boolean) {
  const pins: PreviewPin[] = [];
  let hidden = 0;
  const seen = new Set<string>();
  for (const place of preview?.places ?? []) {
    const key = `preview:${placeKey(place)}`;
    if (!isValidCoordinates(place.location) || seen.has(key)) continue;
    seen.add(key);
    if (withholdGoogle && place.provider === 'google') {
      hidden += 1;
      continue;
    }
    pins.push({
      key,
      kind: 'preview',
      at: place.location,
      title: place.name,
      name: `${PREVIEW_PREFIX[preview!.source]}: ${place.name}`,
      place,
      source: preview!.source,
      ...(preview!.searched ? { searched: preview!.searched } : {}),
      active: preview!.activeId === place.id,
    });
  }
  for (const { name, location } of preview?.unmatched ?? []) {
    if (!isValidCoordinates(location)) continue;
    const key = `preview:${name}@${location.lat},${location.lng}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const prefix = `${PREVIEW_PREFIX[preview!.source]}, not matched`;
    const { source } = preview!;
    pins.push({
      key,
      kind: 'preview',
      at: location,
      title: name,
      name: `${prefix}: ${name}`,
      source,
      active: false,
    });
  }
  return { pins, hidden };
}

export function buildMapModel(trip: Itinerary, options: MapModelOptions): MapModel {
  const { withholdGoogle, showSaved, preview } = options;
  // A day that is no longer in the plan cannot be looked at.
  const day = trip.days.some((d) => d.dayNumber === options.selectedDay) ? options.selectedDay : null;

  const stops = stopPins(trip, day, withholdGoogle);
  const saved = savedPins(trip, stops.pins, withholdGoogle);
  const previews = previewPins(preview, withholdGoogle);

  const { accommodation } = trip.logistics;
  const stayAt = isValidCoordinates(accommodation.coordinates) ? accommodation.coordinates : null;
  const stayWithheld = withholdGoogle && isGooglePlace(accommodation.place);
  const stayTitle = accommodation.name || 'Where you stay';
  const stay: StayPin[] =
    stayAt && !stayWithheld
      ? [
          {
            key: 'stay',
            kind: 'stay',
            at: stayAt,
            title: stayTitle,
            name: accommodation.name ? `Your stay: ${accommodation.name}` : stayTitle,
          },
        ]
      : [];

  const inView = stops.pins.filter((pin) => !pin.faint);
  const tripPoints = [...stops.pins.map((pin) => pin.at), ...stay.map((pin) => pin.at)];
  const viewPoints = day === null || inView.length === 0 ? tripPoints : inView.map((pin) => pin.at);

  return {
    // Drawn in this order, so that stops sit above everything else.
    pins: [...(showSaved ? saved.pins : []), ...stay, ...stops.pins, ...previews.pins],
    lines: routeLines(trip, day, stops.pins, withholdGoogle),
    unplaced: stops.unplaced,
    hiddenElsewhere: saved.hidden + previews.hidden + (stayAt && stayWithheld ? 1 : 0),
    savedCount: saved.pins.length,
    viewPoints,
    tripPoints,
    dayNumber: day,
  };
}

/** Whether anything in the trip itself may only be shown on a Google map. */
export function hasGooglePositions(trip: Itinerary): boolean {
  return (
    allStops(trip).some((s) => isGooglePlace(s.activity.place)) ||
    isGooglePlace(trip.logistics.accommodation.place) ||
    trip.wishlist.some((item) => item.places?.some((p) => isGooglePlace(p.place)))
  );
}

/** A point to open the map on before anything is drawn. */
export function initialView(model: MapModel, trip: Itinerary): { center: LatLng; zoom: number } {
  const bounds = boundsOf(model.viewPoints);
  if (bounds) {
    return {
      center: { lat: (bounds.south + bounds.north) / 2, lng: (bounds.west + bounds.east) / 2 },
      zoom: 13,
    };
  }
  return isValidCoordinates(trip.center)
    ? { center: trip.center, zoom: 12 }
    : { center: { lat: 25, lng: 10 }, zoom: 2 };
}
