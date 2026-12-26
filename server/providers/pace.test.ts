import { describe, expect, it } from 'vitest';
import { paceFor } from './pace.ts';

const polite = { concurrency: 1, minIntervalMs: 1000, maxWaiting: 40 };

describe('the pace of a map server', () => {
  it.each([
    'https://photon.komoot.io',
    'https://nominatim.openstreetmap.org',
    'https://overpass-api.de/api/interpreter',
    'https://lz4.overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://routing.openstreetmap.de',
    'https://VALHALLA1.openstreetmap.de',
    'https://router.project-osrm.org',
  ])('is polite to %s', (url) => {
    expect(paceFor(url, polite)).toBe(polite);
  });

  it.each([
    'http://localhost:2322',
    'http://osrm.internal:5000/',
    'https://photon.example/openstreetmap.org',
    'https://openstreetmap.org.example',
    'https://notkomoot.io',
    'photon',
  ])('does not wait for %s, which the owner set', (url) => {
    expect(paceFor(url, polite)).toMatchObject({ minIntervalMs: 0, concurrency: 8 });
  });
});
