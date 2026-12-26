/**
 * Copies of a trip that are safe to hand to someone else, and the compact encoding that lets a link
 * carry one without a backend.
 *
 * Redaction copies an allow-list of fields, so a field added to the schema later stays private until
 * someone decides otherwise here.
 */

import lzString from 'lz-string';
import { ItinerarySchema } from './schemas.ts';
import type { Activity, ActivityType, Itinerary, TravelLeg, TripLogistics } from './schemas.ts';
import { haversineMeters } from './engine/geo.ts';
import { EVENING_TAG } from './engine/schedule.ts';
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
/** Activities that go to see something, so their titles name a sight. Breakfast can be at the stay. */
const SIGHT_TYPES: ReadonlySet<ActivityType> = new Set<ActivityType>(['culture', 'nature', 'shopping']);
const STAY_RADIUS_METERS = 150;
/** This close it is the hotel's own breakfast room, whatever the stop is called. */
const SAME_BUILDING_METERS = 30;
/** Tags that say nothing about the traveler. */
const PLAIN_TAGS: ReadonlySet<string> = new Set(['indoor', 'outdoor', EVENING_TAG]);
const STAY_WORDS = /\b(check[\s-]?(in|out)|hotel|hostel|apartment|airbnb|accommodation|luggage)\b/i;
/** A "check-in" that is about the journey, not the stay. */
const JOURNEY_WORDS = /\b(flight|airport|train|ferry|bus)\b/i;
/** Accommodation "names" too common to search for. */
export const GENERIC_STAY =
  /^((the|our|my)\s+)?(hotel|hostel|home|house|apartment|flat|airbnb|b&b|inn|resort|guest ?house|accommodation|place|friends?|family)$/i;
const HOTEL = String.raw`h[oô]tel|hostel|inn|guest ?house|pensi[oó]n|albergo|ryokan|riad`;
/** What a stay is, said before or after its name: "Hotel Artemide", "Artemide Hotel". */
const KIND_OF_STAY = String.raw`${HOTEL}|suites|apartments?|residence|resort|lodge|villa`;
const IS_HOTEL = new RegExp(String.raw`\b(${HOTEL})\b`, 'i');
const STREET_WORDS =
  /\b(via|viale|corso|vicolo|piazza|street|road|avenue|lane|rue|quai|boulevard|calle|avenida|carrer|rua|platz|ulica|utca|sokak|caddesi)\b|(stra(ß|ss)e|gasse|straat|gracht|gatan|gade|vej)\b|улица|проспект|οδός|شارع|ถนน|ซอย|丁目|番地|[路街巷通]|대로/i;
/** Says "street" only beside a number: "123 Main St", but not "St Pancras". */
const STREET_SHORT =
  /\b(st|ave?|blvd|rd|dr|drive|ln|pkwy|hwy|way|court|square|rambla|paseo|passeig|plaza|pla[cç]a|pra[cç]a|largo)\b|\bc\/|(str|platz|weg|allee|laan|plein)\b/i;
/** A house number between two commas. */
const HOUSE_NUMBER = /^\d{1,4}\s?\p{L}?(?:\s?[-–/]\s?\d{1,4}\s?\p{L}?)?$/u;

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
/** Record locators can be all letters, also in the notes that the import of a booking writes. */
const PNR =
  /\bPNR\b[\s:#]*[A-Z0-9]{6}\b|\b[Bb]ooking\s+(?:[Rr]ef(?:erence)?\b\.?|[Nn]umber|[Cc]ode)[\s:#]*[A-Z0-9][A-Z0-9-]{3,}\b/g;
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

/**
 * A letter or digit that would make a match part of a longer word. Chinese, Japanese, Korean and Thai
 * set names between other words without a space, so there no neighbor speaks against a match.
 */
const WORD_CHAR = String.raw`(?![\p{scx=Hani}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}\p{scx=Thai}])[\p{L}\p{N}]`;
const wholeWords = (pattern: string, flags = 'giu') =>
  new RegExp(`(?<!${WORD_CHAR})${pattern}(?!${WORD_CHAR})`, flags);

const escaped = (text: string) => text.replace(/[$()*+.?[\\\]^{|}/]/g, '\\$&');

/** Whole-word search for user-written text, whatever its spacing. */
const needle = (text: string, flags?: string) => wholeWords(escaped(text).replace(/\s+/g, '\\s+'), flags);

/** Latin, Greek and Cyrillic letters with a mark, listed under the plain letter. */
const MARKED = new Map([
  ['o', 'øØ'],
  ['l', 'łŁ'],
  ['d', 'đĐ'],
  ['i', 'ı'],
]);
for (const [first, last] of [
  [0xc0, 0x24f],
  [0x386, 0x3ce],
  [0x400, 0x45f],
  [0x1e00, 0x1eff],
] as const) {
  for (let code = first; code <= last; code++) {
    const letter = String.fromCharCode(code);
    const plain = letter.normalize('NFD').charAt(0).toLowerCase();
    if (plain !== letter.toLowerCase()) MARKED.set(plain, (MARKED.get(plain) ?? '') + letter);
  }
}

/**
 * Whole-word search for a name however it is written. People and models drop accents, swap hyphens
 * for spaces and curl apostrophes, and "Hotel Regina" gives away as much as "Hôtel Régina".
 */
function nameNeedle(name: string): RegExp {
  const pattern = name
    .normalize('NFC')
    .replace(/\s*(['’‘ʼ´`])\s*/g, '$1')
    .replace(/ss|ß|[\s\p{Pd}]+|./giu, (part) => {
      if (/^(ss|ß)$/i.test(part)) return '(?:ss|ß)';
      if (/^[\s\p{Pd}]/u.test(part)) return String.raw`[\s,\p{Pd}]+`;
      if (/['’‘ʼ´`]/.test(part)) return String.raw`[\s'’‘ʼ´` + '`]{0,3}';
      if (/[.,]/.test(part)) return '[.,]?';
      if (part === '&') return '(?:&|and)';
      const plain = part.normalize('NFD').charAt(0).toLowerCase();
      const marked = MARKED.get(plain);
      return marked ? `[${plain}${marked}]\\p{M}*` : escaped(part);
    });
  return wholeWords(pattern);
}

/** A name, and the same the other way round: "Artemide Hotel", "22 Via Nazionale". */
function waysToSay(value: string): string[] {
  const plain = value.replace(/^the\s+/i, '');
  const movable = String.raw`\S*\d\S*|${KIND_OF_STAY}`;
  const [, first, rest] = new RegExp(`^(${movable})\\s+(.+)$`, 'iu').exec(plain) ?? [];
  const [, start, last] = new RegExp(`^(.+)\\s+(${movable})$`, 'iu').exec(plain) ?? [];
  return [value, plain, first ? `${rest} ${first}` : '', last ? `${last} ${start}` : ''].filter(Boolean);
}

/** The streets in what was typed for the stay: with their number, which says where it is, and without. */
function streetsIn(typed: string): { exact: string[]; names: string[] } {
  const parts = typed.split(/[,;\n]/).map((part) => part.trim());
  const exact = parts.flatMap((part, i) => {
    if (!/\d/.test(part)) return [];
    if (!HOUSE_NUMBER.test(part)) {
      return i === 0 || STREET_WORDS.test(part) || STREET_SHORT.test(part) ? [part] : [];
    }
    // "Via Nazionale, 22, 00184 Roma", or the other way round as maps list it: "22, Rue du Four".
    const [before = '', after = ''] = [parts[i - 1], parts[i + 1]];
    const street = !before || (STREET_WORDS.test(after) && !STREET_WORDS.test(before)) ? after : before;
    return /\d/.test(street) ? [] : [`${street} ${part}`];
  });
  const names = parts
    .filter((part) => STREET_WORDS.test(part))
    .map((part) => part.replace(/\S*\d\S*/g, '').trim())
    // "Street 22" has no name
    .filter((name) => name.replace(STREET_WORDS, '').trim().length > 2);
  return { exact: exact.slice(0, 3), names: names.slice(0, 3) };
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
  /** `atStay`: what the text belongs to is at the stay. */
  text(value: string, about?: { travel?: boolean; atStay?: boolean }): string;
  exposes(url: string): boolean;
  atStay(activity: Activity): boolean;
}

function createRedactor(itinerary: Itinerary): Redactor {
  const { arrival, departure, accommodation } = itinerary.logistics;
  const area = itinerary.days[0]?.city?.trim() || itinerary.destination.trim();
  const cities = new Set(
    [
      itinerary.destination,
      itinerary.destination.split(',')[0]!,
      ...itinerary.days.map((d) => d.city ?? ''),
    ].map((c) => c.trim().toLowerCase()),
  );

  const distinctive = (value: string) =>
    value.length >= 4 &&
    value.length <= MAX_NEEDLE_LENGTH &&
    !GENERIC_STAY.test(value) &&
    !cities.has(value.toLowerCase());
  const { place } = accommodation;
  const typed = [accommodation.name, place?.name ?? ''].map((name) => name.trim());
  const metersFromStay = ({ coordinates }: Activity) =>
    coordinates && accommodation.coordinates
      ? haversineMeters(coordinates, accommodation.coordinates)
      : Infinity;
  const mentions = (value: string, patterns: RegExp[]) =>
    patterns.some((p) => value.normalize('NFC').search(p) !== -1);
  const sights = itinerary.days
    .flatMap((day) => day.activities)
    .filter((a) => SIGHT_TYPES.has(a.type) && metersFromStay(a) > SAME_BUILDING_METERS)
    .map((a) => a.title)
    .join('\n');
  // "Hotel Artemide, Rome" is called "Hotel Artemide" everywhere else. What "Colosseum - cozy studio"
  // is named after is a sight, which the plan goes to.
  const names = typed.flatMap((name) => {
    const first = name.split(/[,;\n(|]|\s[-–—]\s/)[0]?.trim() ?? '';
    const isName = distinctive(first) && (IS_HOTEL.test(first) || !mentions(sights, [nameNeedle(first)]));
    return isName ? [name, first] : [name];
  });
  const addresses = [accommodation.address, place?.address ?? ''].map((address) => address.trim());
  const found = [...addresses, ...typed].map(streetsIn);
  // An address without a number is only a neighborhood or a street. Searching for one would blank
  // whatever else is there, so a street is hidden only where the text is about the stay.
  const exact = [...addresses.filter((a) => /\d/.test(a)), ...found.flatMap((f) => f.exact), ...names];
  // the longest first, so that no part of an address is left over
  const needles = (values: string[]) =>
    [...new Set(values)]
      .filter(distinctive)
      .sort((a, b) => b.length - a.length)
      .map(nameNeedle);
  const stay = needles(exact.filter(distinctive).flatMap(waysToSay));
  const streets = needles(found.flatMap((f) => f.names));
  const references = [arrival.reference, departure.reference].flatMap((r) =>
    r?.trim() ? referenceNeedles(r.trim()) : [],
  );

  const text: Redactor['text'] = (value, { travel = false, atStay = false } = {}) => {
    const composed = value.normalize('NFC');
    let result = composed;
    const hide = (patterns: RegExp[], article: string, noun: string) => {
      for (const pattern of patterns) {
        result = result.replace(pattern, (_match, offset: number, whole: string) => {
          // Only the few characters before matter; scanning the whole prefix each time is quadratic.
          const before = whole.slice(Math.max(0, offset - 32), offset);
          if (/\bthe\s+$/i.test(before)) return noun;
          const starts = /(^|[.!?]\s+)$/.test(before);
          return `${starts ? article.charAt(0).toUpperCase() + article.slice(1) : article} ${noun}`;
        });
      }
    };
    hide(stay, 'the', 'accommodation');
    if (atStay || result !== composed || STAY_WORDS.test(composed)) hide(streets, 'a', 'nearby street');
    // its name and its address, one after the other
    result = result.replace(/\b(the accommodation)(?:,? the accommodation\b)+/gi, '$1');
    for (const pattern of [...references, LABELLED_CODE, PNR]) result = result.replace(pattern, '');
    result = result.replace(NUMBERED_TRAVEL, '$1');
    if (travel) result = result.replace(BARE_TRAVEL_NUMBER, '');
    return result === composed ? value : tidy(result);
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
    const { type, title, location, description } = activity;
    if (place && activity.place?.id === place.id) return true;
    if (mentions(title, stay) || mentions(location, stay)) return true;
    if (type === 'logistics' && STAY_WORDS.test(title) && !JOURNEY_WORDS.test(title)) return true;
    if (STAY_WORDS.test(title) && mentions(location, streets)) return true;
    const away = metersFromStay(activity);
    if (away <= SAME_BUILDING_METERS) return true;
    return (
      away <= STAY_RADIUS_METERS &&
      (STAY_TYPES.has(type) || STAY_WORDS.test(title) || mentions(description, stay))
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
  const text: Redactor['text'] = (value, about) => (redactor ? redactor.text(value, about) : value);
  const optional = (value: string | undefined, atStay = false) =>
    value === undefined ? undefined : text(value, { atStay });
  const link = (url: string | undefined) =>
    url !== undefined && isSafeHttpUrl(url) && !redactor?.exposes(url) ? url : undefined;
  const sources = (list: Itinerary['sources']) =>
    list?.filter((s) => link(s.url)).map((s) => defined({ ...s, title: text(s.title) }));

  const route = ({ selectedOptionId, options }: TravelLeg): TravelLeg => ({
    ...defined({ selectedOptionId }),
    // Route geometry is view-time data.
    options: options.map((option) => {
      const kept = { ...option };
      delete kept.polyline;
      return defined({ ...kept, label: text(kept.label), summary: optional(kept.summary) });
    }),
  });

  const activity = (a: Activity, index: number, day: Activity[]): Activity => {
    const stay = redactor?.atStay(a) ?? false;
    const next = day[index + 1];
    const toStay = next !== undefined && (redactor?.atStay(next) ?? false);
    // How far it is from a few known places says where the stay is as well as its address does.
    const leg = stay || toStay ? undefined : a.leg && route(a.leg);
    const travel = a.type === 'transport' || a.type === 'logistics';
    const price = a.priceDetail;
    // Tags can say what the traveler needs ("vegan", "step-free") and are shown nowhere. The weather
    // check and the timing of a day read these three.
    const setting = (a.tags ?? []).filter((tag) => PLAIN_TAGS.has(tag.trim().toLowerCase()));
    return defined({
      id: a.id,
      time: a.time,
      timeChosen: a.timeChosen,
      // A title that was nothing but a flight number still needs a name.
      title: text(a.title, { travel, atStay: stay }) || (a.title && 'Travel'),
      description: text(a.description, { atStay: stay }),
      location: stay && redactor ? redactor.area : text(a.location),
      type: a.type,
      durationMinutes: a.durationMinutes,
      estimatedCost: a.estimatedCost,
      priceDetail:
        price &&
        defined({
          ...price,
          description: optional(price.description, stay),
          bookingLink: stay ? undefined : link(price.bookingLink),
        }),
      actualCost: includeCosts ? a.actualCost : undefined,
      isLocked: a.isLocked,
      isMandatory: a.isMandatory,
      feedback: 'neutral' as const,
      coordinates: stay ? undefined : a.coordinates,
      place: stay ? undefined : a.place,
      verification: stay ? undefined : a.verification,
      leg,
      userNotes: includeNotes ? optional(a.userNotes, stay) : undefined,
      imageUrl: stay ? undefined : link(a.imageUrl),
      tags: setting.length > 0 ? setting : undefined,
      why: includeNotes ? optional(a.why, stay) : undefined,
      tips: a.tips?.map((tip) => text(tip, { atStay: stay })).filter(Boolean),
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
    // Someone driving may have typed their own street address, which has a number in any language.
    const [numbered, street] = [/\d/.test(t.location), STREET_WORDS.test(t.location)];
    const home = t.type === 'car' ? numbered || street : numbered && street;
    return {
      type: t.type,
      location: home ? '' : redactor.text(t.location, { travel: true }),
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

/** The first format, compressed by lz-string. */
const PREFIX = 'c1.';
/** Compressed by what browsers have built in: less than half as long, and with a checksum. */
const DEFLATED = 'd1.';
/** Apps that make a link clickable tend to leave out a hyphen at its end, so none ends in one. */
const LAST = 'x';
/** Longest payload that is read. */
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

const linkJson = (itinerary: Itinerary) => JSON.stringify(compact(sanitizeForSharing(itinerary)));

/**
 * The first encoding of a trip for a link, and still the one of browsers that cannot compress. Pass
 * the result of `toShareable`: this removes Google content, but does not redact private details.
 */
export function encodeSharePayload(itinerary: Itinerary): string {
  return PREFIX + lzString.compressToEncodedURIComponent(linkJson(itinerary));
}

/** Everything that comes out of a (de)compression stream, or `null` if it is more than `maxBytes`. */
async function pipe(
  input: Uint8Array<ArrayBuffer>,
  stream: CompressionStream | DecompressionStream,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const writer = stream.writable.getWriter();
  const feed = async () => {
    // Little by little: a kilobyte can expand to a megabyte, and the reader decides when it is enough.
    for (let at = 0; at < input.length; at += 1024) await writer.write(input.subarray(at, at + 1024));
    await writer.close();
  };
  // Broken input fails the reading side too, which is where it is dealt with.
  feed().catch(() => undefined);
  const readable: ReadableStream<Uint8Array> = stream.readable;
  const reader = readable.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.length;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(next.value);
  }
  const output = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    output.set(chunk, at);
    at += chunk.length;
  }
  return output;
}

/**
 * URL-safe, versioned encoding of a trip for a link. As with `encodeSharePayload`, pass the result of
 * `toShareable`.
 */
export async function packSharePayload(itinerary: Itinerary): Promise<string> {
  try {
    const json = new TextEncoder().encode(linkJson(itinerary));
    const packed = (await pipe(json, new CompressionStream('deflate'), Infinity)) ?? new Uint8Array();
    let binary = '';
    for (let at = 0; at < packed.length; at += 8192) {
      binary += String.fromCharCode(...packed.subarray(at, at + 8192));
    }
    return DEFLATED + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') + LAST;
  } catch {
    return encodeSharePayload(itinerary);
  }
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

/** A payload as it was written: some apps wrap long links or percent-encode them when passing them on. */
function cleanPayload(payload: string): string | null {
  if (payload.length > 3 * MAX_SHARE_PAYLOAD_LENGTH) return null;
  const text = payload.replace(/[\r\n\t]/g, '').trimStart();
  if (!text.includes('%')) return text;
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/** A trip from outside, checked and without addresses that could run code. `null` if it is none. */
export function readSharedTrip(raw: unknown): Itinerary | null {
  const itinerary = ItinerarySchema.safeParse(raw).data;
  if (!itinerary) return null;
  const dates = [...itinerary.days.map((d) => d.date), itinerary.startDate ?? '2000-01-01'];
  return dates.every(isValidDate) ? dropUnsafeUrls(itinerary) : null;
}

function readJson(json: string | null): Itinerary | null {
  if (json === null || json.length > MAX_SHARE_JSON_LENGTH) return null;
  try {
    return readSharedTrip(JSON.parse(json));
  } catch {
    return null;
  }
}

/** Whether a link's fragment holds a trip, rather than a place on the page to jump to. */
export const isSharePayload = (fragment: string) =>
  fragment.startsWith(PREFIX) || fragment.startsWith(DEFLATED);

/** The trip in a payload of the first format, or `null` if it is damaged or too large. */
export function decodeSharePayload(payload: string): Itinerary | null {
  const text = cleanPayload(payload);
  if (!text?.startsWith(PREFIX) || text.length > MAX_SHARE_PAYLOAD_LENGTH) return null;
  // Query string parsing turns "+" into a space. Anything after the end marker is ignored.
  return readJson(inflate(text.slice(PREFIX.length).replace(/ /g, '+'), MAX_SHARE_JSON_LENGTH));
}

/** The trip in a payload of any format, or `null` if it is not one, is damaged or is too large. */
export async function unpackSharePayload(payload: string): Promise<Itinerary | null> {
  const text = cleanPayload(payload);
  if (!text?.startsWith(DEFLATED)) return decodeSharePayload(payload);
  if (text.length > MAX_SHARE_PAYLOAD_LENGTH) return null;
  // Whatever stands behind the last letter came along by mistake: a bracket, a full stop, "_".
  const data = /^([\w-]+)x[-_]*(?![\w-])/.exec(text.slice(DEFLATED.length))?.[1];
  if (!data) return null;
  try {
    const packed = Uint8Array.from(atob(data.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const bytes = await pipe(packed, new DecompressionStream('deflate'), 3 * MAX_SHARE_JSON_LENGTH);
    return readJson(bytes && new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}
