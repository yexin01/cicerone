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
import { isValidDate } from './engine/time.ts';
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
/* Image credits                                                       */
/* ------------------------------------------------------------------ */

export interface ImageCredit {
  /** Short text for the credit line. */
  name: string;
  /** The page that names the author and the licence. */
  url: string;
}

/**
 * The credit an image served by Wikimedia Commons must be shown with: a link to its file page, which
 * names the author and the licence. Works for originals and thumbnails; undefined for other images.
 */
export function wikimediaImageCredit(imageUrl: string | undefined): ImageCredit | undefined {
  if (!imageUrl || !isSafeHttpUrl(imageUrl)) return undefined;
  const { protocol, hostname, pathname } = new URL(imageUrl);
  if (protocol !== 'https:' || hostname !== 'upload.wikimedia.org') return undefined;
  // /wikipedia/commons/a/ab/File.jpg, or /wikipedia/commons/thumb/a/ab/File.jpg/320px-File.jpg
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] !== 'wikipedia' || parts[1] !== 'commons') return undefined;
  const [first, second, file] = parts.slice(parts[2] === 'thumb' ? 3 : 2);
  if (!first || !second || !file) return undefined;
  if (!/^[0-9a-f]$/.test(first) || !/^[0-9a-f]{2}$/.test(second) || !second.startsWith(first)) {
    return undefined;
  }
  return { name: 'Wikimedia Commons', url: `https://commons.wikimedia.org/wiki/File:${file}` };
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

export function googleMapsPlaceUrl(place: { name: string; coordinates?: LatLng; placeId?: string }): string {
  const placeId = googleId(place.placeId);
  const query = label(place.name) || pair(place.coordinates) || placeId;
  if (!query) return 'https://www.google.com/maps';
  const params = new URLSearchParams({ api: '1', query });
  if (placeId) params.set('query_place_id', placeId);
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

/** Without a place id, coordinates route more exactly than a name does. */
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
  if (point.placeId) {
    return googleMapsPlaceUrl({ ...point, name: joined(point.name, city) });
  }
  // Exact coordinates beat a name that may match somewhere else.
  return googleMapsPlaceUrl({ ...point, name: point.coordinates ? '' : (point.name ?? '') });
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
/* Other maps                                                          */
/* ------------------------------------------------------------------ */

export function appleMapsUrl(point: MapPoint): string {
  const coords = pair(point.coordinates);
  const query = label(point.name) || coords;
  if (!query) return 'https://maps.apple.com/';
  const params = new URLSearchParams(coords ? { ll: coords, q: query } : { q: query });
  return `https://maps.apple.com/?${params.toString()}`;
}

export function openStreetMapUrl(point: MapPoint): string {
  const element = /^osm:(node|way|relation)\/(\d+)$/.exec(point.placeId ?? '');
  if (element) return `https://www.openstreetmap.org/${element[1]}/${element[2]}`;
  if (isValidCoordinates(point.coordinates)) {
    const lat = degrees(point.coordinates.lat);
    const lng = degrees(point.coordinates.lng);
    return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;
  }
  const query = label(point.name);
  if (!query) return 'https://www.openstreetmap.org/';
  return `https://www.openstreetmap.org/search?${new URLSearchParams({ query }).toString()}`;
}

/** RFC 5870 `geo:` URI; a name is added in the labelled form Android maps apps read. */
export function geoUri(point: MapPoint): string | null {
  const coords = pair(point.coordinates);
  if (!coords) return null;
  const name = label(point.name?.replace(/[()]/g, ' '));
  if (!name) return `geo:${coords}`;
  // Form encoding writes spaces as "+", which `geo:` readers would show literally.
  const encoded = new URLSearchParams({ n: name }).toString().slice(2).replace(/\+/g, '%20');
  return `geo:${coords}?q=${coords}(${encoded})`;
}

/* ------------------------------------------------------------------ */
/* Booking searches                                                    */
/* ------------------------------------------------------------------ */

export type SearchProvider = 'google_flights' | 'booking' | 'getyourguide' | 'google_search';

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

const count = (value: number | undefined, fallback: number) =>
  value !== undefined && Number.isFinite(value) ? Math.min(30, Math.max(1, Math.round(value))) : fallback;

const validDate = (date: string | undefined) => (date && isValidDate(date) ? date : undefined);

export function flightSearchUrl(query: {
  from?: string;
  to: string;
  departDate: string;
  returnDate?: string;
  adults: number;
}): SearchLink {
  const from = label(query.from, 60);
  const to = label(query.to, 60);
  const depart = validDate(query.departDate);
  const back = validDate(query.returnDate);
  const adults = count(query.adults, 1);
  let q = `Flights to ${to}`;
  if (from) q += ` from ${from}`;
  if (depart) q += ` on ${depart}`;
  if (depart && back && back >= depart) q += ` through ${back}`;
  if (adults > 1) q += ` for ${adults} adults`;
  return {
    label: `Search flights to ${to}`,
    url: url('https://www.google.com/travel/flights', { q }),
    provider: 'google_flights',
  };
}

export function staySearchUrl(query: {
  destination: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  rooms?: number;
}): SearchLink {
  const destination = label(query.destination);
  const checkin = validDate(query.checkIn);
  const checkout = validDate(query.checkOut);
  return {
    label: `Search stays in ${destination}`,
    url: url('https://www.booking.com/searchresults.html', {
      ss: destination,
      ...(checkin && checkout && checkout > checkin ? { checkin, checkout } : {}),
      group_adults: String(count(query.adults, 2)),
      group_children: '0',
      no_rooms: String(count(query.rooms, 1)),
    }),
    provider: 'booking',
  };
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

/** A web search: rail sites' result links need station ids we do not have. */
export function trainSearchUrl(query: { from: string; to: string; date?: string }): SearchLink {
  const from = label(query.from, 60);
  const to = label(query.to, 60);
  const date = validDate(query.date);
  return {
    label: `Search trains from ${from} to ${to}`,
    url: webSearchUrl(`trains from ${from} to ${to}${date ? ` on ${date}` : ''}`),
    provider: 'google_search',
  };
}
