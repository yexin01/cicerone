/** Google Maps links decoded without any request or API key. Pure: also used by the import agent. */
import type { LatLng } from '../../../shared/schemas.ts';
import type { ScrapedPage } from '../../types.ts';
import { featureLocation } from './featureId.ts';
import { splitLabel } from './mapsLabel.ts';
import { oneLine } from './text.ts';

export interface MapsStop {
  name: string;
  address?: string;
  location?: LatLng;
}

export interface MapsRef {
  kind: 'short' | 'place' | 'search' | 'coords' | 'directions' | 'list' | 'custom_map' | 'unknown';
  name?: string;
  /** What follows the name in links the maps app makes: street, postcode, city. */
  address?: string;
  lat?: number;
  lng?: number;
  /**
   * Where the coordinates came from. `pin` and `query` are the place itself; `viewport` is the map
   * camera and `feature` is read from Google's id of the place, both only near it.
   */
  coordSource?: 'pin' | 'query' | 'viewport' | 'feature';
  /** Camera zoom, when the link has one. */
  zoom?: number;
  placeId?: string;
  cid?: string;
  /** Start, via points and end of a directions link. */
  stops?: MapsStop[];
}

const GOOGLE_HOST = /^(?:(?:www|maps)\.)?google\.(?:com|cat|[a-z]{2}|com?\.[a-z]{2})$/;
const SHORT_LINK = /^(?:maps\.app\.goo\.gl\/|goo\.gl\/maps\/|g\.co\/kgs\/|share\.google\/)[\w-]+/i;
const CONSENT_HOST = /^consent\.google\.(?:com|[a-z]{2}|com?\.[a-z]{2})$/;

const PIN = /!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/g;
const VIEW = /@(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)(?:,(\d{1,8}(?:\.\d+)?)([zma]))?/;
/** Coordinates, perhaps with a label: "41.9,12.5(Da Enzo)". */
const LATLNG = /^\s*(?:loc:\s*)?(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*(?:\(([^()]*)\)\s*)?$/;
const FEATURE_ID = /(?:!1s|[?&]ftid=)(0x[0-9a-f]{1,16}):(0x[0-9a-f]{1,16})/gi;
const PLACE_ID = /^[\w-]{10,255}$/;
const EMBEDDED_PLACE_ID = /!19s(ChIJ[\w-]{6,250})/;
const DMS = /(\d{1,3})°(\d{1,2})'(\d{1,2}(?:\.\d+)?)"([NSEW])/g;
const LIST = /!11m\d!2s[\w-]+|\/placelists\/list\/[\w-]+/;
const OWN_POSITION = /^(?:my|your|current) location$/i;

/** A location this close up (or closer) says where the place is; wider views only name a region. */
const MIN_VIEW_ZOOM = 10;
/** Meters shown on a screen at zoom 0: satellite and 3D views give their size in meters instead. */
const ZOOM_0_METERS = 1.5e8;

function parseUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    const web = url.protocol === 'https:' || url.protocol === 'http:';
    return web && !url.username && !url.password && !url.port ? url : undefined;
  } catch {
    return undefined;
  }
}

const isShort = (url: URL) => SHORT_LINK.test(`${url.hostname}${url.pathname}`);

const isMaps = (url: URL) =>
  GOOGLE_HOST.test(url.hostname) &&
  (url.hostname.startsWith('maps.') || /^\/maps(?:\/|$)/.test(url.pathname));

/** A place shared from Google Search (`g.co/kgs`, `share.google`) ends at the search for its name. */
function searchedPlace(url: URL): string | undefined {
  const known = GOOGLE_HOST.test(url.hostname) && url.pathname === '/search' && url.searchParams.has('kgmid');
  return known ? (url.searchParams.get('q') ?? undefined) : undefined;
}

/** A short link without what a sentence glued to it; `undefined` for any other address. */
export function shortLink(raw: string): string | undefined {
  const url = parseUrl(raw);
  const [known] = (url && SHORT_LINK.exec(`${url.hostname}${url.pathname}`)) ?? [];
  return known && `https://${known}`;
}

export function isGoogleMapsUrl(raw: string): boolean {
  const url = parseUrl(raw);
  if (!url) return false;
  if (isShort(url) || isMaps(url)) return true;
  return parseMapsUrl(raw).kind !== 'unknown';
}

function decodeSegment(segment: string): string {
  const spaced = segment.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

const label = (text: string | null | undefined) => oneLine(text ?? undefined, 200);

const latLng = (lat: number, lng: number): LatLng | undefined =>
  Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : undefined;

/** "48°51'30.2"N 2°17'40.2"E", as the map writes a dropped pin. */
function fromDegrees(text: string): LatLng | undefined {
  const found = [...text.matchAll(DMS)].map(
    (m) => (Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600) * (/[SW]/.test(m[4] ?? '') ? -1 : 1),
  );
  return found.length === 2 ? latLng(found[0] ?? NaN, found[1] ?? NaN) : undefined;
}

/** Coordinates written as text, with the label some apps add to them. */
function written(text: string): (LatLng & { label?: string }) | undefined {
  const plain = LATLNG.exec(text);
  const spot = plain ? latLng(Number(plain[1]), Number(plain[2])) : fromDegrees(text);
  return spot && { ...spot, label: label(plain?.[3]) };
}

/**
 * Where each stop of a route is, from the `data=` part of its link: a list of messages, each
 * `!<field>m<n>` followed by its n values. A stop is `!1m5!1m1!1s<id>!2m2!1d<lng>!2d<lat>`, or an empty
 * `!1m0` when the map did not know it.
 */
function encodedStops(link: string): (LatLng | undefined)[] {
  const tokens = link.split('!');
  const value = (token: string | undefined, field: string) =>
    token?.startsWith(field) ? Number(token.slice(field.length)) : NaN;
  const start = tokens.findIndex((token, i) => value(token, '4m') >= 0 && value(tokens[i + 1], '4m') >= 0);
  const stops: (LatLng | undefined)[] = [];
  let at = start + 2;
  while (start !== -1 && value(tokens[at], '1m') >= 0) {
    const inside = tokens.slice(at + 1, at + 1 + value(tokens[at], '1m'));
    const [, lng, lat] = inside.slice(inside.indexOf('2m2'));
    stops.push(inside.includes('2m2') ? latLng(value(lat, '2d'), value(lng, '1d')) : undefined);
    at += 1 + inside.length;
  }
  return stops;
}

export function parseMapsUrl(raw: string, depth = 0): MapsRef {
  const url = parseUrl(raw);
  if (!url) return { kind: 'unknown' };
  if (isShort(url)) return { kind: 'short' };
  // the EU consent page carries the real target in ?continue=
  if (CONSENT_HOST.test(url.hostname)) {
    return depth < 2 ? parseMapsUrl(url.searchParams.get('continue') ?? '', depth + 1) : { kind: 'unknown' };
  }
  const searched = label(searchedPlace(url));
  if (searched) return { kind: 'search', name: searched };
  if (!isMaps(url)) return { kind: 'unknown' };

  const query = url.searchParams;
  const out: MapsRef = { kind: 'unknown' };
  const setLocation = (at: LatLng | undefined, source: NonNullable<MapsRef['coordSource']>) => {
    if (at && out.lat === undefined) Object.assign(out, { lat: at.lat, lng: at.lng, coordSource: source });
  };
  const full = url.pathname + url.search;

  const segments = url.pathname.split('/').slice(1);
  if (segments[0] === 'maps') segments.shift();
  const [head, ...rest] = segments;
  const stop = rest.findIndex((s) => s.startsWith('@') || /^(?:data|am)=/.test(s));
  const parts = (stop === -1 ? rest : rest.slice(0, stop)).map(decodeSegment);

  if (head === 'd') return { kind: 'custom_map' };
  if (head === 'dir') {
    const listed = [
      query.get('origin'),
      ...(query.get('waypoints')?.split('|') ?? []),
      query.get('destination'),
    ].filter(Boolean);
    const encoded = listed.length > 0 ? [] : encodedStops(full);
    out.kind = 'directions';
    out.stops = (listed.length > 0 ? listed : parts).slice(0, 25).flatMap((text, i) => {
      const { name, address } = splitLabel(label(text));
      if (!name || OWN_POSITION.test(name) || written(text ?? '')) return [];
      return [{ name, address, location: encoded.length === parts.length ? encoded[i] : undefined }];
    });
    return out;
  }

  const pin = [...full.matchAll(PIN)].at(-1); // the marker itself
  if (pin) setLocation(latLng(Number(pin[1]), Number(pin[2])), 'pin');

  const [, near, featureCid] = [...full.matchAll(FEATURE_ID)].at(-1) ?? [];
  const cid = query.get('cid') ?? query.get('ludocid');
  if (cid && /^\d{1,25}$/.test(cid)) out.cid = cid;
  else if (featureCid && BigInt(featureCid) > 0n) out.cid = BigInt(featureCid).toString(10);
  const placeId =
    query.get('query_place_id') ??
    query.get('destination_place_id') ??
    query.get('place_id') ??
    /^place_id:(.+)$/.exec(query.get('q') ?? '')?.[1] ??
    EMBEDDED_PLACE_ID.exec(full)?.[1];
  if (placeId && PLACE_ID.test(placeId)) out.placeId = placeId;

  const opened = head === 'place' && parts[0] ? parts[0] : undefined;
  // a place opened from a saved list carries the list too
  if (!opened && LIST.test(full)) return { ...out, kind: 'list' };

  const text =
    opened ??
    [query.get('query'), query.get('q'), query.get('destination'), query.get('daddr')].find(Boolean) ??
    (head === 'search' ? parts[0] : undefined);
  const spot = text ? written(text) : undefined;
  if (spot) {
    setLocation(spot, 'query');
    out.kind = 'coords';
    out.name = spot.label;
  } else if (text && !text.startsWith('place_id:')) {
    out.kind = opened ? 'place' : 'search';
    Object.assign(out, splitLabel(label(text)));
  } else if (out.cid || out.placeId || pin) {
    out.kind = 'place';
  }

  // the camera, and what the id says: only good for knowing which part of the world is meant
  const view = VIEW.exec(url.pathname);
  const center = written(query.get('ll') ?? query.get('center') ?? '');
  if (view) {
    const size = Number(view[3]);
    if (size) out.zoom = view[4] === 'z' ? size : Math.round(Math.log2(ZOOM_0_METERS / size));
  } else if (center) {
    out.zoom = Number(query.get('z') ?? query.get('zoom')) || undefined;
  }
  const camera = view ? latLng(Number(view[1]), Number(view[2])) : center;
  const filed = near ? featureLocation(near) : undefined;
  if (camera && out.kind === 'unknown') out.kind = 'coords';
  if ((out.zoom ?? MIN_VIEW_ZOOM) >= MIN_VIEW_ZOOM || !filed) setLocation(camera, 'viewport');
  setLocation(filed, 'feature');
  return out;
}

export const LIST_EXPLANATION =
  'Saved lists in Google Maps cannot be read from a link. Export them with Google Takeout, or paste the place names.';
export const CUSTOM_MAP_EXPLANATION =
  'Custom maps from Google My Maps cannot be read from a link. Download the map from its menu (tick “Export as KML”), then add the file here.';
export const NAMELESS_EXPLANATION =
  'This Google Maps link does not say which place it is. Paste the place name, or share the link from the place itself.';

/** A location worth using: the place itself, what its id says, or a camera that is zoomed in. */
export function mapsLocation(ref: MapsRef): LatLng | undefined {
  if (ref.lat === undefined || ref.lng === undefined) return undefined;
  if (ref.coordSource === 'viewport' && (ref.zoom ?? MIN_VIEW_ZOOM) < MIN_VIEW_ZOOM) return undefined;
  return { lat: ref.lat, lng: ref.lng };
}

/**
 * The page a maps link stands for. All of it comes from the link itself (never from a downloaded
 * page); `description` is our own wording when there is nothing to import.
 */
export function mapsPage(url: string, ref: MapsRef): ScrapedPage {
  const base = { url, siteName: 'Google Maps', via: 'maps_url' as const, structured: [], text: '' };

  if (ref.kind === 'directions') {
    const stops = ref.stops ?? [];
    return {
      ...base,
      title: 'Google Maps directions',
      description: stops.length > 0 ? undefined : NAMELESS_EXPLANATION,
      text: stops.map((s) => s.name).join('\n'),
    };
  }
  if (ref.kind === 'list') return { ...base, title: 'Google Maps list', description: LIST_EXPLANATION };
  if (ref.kind === 'custom_map') {
    return { ...base, title: 'Google My Maps', description: CUSTOM_MAP_EXPLANATION };
  }

  const location = mapsLocation(ref);
  const { name, placeId } = ref;
  // coordinates alone are a place only when the link points at them, not merely looks near them
  const pointed = location && (ref.coordSource === 'pin' || ref.coordSource === 'query');
  if (!name && !placeId && !pointed) {
    return { ...base, title: 'Google Maps link', description: NAMELESS_EXPLANATION };
  }
  return {
    ...base,
    title: name ?? 'Google Maps place',
    text: name ?? '',
    mapsPlace: { name, location, placeId },
  };
}
