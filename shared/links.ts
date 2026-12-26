/**
 * Links built by code from stored data, never by a model.
 *
 * Google Maps links use only the documented, key-free Maps URL forms (`api=1`). Booking links are
 * plain, non-affiliate searches: where a site's deep-link format is not confirmed, the link is a web
 * search for the same intent instead of guessed parameters.
 */

import type {
  Activity,
  ActivityLink,
  ActivityType,
  DayPlan,
  Itinerary,
  LatLng,
  TransportOption,
} from './schemas.ts';
import { getSelectedOption } from './engine/transport.ts';

/* ------------------------------------------------------------------ */
/* Safety                                                              */
/* ------------------------------------------------------------------ */

/** True only for absolute http(s) URLs without credentials. Check before rendering any stored link. */
export function isSafeHttpUrl(url: unknown): boolean {
  // "https:path" parses on its own but is a relative link inside a page, so insist on "//".
  if (typeof url !== 'string' || !/^https?:\/\/[^/\\]/i.test(url)) return false;
  if (/\p{Cc}/u.test(url) || url !== url.trim()) return false;
  try {
    const parsed = new URL(url);
    return parsed.hostname !== '' && parsed.username === '' && parsed.password === '';
  } catch {
    return false;
  }
}

/** A copied link holds no brackets or quotes, nor the punctuation of scripts without spaces. */
const LINK = /https?:\/\/[^\s<>"“”„«»[\]{}|\\^`「」『』（）【】《》、。，；：！？]+/gi;
/** The sentence around a link goes on right behind it. */
const PUNCTUATION = new Set("'’*,.;:!?…");

function trimLink(text: string): string {
  // a bracket is part of the link only when it was opened there
  let loose = text.split(')').length - text.split('(').length;
  let end = text.length;
  for (; end > 0; end--) {
    const last = text[end - 1] as string;
    if (last === ')' ? loose-- <= 0 : !PUNCTUATION.has(last)) break;
  }
  return text.slice(0, end);
}

/** The links in running text and where each begins, without the punctuation of the sentence. */
export const linksInText = (text: string): { url: string; index: number }[] =>
  Array.from(text.matchAll(LINK), (match) => ({ url: trimLink(match[0]), index: match.index }));

export function isValidCoordinates(value: LatLng | undefined): value is LatLng {
  return value !== undefined && Math.abs(value.lat) <= 90 && Math.abs(value.lng) <= 180;
}

/* ------------------------------------------------------------------ */
/* Images of Wikimedia Commons                                         */
/* ------------------------------------------------------------------ */

/** The originals are on the first host; smaller copies moved from there to the second in 2026. */
const WIKIMEDIA_IMAGES = /^https:\/\/(?:upload|thumb)\.wikimedia\.org$/;

/**
 * The name of the file that an image from Wikimedia Commons shows, percent-encoded as served, for
 * originals and smaller copies alike. Undefined for any other image: a file that one Wikipedia hosts
 * itself is often not free to reuse.
 */
export function commonsFile(imageUrl: string | undefined): string | undefined {
  if (!imageUrl || !isSafeHttpUrl(imageUrl)) return undefined;
  const { origin, pathname } = new URL(imageUrl);
  if (!WIKIMEDIA_IMAGES.test(origin)) return undefined;
  // /wikipedia/commons/a/ab/File.jpg, or /wikipedia/commons/thumb/a/ab/File.jpg/330px-File.jpg
  return /^\/wikipedia\/commons\/(?:thumb\/)?([0-9a-f])\/\1[0-9a-f]\/([^/]+)/.exec(pathname)?.[2];
}

/** The image when it is from Wikimedia Commons, where all may be reused with a credit. */
export const commonsImage = (imageUrl: string | undefined): string | undefined =>
  commonsFile(imageUrl) ? imageUrl : undefined;

export interface ImageCredit {
  /** Short text for the credit line. */
  name: string;
  /** The page that names the author and the licence. */
  url: string;
}

/**
 * The credit an image served by Wikimedia Commons must be shown with: a link to its file page, which
 * names the author and the licence. Undefined for other images.
 */
export function wikimediaImageCredit(imageUrl: string | undefined): ImageCredit | undefined {
  const file = commonsFile(imageUrl);
  return file
    ? { name: 'Wikimedia Commons', url: `https://commons.wikimedia.org/wiki/File:${file}` }
    : undefined;
}

/* ------------------------------------------------------------------ */
/* Points                                                              */
/* ------------------------------------------------------------------ */

export interface MapPoint {
  name?: string;
  coordinates?: LatLng;
  /** A Google place id; `openStreetMapUrl` also reads `osm:<type>/<id>`. */
  placeId?: string;
}

/** Longest label put in a link; keeps a percent-encoded URL within the 2,048 characters Google reads. */
const MAX_LABEL = 150;
const MAX_URL = 2048;

function label(text: string | undefined, max = MAX_LABEL): string {
  // "|" separates waypoints and cannot be escaped.
  const clean = (text ?? '').replace(/[\s|]+/g, ' ').trim();
  return Array.from(clean).slice(0, max).join('').trim();
}

const degrees = (value: number) => String(Number(value.toFixed(6)));

function pair(point: LatLng | undefined): string {
  return isValidCoordinates(point) ? `${degrees(point.lat)},${degrees(point.lng)}` : '';
}

/** Ids from other providers ("osm:node/1", "wiki:en:...") must never be passed to Google. */
function googleId(placeId: string | undefined): string {
  return placeId && /^[\w-]+$/.test(placeId) ? placeId : '';
}

/* ------------------------------------------------------------------ */
/* Google Maps                                                         */
/* ------------------------------------------------------------------ */

export const GOOGLE_MAPS_MAX_WAYPOINTS = 9;
/** Mobile browsers honour fewer waypoints than the app and desktop. */
export const GOOGLE_MAPS_MOBILE_MAX_WAYPOINTS = 3;

export function googleMapsPlaceUrl(place: MapPoint): string {
  const point = endpoint(place, MAX_LABEL);
  if (!point) return 'https://www.google.com/maps';
  const params = new URLSearchParams({ api: '1', query: point.text });
  if (point.placeId) params.set('query_place_id', point.placeId);
  return `https://www.google.com/maps/search/?${params.toString()}`;
}

const TRAVEL_MODES: Readonly<Record<TransportOption['mode'], string | undefined>> = {
  walk: 'walking',
  transit: 'transit',
  drive: 'driving',
  taxi: 'driving',
  bicycle: 'bicycling',
  other: undefined,
};

export interface DirectionsLink {
  url: string;
  /** Intermediate stops that did not fit, or that this travel mode cannot take. */
  omittedWaypoints: number;
}

export interface DirectionsRequest {
  /** Omit to start from the traveler's current location. */
  origin?: MapPoint;
  destination: MapPoint;
  waypoints?: MapPoint[];
  mode?: TransportOption['mode'];
  /** Defaults to 9, the documented maximum; pass 3 for mobile browsers. */
  maxWaypoints?: number;
}

/** Without a place id, the exact spot beats a name that may match somewhere else. */
function endpoint(point: MapPoint | undefined, max: number): { text: string; placeId: string } | null {
  if (!point) return null;
  const placeId = googleId(point.placeId);
  const name = label(point.name, max);
  const coords = pair(point.coordinates);
  const text = placeId ? name || coords || placeId : coords || name;
  return text ? { text, placeId } : null;
}

function directionsUrl(
  request: DirectionsRequest,
  waypoints: MapPoint[],
  max: number,
): { url: string; included: number } | null {
  const destination = endpoint(request.destination, max);
  if (!destination) return null;
  const origin = endpoint(request.origin, max);
  const params = new URLSearchParams({ api: '1' });
  if (origin) {
    params.set('origin', origin.text);
    if (origin.placeId) params.set('origin_place_id', origin.placeId);
  }
  params.set('destination', destination.text);
  if (destination.placeId) params.set('destination_place_id', destination.placeId);
  const mode = request.mode && TRAVEL_MODES[request.mode];
  if (mode) params.set('travelmode', mode);

  // `waypoint_place_ids` must line up one to one with `waypoints`, so it is all or nothing.
  const allIds = waypoints.every((w) => googleId(w.placeId));
  const stops = waypoints.flatMap((w) => {
    const name = label(w.name, max);
    const coords = pair(w.coordinates);
    const text = allIds ? name || coords || googleId(w.placeId) : coords || name;
    return text ? [{ text, placeId: googleId(w.placeId) }] : [];
  });
  if (stops.length > 0) {
    params.set('waypoints', stops.map((s) => s.text).join('|'));
    if (allIds) params.set('waypoint_place_ids', stops.map((s) => s.placeId).join('|'));
  }
  return { url: `https://www.google.com/maps/dir/?${params.toString()}`, included: stops.length };
}

/** `null` when the destination has nothing to search for. */
export function googleMapsDirectionsUrl(request: DirectionsRequest): DirectionsLink | null {
  const requested = request.waypoints ?? [];
  const limit = Math.max(
    0,
    Math.min(GOOGLE_MAPS_MAX_WAYPOINTS, request.maxWaypoints ?? GOOGLE_MAPS_MAX_WAYPOINTS),
  );
  // Transit directions do not accept waypoints.
  const usable =
    request.mode === 'transit' ? [] : requested.filter((w) => endpoint(w, MAX_LABEL)).slice(0, limit);

  // Long names in non-Latin scripts grow ninefold when encoded: shorten them, then drop stops.
  let max = MAX_LABEL;
  let count = usable.length;
  for (;;) {
    const built = directionsUrl(request, usable.slice(0, count), max);
    if (!built) return null;
    if (built.url.length <= MAX_URL || (max <= 20 && count === 0)) {
      return { url: built.url, omittedWaypoints: requested.length - built.included };
    }
    if (max > 20) max = Math.floor(max / 2);
    else count -= 1;
  }
}

/* ------------------------------------------------------------------ */
/* Activities                                                          */
/* ------------------------------------------------------------------ */

/** Types whose title usually names somewhere you can go. */
const VENUE_TYPES: ReadonlySet<ActivityType> = new Set<ActivityType>([
  'culture',
  'food',
  'nature',
  'shopping',
  'nightlife',
]);

const joined = (...parts: Array<string | undefined>) =>
  [...new Set(parts.map((p) => p?.trim()).filter(Boolean))].join(', ');

/** Our own title for Google places: their names are view-time content. */
function placeName(activity: Activity): string {
  const own = activity.place && activity.place.provider !== 'google' ? activity.place.name : undefined;
  return own?.trim() || activity.title;
}

/**
 * The stop as a point on a map, or `null` when it has neither coordinates nor a place.
 * `city` disambiguates a name when there is nothing more exact.
 */
export function activityMapPoint(activity: Activity, city?: string): MapPoint | null {
  const coordinates = isValidCoordinates(activity.coordinates) ? activity.coordinates : undefined;
  if (!coordinates && !activity.place) return null;
  const placeId = activity.place?.provider === 'google' ? googleId(activity.place.id) : '';
  const name = coordinates || placeId ? placeName(activity) : joined(placeName(activity), city);
  return { name, ...(coordinates ? { coordinates } : {}), ...(placeId ? { placeId } : {}) };
}

/** Falls back to the written address, or the title of a venue, when the stop was never located. */
function searchablePoint(activity: Activity, city: string): MapPoint | null {
  const located = activityMapPoint(activity, city);
  if (located) return located;
  const venue = VENUE_TYPES.has(activity.type);
  if (!activity.location.trim() && !(venue && activity.title.trim())) return null;
  return { name: joined(venue ? activity.title : '', activity.location, city) };
}

function findActivity(activity: Activity, trip: Itinerary): { day?: DayPlan; index: number; city: string } {
  const day = trip.days.find((d) => d.activities.some((a) => a.id === activity.id));
  const index = day ? day.activities.findIndex((a) => a.id === activity.id) : -1;
  return { ...(day ? { day } : {}), index, city: day?.city?.trim() || trip.destination };
}

/** "Open in Google Maps" for one stop; `null` for things like a busy slot with no place. */
export function activityMapsUrl(activity: Activity, trip: Itinerary): string | null {
  const { city } = findActivity(activity, trip);
  const point = searchablePoint(activity, city);
  if (!point) return null;
  return googleMapsPlaceUrl(point.placeId ? { ...point, name: joined(point.name, city) } : point);
}

/** The links we can always offer for a stop. */
export function activityLinks(activity: Activity, trip: Itinerary): ActivityLink[] {
  const links: ActivityLink[] = [];
  const maps = activityMapsUrl(activity, trip);
  if (!maps) return links;
  links.push({ kind: 'maps', label: 'Open in Google Maps', url: maps });

  const { day, index, city } = findActivity(activity, trip);
  const destination = searchablePoint(activity, city);
  if (!day || !destination) return links;
  for (let i = index - 1; i >= 0; i--) {
    const previous = day.activities[i];
    const origin = previous && searchablePoint(previous, city);
    if (!origin) continue;
    if (samePoint(origin, destination)) break;
    // A leg only describes the hop to the very next activity.
    const mode = i === index - 1 ? getSelectedOption(previous.leg)?.mode : undefined;
    const route = googleMapsDirectionsUrl({ origin, destination, ...(mode ? { mode } : {}) });
    if (route) links.push({ kind: 'directions', label: 'Directions from the previous stop', url: route.url });
    break;
  }
  return links;
}

export interface DayRouteLink extends DirectionsLink {
  /** Activities left out because they have neither coordinates nor a place. */
  skippedStops: number;
}

/** Drives if any hop of the day is by car, cycles if most are by bike, otherwise walks. */
function dayMode(day: DayPlan): TransportOption['mode'] {
  const modes = day.activities.flatMap((a) => getSelectedOption(a.leg)?.mode ?? []);
  if (modes.some((m) => m === 'drive' || m === 'taxi')) return 'drive';
  return modes.filter((m) => m === 'bicycle').length > modes.length / 2 ? 'bicycle' : 'walk';
}

const samePoint = (a: MapPoint, b: MapPoint) =>
  a.placeId || b.placeId
    ? a.placeId === b.placeId
    : pair(a.coordinates) === pair(b.coordinates) && (a.coordinates !== undefined || a.name === b.name);

/**
 * The day's stops in order as one directions link. `start` (the hotel, say) becomes the origin.
 * `null` when no stop of the day can be located.
 */
export function googleMapsDayRouteUrl(
  day: DayPlan,
  opts: { mode?: TransportOption['mode']; start?: MapPoint; maxWaypoints?: number } = {},
): DayRouteLink | null {
  const stops = day.activities.flatMap((a) => activityMapPoint(a, day.city) ?? []);
  if (stops.length === 0) return null;
  const points = (opts.start && endpoint(opts.start, MAX_LABEL) ? [opts.start, ...stops] : stops).filter(
    (point, i, all) => i === 0 || !samePoint(point, all[i - 1]!),
  );
  const destination = points[points.length - 1]!;
  const origin = points.length > 1 ? points[0] : undefined;
  const link = googleMapsDirectionsUrl({
    destination,
    ...(origin ? { origin } : {}),
    waypoints: points.slice(1, -1),
    mode: opts.mode ?? dayMode(day),
    ...(opts.maxWaypoints === undefined ? {} : { maxWaypoints: opts.maxWaypoints }),
  });
  return link && { ...link, skippedStops: day.activities.length - stops.length };
}

/* ------------------------------------------------------------------ */
/* Booking searches                                                    */
/* ------------------------------------------------------------------ */

export type SearchProvider = 'getyourguide' | 'google_search';

export interface SearchLink {
  label: string;
  url: string;
  provider: SearchProvider;
}

function url(base: string, params: Record<string, string>): string {
  return `${base}?${new URLSearchParams(params).toString()}`;
}

export function webSearchUrl(query: string): string {
  return url('https://www.google.com/search', { q: label(query) });
}

/** `"Colosseum"` in `"Rome"` -> `"Colosseum Rome"`, without repeating a city already named. */
function withPlace(query: string, destination: string): string {
  const q = label(query, 100);
  const place = label(destination, 60);
  return q.toLowerCase().includes(place.toLowerCase()) ? q : `${q} ${place}`.trim();
}

/** Tickets and tours. There is no confirmed date parameter, so the date is picked on the site. */
export function activitySearchUrl(query: { query: string; destination: string; date?: string }): SearchLink {
  const q = withPlace(query.query, query.destination);
  return {
    label: `Search tickets and tours: ${label(query.query) || label(query.destination)}`,
    url: url('https://www.getyourguide.com/s/', { q }),
    provider: 'getyourguide',
  };
}

/**
 * A web search: reservation sites differ by country and their deep links need ids we do not have.
 */
export function restaurantSearchUrl(query: { name?: string; destination: string }): SearchLink {
  const name = label(query.name, 100);
  return {
    label: name ? `Search reservations for ${name}` : `Search restaurants in ${label(query.destination)}`,
    url: webSearchUrl(
      name
        ? `${withPlace(name, query.destination)} reservation`
        : `restaurant reservations ${query.destination}`,
    ),
    provider: 'google_search',
  };
}
