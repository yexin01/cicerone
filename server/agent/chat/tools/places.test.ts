import { describe, expect, it } from 'vitest';
import { chatRequest, harness, romeTrip, stubPlaces, summary } from '../testkit.ts';

const ramen = summary('mock:afuri', 'Afuri Ramen', {
  address: 'Via Roma 1',
  location: { lat: 41.9009, lng: 12.49 },
  primaryType: 'ramen_restaurant',
  primaryTypeLabel: 'Ramen restaurant',
  rating: 4.7,
  userRatingCount: 812,
  blurb: 'Reviewers rave about the broth',
});

function setup(opts: Parameters<typeof stubPlaces>[0] = { search: () => [ramen] }, context?: object) {
  const places = stubPlaces(opts);
  const h = harness(chatRequest('find ramen', { itinerary: romeTrip(), context }), {
    places: places.provider,
  });
  return { ...h, places };
}

describe('lookup_places', () => {
  it('shows cards and gives the model handles, labels, types and distances only', async () => {
    const h = setup();
    const result = await h.call('lookup_places', { queries: ['ramen'] });

    expect(result).toEqual({
      results: [
        {
          query: 'ramen',
          places: [
            {
              handle: 'pl1',
              label: 'Afuri Ramen',
              type: 'Ramen restaurant',
              distanceMeters: 100,
              inTrip: false,
            },
          ],
        },
      ],
    });
    expect(h.of('places')).toEqual([{ type: 'places', places: [ramen] }]);
    // ratings, review text and addresses stay out of the model
    expect(JSON.stringify(result)).not.toMatch(/4\.7|812|broth|Via Roma/);
  });

  it('under reference content sends no provider names or types anywhere', async () => {
    const h = setup({ id: 'google', content: 'reference', search: () => [{ ...ramen, provider: 'google' }] });
    const result = await h.call('lookup_places', { queries: ['Afuri in Harajuku'] });

    expect(h.of('places')[0]?.places).toEqual([
      { provider: 'google', id: 'mock:afuri', name: 'Afuri in Harajuku', location: ramen.location },
    ]);
    expect(result.results).toEqual([
      {
        query: 'Afuri in Harajuku',
        places: [{ handle: 'pl1', label: 'Afuri in Harajuku', distanceMeters: 100, inTrip: false }],
      },
    ]);
    expect(JSON.stringify([result, h.events])).not.toMatch(/Ramen restaurant|4\.7|broth|Via Roma/);
  });

  it('knows what is already in the trip, by place id or name', async () => {
    const h = setup({
      search: () => [summary('mock:colosseum', 'Colosseo'), summary('mock:x', 'Trastevere Walk')],
    });
    const result = await h.call('lookup_places', { queries: ['sights'] });
    expect(result.results).toMatchObject([{ places: [{ inTrip: true }, { inTrip: true }] }]);
  });

  it('gives the same handle to the same place in a second lookup', async () => {
    const h = setup();
    await h.call('lookup_places', { queries: ['ramen'] });
    const again = await h.call('lookup_places', { queries: ['noodles'] });
    expect(again.results).toMatchObject([{ places: [{ handle: 'pl1' }] }]);
  });

  it.each([
    ['accommodation', { lat: 41.95, lng: 12.45 }],
    ['user', { lat: 41.8, lng: 12.4 }],
    ['selected_activity', { lat: 41.8902, lng: 12.4922 }],
    ['trip_center', { lat: 41.9, lng: 12.49 }],
  ])('searches around %s', async (near, expected) => {
    const places = stubPlaces({ search: () => [ramen] });
    const itinerary = romeTrip();
    itinerary.logistics.accommodation.coordinates = { lat: 41.95, lng: 12.45 };
    const h = harness(
      chatRequest('x', {
        itinerary,
        context: { selectedActivityId: 'colosseum', userLocation: { lat: 41.8, lng: 12.4 } },
      }),
      { places: places.provider },
    );
    await h.call('lookup_places', { queries: ['ramen'], near });
    expect(places.searches[0]?.near).toEqual(expected);
  });

  it('says so when the asked position is unknown', async () => {
    const h = setup();
    const result = await h.call('lookup_places', { queries: ['ramen'], near: 'user' });
    expect(result.note).toMatch(/not known/);
    expect(h.places.searches[0]?.near).toEqual(romeTrip().center);
  });

  it('reports partial and total failure without ending the turn', async () => {
    const failing = (bad: string[]) => ({
      search: (q: { query: string }) => {
        if (bad.includes(q.query)) throw new Error('upstream says key=SECRET');
        return [ramen];
      },
    });
    const some = await setup(failing(['b'])).call('lookup_places', { queries: ['a', 'b'] });
    expect(some).toMatchObject({ incomplete: expect.any(String) as string, results: [{}, { places: [] }] });

    const h = setup(failing(['a']));
    const none = await h.call('lookup_places', { queries: ['a'] });
    expect(none).toEqual({ error: expect.any(String) as string });
    expect(JSON.stringify(none)).not.toContain('SECRET');
    expect(h.of('places')).toEqual([]);
  });

  it('finds the one nearest pharmacy, which is no name to look up', async () => {
    const h = setup({ search: () => [ramen, { ...ramen, id: 'mock:other' }] });
    const result = await h.call('lookup_places', { queries: ['pharmacy near me'], limit: 1 });
    expect(h.places.searches[0]).toMatchObject({ query: 'pharmacy near me', limit: 3 });
    expect(result.results).toMatchObject([{ places: [{ handle: 'pl1' }] }]);
  });

  it('tells the model how to recover when nothing is found', async () => {
    const h = setup({ search: () => [] });
    const result = await h.call('lookup_places', { queries: ['Nowhere Bar'] });
    expect(result.error).toMatch(/Nothing was found\. Try/);
    expect(h.of('places')).toEqual([]);
  });

  it('rejects invalid arguments without calling the provider', async () => {
    const h = setup();
    for (const args of [
      {},
      { queries: [] },
      { queries: ['a'], near: 'mars' },
      { queries: ['a'], limit: 50 },
    ]) {
      const result = await h.call('lookup_places', args);
      expect(result.error).toMatch(/Invalid arguments/);
    }
    expect(h.places.searches).toEqual([]);
  });
});
