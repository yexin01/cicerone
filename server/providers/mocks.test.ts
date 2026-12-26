import { describe, expect, it } from 'vitest';
import { haversineMeters } from '../../shared/engine/geo.ts';
import {
  DailyWeatherSchema,
  PlaceDetailsSchema,
  PlaceSummarySchema,
  TransportOptionSchema,
} from '../../shared/schemas.ts';
import { createTestDeps } from '../testing.ts';
import { isOpenAt, weeklyHours } from './places/demoHours.ts';
import { DEMO_PLACES } from './places/gazetteer.ts';

const deps = createTestDeps();
const ROME = { lat: 41.9, lng: 12.49 };
const names = async (q: Parameters<typeof deps.places.searchText>[0]) =>
  (await deps.places.searchText(q)).map((p) => p.name);

describe('mock places', () => {
  it('has a gazetteer of three cities, each with a place closed on Mondays', () => {
    for (const city of ['rome', 'lisbon', 'tokyo']) {
      const places = DEMO_PLACES.filter((p) => p.city === city);
      expect(places.length).toBeGreaterThanOrEqual(14);
      expect(places.some((p) => p.closedDays.includes(1))).toBe(true);
    }
    expect(new Set(DEMO_PLACES.map((p) => p.id)).size).toBe(DEMO_PLACES.length);
  });

  it('gives the same answer to the same question', async () => {
    for (const query of ['things to do in Rome', 'museums in Oslo', 'Zanzibar Spice Farm']) {
      const first = await deps.places.searchText({ query });
      expect(await deps.places.searchText({ query })).toEqual(first);
      expect(first.length).toBeGreaterThan(0);
      for (const place of first) PlaceSummarySchema.parse(place);
    }
  });

  it('always finds a kind of place around a point, inside the radius', async () => {
    const near = { lat: 41.9028, lng: 12.4964 };
    for (const query of ['coffee', 'museum', 'restaurant']) {
      const found = await deps.places.searchText({ query, near, radiusMeters: 800 });
      expect(found.length, query).toBeGreaterThan(0);
      for (const place of found) expect(haversineMeters(near, place.location!)).toBeLessThanOrEqual(800);
    }
  });

  it('honours near, type, minRating, openNow and limit', async () => {
    const museums = await deps.places.searchText({ query: 'museum', near: ROME });
    expect(museums.every((p) => p.address === 'Rome, Italy' && p.types?.includes('museum'))).toBe(true);

    await expect(names({ query: '', type: 'restaurant', near: ROME, limit: 20 })).resolves.toContain(
      'Roscioli',
    );
    const cafes = await deps.places.searchText({ query: 'Lisbon', type: 'cafe' });
    expect(cafes.length).toBeGreaterThan(0);
    expect(cafes.every((p) => p.types?.includes('cafe'))).toBe(true);

    const best = await deps.places.searchText({ query: 'Tokyo', minRating: 4.6, limit: 3 });
    expect(best).toHaveLength(3);
    expect(best.every((p) => (p.rating ?? 0) >= 4.6)).toBe(true);

    // 10:00 in Rome on a Monday: the Borghese gallery is shut
    const open = await names({ query: 'museum in Rome', openNow: true });
    expect(open).toContain('Vatican Museums');
    expect(open).not.toContain('Galleria Borghese');

    await expect(names({ query: 'Rome', near: ROME, radiusMeters: 600, limit: 20 })).resolves.not.toContain(
      'Vatican Museums',
    );
  });

  it('finds a place by name', async () => {
    await expect(names({ query: 'Pantheon, Rome', limit: 1 })).resolves.toEqual(['Pantheon']);
    await expect(names({ query: 'Capitoline Museum, Rome' })).resolves.toEqual(['Capitoline Museum']);
  });

  it('resolves every id that search and autocomplete return', async () => {
    const ids = [
      ...(await deps.places.searchText({ query: 'things to do in Reykjavik' })).map((p) => p.id),
      ...(await deps.places.searchText({ query: 'Sushi near Shibuya' })).map((p) => p.id),
    ];
    for (const kind of ['destination', 'place', 'lodging', 'transit_hub'] as const) {
      for (const input of ['lis', 'Zzyzx Gardens', 'x'.repeat(200), 'café ☕ 100%']) {
        const suggestions = await deps.places.autocomplete({ input, kind });
        ids.push(...suggestions.map((s) => s.placeId));
      }
    }
    expect(ids.length).toBeGreaterThan(10);
    for (const id of ids) {
      expect(id.length).toBeLessThanOrEqual(300);
      const details = await deps.places.getDetails(id);
      expect(PlaceDetailsSchema.parse(details).id).toBe(id);
    }
    await expect(deps.places.getDetails('mock-nowhere')).resolves.toBeNull();
    await expect(deps.places.getDetails('mockg:999,0:park:x')).resolves.toBeNull();
    await expect(deps.places.getDetails('mockg:1,1:park:%E0%A4')).resolves.toBeNull();
  });

  it('suggests destinations with coordinates and country codes', async () => {
    const [first] = await deps.places.autocomplete({ input: 'Lisb', kind: 'destination' });
    expect(first).toMatchObject({ primaryText: 'Lisbon', countryCode: 'PT' });
    expect(first?.location?.lat).toBeCloseTo(38.72, 1);
  });

  it('resolves photos to demo art', async () => {
    await expect(deps.places.resolvePhoto('mock-1', 400)).resolves.toMatch(/^\/demo\/\w+\.svg$/);
    await expect(deps.places.resolvePhoto('places/abc/photos/def', 400)).resolves.toBeNull();
  });
});

describe('demo opening hours', () => {
  it('handles closed days, split shifts and nights past midnight', () => {
    const hours = weeklyHours('12:00-15:00,19:00-02:00', [1]);
    expect(isOpenAt(hours, 2, 13 * 60)).toBe(true);
    expect(isOpenAt(hours, 2, 17 * 60)).toBe(false);
    expect(isOpenAt(hours, 1, 13 * 60)).toBe(false);
    expect(isOpenAt(hours, 3, 60)).toBe(true);
    // Sunday night runs into the closed Monday
    expect(isOpenAt(hours, 1, 60)).toBe(true);
    expect(isOpenAt(weeklyHours('always'), 4, 200)).toBe(true);
    expect(hours.weekdayDescriptions?.[0]).toBe('Monday: Closed');
  });
});

describe('other mock providers', () => {
  it('routes with the estimator under the mock label', async () => {
    const options = await deps.routing.computeLeg({
      origin: { location: ROME },
      destination: { location: { lat: 41.91, lng: 12.5 } },
      modes: ['walk', 'transit', 'drive'],
    });
    expect(options.map((o) => o.source)).toEqual(['mock', 'mock', 'mock', 'mock']);
    for (const option of options) TransportOptionSchema.parse(option);
  });

  it('forecasts the next ten days and gives climate values after them', async () => {
    const query = { location: ROME, start: '2027-03-09', end: '2027-03-12', hourly: true };
    const days = await deps.weather.getDaily(query);
    expect(await deps.weather.getDaily(query)).toEqual(days);
    expect(days.map((d) => d.kind)).toEqual(['forecast', 'forecast', 'forecast', 'climate']);
    for (const day of days) {
      DailyWeatherSchema.parse(day);
      expect(day.hourly).toHaveLength(24);
      expect(day.tempMaxC).toBeGreaterThan(day.tempMinC);
    }
    const [summer] = await deps.weather.getDaily({ location: ROME, start: '2027-07-20', end: '2027-07-20' });
    const [winter] = await deps.weather.getDaily({ location: ROME, start: '2027-01-20', end: '2027-01-20' });
    expect(summer?.tempMaxC).toBeGreaterThan((winter?.tempMaxC ?? 0) + 8);
    const south = { lat: -34, lng: 151 };
    const [july] = await deps.weather.getDaily({ location: south, start: '2027-07-20', end: '2027-07-20' });
    expect(july?.tempMaxC).toBeLessThan(summer?.tempMaxC ?? 0);
  });

  it('geocodes the demo cities and names time zones anywhere', async () => {
    await expect(deps.geocoding.geocode({ query: 'Lisboa' })).resolves.toMatchObject([
      { name: 'Lisbon', countryCode: 'PT' },
    ]);
    const [made] = await deps.geocoding.geocode({ query: 'Atlantis, Ocean' });
    expect(made?.name).toBe('Atlantis');
    await expect(deps.geocoding.timeZone({ lat: 35.6, lng: 139.7 })).resolves.toBe('Asia/Tokyo');
    await expect(deps.geocoding.timeZone({ lat: 0, lng: -90 })).resolves.toBe('Etc/GMT+6');
    await expect(deps.geocoding.reverse({ location: ROME })).resolves.toMatchObject({ name: 'Rome' });
  });

  it('has knowledge for demo cities and a generic answer otherwise', async () => {
    const rome = await deps.knowledge.travelGuide('Rome, Italy');
    expect(rome?.sections.get_around).toContain('metro');
    await expect(deps.knowledge.travelGuide('Gdansk')).resolves.toMatchObject({ title: 'Gdansk' });
    await expect(deps.knowledge.summary('Pantheon')).resolves.toMatchObject({ title: 'Pantheon' });
    await expect(deps.knowledge.search({ query: 'roman', near: ROME })).resolves.toHaveLength(1);
  });

  it('fetches a canned article and blocks private addresses', async () => {
    const page = await deps.web.fetchPage('https://blog.example.com/a-week-in-tokyo');
    expect(page.title).toContain('Tokyo');
    expect(page.text).toContain('Senso-ji');
    for (const url of [
      'http://localhost:3000',
      'http://127.0.0.1/x',
      'http://10.1.2.3',
      'http://172.20.0.1',
      'http://192.168.0.1',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]/',
      'http://printer.local',
    ]) {
      await expect(deps.web.fetchPage(url)).rejects.toMatchObject({ code: 'blocked_url' });
    }
    await expect(deps.web.fetchPage('ftp://example.com')).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('has facts, holidays and frozen exchange rates', async () => {
    await expect(deps.facts.country('it')).resolves.toMatchObject({
      currencyCode: 'EUR',
      plugTypes: ['C', 'F', 'L'],
    });
    await expect(deps.facts.findCountry('Deutschland')).resolves.toMatchObject({ code: 'DE' });
    await expect(deps.facts.country('ZZ')).resolves.toBeNull();
    const holidays = await deps.facts.holidays({ countryCode: 'IT', start: '2027-12-24', end: '2028-01-02' });
    expect(holidays?.map((h) => h.date)).toEqual(['2027-12-25', '2027-12-26', '2028-01-01']);
    await expect(
      deps.facts.holidays({ countryCode: 'ZZ', start: '2027-12-24', end: '2028-01-02' }),
    ).resolves.toBeNull();
    await expect(deps.facts.fx({ base: 'EUR', quote: 'JPY' })).resolves.toMatchObject({ rate: 160 });
    await expect(deps.facts.fx({ base: 'EUR', quote: 'XXX' })).resolves.toBeNull();
  });

  it('searches and lists events inside the dates', async () => {
    await expect(deps.search?.search({ query: 'x', maxResults: 2 })).resolves.toHaveLength(2);
    const events = await deps.events?.search({ city: 'Rome', start: '2027-04-01', end: '2027-04-02' });
    expect(events?.map((e) => e.date)).toEqual(['2027-04-01', '2027-04-02']);
  });
});
