/**
 * Lenient upgrade of anything the v1 app could have saved (localStorage `cicerone_saved_plans`,
 * Supabase `travels.trip_data`) into a valid schema version 2 itinerary. Saved trips are the user's
 * data: salvage what can be read, never throw.
 */

import { currencyFromSymbol, detectCurrency, extractAmounts, parseLegacyBudget } from './currency.ts';
import {
  INTEREST_OPTIONS,
  MemoryItemSchema,
  TravelerProfileSchema,
  createDefaultProfile,
} from './profile.ts';
import type { MemoryItem, TravelerProfile } from './profile.ts';
import {
  ActivityLinkSchema,
  ActivitySchema,
  ActivityWarningSchema,
  ExtractedPlaceSchema,
  ItinerarySchema,
  PlaceRefSchema,
  SCHEMA_VERSION,
  SourceRefSchema,
  TravelLegSchema,
  TravelPreferencesSchema,
  WishlistItemSchema,
} from './schemas.ts';
import type {
  Activity,
  ActivityType,
  DayPlan,
  Itinerary,
  LatLng,
  TransportOption,
  TravelLeg,
  TravelPreferences,
  TripLogistics,
  WishlistItem,
} from './schemas.ts';
import { addDays, formatTime, isValidDate, normalizeTime, tryParseTime } from './engine/time.ts';
import { parseDurationText, parseLegacyTransport } from './engine/transport.ts';

export { currencyFromSymbol, parseLegacyBudget };

export interface MigrateOptions {
  /** Date of day 1 when the saved trip has no usable date at all. */
  fallbackDate?: string;
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const records = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isRecord) : []);

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/** Keeps only the defined entries, so optional fields stay absent rather than `undefined`. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : undefined;
}

const nonEmpty = (value: unknown) => text(value)?.trim() || undefined;

function amount(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.max(0, value) : undefined;
  if (typeof value !== 'string') return undefined;
  if (/^\s*free\s*$/i.test(value)) return 0;
  if (/^\s*-/.test(value)) return 0;
  return extractAmounts(value)[0];
}

function positiveInt(value: unknown): number | undefined {
  const n = amount(value);
  // An unsafe integer fails the schema, which would cost the whole trip.
  return n !== undefined && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

const flag = (value: unknown) =>
  value === true || value === 'true' ? true : value === false || value === 'false' ? false : undefined;

const httpUrl = (value: unknown) => {
  const url = nonEmpty(value);
  return url && /^https?:\/\//i.test(url) ? url : undefined;
};

/** Photos may also come through our own proxy, as a path on this site. */
const imageUrl = (value: unknown) => {
  const url = nonEmpty(value);
  return url?.startsWith('/api/') ? url : httpUrl(url);
};

function stringList(value: unknown): string[] | undefined {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : undefined;
  return list?.map((v) => nonEmpty(v)).filter((v): v is string => v !== undefined);
}

/** v1 stored the form labels ("Food & Dining"); v2 stores the stable ids. */
function interests(value: unknown): string[] | undefined {
  return stringList(value)?.map(
    (v) => INTEREST_OPTIONS.find((o) => o.label.toLowerCase() === v.toLowerCase())?.id ?? v,
  );
}

function coordinates(value: unknown): LatLng | undefined {
  if (!isRecord(value)) return undefined;
  const read = (v: unknown) =>
    typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  const lat = read(value.lat ?? value.latitude);
  const lng = read(value.lng ?? value.lon ?? value.longitude);
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return undefined;
  // v1 models wrote 0,0 when they had no idea.
  return lat === 0 && lng === 0 ? undefined : { lat, lng };
}

/** "9:00 AM", "09:00 - 11:00", "2026-05-01T14:30:00" -> "HH:MM". */
function time(value: unknown): string | undefined {
  const raw = text(value)?.trim();
  if (!raw) return undefined;
  const stamp = /(?:\dT|\d{4}-\d\d-\d\d )([01]\d|2[0-3]):([0-5]\d)/.exec(raw);
  const whole = normalizeTime(raw) ?? stamp?.slice(1, 3).join(':');
  if (whole) return whole;
  const first = /\d{1,2}(?:[:.h]\d{2})?\s*(?:[ap]\.?m\.?)?/i.exec(raw)?.[0];
  return (first && normalizeTime(first)) || undefined;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function calendarDate(value: unknown): string | undefined {
  const raw = text(value)?.trim();
  if (!raw) return undefined;
  const numeric = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(raw);
  const named = /^(?:[a-z]+,?\s+)?([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i.exec(raw);
  let parts: [string, number, string] | null = null;
  if (numeric) parts = [numeric[1]!, Number(numeric[2]), numeric[3]!];
  else if (named) parts = [named[3]!, MONTHS.indexOf(named[1]!.slice(0, 3).toLowerCase()) + 1, named[2]!];
  if (!parts) return undefined;
  const iso = `${parts[0]}-${String(parts[1]).padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
  return isValidDate(iso) ? iso : undefined;
}

/** A small stable hash, so migrating the same saved trip twice yields the same ids. */
function hash(value: unknown): string {
  const source = JSON.stringify(value) ?? '';
  let h = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) h = Math.imul(h ^ source.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/* ------------------------------------------------------------------ */
/* Activities                                                          */
/* ------------------------------------------------------------------ */

const TYPE_SYNONYMS: ReadonlyArray<readonly [RegExp, ActivityType]> = [
  [/food|dining|dinner|lunch|breakfast|brunch|meal|restaurant|cafe|café|coffee|drink/, 'food'],
  [/night|bar|club|pub/, 'nightlife'],
  [/culture|sight|museum|art|history|historic|attraction|monument|landmark|gallery|church|tour/, 'culture'],
  [/nature|park|outdoor|beach|hik|garden|adventure/, 'nature'],
  [/shop|market/, 'shopping'],
  [/transport|transit|transfer|travel/, 'transport'],
  [/logistic|hotel|check|flight|arrival|departure|accommodation/, 'logistics'],
  [/block|busy|unavailable|break/, 'blocked'],
  [/leisure|relax|entertain|wellness|spa|free time/, 'leisure'],
];

function activityType(value: unknown): ActivityType {
  const raw = (nonEmpty(value) ?? '').toLowerCase();
  const exact = ActivitySchema.shape.type.safeParse(raw);
  if (exact.success) return exact.data;
  return TYPE_SYNONYMS.find(([pattern]) => new RegExp(`\\b(?:${pattern.source})`).test(raw))?.[1] ?? 'custom';
}

function priceDetail(value: unknown): Activity['priceDetail'] {
  if (!isRecord(value)) return undefined;
  const price = amount(value.amount);
  const stored = nonEmpty(value.category)?.toLowerCase();
  const category: NonNullable<Activity['priceDetail']>['category'] =
    stored === 'free' || stored === 'paid' || stored === 'partial_free' ? stored : price ? 'paid' : 'free';
  return compact({
    category,
    amount: price,
    perPerson: amount(value.perPerson),
    currency: nonEmpty(value.currency),
    bookingLink: httpUrl(value.bookingLink),
    description: nonEmpty(value.description),
  });
}

/** The leg for a v1 activity, from its transport string and the option the user had picked. */
function legacyLeg(transport: string | undefined, selected: string | undefined): TravelLeg | undefined {
  const options = parseLegacyTransport(transport);
  const [wanted] = parseLegacyTransport(selected);
  if (!wanted) return options.length > 0 ? { options } : undefined;

  const same = (o: TransportOption) => o.label.toLowerCase() === wanted.label.toLowerCase();
  let match =
    options.find((o) => same(o) && o.durationMinutes === wanted.durationMinutes && o.cost === wanted.cost) ??
    options.find(same);
  if (!match) {
    // The pick came from an older list; keep it rather than silently changing the plan.
    let id = wanted.id;
    for (let n = 2; options.some((o) => o.id === id); n++) id = `${wanted.mode}-${n}`;
    match = { ...wanted, id };
    options.push(match);
  }
  return { options, selectedOptionId: match.id };
}

function activity(raw: Json, id: string, fallbackTime: string): Activity {
  const place = PlaceRefSchema.safeParse(raw.place);
  const verification = ActivitySchema.shape.verification.safeParse(raw.verification);
  const feedback = ActivitySchema.shape.feedback.safeParse(raw.feedback);
  const written = raw.durationMinutes ?? raw.duration;
  const durationText = typeof written === 'string' ? parseDurationText(written) : null;
  const duration = durationText ?? amount(written) ?? 60;
  const location = isRecord(raw.location) ? (raw.location.address ?? raw.location.name) : raw.location;

  const storedLeg = TravelLegSchema.safeParse(raw.leg);
  const transport = nonEmpty(raw.transportToNext);
  const selected = nonEmpty(raw.selectedTransport);
  const leg = storedLeg.success ? storedLeg.data : legacyLeg(transport, selected);
  // Keep a string nobody can parse ("Take the funicular"), so the information is not lost.
  const unreadable = !leg && transport && !/^(end of (the )?day|n\/?a|none|-+)$/i.test(transport);

  return compact({
    id,
    time: time(raw.time) ?? fallbackTime,
    timeChosen: flag(raw.timeChosen),
    title: nonEmpty(raw.title) ?? nonEmpty(raw.name) ?? 'Untitled stop',
    description: text(raw.description) ?? '',
    location: text(location) ?? '',
    type: activityType(raw.type),
    durationMinutes: Math.round(Math.min(duration, 1440)),
    estimatedCost: amount(raw.estimatedCost) ?? 0,
    priceDetail: priceDetail(raw.priceDetail),
    actualCost: amount(raw.actualCost),
    isLocked: flag(raw.isLocked) ?? false,
    isMandatory: flag(raw.isMandatory),
    feedback: feedback.success ? feedback.data : 'neutral',
    coordinates: coordinates(raw.coordinates),
    place: place.success ? place.data : undefined,
    // v1 coordinates were written by a model and never checked.
    verification: verification.success && verification.data ? verification.data : 'unverified',
    leg,
    userNotes: nonEmpty(raw.userNotes),
    googleMapsUrl: httpUrl(raw.googleMapsUrl),
    imageUrl: imageUrl(raw.imageUrl),
    tags: stringList(raw.tags),
    why: nonEmpty(raw.why),
    tips: stringList(raw.tips),
    bookingRequired: flag(raw.bookingRequired),
    links: records(raw.links).flatMap((l) => ActivityLinkSchema.safeParse(l).data ?? []),
    warnings: records(raw.warnings).flatMap((w) => ActivityWarningSchema.safeParse(w).data ?? []),
    sources: records(raw.sources).flatMap((s) => SourceRefSchema.safeParse(s).data ?? []),
    transportToNext: unreadable ? transport : undefined,
  } satisfies Activity);
}

function dropEmptyLists(item: Activity): Activity {
  for (const key of ['links', 'warnings', 'sources'] as const) if (item[key]?.length === 0) delete item[key];
  return item;
}

function days(rawDays: Json[], startDate: string): DayPlan[] {
  const numbered = rawDays.every((d) => positiveInt(d.dayNumber) !== undefined);
  const ordered = numbered
    ? [...rawDays].sort((a, b) => positiveInt(a.dayNumber)! - positiveInt(b.dayNumber)!)
    : rawDays;
  const usedIds = new Set<string>();

  return ordered.map((day, dayIndex) => {
    let cursor = 9 * 60;
    const list = records(day.activities).map((raw, i) => {
      let id = nonEmpty(raw.id);
      if (!id || usedIds.has(id)) {
        id = `act-${dayIndex + 1}-${i + 1}`;
        for (let n = 2; usedIds.has(id); n++) id = `act-${dayIndex + 1}-${i + 1}-${n}`;
      }
      usedIds.add(id);
      const item = dropEmptyLists(activity(raw, id, formatTime(cursor)));
      cursor = (tryParseTime(item.time) ?? cursor) + item.durationMinutes + 15;
      return item;
    });
    // Nothing to travel to after the last stop.
    const last = list[list.length - 1];
    if (last) {
      delete last.leg;
      delete last.transportToNext;
    }
    return compact({
      date: calendarDate(day.date) ?? addDays(startDate, dayIndex),
      dayNumber: dayIndex + 1,
      title: nonEmpty(day.title),
      summary: nonEmpty(day.summary),
      city: nonEmpty(day.city),
      activities: list,
    });
  });
}

/* ------------------------------------------------------------------ */
/* Trip level                                                          */
/* ------------------------------------------------------------------ */

function logistics(value: unknown): TripLogistics {
  const raw = isRecord(value) ? value : {};
  const transfer = (input: unknown, formDefault: string): TripLogistics['arrival'] => {
    const t = isRecord(input) ? input : {};
    const type = nonEmpty(t.type)?.toLowerCase();
    const location = text(t.location)?.trim() ?? '';
    const address = nonEmpty(t.address);
    let at = time(t.time) ?? '';
    // The v1 form pre-filled a time; without a place it was never the traveler's answer.
    if (at === formDefault && !location && !address) at = '';
    return compact({
      type: type === 'train' || type === 'car' || type === 'bus' ? type : ('flight' as const),
      location,
      time: at,
      address,
      reference: nonEmpty(t.reference),
      coordinates: coordinates(t.coordinates),
    });
  };
  const stay = isRecord(raw.accommodation) ? raw.accommodation : {};
  const place = PlaceRefSchema.safeParse(stay.place);
  return {
    arrival: transfer(raw.arrival, '10:00'),
    departure: transfer(raw.departure, '18:00'),
    accommodation: compact({
      name: text(stay.name) ?? '',
      address: text(stay.address) ?? '',
      coordinates: coordinates(stay.coordinates),
      place: place.success ? place.data : undefined,
    }),
  };
}

function wishlist(value: unknown): WishlistItem[] {
  return records(value).flatMap((item, i) => {
    const analysis = isRecord(item.analysis) ? item.analysis : undefined;
    const content = nonEmpty(item.content) ?? nonEmpty(analysis?.possibleName);
    if (!content) return [];
    const type = item.type;
    return [
      compact({
        id: nonEmpty(item.id) ?? `wish-${i + 1}`,
        content,
        type:
          type === 'url' || type === 'text' || type === 'image'
            ? type
            : /^https?:\/\//i.test(content)
              ? ('url' as const)
              : ('text' as const),
        analysis: analysis && {
          possibleName: nonEmpty(analysis.possibleName) ?? content,
          summary: text(analysis.summary) ?? '',
          tags: stringList(analysis.tags) ?? [],
        },
        places: Array.isArray(item.places)
          ? records(item.places).flatMap((p) => ExtractedPlaceSchema.safeParse(p).data ?? [])
          : undefined,
        source: WishlistItemSchema.shape.source.safeParse(item.source).data,
        addedToPlan: flag(item.addedToPlan),
        createdAt: nonEmpty(item.createdAt),
      }),
    ];
  });
}

/** Keeps each valid field of a preferences object and drops the rest. */
function preferences(value: unknown): TravelPreferences | undefined {
  if (!isRecord(value)) return undefined;
  const kept = Object.entries(TravelPreferencesSchema.shape).flatMap(([key, schema]) => {
    const result = schema.safeParse(value[key]);
    return result.success && result.data !== undefined ? [[key, result.data] as const] : [];
  });
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/** A schema-valid trip may still repeat an id, which the engine would take for one stop. */
function uniqueIds(trip: Itinerary): Itinerary {
  const used = new Set<string>();
  const days = trip.days.map((day) => ({
    ...day,
    activities: day.activities.map((item) => {
      let id = item.id;
      for (let n = 2; used.has(id); n++) id = `${item.id}-${n}`;
      used.add(id);
      return id === item.id ? item : { ...item, id };
    }),
  }));
  return { ...trip, days };
}

/** v1 ids were `Date.now()` strings, which tell when an undated trip was made. */
function dateFromId(id: string | undefined): string | undefined {
  if (!id || !/^1[5-9]\d{11}$/.test(id)) return undefined;
  return new Date(Number(id)).toISOString().slice(0, 10);
}

function upgrade(input: unknown, opts: MigrateOptions): Itinerary | null {
  let raw = parseJson(input);
  // A Supabase `travels` row wraps the trip.
  if (isRecord(raw) && raw.trip_data !== undefined) {
    const row = raw;
    const data = parseJson(row.trip_data);
    raw = isRecord(data)
      ? { ...data, id: data.id ?? row.id, destination: data.destination ?? row.destination }
      : data;
  }
  if (!isRecord(raw)) return null;

  if (raw.schemaVersion === SCHEMA_VERSION) {
    const current = ItinerarySchema.safeParse(raw);
    if (current.success) return uniqueIds(current.data);
  }

  const rawDays = records(isRecord(raw.days) ? Object.values(raw.days) : raw.days);
  const destination = text(raw.destination)?.trim() ?? '';
  const title = text(raw.title)?.trim() ?? '';
  const hasStops = rawDays.some((d) => records(d.activities).length > 0);
  if (!destination && !hasStops && !(title && Array.isArray(raw.days))) return null;

  const id = nonEmpty(raw.id) ?? `trip-${hash(raw)}`;
  const dated = rawDays.map((d) => calendarDate(d.date));
  const firstDated = dated.findIndex((d) => d !== undefined);
  const knownStart =
    calendarDate(raw.startDate) ?? (firstDated === -1 ? undefined : addDays(dated[firstDated]!, -firstDated));
  const fallback = calendarDate(opts.fallbackDate) ?? dateFromId(id) ?? '2000-01-01';
  const planDays = days(rawDays, knownStart ?? fallback);

  const budgetText = parseLegacyBudget(text(raw.budget));
  const rawCurrency = nonEmpty(raw.currency);
  const currency =
    (rawCurrency && (currencyFromSymbol(rawCurrency) ?? detectCurrency(rawCurrency))) ||
    budgetText.currency ||
    parseLegacyBudget(text(raw.totalBudget)).currency ||
    'USD';
  const totalBudget =
    typeof raw.totalBudget === 'string' ? parseLegacyBudget(raw.totalBudget).amount : amount(raw.totalBudget);

  const generatedBy = ItinerarySchema.shape.generatedBy.safeParse(raw.generatedBy);
  const center = coordinates(raw.center);
  const countryCode = nonEmpty(raw.countryCode);

  const result = ItinerarySchema.safeParse(
    compact({
      schemaVersion: SCHEMA_VERSION,
      id,
      destination,
      title,
      summary: nonEmpty(raw.summary),
      totalBudget: totalBudget ?? budgetText.amount ?? 0,
      currency,
      days: planDays,
      logistics: logistics(raw.logistics),
      wishlist: wishlist(raw.wishlist),
      startDate: knownStart,
      durationDays: positiveInt(raw.durationDays) ?? (planDays.length || undefined),
      travelers: positiveInt(raw.travelers),
      interests: interests(raw.interests),
      preferences: preferences(raw.preferences),
      notes: nonEmpty(raw.notes),
      center,
      countryCode: countryCode?.length === 2 ? countryCode.toUpperCase() : undefined,
      timeZone: nonEmpty(raw.timeZone),
      coverImageUrl: imageUrl(raw.coverImageUrl),
      sources: Array.isArray(raw.sources)
        ? records(raw.sources).flatMap((s) => SourceRefSchema.safeParse(s).data ?? [])
        : undefined,
      createdAt: nonEmpty(raw.createdAt),
      updatedAt: nonEmpty(raw.updatedAt),
      verifiedAt: nonEmpty(raw.verifiedAt),
      generatedBy: generatedBy.success ? generatedBy.data : undefined,
    }),
  );
  return result.success ? result.data : null;
}

/** Returns `null` only when there is nothing recognisable as a trip. Never throws. */
export function migrateItinerary(raw: unknown, opts: MigrateOptions = {}): Itinerary | null {
  try {
    return upgrade(raw, opts);
  } catch {
    // Only hostile input (cycles, throwing getters) gets here; it is not a trip.
    return null;
  }
}

/** Migrates a saved list, skipping unreadable entries and duplicate ids (first one wins). */
export function migrateSavedPlans(raw: unknown): Itinerary[] {
  const list = parseJson(raw);
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const plans: Itinerary[] = [];
  for (const entry of list) {
    const plan = migrateItinerary(entry);
    if (!plan || seen.has(plan.id)) continue;
    seen.add(plan.id);
    plans.push(plan);
  }
  return plans;
}

/* ------------------------------------------------------------------ */
/* Profile                                                             */
/* ------------------------------------------------------------------ */

function memories(value: unknown): MemoryItem[] {
  return records(value).flatMap((item) => {
    const candidate = typeof item.text === 'string' ? { ...item, text: item.text.slice(0, 300) } : item;
    return MemoryItemSchema.safeParse(candidate).data ?? [];
  });
}

function affinities(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]))
      .map(([key, score]) => [key, Math.min(1, Math.max(-1, score))]),
  );
}

/** A valid profile from whatever was stored: each readable part is kept, otherwise the default. */
export function migrateProfile(raw: unknown): TravelerProfile {
  try {
    const input = parseJson(raw);
    if (!isRecord(input)) return createDefaultProfile();
    const valid = TravelerProfileSchema.safeParse(input);
    if (valid.success) return valid.data;

    const profile: Json = {
      preferences: preferences(input.preferences) ?? {},
      memories: memories(input.memories),
      affinities: affinities(input.affinities),
      interests: interests(input.interests) ?? [],
    };
    const scalars = [
      'displayName',
      'homeCity',
      'homeAirport',
      'homeCurrency',
      'units',
      'onboardingCompleted',
      'updatedAt',
    ] as const;
    for (const key of scalars) {
      const field = TravelerProfileSchema.shape[key].safeParse(input[key]);
      if (input[key] !== undefined && field.success) profile[key] = field.data;
    }
    return TravelerProfileSchema.safeParse(profile).data ?? createDefaultProfile();
  } catch {
    return createDefaultProfile();
  }
}
