/**
 * Copies of a trip that are safe to hand to someone else, and the compact encoding that lets a link
 * carry one without a backend.
 *
 * Redaction copies an allow-list of fields, so a field added to the schema later stays private until
 * someone decides otherwise here.
 */

import lzString from 'lz-string';
import { ItinerarySchema } from './schemas.ts';
import type { Activity, ActivityType, Itinerary, TripLogistics } from './schemas.ts';
import { haversineMeters } from './engine/geo.ts';
import { isValidDate } from './engine/time.ts';
import { isSafeHttpUrl } from './links.ts';
import { sanitizeForSharing } from './storage.ts';

export interface ShareOptions {
  /** Keep booking references, flight and train numbers and where exactly the party is staying. */
  includeLogistics?: boolean;
  /** Keep the traveler's own notes and the personal "why this was picked" lines. */
  includeNotes?: boolean;
  /** Keep what was actually paid. Estimates are part of the plan and always stay. */
  includeCosts?: boolean;
}

/* ------------------------------------------------------------------ */
/* Redaction                                                           */
/* ------------------------------------------------------------------ */

/** Activities that can only be "at the stay" when they sit on top of it. */
const STAY_TYPES: ReadonlySet<ActivityType> = new Set<ActivityType>([
  'logistics',
  'transport',
  'blocked',
  'custom',
  'leisure',
]);
const STAY_RADIUS_METERS = 150;
const STAY_WORDS = /\b(check[\s-]?(in|out)|hotel|hostel|apartment|accommodation|luggage)\b/i;
/** A "check-in" that is about the journey, not the stay. */
const JOURNEY_WORDS = /\b(flight|airport|train|ferry|bus)\b/i;
/** Accommodation "names" too common to search for in other text. */
const GENERIC_STAY =
  /^((the|our|my)\s+)?(hotel|hostel|home|house|apartment|flat|airbnb|b&b|inn|resort|guest ?house|accommodation|place|friends?|family)$/i;
const STREET_WORDS =
  /\b(via|viale|piazza|street|road|avenue|lane|rue|boulevard|calle|avenida|carrer|rua|platz)\b|stra(ß|ss)e|gasse\b/i;

/**
 * Letters and digits, six digits, or three or more hyphenated groups (not an ISO date). Anything
 * shorter is a price or a time ("10-15").
 */
const CODE = String.raw`(?:(?=[A-Z0-9-]*\d)(?=[0-9-]*[A-Z])[A-Z0-9][A-Z0-9-]{4,}|\d{6,}|(?!\d{4}-\d\d-\d\d(?!\d))\d{2,}(?:-\d{2,}){2,})`;
const BOOKING_WORD = String.raw`\b(?:booking|confirmation|reservation|ticket|order|voucher|pnr|record locator)\b`;
/**
 * "Booking ref ABC123", "Confirmation #: 4455667", "PNR: XK9Q2L". Each run of separators is one
 * character class: adjacent optional `\s*` groups backtrack catastrophically on long blank text.
 */
const LABELLED_CODE = new RegExp(
  String.raw`${BOOKING_WORD}(?:\s+(?:ref(?:erence)?|number|no|code|id)\b\.?|\s*[:#])[\s:#]*${CODE}`,
  'gi',
);
/** Record locators can be all letters. */
const PNR = /\bPNR\b[\s:#]*[A-Z0-9]{6}\b/g;
/** "flight AZ610", "Train FR 9612". Public transit line numbers are left alone. */
const NUMBERED_TRAVEL =
  /\b([Ff]light|FLIGHT|[Tt]rain|TRAIN)\s+(?:(?:[Nn]o\.?|[Nn]umber|#)\s*)?(?:[A-Z]{2,3}|[A-Z]\d|\d[A-Z])[\s-]?\d{1,5}\b/g;
/** A bare "AZ610", only looked for in travel entries. */
const BARE_TRAVEL_NUMBER = /\b(?:[A-Z]{2}|[A-Z]\d|\d[A-Z])[\s-]?\d{2,4}\b/g;
/** Query parameters that open somebody's booking. */
const PRIVATE_PARAM =
  /^(pin(code)?|pnr|bn|confirmation(_?number)?|booking_?(ref|number|id)?|reservation_?(id|number)|token|auth|sig)$/i;

/** Longer strings are pasted paragraphs, not names, and a huge pattern makes `RegExp` throw. */
const MAX_NEEDLE_LENGTH = 200;
const MAX_REFERENCE_NEEDLES = 50;

/** Whole-word search for user-written text, whatever its spacing. */
function needle(text: string, flags = 'giu'): RegExp {
  const pattern = text.replace(/[$()*+.?[\\\]^{|}/]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(String.raw`(?<![\p{L}\p{N}])${pattern}(?![\p{L}\p{N}])`, flags);
}

/** Booking references and flight numbers, also as they tend to be re-typed ("AZ 610"). */
function referenceNeedles(reference: string): RegExp[] {
  const found: RegExp[] = [];
  // Without a digit or capitals it is a remark ("booked", "none"), not something to erase everywhere.
  const isCode = /\d/.test(reference) || /^\p{Lu}{5,}$/u.test(reference);
  if (isCode && reference.length >= 4 && reference.length <= MAX_NEEDLE_LENGTH) found.push(needle(reference));
  for (const token of reference.split(/[^\p{L}\p{N}]+/u)) {
    if (token.length > MAX_NEEDLE_LENGTH) continue;
    if (token.length >= 5 && /\d/.test(token)) found.push(needle(token));
    // An all-letter record locator, matched in capitals only so it cannot eat ordinary words.
    else if (/^(?!FLIGHT|TICKET|NUMBER)[A-Z]{6}$/.test(token)) found.push(needle(token, 'gu'));
  }
  // Flight numbers. In longer text only capitals count: "May 12" and "at 10" are not flights.
  const codes = reference.length <= 10 ? reference.toUpperCase() : reference;
  for (const [, carrier, number] of codes.matchAll(
    /(?<![\p{L}\p{N}])([A-Z]{2,3}|[A-Z]\d|\d[A-Z])[\s-]?(\d{1,5})(?![\p{L}\p{N}])/gu,
  )) {
    found.push(new RegExp(String.raw`(?<![\p{L}\p{N}])${carrier}[\s-]?${number}(?!\p{N})`, 'giu'));
  }
  return found.slice(0, MAX_REFERENCE_NEEDLES);
}

const DANGLING = /[\s,;:·–—-]/;

/** Removes the leftovers of a removed code: empty brackets, doubled spaces, dangling separators. */
function tidy(text: string): string {
  const joined = text
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/[^\S\n]{2,}/g, ' ')
    .replace(/[^\S\n]+([,.;:!?])/g, '$1');
  // Trimmed by hand: an anchored `[...]+$` pattern is quadratic on long inner runs.
  let start = 0;
  let end = joined.length;
  while (start < end && (joined[start] === '.' || DANGLING.test(joined.charAt(start)))) start++;
  while (end > start && DANGLING.test(joined.charAt(end - 1))) end--;
  return joined.slice(start, end);
}

interface Redactor {
  /** The city-level description that stands in for the exact address. */
  area: string;
  text(value: string, travel?: boolean): string;
  exposes(url: string): boolean;
  atStay(activity: Activity): boolean;
}

function createRedactor(itinerary: Itinerary): Redactor {
  const { arrival, departure, accommodation } = itinerary.logistics;
  const area = itinerary.days[0]?.city?.trim() || itinerary.destination.trim();
  const cities = new Set(
    [itinerary.destination, ...itinerary.days.map((d) => d.city ?? '')].map((c) => c.trim().toLowerCase()),
  );

  const distinctive = (value: string) =>
    value.length >= 4 &&
    value.length <= MAX_NEEDLE_LENGTH &&
    !GENERIC_STAY.test(value) &&
    !cities.has(value.toLowerCase());
  const name = accommodation.name.trim();
  const address = accommodation.address.trim();
  // An address that is only a neighbourhood is not searched for: it would blank the whole plan.
  const exact = /\d/.test(address) || STREET_WORDS.test(address);
  // The first part if it names a street or a number, and any later part that does both ("Hotel X,
  // Via Roma 1").
  const streets = address
    .split(/[,;\n]/)
    .map((part) => part.trim())
    .filter((part, i) =>
      i === 0 ? /\d/.test(part) || STREET_WORDS.test(part) : /\d/.test(part) && STREET_WORDS.test(part),
    )
    .slice(0, 3);
  const stay = [...(exact ? [address] : []), ...streets, name]
    .filter(distinctive)
    .map((value) => needle(value));
  const references = [arrival.reference, departure.reference].flatMap((r) =>
    r?.trim() ? referenceNeedles(r.trim()) : [],
  );
  const mentions = (value: string, patterns: RegExp[]) => patterns.some((p) => value.search(p) !== -1);

  const text = (value: string, travel = false): string => {
    let result = value;
    for (const pattern of stay) {
      result = result.replace(pattern, (_match, offset: number, whole: string) => {
        // Only the few characters before matter; scanning the whole prefix each time is quadratic.
        const before = whole.slice(Math.max(0, offset - 32), offset);
        if (/\bthe\s+$/i.test(before)) return 'accommodation';
        return /(^|[.!?]\s+)$/.test(before) ? 'The accommodation' : 'the accommodation';
      });
    }
    for (const pattern of [...references, LABELLED_CODE, PNR]) result = result.replace(pattern, '');
    result = result.replace(NUMBERED_TRAVEL, '$1');
    if (travel) result = result.replace(BARE_TRAVEL_NUMBER, '');
    return result === value ? value : tidy(result);
  };

  const exposes = (url: string): boolean => {
    let decoded = url.replace(/\+/g, ' ');
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // A stray "%" leaves the text as it is, which is still searched.
    }
    // "hotel-artemide" in a path names the stay as much as "Hotel Artemide" does.
    if (mentions(decoded, stay) || mentions(decoded.replace(/[-_]+/g, ' '), stay)) return true;
    if (mentions(decoded, references)) return true;
    return [...new URL(url).searchParams.keys()].some((key) => PRIVATE_PARAM.test(key));
  };

  const atStay = (activity: Activity): boolean => {
    const { place, coordinates, type, title, location } = activity;
    if (place && accommodation.place && place.id === accommodation.place.id) return true;
    if (mentions(title, stay) || mentions(location, stay)) return true;
    if (type === 'logistics' && STAY_WORDS.test(title) && !JOURNEY_WORDS.test(title)) return true;
    return (
      STAY_TYPES.has(type) &&
      coordinates !== undefined &&
      accommodation.coordinates !== undefined &&
      haversineMeters(coordinates, accommodation.coordinates) <= STAY_RADIUS_METERS
    );
  };

  return { area, text, exposes, atStay };
}

/** Keeps optional fields absent rather than `undefined`. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/**
 * A copy to show someone else: the plan without booking details, the exact place of the stay, notes,
 * spending, feedback, wishlist or preferences, and without anything only valid at view time. Google
 * content is removed as `sanitizeForSharing` describes. Still a valid `Itinerary`.
 */
export function toShareable(itinerary: Itinerary, opts: ShareOptions = {}): Itinerary {
  const { includeLogistics = false, includeNotes = false, includeCosts = false } = opts;
  const redactor = includeLogistics ? null : createRedactor(itinerary);
  const text = (value: string, travel?: boolean) => (redactor ? redactor.text(value, travel) : value);
  const optional = (value: string | undefined) => (value === undefined ? undefined : text(value));
  const link = (url: string | undefined) =>
    url !== undefined && isSafeHttpUrl(url) && !redactor?.exposes(url) ? url : undefined;
  const sources = (list: Itinerary['sources']) =>
    list?.filter((s) => link(s.url)).map((s) => defined({ ...s, title: text(s.title) }));

  const activity = (a: Activity): Activity => {
    const stay = redactor?.atStay(a) ?? false;
    const travel = a.type === 'transport' || a.type === 'logistics';
    const price = a.priceDetail;
    return defined({
      id: a.id,
      time: a.time,
      // A title that was nothing but a flight number still needs a name.
      title: text(a.title, travel) || (a.title && 'Travel'),
      description: text(a.description),
      location: stay && redactor ? redactor.area : text(a.location),
      type: a.type,
      durationMinutes: a.durationMinutes,
      estimatedCost: a.estimatedCost,
      priceDetail:
        price &&
        defined({
          ...price,
          description: optional(price.description),
          bookingLink: stay ? undefined : link(price.bookingLink),
        }),
      actualCost: includeCosts ? a.actualCost : undefined,
      isLocked: a.isLocked,
      isMandatory: a.isMandatory,
      feedback: 'neutral' as const,
      coordinates: stay ? undefined : a.coordinates,
      place: stay ? undefined : a.place,
      verification: stay ? undefined : a.verification,
      leg: a.leg && {
        ...defined({ selectedOptionId: a.leg.selectedOptionId }),
        // Route geometry is view-time data, and would give away where the party starts from.
        options: a.leg.options.map((option) => {
          const kept = { ...option };
          delete kept.polyline;
          return defined({ ...kept, label: text(kept.label), summary: optional(kept.summary) });
        }),
      },
      userNotes: includeNotes ? optional(a.userNotes) : undefined,
      imageUrl: stay ? undefined : link(a.imageUrl),
      tags: a.tags,
      why: includeNotes ? optional(a.why) : undefined,
      tips: a.tips?.map((tip) => text(tip)).filter(Boolean),
      bookingRequired: a.bookingRequired,
      // Map and direction links are rebuilt by whoever opens the copy.
      links: stay
        ? undefined
        : a.links
            ?.filter((l) => l.kind !== 'maps' && l.kind !== 'directions' && link(l.url))
            .map((l) => ({ ...l, label: text(l.label) })),
      sources: stay ? undefined : sources(a.sources),
    });
  };

  const transfer = (t: TripLogistics['arrival']): TripLogistics['arrival'] => {
    if (!redactor) return t;
    // Someone driving may have typed their own street address.
    const home = /\d/.test(t.location) && STREET_WORDS.test(t.location);
    return {
      type: t.type,
      location: home ? '' : redactor.text(t.location, t.type !== 'car'),
      time: redactor.text(t.time),
    };
  };
  const { arrival, departure, accommodation } = itinerary.logistics;
  const hasStay = Boolean(accommodation.name || accommodation.address || accommodation.coordinates);

  const copy: Itinerary = defined({
    schemaVersion: itinerary.schemaVersion,
    id: itinerary.id,
    destination: itinerary.destination,
    title: text(itinerary.title),
    summary: optional(itinerary.summary),
    totalBudget: itinerary.totalBudget,
    currency: itinerary.currency,
    days: itinerary.days.map((day) =>
      defined({
        date: day.date,
        dayNumber: day.dayNumber,
        title: optional(day.title),
        summary: optional(day.summary),
        city: day.city,
        activities: day.activities.map(activity),
      }),
    ),
    logistics: {
      arrival: transfer(arrival),
      departure: transfer(departure),
      accommodation: redactor ? { name: '', address: hasStay ? redactor.area : '' } : accommodation,
    },
    wishlist: [],
    startDate: itinerary.startDate,
    durationDays: itinerary.durationDays,
    travelers: itinerary.travelers,
    interests: itinerary.interests,
    notes: includeNotes ? optional(itinerary.notes) : undefined,
    center: itinerary.center,
    countryCode: itinerary.countryCode,
    timeZone: itinerary.timeZone,
    coverImageUrl: link(itinerary.coverImageUrl),
    sources: sources(itinerary.sources),
    createdAt: itinerary.createdAt,
    updatedAt: itinerary.updatedAt,
    verifiedAt: itinerary.verifiedAt,
    generatedBy: itinerary.generatedBy?.mode ? { mode: itinerary.generatedBy.mode } : undefined,
  });

  const safe = sanitizeForSharing(copy);
  // Parsing also drops keys the schema does not know, wherever they are nested.
  return ItinerarySchema.safeParse(safe).data ?? safe;
}

/* ------------------------------------------------------------------ */
/* Link payloads                                                       */
/* ------------------------------------------------------------------ */

const PREFIX = 'c1.';
/** Longest payload `decodeSharePayload` reads. */
export const MAX_SHARE_PAYLOAD_LENGTH = 200_000;
/** Largest trip, as JSON characters, a payload may expand to. */
export const MAX_SHARE_JSON_LENGTH = 600_000;

/** The `compressToEncodedURIComponent` alphabet of lz-string. */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-$';

/**
 * lz-string decompression that stops at `maxLength`. The library's own function has no limit, and a
 * few kilobytes of crafted input expand to gigabytes. Returns `null` for anything malformed.
 */
function inflate(input: string, maxLength: number): string | null {
  let index = 0;
  let value = 0;
  let mask = 0;
  /** Next `bits` bits, least significant first; -1 when the input runs out. */
  const read = (bits: number): number => {
    let result = 0;
    for (let i = 0; i < bits; i++) {
      if (mask === 0) {
        if (index >= input.length) return -1;
        value = ALPHABET.indexOf(input.charAt(index++));
        if (value < 0) return -1;
        mask = 32;
      }
      if (value & mask) result |= 1 << i;
      mask >>= 1;
    }
    return result;
  };
  const literal = (kind: number): string | null => {
    const code = read(kind === 0 ? 8 : 16);
    return code < 0 ? null : String.fromCharCode(code);
  };

  const kind = read(2);
  if (kind !== 0 && kind !== 1) return null;
  let previous = literal(kind);
  if (previous === null) return null;

  // Codes 0 to 2 are markers, so the dictionary proper starts at 3.
  const dictionary = ['', '', '', previous];
  const output = [previous];
  let length = previous.length;
  let width = 3;
  let untilWider = 4;
  const count = () => {
    if (--untilWider === 0) untilWider = 1 << width++;
  };

  for (;;) {
    let code = read(width);
    if (code < 0) return null;
    if (code === 2) return output.join('');
    if (code < 2) {
      const char = literal(code);
      if (char === null) return null;
      code = dictionary.push(char) - 1;
      count();
    }
    let entry = dictionary[code];
    if (entry === undefined) {
      if (code !== dictionary.length) return null;
      entry = previous + previous.charAt(0);
    }
    length += entry.length;
    if (length > maxLength) return null;
    output.push(entry);
    dictionary.push(previous + entry.charAt(0));
    count();
    previous = entry;
  }
}

/** Fields equal to their schema default are left out; decoding puts them back. */
function compact(itinerary: Itinerary): unknown {
  const omit = (value: object, defaults: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(value).filter(([key, v]) => !(key in defaults && defaults[key] === v)));
  return {
    ...omit(itinerary, { title: '', totalBudget: 0 }),
    wishlist: itinerary.wishlist.length > 0 ? itinerary.wishlist : undefined,
    days: itinerary.days.map((day) => ({
      ...day,
      activities: day.activities.map((a) =>
        omit(a, { description: '', location: '', estimatedCost: 0, isLocked: false, feedback: 'neutral' }),
      ),
    })),
  };
}

/**
 * URL-safe, versioned encoding of a trip for a link. Pass the result of `toShareable`: this removes
 * Google content, but it does not redact private details.
 */
export function encodeSharePayload(itinerary: Itinerary): string {
  const json = JSON.stringify(compact(sanitizeForSharing(itinerary)));
  return PREFIX + lzString.compressToEncodedURIComponent(json);
}

const safeImage = (url: string | undefined) =>
  url !== undefined && (isSafeHttpUrl(url) || /^\/(?![/\\])/.test(url));

/** A link is written by whoever sent it: nothing in it may become a `javascript:` URL. */
function dropUnsafeUrls(itinerary: Itinerary): Itinerary {
  if (!safeImage(itinerary.coverImageUrl)) delete itinerary.coverImageUrl;
  if (itinerary.sources) itinerary.sources = itinerary.sources.filter((s) => isSafeHttpUrl(s.url));
  for (const activity of itinerary.days.flatMap((day) => day.activities)) {
    if (!safeImage(activity.imageUrl)) delete activity.imageUrl;
    if (!isSafeHttpUrl(activity.googleMapsUrl)) delete activity.googleMapsUrl;
    if (!isSafeHttpUrl(activity.priceDetail?.bookingLink)) delete activity.priceDetail?.bookingLink;
    if (activity.links) activity.links = activity.links.filter((l) => isSafeHttpUrl(l.url));
    if (activity.sources) activity.sources = activity.sources.filter((s) => isSafeHttpUrl(s.url));
  }
  for (const item of itinerary.wishlist) {
    if (item.type === 'url' && !isSafeHttpUrl(item.content)) item.type = 'text';
    if (!isSafeHttpUrl(item.source?.url)) delete item.source?.url;
    if (!safeImage(item.source?.thumbnailUrl)) delete item.source?.thumbnailUrl;
    for (const { place } of item.places ?? []) {
      if (!place) continue;
      if (!isSafeHttpUrl(place.googleMapsUri)) delete place.googleMapsUri;
      if (!safeImage(place.photo?.url)) delete place.photo;
      for (const credit of place.photo?.attributions ?? []) {
        if (!isSafeHttpUrl(credit.url)) delete credit.url;
      }
    }
  }
  return itinerary;
}

/** The trip in a link payload, or `null` if it is not one, is damaged or is too large. */
export function decodeSharePayload(payload: string): Itinerary | null {
  if (typeof payload !== 'string' || payload.length > 3 * MAX_SHARE_PAYLOAD_LENGTH) return null;
  let text = payload.replace(/[\r\n\t]/g, '').trimStart();
  // Some apps percent-encode "+" and "$" when they pass a link on.
  if (text.includes('%')) {
    try {
      text = decodeURIComponent(text);
    } catch {
      return null;
    }
  }
  if (!text.startsWith(PREFIX) || text.length > MAX_SHARE_PAYLOAD_LENGTH) return null;
  // Query string parsing turns "+" into a space. Anything after the end marker is ignored.
  const json = inflate(text.slice(PREFIX.length).replace(/ /g, '+'), MAX_SHARE_JSON_LENGTH);
  if (json === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const itinerary = ItinerarySchema.safeParse(raw).data;
  if (!itinerary) return null;
  const dates = [...itinerary.days.map((d) => d.date), itinerary.startDate ?? '2000-01-01'];
  return dates.every(isValidDate) ? dropUnsafeUrls(itinerary) : null;
}

/** Characters in `baseUrl` + one separator (such as `#`) + the payload. */
export function estimateShareUrlLength(itinerary: Itinerary, baseUrl: string): number {
  return baseUrl.length + (/[#=]$/.test(baseUrl) ? 0 : 1) + encodeSharePayload(itinerary).length;
}
