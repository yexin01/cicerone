/**
 * The part of the brief that comes from data providers. The model never writes these fields, and
 * every value is checked here so one bad record cannot fail the whole brief.
 */
import type { BriefRequest } from '../../../shared/api.ts';
import { addDays, diffDays, isValidDate } from '../../../shared/engine/time.ts';
import {
  DateSchema,
  LatLngSchema,
  TripEventSchema,
  type DestinationBrief,
  type LatLng,
  type TripEvent,
} from '../../../shared/schemas.ts';
import { AppError, throwIfAborted } from '../../lib/errors.ts';
import { clip } from '../../lib/prompt.ts';
import type { AppDeps, CountryFacts, FxRate, PublicHoliday } from '../../types.ts';
import { byQualifiers, firstPlace, isCitable, matchKey, pickGeocode, qualifiersOf } from './common.ts';
import { attempt } from './deadline.ts';

export const BUDGET_MS = {
  geocode: 5_000,
  facts: 6_000,
  timeZone: 4_000,
  events: 6_000,
  weather: 8_000,
  guide: 8_000,
  summary: 5_000,
};

/** Longest stretch looked up: trips are at most 30 days, and a huge range only costs provider calls. */
const MAX_WINDOW_DAYS = 62;
const MAX_EVENTS = 8;

export interface TripWindow {
  start: string;
  end: string;
}

export function tripWindow({ startDate, endDate }: BriefRequest): TripWindow | undefined {
  const start = startDate ?? endDate;
  const end = endDate ?? startDate;
  if (!start || !end) return undefined;
  if (!isValidDate(start) || !isValidDate(end) || end < start) {
    throw new AppError('bad_request', 'Check the trip dates: they must be real dates, in order.');
  }
  return { start, end: diffDays(start, end) < MAX_WINDOW_DAYS ? end : addDays(start, MAX_WINDOW_DAYS - 1) };
}

export interface Destination {
  /** The name to search with: the geocoder's, else the first place the traveler named. */
  name: string;
  countryCode?: string;
  location?: LatLng;
}

export async function locate(deps: AppDeps, req: BriefRequest, signal: AbortSignal): Promise<Destination> {
  const full = req.destination.trim();
  const first = firstPlace(full);
  const asked = /^[a-z]{2}$/i.test(req.countryCode ?? '') ? req.countryCode?.toUpperCase() : undefined;
  if (asked && req.location) return { name: first, countryCode: asked, location: req.location };

  // one budget for both tries; a trip through several cities rarely geocodes as one string
  const found = await attempt(deps.logger, 'geocoding', BUDGET_MS.geocode, signal, async (s) => {
    for (const query of new Set([full, first])) {
      const results = await deps.geocoding.geocode({ query, limit: 5, signal: s });
      const match = pickGeocode(byQualifiers(results, qualifiersOf(full)), asked);
      if (match) return match;
      throwIfAborted(s);
    }
    return undefined;
  });
  const known = LatLngSchema.safeParse(found?.location);
  const code = asked ?? found?.countryCode?.toUpperCase();
  return {
    name: found?.name || first,
    countryCode: code && /^[A-Z]{2}$/.test(code) ? code : undefined,
    location: req.location ?? (known.success ? known.data : undefined),
  };
}

export type ProviderFacts = Pick<
  DestinationBrief,
  | 'countryCode'
  | 'countryName'
  | 'currency'
  | 'languages'
  | 'timeZone'
  | 'plugTypes'
  | 'voltage'
  | 'drivingSide'
  | 'emergencyNumber'
  | 'holidays'
  | 'events'
>;

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const list = (value: string[] | undefined): string[] | undefined => {
  const items = (value ?? []).map(text).filter((item) => item !== undefined);
  return items.length > 0 ? items : undefined;
};

function isTimeZone(value: string | undefined): value is string {
  if (!value) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Holidays on the trip dates. Dates are calendar strings, so no time zone can move them. */
export function holidaysWithin(found: PublicHoliday[], window: TripWindow): PublicHoliday[] {
  const seen = new Set<string>();
  const inside: PublicHoliday[] = [];
  for (const { date, name, localName } of found) {
    if (!DateSchema.safeParse(date).success || date < window.start || date > window.end) continue;
    const label = text(name);
    if (!label || seen.has(`${date} ${matchKey(label)}`)) continue;
    seen.add(`${date} ${matchKey(label)}`);
    inside.push({ date, name: label, ...(text(localName) ? { localName } : {}) });
  }
  return inside.sort((a, b) => a.date.localeCompare(b.date));
}

/** Events that overlap the trip dates, without duplicates. Undated ones cannot be checked, so they go. */
export function eventsWithin(found: TripEvent[], window: TripWindow): TripEvent[] {
  const seen = new Set<string>();
  const inside: TripEvent[] = [];
  for (const raw of found) {
    const parsed = TripEventSchema.safeParse(raw);
    if (!parsed.success) continue;
    const { name, date, endDate, venue, description, url, category } = parsed.data;
    const label = text(name);
    if (!label || !date || !isValidDate(date)) continue;
    const last = endDate && isValidDate(endDate) && endDate >= date ? endDate : undefined;
    if (date > window.end || (last ?? date) < window.start) continue;
    if (seen.has(matchKey(label))) continue;
    seen.add(matchKey(label));
    inside.push({
      name: clip(label, 160),
      date,
      ...(last ? { endDate: last } : {}),
      ...(venue?.trim() ? { venue: clip(venue.trim(), 120) } : {}),
      ...(description?.trim() ? { description: clip(description.trim(), 300) } : {}),
      ...(isCitable(url) ? { url } : {}),
      ...(category ? { category } : {}),
    });
  }
  return inside.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')).slice(0, MAX_EVENTS);
}

function currencyOf(
  country: CountryFacts,
  home: string | undefined,
  fx: FxRate | null | undefined,
): DestinationBrief['currency'] {
  const code = text(country.currencyCode);
  if (!code) return undefined;
  const rate = fx && Number.isFinite(fx.rate) && fx.rate > 0 ? fx : undefined;
  return {
    code,
    name: text(country.currencyName),
    symbol: text(country.currencySymbol),
    ...(rate && home ? { rate: rate.rate, homeCurrency: home, rateDate: text(rate.date) } : {}),
  };
}

/** A whole country with several zones has no one local time. */
function spansZones(destination: string, country: CountryFacts | undefined): boolean {
  return matchKey(destination) === matchKey(country?.name ?? '') && (country?.timeZones?.length ?? 0) > 1;
}

export async function gatherFacts(
  deps: AppDeps,
  destination: string,
  place: Destination,
  window: TripWindow | undefined,
  homeCurrency: string | undefined,
  signal: AbortSignal,
): Promise<ProviderFacts> {
  const { countryCode, location } = place;
  const { logger, events: eventSource } = deps;
  const home = /^[a-z]{3}$/i.test(homeCurrency ?? '') ? homeCurrency?.toUpperCase() : undefined;

  const money = async () => {
    if (!countryCode) return {};
    const country = await attempt(logger, 'facts', BUDGET_MS.facts, signal, () =>
      deps.facts.country(countryCode),
    );
    const code = country?.currencyCode;
    const fx =
      code && home && code !== home
        ? await attempt(logger, 'fx', BUDGET_MS.facts, signal, (s) =>
            deps.facts.fx({ base: home, quote: code, signal: s }),
          )
        : undefined;
    return { country: country ?? undefined, fx };
  };

  const [{ country, fx }, holidays, events, zone] = await Promise.all([
    money(),
    countryCode && window
      ? attempt(logger, 'holidays', BUDGET_MS.facts, signal, (s) =>
          deps.facts.holidays({ countryCode, ...window, signal: s }),
        )
      : undefined,
    eventSource && window
      ? attempt(logger, 'events', BUDGET_MS.events, signal, (s) =>
          eventSource.search({ city: place.name, countryCode, location, ...window, limit: 20, signal: s }),
        )
      : undefined,
    location
      ? attempt(logger, 'timezone', BUDGET_MS.timeZone, signal, (s) => deps.geocoding.timeZone(location, s))
      : undefined,
  ]);

  // a country with one zone needs no lookup
  const onlyZone = country?.timeZones?.length === 1 ? country.timeZones[0] : undefined;
  const onDates = window && holidays ? holidaysWithin(holidays, window) : [];
  const whatsOn = window && events ? eventsWithin(events, window) : [];
  const side = country?.drivingSide;

  return {
    countryCode,
    countryName: text(country?.name),
    currency: country ? currencyOf(country, home, fx) : undefined,
    languages: list(country?.languages),
    timeZone: spansZones(destination, country) ? undefined : [zone ?? undefined, onlyZone].find(isTimeZone),
    plugTypes: list(country?.plugTypes),
    voltage: text(country?.voltage),
    drivingSide: side === 'left' || side === 'right' ? side : undefined,
    emergencyNumber: text(country?.emergencyNumber),
    holidays: onDates.length > 0 ? onDates : undefined,
    events: whatsOn.length > 0 ? whatsOn : undefined,
  };
}
