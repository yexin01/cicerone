import { describe, expect, it } from 'vitest';
import { TripEventSchema } from '../../../shared/schemas.ts';
import { hang, json, testContext, type Call, type Reply } from '../knowledge/testContext.ts';
import { createEventsProvider } from './index.ts';
import { createTicketmasterEvents, geohash } from './ticketmaster.ts';

const KEY = 'tm-secret-key';
const ROME = { lat: 41.9028, lng: 12.4964 };
const TRIP = { location: ROME, start: '2027-03-05', end: '2027-03-09' };

function provider(reply: (call: Call) => Reply | Promise<Reply>) {
  const test = testContext(reply, { ticketmasterApiKey: KEY });
  return { ...test, events: createTicketmasterEvents(test.ctx) };
}

interface Extra {
  venue?: string;
  status?: string;
  end?: string;
  url?: string;
  info?: string;
  segment?: string;
  genre?: string;
  tbd?: boolean;
}

const listing = (name: string, localDate: string, extra: Extra = {}) => ({
  name,
  type: 'event',
  id: `${name}-${localDate}`,
  url: extra.url ?? `https://www.ticketmaster.it/event/${encodeURIComponent(name)}`,
  info: extra.info,
  dates: {
    start: { localDate, localTime: '21:00:00', dateTime: `${localDate}T20:00:00Z`, dateTBD: extra.tbd },
    end: extra.end ? { localDate: extra.end } : undefined,
    timezone: 'Europe/Rome',
    status: { code: extra.status ?? 'onsale' },
  },
  classifications: [
    { primary: true, segment: { name: extra.segment ?? 'Music' }, genre: { name: extra.genre ?? 'Rock' } },
  ],
  _embedded: { venues: [{ name: extra.venue ?? 'Auditorium', city: { name: 'Rome' } }] },
});

const reply = (...events: unknown[]) => ({
  _embedded: { events },
  _links: { self: { href: '/discovery/v2/events.json' } },
  page: { size: 200, totalElements: events.length, totalPages: 1, number: 0 },
});

describe('geohash', () => {
  it('matches the published example', () => {
    expect(geohash({ lat: 57.64911, lng: 10.40744 }, 11)).toBe('u4pruydqqvj');
    expect(geohash(ROME)).toMatch(/^sr2y/);
  });
});

describe('search', () => {
  it('asks around the coordinates, with a day of margin on both sides', async () => {
    const { events, calls } = provider(() => reply());

    await events.search({ ...TRIP, city: 'Rome, Italy', countryCode: 'IT' });

    const url = calls[0]?.url;
    expect(`${url?.origin}${url?.pathname}`).toBe('https://app.ticketmaster.com/discovery/v2/events.json');
    expect(Object.fromEntries(url?.searchParams ?? [])).toEqual({
      apikey: KEY,
      locale: '*',
      geoPoint: geohash(ROME),
      radius: '30',
      unit: 'km',
      startDateTime: '2027-03-04T00:00:00Z',
      endDateTime: '2027-03-10T23:59:59Z',
      size: '200',
      sort: 'relevance,desc',
    });
  });

  it('asks by city and country without coordinates', async () => {
    const { events, calls } = provider(() => reply());

    await events.search({ city: 'Rome, Lazio, Italy', countryCode: 'it', start: TRIP.start, end: TRIP.end });

    expect(calls[0]?.url.searchParams.get('city')).toBe('Rome');
    expect(calls[0]?.url.searchParams.get('countryCode')).toBe('IT');
    expect(calls[0]?.url.searchParams.has('geoPoint')).toBe(false);
  });

  it.each([
    { start: '2027-03-05', end: '2027-03-09' },
    { countryCode: 'IT', start: '2027-03-05', end: '2027-03-09' },
    { city: 'Rome', start: '2027-03-09', end: '2027-03-05' },
    { city: 'Rome', start: '2027-13-01', end: '2027-13-05' },
  ])('does not ask without a place and a sensible range: %j', async (q) => {
    const { events, calls } = provider(() => reply());

    await expect(events.search(q)).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('maps a listing to a valid TripEvent', async () => {
    const { events } = provider(() =>
      reply(listing('Jazz <i>night</i>', '2027-03-06', { info: 'Doors at 20:00.<br>No cameras.' })),
    );

    const found = await events.search(TRIP);

    expect(found).toEqual([
      {
        name: 'Jazz night',
        date: '2027-03-06',
        venue: 'Auditorium',
        description: 'Doors at 20:00. No cameras.',
        url: 'https://www.ticketmaster.it/event/Jazz%20%3Ci%3Enight%3C%2Fi%3E',
        category: 'music',
      },
    ]);
    expect(TripEventSchema.safeParse(found[0]).success).toBe(true);
  });

  it('keeps what happens within the trip, by local date, across a year boundary', async () => {
    const { events, calls } = provider(() =>
      reply(
        listing('Too early', '2026-12-28'),
        listing('First day', '2026-12-29'),
        listing('New Year', '2027-01-01'),
        listing('Last day', '2027-01-02'),
        listing('Too late', '2027-01-03'),
        listing('Running festival', '2026-12-01', { end: '2027-01-15' }),
        listing('Over already', '2026-12-01', { end: '2026-12-28' }),
        listing('Cancelled', '2027-01-01', { status: 'cancelled' }),
        listing('Postponed', '2027-01-01', { status: 'postponed' }),
        listing('Undecided', '2027-01-01', { tbd: true }),
        listing('Bad date', 'soon'),
        { name: 'No dates at all' },
        'not an event',
      ),
    );

    const found = await events.search({ location: ROME, start: '2026-12-29', end: '2027-01-02' });

    expect(found.map((e) => e.name)).toEqual(['Running festival', 'First day', 'New Year', 'Last day']);
    expect(found[0]).toMatchObject({ date: '2026-12-01', endDate: '2027-01-15' });
    expect(calls[0]?.url.searchParams.get('startDateTime')).toBe('2026-12-28T00:00:00Z');
    expect(calls[0]?.url.searchParams.get('endDateTime')).toBe('2027-01-03T23:59:59Z');
  });

  it('lists repeated showings once', async () => {
    const { events } = provider(() =>
      reply(
        listing('Opera', '2027-03-07', { venue: 'Teatro' }),
        listing('Opera', '2027-03-06', { venue: 'Teatro' }),
        listing('OPERA', '2027-03-08', { venue: 'Teatro' }),
        listing('Comedy', '2027-03-05', { info: 'In English.' }),
        listing('Comedy', '2027-03-09'),
        listing('Matinee', '2027-03-06'),
        listing('Matinee', '2027-03-06'),
        listing('Opera', '2027-03-07', { venue: 'Another house' }),
      ),
    );

    const found = await events.search(TRIP);

    expect(found.map((e) => [e.name, e.venue, e.date, e.endDate])).toEqual([
      ['Comedy', 'Auditorium', '2027-03-05', undefined],
      ['Matinee', 'Auditorium', '2027-03-06', undefined],
      ['Opera', 'Teatro', '2027-03-06', '2027-03-08'],
      ['Opera', 'Another house', '2027-03-07', undefined],
    ]);
    expect(found[0]?.description).toBe('Also on other dates during your stay. In English.');
  });

  it('spreads a limited list over the days, keeping the most relevant, and sorts by date', async () => {
    const { events } = provider(() =>
      reply(
        listing('B top of day one', '2027-03-05'),
        listing('A second of day one', '2027-03-05'),
        listing('C third of day one', '2027-03-05'),
        listing('Day three', '2027-03-07'),
        listing('Day two', '2027-03-06'),
      ),
    );

    const found = await events.search({ ...TRIP, limit: 4 });

    expect(found.map((e) => e.name)).toEqual([
      'A second of day one',
      'B top of day one',
      'Day two',
      'Day three',
    ]);
  });

  it.each([
    [{ segment: 'Arts & Theatre' }, 'arts & theatre'],
    [{ segment: 'Undefined', genre: 'Fair' }, 'fair'],
    [{ segment: 'Undefined', genre: 'Undefined' }, undefined],
  ])('names the category of %j', async (extra, expected) => {
    const { events } = provider(() => reply(listing('X', '2027-03-06', extra)));

    await expect(events.search(TRIP)).resolves.toMatchObject([{ category: expected }]);
  });

  it('passes on web links only', async () => {
    const { events } = provider(() => reply(listing('X', '2027-03-06', { url: 'javascript:alert(1)' })));

    await expect(events.search(TRIP)).resolves.toMatchObject([{ url: undefined }]);
  });

  it('has nothing to show when nothing matches', async () => {
    const { events, warnings } = provider(() => ({ page: { size: 200, totalElements: 0 } }));

    await expect(events.search(TRIP)).resolves.toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('caches for an hour, whatever the limit', async () => {
    const { events, calls, advance } = provider(() =>
      reply(listing('X', '2027-03-06'), listing('Y', '2027-03-07')),
    );

    await expect(events.search(TRIP)).resolves.toHaveLength(2);
    await expect(events.search({ ...TRIP, limit: 1 })).resolves.toHaveLength(1);
    expect(calls).toHaveLength(1);
    advance(3_601);
    await events.search(TRIP);
    expect(calls).toHaveLength(2);
  });

  it.each([
    ['a wrong key', () => json({ fault: { faultstring: 'Invalid ApiKey' } }, 401)],
    ['rate limiting', () => json({}, 429)],
    ['a network error', () => new TypeError('fetch failed')],
    ['an unexpected shape', () => ({ errors: [] })],
  ])('returns nothing on %s, without the key reaching the log', async (_, upstream) => {
    const { events, warnings, logged } = provider(upstream);

    await expect(events.search(TRIP)).resolves.toEqual([]);
    expect(warnings).toContain('lookup failed');
    expect(logged()).not.toContain(KEY);
  });

  it('stops when the caller aborts', async () => {
    const { events, calls } = provider(hang);
    const controller = new AbortController();

    const pending = events.search({ ...TRIP, signal: controller.signal });
    await expect.poll(() => calls.length).toBe(1);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
  });
});

describe('createEventsProvider', () => {
  it('exists only with a key, and names its source', () => {
    expect(createEventsProvider(testContext(() => ({})).ctx)).toBeNull();
    const configured = createEventsProvider(testContext(() => ({}), { ticketmasterApiKey: KEY }).ctx);
    expect(configured?.id).toBe('ticketmaster');
    expect(configured?.attribution()).toBe('Events by Ticketmaster');
  });
});
