/** Google Maps links decoded without any request or API key. Pure: also used by the import agent. */
import type { LatLng } from '../../../shared/schemas.ts';
import type { ScrapedPage } from '../../types.ts';
import { oneLine } from './text.ts';

export interface MapsRef {
  kind: 'short' | 'place' | 'search' | 'coords' | 'directions' | 'list' | 'unknown';
  name?: string;
  lat?: number;
  lng?: number;
  /** Where the coordinates came from. `viewport` is the map camera, not the place. */
  coordSource?: 'pin' | 'query' | 'viewport';
  /** Camera zoom, when the link has one. */
  zoom?: number;
  placeId?: string;
  cid?: string;
  /** Start, via points and end of a directions link. */
  stops?: string[];
}

const GOOGLE_HOST = /^(?:(?:www|maps)\.)?google\.(?:com|cat|[a-z]{2}|com?\.[a-z]{2})$/;
const SHORT_LINK = /^(?:maps\.app\.goo\.gl\/|goo\.gl\/maps\/|g\.co\/kgs\/|share\.google\/)[\w-]+/i;
const CONSENT_HOST = /^consent\.google\.(?:com|[a-z]{2}|com?\.[a-z]{2})$/;

const PIN = /!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/g;
const VIEW = /@(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)(?:,(\d{1,8}(?:\.\d+)?)([zma]))?/;
const LATLNG = /^\s*(?:loc:\s*)?(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;
const FEATURE_ID = /(?:!1s|[?&]ftid=)0x[0-9a-f]{1,16}:(0x[0-9a-f]{1,16})/i;
const PLACE_ID = /^[\w-]{10,255}$/;
const EMBEDDED_PLACE_ID = /!19s(ChIJ[\w-]{6,250})/;
const DMS = /(\d{1,3})°(\d{1,2})'(\d{1,2}(?:\.\d+)?)"([NSEW])/g;
const LIST = /!11m\d!2s[\w-]+|\/placelists\/list\/[\w-]+/;

/** A location this close up (or closer) says where the place is; wider views only name a region. */
const MIN_VIEW_ZOOM = 10;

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

export function isGoogleMapsUrl(raw: string): boolean {
  const url = parseUrl(raw);
  if (!url) return false;
  if (isShort(url)) return true;
  if (CONSENT_HOST.test(url.hostname)) return parseMapsUrl(raw).kind !== 'unknown';
  return (
    GOOGLE_HOST.test(url.hostname) &&
    (url.hostname.startsWith('maps.') || /^\/maps(?:\/|$)/.test(url.pathname))
  );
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

export function parseMapsUrl(raw: string, depth = 0): MapsRef {
  const url = parseUrl(raw);
  if (!url) return { kind: 'unknown' };
  if (isShort(url)) return { kind: 'short' };
  // the EU consent page carries the real target in ?continue=
  if (CONSENT_HOST.test(url.hostname)) {
    return depth < 2 ? parseMapsUrl(url.searchParams.get('continue') ?? '', depth + 1) : { kind: 'unknown' };
  }
  const onMaps =
    GOOGLE_HOST.test(url.hostname) &&
    (url.hostname.startsWith('maps.') || /^\/maps(?:\/|$)/.test(url.pathname));
  if (!onMaps) return { kind: 'unknown' };

  const query = url.searchParams;
  const out: MapsRef = { kind: 'unknown' };
  const setLocation = (lat: number, lng: number, source: NonNullable<MapsRef['coordSource']>) => {
    if (out.lat !== undefined || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) return;
    out.lat = lat;
    out.lng = lng;
    out.coordSource = source;
  };
  const full = url.pathname + url.search;

  const pin = [...full.matchAll(PIN)].at(-1); // the marker itself
  if (pin) setLocation(Number(pin[1]), Number(pin[2]), 'pin');

  const feature = FEATURE_ID.exec(full);
  if (feature?.[1]) out.cid = BigInt(feature[1]).toString(10);
  const cid = query.get('cid') ?? query.get('ludocid');
  if (cid && /^\d{1,25}$/.test(cid)) out.cid = cid;
  const placeId =
    query.get('query_place_id') ??
    query.get('destination_place_id') ??
    query.get('place_id') ??
    /^place_id:(.+)$/.exec(query.get('q') ?? '')?.[1] ??
    EMBEDDED_PLACE_ID.exec(full)?.[1];
  if (placeId && PLACE_ID.test(placeId)) out.placeId = placeId;

  if (LIST.test(full)) return { ...out, kind: 'list' };

  const segments = url.pathname.split('/').filter(Boolean);
  if (segments[0] === 'maps') segments.shift();
  const [head, ...rest] = segments;
  const stop = rest.findIndex((s) => s.startsWith('@') || s.startsWith('data='));
  const parts = (stop === -1 ? rest : rest.slice(0, stop)).map(decodeSegment).filter(Boolean);

  if (head === 'dir') {
    out.kind = 'directions';
    const listed = [
      query.get('origin'),
      ...(query.get('waypoints')?.split('|') ?? []),
      query.get('destination'),
    ].filter(Boolean);
    out.stops = (listed.length > 0 ? listed : parts).slice(0, 25).flatMap((s) => label(s) ?? []);
    return out;
  }

  if (head === 'place' && parts[0]) {
    out.kind = 'place';
    const degrees = [...parts[0].matchAll(DMS)].map(
      (m) => (Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600) * (/[SW]/.test(m[4] ?? '') ? -1 : 1),
    );
    if (degrees.length === 2) {
      setLocation(degrees[0] ?? NaN, degrees[1] ?? NaN, 'query');
      out.kind = 'coords';
    } else {
      out.name = label(parts[0]);
    }
  } else {
    const text =
      query.get('query') ??
      query.get('q') ??
      query.get('destination') ??
      query.get('daddr') ??
      (head === 'search' ? parts[0] : undefined);
    const coords = LATLNG.exec(text ?? query.get('ll') ?? query.get('center') ?? '');
    if (coords) {
      setLocation(Number(coords[1]), Number(coords[2]), 'query');
      out.kind = 'coords';
    } else if (text && !text.startsWith('place_id:')) {
      out.kind = 'search';
      out.name = label(text);
    } else if (out.cid || out.placeId) {
      out.kind = 'place';
    }
  }

  const view = VIEW.exec(url.pathname); // the camera: last resort only
  if (view) {
    const [, lat, lng, size, unit] = view;
    if (unit === 'z') out.zoom = Number(size);
    setLocation(Number(lat), Number(lng), 'viewport');
    if (out.kind === 'unknown') out.kind = 'coords';
  }
  return out;
}

export const LIST_EXPLANATION =
  'Saved lists in Google Maps cannot be read from a link. Export them with Google Takeout, or paste the place names.';
export const NAMELESS_EXPLANATION =
  'This Google Maps link does not say which place it is. Paste the place name, or share the link from the place itself.';

/** A location worth using: a pin or coordinates from the link, or a camera that is zoomed in. */
export function mapsLocation(ref: MapsRef): LatLng | undefined {
  if (ref.lat === undefined || ref.lng === undefined) return undefined;
  if (ref.coordSource === 'viewport' && (ref.zoom ?? MIN_VIEW_ZOOM) < MIN_VIEW_ZOOM) return undefined;
  return { lat: ref.lat, lng: ref.lng };
}

const COORDINATE_STOP = /^-?\d{1,2}(?:\.\d+)?,\s?-?\d{1,3}(?:\.\d+)?$/;

/**
 * The page a maps link stands for. All of it comes from the link itself (never from a downloaded
 * page); `description` is our own wording when there is nothing to import.
 */
export function mapsPage(url: string, ref: MapsRef): ScrapedPage {
  const base = { url, siteName: 'Google Maps', via: 'maps_url' as const, structured: [], text: '' };

  if (ref.kind === 'directions') {
    const names = (ref.stops ?? []).filter((s) => !COORDINATE_STOP.test(s));
    return {
      ...base,
      title: 'Google Maps directions',
      description: names.length > 0 ? undefined : NAMELESS_EXPLANATION,
      structured: names.map((name) => ({ '@type': 'Place', name })),
      text: names.join('\n'),
    };
  }
  if (ref.kind === 'list') return { ...base, title: 'Google Maps list', description: LIST_EXPLANATION };

  const location = mapsLocation(ref);
  const { name, placeId } = ref;
  // coordinates alone are a place only when the link points at them, not merely looks at them
  const known = name || placeId || (ref.kind === 'coords' && location);
  if (!known) return { ...base, title: 'Google Maps link', description: NAMELESS_EXPLANATION };
  return {
    ...base,
    title: name ?? 'Google Maps place',
    text: name ?? '',
    mapsPlace: { name, location, placeId },
  };
}
