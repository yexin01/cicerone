/**
 * Events from the Ticketmaster Discovery API (`GET /discovery/v2/events.json`), only with a key.
 * Implemented from documentation, unverified live. The key travels in the `apikey` query parameter,
 * which the HTTP client redacts from its logs.
 */
import { z } from 'zod';
import { addDays, diffDays, isValidDate } from '../../../shared/engine/time.ts';
import { isValidCoordinates } from '../../../shared/links.ts';
import type { LatLng, TripEvent } from '../../../shared/schemas.ts';
import { AppError } from '../../lib/errors.ts';
import type { EventsProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { httpUrl, plainText } from '../knowledge/text.ts';
import { cachedLookup } from '../knowledge/upstream.ts';

const URL_EVENTS = 'https://app.ticketmaster.com/discovery/v2/events.json';
const CACHE_SECONDS = 3_600;
const FAILURE_TTL = 600;
const DEFAULT_RADIUS_KM = 30;
const PAGE_SIZE = 200;

/** Geohash, the form in which the API takes a point (`geoPoint`). */
export function geohash({ lat, lng }: LatLng, length = 9): string {
  const alphabet = '0123456789bcdefghjkmnpqrstuvwxyz';
  const ranges = [
    { value: lng, min: -180, max: 180 },
    { value: lat, min: -90, max: 90 },
  ];
  let hash = '';
  let bits = 0;
  let index = 0;
  for (let step = 0; hash.length < length; step++) {
    const range = ranges[step % 2] as (typeof ranges)[number];
    const middle = (range.min + range.max) / 2;
    const upper = range.value >= middle;
    if (upper) range.min = middle;
    else range.max = middle;
    index = index * 2 + Number(upper);
    if (++bits === 5) {
      hash += alphabet[index];
      bits = 0;
      index = 0;
    }
  }
  return hash;
}

const Named = z.object({ name: z.string().optional() }).optional();

const RawEvent = z.object({
  name: z.string(),
  url: z.string().optional(),
  info: z.string().optional(),
  pleaseNote: z.string().optional(),
  dates: z.object({
    start: z.object({
      localDate: z.string(),
      dateTBD: z.boolean().optional(),
      dateTBA: z.boolean().optional(),
    }),
    end: z.object({ localDate: z.string().optional() }).optional(),
    status: z.object({ code: z.string().optional() }).optional(),
  }),
  classifications: z
    .array(z.object({ primary: z.boolean().optional(), segment: Named, genre: Named }))
    .optional(),
  _embedded: z.object({ venues: z.array(z.object({ name: z.string().optional() })).optional() }).optional(),
});
type RawEvent = z.infer<typeof RawEvent>;

const Response = z.object({
  page: z.object({ totalElements: z.number() }),
  // absent when nothing matches
  _embedded: z.object({ events: z.array(z.unknown()) }).optional(),
});

/** These do not take place on the date they carry. */
const OFF = new Set(['cancelled', 'canceled', 'postponed']);

function category(event: RawEvent): string | undefined {
  const main = event.classifications?.find((c) => c.primary) ?? event.classifications?.[0];
  const name = [main?.segment?.name, main?.genre?.name]
    .map((value) => plainText(value, 60).toLowerCase())
    .find((value) => value !== '' && value !== 'undefined');
  return name;
}

/** One listing as a `TripEvent`, if it takes place between `start` and `end`. */
function toEvent(raw: unknown, start: string, end: string): TripEvent | null {
  const parsed = RawEvent.safeParse(raw);
  if (!parsed.success) return null;
  const event = parsed.data;
  const { localDate: date, dateTBA, dateTBD } = event.dates.start;
  const last = event.dates.end?.localDate;
  const endDate = last && isValidDate(last) && last > date ? last : undefined;
  const name = plainText(event.name, 200);
  if (!name || dateTBA || dateTBD || OFF.has(event.dates.status?.code ?? '')) return null;
  // local dates compared as text: no time zone can move an event to another day
  if (!isValidDate(date) || date > end || (endDate ?? date) < start) return null;
  return {
    name,
    date,
    endDate,
    venue: plainText(event._embedded?.venues?.[0]?.name, 120) || undefined,
    description: plainText(event.info ?? event.pleaseNote, 300) || undefined,
    url: httpUrl(event.url),
    category: category(event),
  };
}

/**
 * A run of performances is listed once per date. They become one entry: a span when the dates follow
 * each other, else the first date with a note. Input order (relevance) is kept.
 */
function mergeShowings(events: TripEvent[]): TripEvent[] {
  const runs = new Map<string, TripEvent[]>();
  for (const event of events) {
    const key = `${event.name}|${event.venue ?? ''}`.normalize('NFKC').toLowerCase();
    const run = runs.get(key);
    if (run) run.push(event);
    else runs.set(key, [event]);
  }
  return [...runs.values()].flatMap((run) => {
    const [first, ...others] = run.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
    if (!first) return [];
    const dates = [...new Set(run.map((e) => e.date ?? ''))];
    if (others.length === 0 || dates.length === 1) return [first];
    const daily = dates.every((date, i) => i === 0 || diffDays(dates[i - 1] ?? date, date) === 1);
    if (daily) return [{ ...first, endDate: dates.at(-1) }];
    const note = 'Also on other dates during your stay.';
    return [{ ...first, description: [note, first.description].filter(Boolean).join(' ') }];
  });
}

/** Up to `limit` events spread over the dates, most relevant of each date first, returned by date. */
function spread(events: TripEvent[], limit: number): TripEvent[] {
  const days = new Map<string, TripEvent[]>();
  for (const event of events) {
    const day = days.get(event.date ?? '');
    if (day) day.push(event);
    else days.set(event.date ?? '', [event]);
  }
  const queues = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, day]) => [...day]);
  const chosen: TripEvent[] = [];
  while (chosen.length < limit && queues.some((q) => q.length > 0)) {
    for (const queue of queues) {
      const next = chosen.length < limit ? queue.shift() : undefined;
      if (next) chosen.push(next);
    }
  }
  return chosen.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.name.localeCompare(b.name));
}

export function createTicketmasterEvents(ctx: ProviderContext): EventsProvider {
  return {
    id: 'ticketmaster',

    async search(q) {
      const { start, end, signal } = q;
      if (!isValidDate(start) || !isValidDate(end) || start > end) return [];

      // a point is exact; a city name depends on the spelling Ticketmaster uses
      const point = isValidCoordinates(q.location) ? q.location : undefined;
      const city = plainText(q.city?.split(',')[0], 80);
      const country = q.countryCode?.trim().toUpperCase();
      const where = point
        ? {
            geoPoint: geohash(point),
            radius: Math.round(Math.min(500, Math.max(1, q.radiusKm || DEFAULT_RADIUS_KM))),
            unit: 'km',
          }
        : city
          ? { city, countryCode: country && /^[A-Z]{2}$/.test(country) ? country : undefined }
          : undefined;
      if (!where) return [];

      const limit = Math.min(50, Math.max(1, Math.floor(q.limit ?? 10) || 10));
      const found = await cachedLookup<TripEvent[]>(
        ctx,
        {
          key: `events:ticketmaster:${JSON.stringify([where, start, end])}`,
          ttlSeconds: CACHE_SECONDS,
          failureTtlSeconds: FAILURE_TTL,
          fallback: [],
          label: 'events.ticketmaster',
          signal,
        },
        async () => {
          const body = await ctx.http.fetchJson<unknown>(URL_EVENTS, {
            query: {
              apikey: ctx.env.ticketmasterApiKey,
              // the API's default, en-us, hides events published only in the local language
              locale: '*',
              ...where,
              // a day either side, because these are UTC and the filter below is in local dates
              startDateTime: `${addDays(start, -1)}T00:00:00Z`,
              endDateTime: `${addDays(end, 1)}T23:59:59Z`,
              size: PAGE_SIZE,
              sort: 'relevance,desc',
            },
            signal,
            timeoutMs: 10_000,
            retries: 1,
            label: 'ticketmaster.events',
          });
          const parsed = Response.safeParse(body);
          if (!parsed.success) {
            throw new AppError('upstream_error', 'Ticketmaster answered in an unexpected shape.', {
              cause: parsed.error,
            });
          }
          const events = (parsed.data._embedded?.events ?? []).flatMap(
            (raw) => toEvent(raw, start, end) ?? [],
          );
          return mergeShowings(events);
        },
      );
      return spread(found, limit);
    },

    attribution: () => 'Events by Ticketmaster',
  };
}
