import { beforeAll, describe, expect, it } from 'vitest';
import { VerifyResponseSchema } from '../../../shared/api.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import { verifyTrip } from './recheck.ts';
import {
  drafts,
  failingPlaces,
  fakePlaces,
  live,
  near,
  plan,
  romePlaces,
  scriptedModel,
  stop,
  testDeps,
} from './testkit.ts';

/** A stored trip as Google places leave it after a month: ids, our titles, no coordinates. */
let expired: Itinerary;

beforeAll(async () => {
  const places = fakePlaces(romePlaces(), { provider: 'google' });
  const llm = scriptedModel(drafts([[stop('Pantheon'), stop('Colosseum')]]));
  const { itinerary } = await plan({}, { deps: testDeps({ llm, places }) });
  expired = {
    ...itinerary,
    verifiedAt: undefined,
    days: itinerary.days.map((d) => ({
      ...d,
      activities: d.activities.map(({ coordinates: _coordinates, leg: _leg, ...rest }) => rest),
    })),
  };
});

const verify = async (
  itinerary: Itinerary,
  places = fakePlaces(romePlaces(), { provider: 'google' }),
  activityIds?: string[],
) =>
  VerifyResponseSchema.parse(
    await verifyTrip(testDeps({ places, llm: null }), { itinerary, activityIds }, live()),
  );

const changed = (change: (a: Activity) => Activity): Itinerary => ({
  ...expired,
  days: expired.days.map((d) => ({ ...d, activities: d.activities.map(change) })),
});

describe('verifyTrip', () => {
  it('brings back expired coordinates by place id, without a model, and dates the run', async () => {
    const places = fakePlaces(romePlaces(), { provider: 'google' });
    const response = await verify(expired, places);
    expect(response.checks.map((c) => c.verification)).toEqual(['verified', 'verified']);
    expect(response.checks[0]?.coordinates).toEqual(near(0));
    expect(response.checks[0]?.googleMapsUrl).toContain('query_place_id=id-pantheon');
    expect(response.checks[0]?.openAtScheduledTime).toBe(true);
    expect(response.checks[0]?.hoursForDay).toBe('Mon 9:00 AM-9:00 PM');
    expect(response.verifiedAt).toBe(response.checkedAt);
    // by id, not by searching again
    expect(places.log).toEqual(['id-pantheon', 'id-colosseum']);
  });

  it('searches for no more of a title than a place name can be', async () => {
    const places = fakePlaces(romePlaces(), { provider: 'google' });
    const sent: string[] = [];
    const search = places.searchText.bind(places);
    places.searchText = (q) => {
      sent.push(q.query);
      return search(q);
    };
    await verify(
      changed((a) => ({ ...a, title: 'Hall of Wonders '.repeat(5000), place: undefined })),
      places,
    );
    expect(sent.length).toBeGreaterThan(0);
    for (const query of sent) expect(query.length).toBeLessThan(320);
  });

  it('says when a stop is closed at its time', async () => {
    const late = changed((a) => (a.title === 'Colosseum' ? { ...a, time: '22:00' } : a));
    const [, colosseum] = (await verify(late)).checks;
    expect(colosseum?.openAtScheduledTime).toBe(false);
    expect(colosseum?.warnings.map((w) => w.code)).toContain('closed');
  });

  it('holds the hours of a day against a plan only where the traveler gave them', async () => {
    const early = changed((a) => (a.title === 'Pantheon' ? { ...a, time: '07:00' } : a));
    const codes = async (itinerary: Itinerary) =>
      (await verify(itinerary)).checks.flatMap((c) => c.warnings.map((w) => w.code));
    expect(await codes(early)).not.toContain('outside_day_window');
    expect(await codes({ ...early, preferences: { dayStart: '09:00' } })).toContain('outside_day_window');
  });

  it('says when a place has closed for good', async () => {
    const list = romePlaces().map((p) => (p.name === 'Colosseum' ? { ...p, closedForGood: true } : p));
    const [, colosseum] = (await verify(expired, fakePlaces(list, { provider: 'google' }))).checks;
    expect(colosseum?.warnings.map((w) => w.message)).toContain('"Colosseum" has closed permanently.');
    expect(colosseum?.openAtScheduledTime).toBe(false);
  });

  it('flags a stop that cannot be found and dates only what it did find', async () => {
    const unknown = changed((a) =>
      a.title === 'Colosseum' ? { ...a, title: 'Hall of Imagined Wonders', place: undefined } : a,
    );
    const response = await verify(unknown);
    expect(response.checks[1]).toMatchObject({ verification: 'unverified' });
    expect(response.checks[1]?.coordinates).toBeUndefined();
    expect(response.checks[1]?.warnings.map((w) => w.code)).toContain('unverified_place');
  });

  it('reads a Google hotel again before dating the trip, and hands its position back', async () => {
    const places = fakePlaces(romePlaces(), { provider: 'google' });
    const hotel: Itinerary = {
      ...expired,
      logistics: {
        ...expired.logistics,
        accommodation: { name: 'Hotel Aurora', address: '', place: { provider: 'google', id: 'hotel-1' } },
      },
    };
    const withHotel = (location: ReturnType<typeof near> | null) => ({
      ...places,
      getDetails: (id: string) =>
        id !== 'hotel-1'
          ? places.getDetails(id)
          : Promise.resolve(location && { provider: 'google' as const, id, name: '', location }),
    });
    const read = await verify(hotel, withHotel(near(0.3)));
    expect(read.stayCoordinates).toEqual(near(0.3));
    expect(read.verifiedAt).toBe(read.checkedAt);

    const gone = await verify(hotel, withHotel(null));
    expect(gone.stayCoordinates).toBeUndefined();
    expect(gone.verifiedAt).toBeUndefined();
  });

  describe('a stay that was only typed in', () => {
    const aurora = { name: 'Hotel Aurora', location: near(0.004), types: ['lodging'], address: 'Via Uno 1' };
    const staying = (changes: Partial<Itinerary['logistics']['accommodation']> = {}): Itinerary => ({
      ...expired,
      logistics: {
        ...expired.logistics,
        accommodation: { name: 'Hotel Aurora', address: '', ...changes },
      },
    });
    const ask = async (
      itinerary: Itinerary,
      request: { activityIds?: string[]; stay?: boolean } = {},
      provider: 'google' | 'osm' = 'google',
    ) => {
      const places = fakePlaces([...romePlaces(), aurora], { provider });
      const deps = testDeps({ places, llm: null });
      const response = await verifyTrip(deps, { itinerary, ...request }, live());
      return { ...VerifyResponseSchema.parse(response), log: places.log };
    };

    it('is looked for with the rest of the trip, or when an edit asks for it', async () => {
      const place = { provider: 'google', id: 'id-hotel-aurora', name: 'Hotel Aurora' };
      expect(await ask(staying())).toMatchObject({ stayCoordinates: aurora.location, stayPlace: place });

      const alone = await ask(staying(), { activityIds: [], stay: true });
      expect(alone).toMatchObject({ checks: [], stayCoordinates: aurora.location, stayPlace: place });
      expect(alone.verifiedAt).toBeUndefined();
      expect(alone.log).toHaveLength(1);

      const stops = await ask(staying(), { activityIds: [] });
      expect(stops.log).toEqual([]);
      expect(stops.stayCoordinates).toBeUndefined();
    });

    it('is not looked for when it has a position, or no name to look for', async () => {
      for (const stay of [{ coordinates: near(0.2) }, { name: '' }, { name: 'Hotel Boreale' }]) {
        const { stayCoordinates, stayPlace, verifiedAt } = await ask(staying(stay));
        expect(stayCoordinates).toBeUndefined();
        expect(stayPlace).toBeUndefined();
        expect(verifiedAt).toBeDefined();
      }
    });

    it('is found by its name where the Google place it was picked as cannot be read', async () => {
      const picked = staying({ coordinates: near(0.3), place: { provider: 'google', id: 'ChIJold' } });
      const { stayCoordinates, stayPlace } = await ask(picked, {}, 'osm');
      expect(stayCoordinates).toEqual(aurora.location);
      expect(stayPlace).toEqual({
        provider: 'osm',
        id: 'id-hotel-aurora',
        name: 'Hotel Aurora',
        address: 'Via Uno 1',
      });
    });
  });

  it('looks up only the stops it is asked about, and does not date the trip for them', async () => {
    const places = fakePlaces(romePlaces(), { provider: 'google' });
    const late = changed((a) => (a.title === 'Colosseum' ? { ...a, time: '22:00' } : a));
    const [, colosseum] = late.days.flatMap((d) => d.activities);
    const response = await verify(late, places, [colosseum!.id, 'gone']);
    expect(places.log).toEqual(['id-colosseum']);
    expect(response.checks.map((c) => c.activityId)).toEqual([colosseum!.id]);
    expect(response.checks[0]?.warnings.map((w) => w.code)).toContain('closed');
    expect(response.verifiedAt).toBeUndefined();
    expect(response.checkedAt).toBeDefined();
  });

  it('changes nothing about a stop whose lookup failed, and does not date the trip', async () => {
    const places = fakePlaces(romePlaces(), { provider: 'google' });
    const flaky = {
      ...places,
      getDetails: (id: string) =>
        id === 'id-colosseum' ? Promise.reject(new Error('boom')) : places.getDetails(id),
    };
    const response = await verify(expired, flaky);
    expect(response.verifiedAt).toBeUndefined();
    expect(response.checks[1]).toMatchObject({ verification: 'verified' });
    expect(response.checks[1]?.place).toBeUndefined();
    expect(response.checks[0]?.coordinates).toBeDefined();
  });

  it('says it could not check, rather than passing everything, when places are down', async () => {
    await expect(
      verifyTrip(testDeps({ places: failingPlaces() }), { itinerary: expired }, live()),
    ).rejects.toMatchObject({ code: 'provider_unavailable', retryable: true });
  });

  it('leaves the traveler’s own entries alone', async () => {
    const own = changed((a) =>
      a.title === 'Colosseum' ? { ...a, title: 'Call home', type: 'custom', place: undefined } : a,
    );
    const places = fakePlaces(romePlaces(), { provider: 'google' });
    const response = await verify(own, places);
    expect(response.checks[1]?.warnings).toEqual([]);
    expect(places.log).toEqual(['id-pantheon']);
  });

  it('stops looking when the traveler leaves', async () => {
    const places = fakePlaces(romePlaces(), { provider: 'google' });
    await expect(
      verifyTrip(testDeps({ places }), { itinerary: expired }, AbortSignal.abort()),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(places.log).toEqual([]);
  });
});
