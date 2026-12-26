import { describe, expect, it } from 'vitest';
import { random } from './__fixtures__/builders.ts';
import { v1Trip } from './__fixtures__/v1-trip.ts';
import { validateItinerary } from './engine/validate.ts';
import {
  currencyFromSymbol,
  migrateItinerary,
  migrateProfile,
  migrateSavedPlans,
  parseLegacyBudget,
} from './migrate.ts';
import { createDefaultProfile } from './profile.ts';
import { ItinerarySchema } from './schemas.ts';

describe('migrateItinerary with a v1 save', () => {
  const trip = migrateItinerary(v1Trip)!;
  const [colosseum, lunch] = trip.days[0]!.activities;

  it('produces a valid v2 itinerary', () => {
    expect(ItinerarySchema.safeParse(trip).success).toBe(true);
    expect(trip).toMatchObject({
      schemaVersion: 2,
      id: '1716500000000',
      currency: 'EUR',
      totalBudget: 1500,
      travelers: 2,
      startDate: '2026-06-01',
      interests: ['food', 'history'],
    });
    expect(trip.wishlist[0]?.analysis?.possibleName).toBe('Giardino degli Aranci');
  });

  it('turns transport strings into legs and keeps the selection', () => {
    expect(colosseum?.leg?.options.map((o) => o.label)).toEqual(['Walk', 'Uber', 'Metro']);
    expect(colosseum?.leg?.selectedOptionId).toBe('taxi');
    expect(colosseum).not.toHaveProperty('transportToNext');
    expect(colosseum).not.toHaveProperty('selectedTransport');
    expect(lunch).not.toHaveProperty('leg');
    expect(lunch).not.toHaveProperty('transportToNext');
  });

  it('keeps what the traveler did and marks model facts as unverified', () => {
    expect(colosseum).toMatchObject({ feedback: 'like', verification: 'unverified' });
    expect(colosseum).not.toHaveProperty('userNotes');
    expect(lunch?.isLocked).toBe(true);
  });

  it('drops the form-default time of a transfer that was never filled in', () => {
    expect(trip.logistics.arrival).toMatchObject({ location: 'FCO', time: '10:00' });
    expect(trip.logistics.departure.time).toBe('');
  });

  it('keeps an hour the traveler asked for', () => {
    const [first] = trip.days;
    const chosen = first!.activities.map((a) => ({ ...a, timeChosen: true }));
    const saved = { ...trip, days: [{ ...first!, activities: chosen }] };
    expect(migrateItinerary(saved)?.days[0]?.activities).toEqual(chosen);
  });

  it('works with the engine straight away', () => {
    expect(validateItinerary(trip).score).toBeGreaterThan(50);
  });

  it('is stable: migrating again changes nothing', () => {
    expect(migrateItinerary(trip)).toEqual(trip);
    expect(migrateItinerary(v1Trip)).toEqual(trip);
    expect(migrateItinerary(JSON.stringify(v1Trip))).toEqual(trip);
  });

  it('unwraps a Supabase row', () => {
    expect(migrateItinerary({ id: 'row', user_id: 'u', destination: 'Rome', trip_data: v1Trip })).toEqual(
      trip,
    );
    expect(migrateItinerary({ trip_data: JSON.stringify(v1Trip) })).toEqual(trip);
  });
});

describe('migrateItinerary with messy data', () => {
  it('repairs loose types, times and missing pieces', () => {
    const trip = migrateItinerary({
      destination: 'Kyoto',
      totalBudget: '¥120,000',
      durationDays: '2',
      travelers: '3',
      days: [
        {
          activities: [
            {
              title: 'Temple',
              time: '9:00 AM',
              durationMinutes: '1h 30m',
              estimatedCost: '¥500',
              type: 'Sightseeing',
            },
            {
              title: 'Ramen',
              time: '12:30 - 13:30',
              estimatedCost: 'Free',
              type: 'Restaurant',
              isLocked: 'true',
            },
            {
              title: 'Stroll',
              durationMinutes: -5,
              type: 'mystery',
              coordinates: { lat: '35.0', lng: '135.7' },
            },
            null,
            'junk',
          ],
        },
        { date: '2026/4/2' },
      ],
    })!;
    expect(trip).toMatchObject({ currency: 'JPY', totalBudget: 120000, travelers: 3, durationDays: 2 });
    expect(trip.startDate).toBe('2026-04-01');
    expect(trip.days.map((d) => [d.dayNumber, d.date])).toEqual([
      [1, '2026-04-01'],
      [2, '2026-04-02'],
    ]);
    const [temple, ramen, stroll] = trip.days[0]!.activities;
    expect(temple).toMatchObject({ time: '09:00', durationMinutes: 90, estimatedCost: 500, type: 'culture' });
    expect(ramen).toMatchObject({ time: '12:30', estimatedCost: 0, type: 'food', isLocked: true });
    expect(stroll).toMatchObject({
      durationMinutes: 0,
      type: 'custom',
      coordinates: { lat: 35, lng: 135.7 },
    });
    expect(stroll?.time).toBe('13:45');
    expect(trip.days[1]?.activities).toEqual([]);
    expect(trip.logistics.arrival).toEqual({ type: 'flight', location: '', time: '' });
    expect(trip.wishlist).toEqual([]);
  });

  it('gives missing or duplicate ids stable replacements', () => {
    const trip = migrateItinerary({
      destination: 'Lisbon',
      days: [{ activities: [{ title: 'a', id: 'x' }, { title: 'b', id: 'x' }, { title: 'c' }] }],
    })!;
    expect(trip.days[0]?.activities.map((a) => a.id)).toEqual(['x', 'act-1-2', 'act-1-3']);
    expect(trip.id).toMatch(/^trip-/);
  });

  it('keeps a selection that is no longer among the options, and unreadable transport text', () => {
    const trip = migrateItinerary({
      destination: 'Porto',
      days: [
        {
          activities: [
            { title: 'a', transportToNext: 'Walk: 20m', selectedTransport: 'Walk: 25m (Free)' },
            { title: 'b', transportToNext: 'Walk: 9m', selectedTransport: 'Tram: 6m ($3)' },
            { title: 'c', transportToNext: 'Take the funicular' },
            { title: 'd' },
          ],
        },
      ],
    })!;
    const [a, b, c] = trip.days[0]!.activities;
    expect(a?.leg).toMatchObject({ selectedOptionId: 'walk' });
    expect(b?.leg?.selectedOptionId).toBe('transit');
    expect(b?.leg?.options).toHaveLength(2);
    expect(c?.transportToNext).toBe('Take the funicular');
  });

  it('dates an undated trip from its id or the fallback', () => {
    const days = [{ activities: [{ title: 'a' }] }];
    expect(migrateItinerary({ id: '1716500000000', destination: 'x', days })?.days[0]?.date).toBe(
      '2024-05-23',
    );
    expect(migrateItinerary({ destination: 'x', days }, { fallbackDate: '2027-01-05' })?.days[0]?.date).toBe(
      '2027-01-05',
    );
    expect(migrateItinerary({ destination: 'x', days })?.days[0]?.date).toBe('2000-01-01');
  });

  it('orders days by number and renumbers them', () => {
    const trip = migrateItinerary({
      destination: 'x',
      days: [
        { dayNumber: 2, activities: [{ title: 'second' }] },
        { dayNumber: 1, activities: [{ title: 'first' }] },
      ],
    })!;
    expect(trip.days.map((d) => d.activities[0]?.title)).toEqual(['first', 'second']);
  });

  it.each([undefined, null, 42, '', 'not json', [], {}, { foo: 'bar' }, { days: [] }])(
    'returns null when there is no trip in %j',
    (raw) => {
      expect(migrateItinerary(raw)).toBeNull();
    },
  );

  it('property: never throws and only returns valid itineraries', () => {
    const next = random(9);
    const atoms = [null, 0, -1, 3.5, '', 'x', '9:00', '$5', true, [], {}, [null], { time: 7 }, 'End of Day'];
    const keys = [
      'id',
      'destination',
      'days',
      'activities',
      'time',
      'title',
      'type',
      'date',
      'dayNumber',
      'logistics',
      'arrival',
      'wishlist',
      'analysis',
      'coordinates',
      'lat',
      'lng',
      'leg',
      'transportToNext',
      'durationMinutes',
      'currency',
      'totalBudget',
      'schemaVersion',
      'preferences',
      'priceDetail',
      'links',
      'trip_data',
      'sources',
    ];
    const build = (depth: number): unknown => {
      if (depth > 4 || next() < 0.3) return atoms[Math.floor(next() * atoms.length)];
      if (next() < 0.3) return [build(depth + 1), build(depth + 1)];
      return Object.fromEntries(
        Array.from({ length: Math.floor(next() * 6) }, () => [
          keys[Math.floor(next() * keys.length)],
          build(depth + 1),
        ]),
      );
    };
    let migrated = 0;
    for (let run = 0; run < 1500; run++) {
      const input = { destination: next() < 0.5 ? 'x' : '', days: [build(1), build(1)], logistics: build(1) };
      const result = migrateItinerary(run % 3 === 0 ? build(0) : input);
      if (!result) continue;
      migrated++;
      expect(ItinerarySchema.safeParse(result).success).toBe(true);
    }
    expect(migrated).toBeGreaterThan(100);
  });

  it('survives hostile input', () => {
    const cyclic: Record<string, unknown> = { destination: 'x' };
    cyclic.days = [cyclic];
    expect(() => migrateItinerary(cyclic)).not.toThrow();
  });
});

describe('migrateItinerary with damaged or unusual data', () => {
  const one = (activity: object) =>
    migrateItinerary({ destination: 'x', days: [{ activities: [{ title: 't', ...activity }] }] })!.days[0]!
      .activities[0]!;

  it('keeps imported places and proxied photos of a v2 trip that has one bad field', () => {
    const source = migrateItinerary(v1Trip)!;
    source.coverImageUrl = '/api/places/photo?ref=cover';
    source.days[0]!.activities[0]!.imageUrl = '/api/places/photo?ref=stop';
    source.wishlist[0]!.places = [{ name: 'Giardino degli Aranci', note: 'Sunset' }];
    source.wishlist[0]!.source = { title: 'Post', url: 'https://example.com/p' };
    const damaged = structuredClone(source);
    damaged.days[0]!.activities[1]!.time = '2:30 PM';

    const trip = migrateItinerary(damaged)!;
    expect(trip.days[0]?.activities[1]?.time).toBe('14:30');
    expect(trip.coverImageUrl).toBe(source.coverImageUrl);
    expect(trip.days[0]?.activities[0]?.imageUrl).toBe('/api/places/photo?ref=stop');
    expect(trip.wishlist[0]).toMatchObject({
      places: source.wishlist[0]!.places,
      source: source.wishlist[0]!.source,
    });
  });

  it('gives duplicate ids in a v2 trip replacements', () => {
    const source = migrateItinerary(v1Trip)!;
    source.days[0]!.activities[1]!.id = 'a1';
    source.days[1]!.activities[0]!.id = 'a1';
    const ids = migrateItinerary(source)!.days.flatMap((d) => d.activities.map((a) => a.id));
    expect(ids).toEqual(['a1', 'a1-2', 'a1-3']);
  });

  it('reads a written duration under either field name', () => {
    expect(one({ duration: '2 hours' }).durationMinutes).toBe(120);
    expect(one({ duration: '1h 30m' }).durationMinutes).toBe(90);
    expect(one({ duration: 45 }).durationMinutes).toBe(45);
  });

  it('reads the time out of a date and time separated by a space', () => {
    expect(one({ time: '2026-05-01 14:30' }).time).toBe('14:30');
  });

  it('drops an absurd count instead of losing the trip', () => {
    const trip = migrateItinerary({ destination: 'x', travelers: 1e300, durationDays: '9'.repeat(30) });
    expect(trip?.destination).toBe('x');
    expect(trip).not.toHaveProperty('travelers');
  });
});

describe('migrateSavedPlans', () => {
  it('reads the localStorage list, skipping junk and duplicates', () => {
    const plans = migrateSavedPlans(
      JSON.stringify([v1Trip, null, { nope: true }, v1Trip, { ...v1Trip, id: '2' }]),
    );
    expect(plans.map((p) => p.id)).toEqual(['1716500000000', '2']);
    expect(migrateSavedPlans('{broken')).toEqual([]);
    expect(migrateSavedPlans(null)).toEqual([]);
  });
});

describe('budget and currency parsing', () => {
  it.each([
    ['$3000', 3000, 'USD'],
    ['3.000 €', 3000, 'EUR'],
    ['EUR 2500', 2500, 'EUR'],
    ['2k usd', 2000, 'USD'],
    ['€1,500.50', 1500.5, 'EUR'],
    ['1 500 CHF', 1500, 'CHF'],
    ['about 2,5k €', 2500, 'EUR'],
    ['$2000-3000', 3000, 'USD'],
    ['¥200,000', 200000, 'JPY'],
    ['1200 pounds', 1200, 'GBP'],
    ['US$ 900', 900, 'USD'],
    ['CHF 2’000.50', 2000.5, 'CHF'],
    ['1’500 CHF', 1500, 'CHF'],
  ])('reads %s', (text, amount, currency) => {
    expect(parseLegacyBudget(text)).toEqual({ amount, currency });
  });

  it('returns only what it can tell', () => {
    expect(parseLegacyBudget('Moderate')).toEqual({});
    expect(parseLegacyBudget('2500')).toEqual({ amount: 2500 });
    expect(parseLegacyBudget('try all the food, 800 in total')).toEqual({ amount: 800 });
    expect(parseLegacyBudget(undefined)).toEqual({});
  });

  it('maps symbols and codes', () => {
    expect(currencyFromSymbol('€')).toBe('EUR');
    expect(currencyFromSymbol('$')).toBe('USD');
    expect(currencyFromSymbol(' gbp ')).toBe('GBP');
    expect(currencyFromSymbol('A$')).toBe('AUD');
    expect(currencyFromSymbol('zzz')).toBeUndefined();
    expect(currencyFromSymbol('?')).toBeUndefined();
  });
});

describe('migrateProfile', () => {
  it('returns the default profile for unusable input', () => {
    for (const raw of [undefined, null, 7, 'oops', []])
      expect(migrateProfile(raw)).toEqual(createDefaultProfile());
  });

  it('passes a valid profile through', () => {
    const profile = {
      ...createDefaultProfile(),
      displayName: 'Sam',
      preferences: { pace: 'relaxed' as const },
    };
    expect(migrateProfile(JSON.stringify(profile))).toEqual(profile);
  });

  it('salvages the good parts of a damaged one', () => {
    const profile = migrateProfile({
      displayName: 'Sam',
      units: 'furlongs',
      interests: ['Food & Dining', 3],
      preferences: { pace: 'relaxed', dayStart: 'late', dietary: ['vegan'] },
      affinities: { museum: 4, bars: -0.5, bad: 'x' },
      memories: [
        { id: 'm1', text: 'Likes trams'.repeat(50), kind: 'like', source: 'chat', createdAt: 'now' },
        { id: 'm2' },
      ],
    });
    expect(profile).toMatchObject({
      displayName: 'Sam',
      units: 'metric',
      interests: ['food', '3'],
      preferences: { pace: 'relaxed', dietary: ['vegan'] },
      affinities: { museum: 1, bars: -0.5 },
    });
    expect(profile.preferences).not.toHaveProperty('dayStart');
    expect(profile.memories.map((m) => m.id)).toEqual(['m1']);
    expect(profile.memories[0]?.text).toHaveLength(300);
  });
});
