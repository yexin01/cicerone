import { describe, expect, it } from 'vitest';
import { haversineMeters } from '../../../shared/engine/geo.ts';
import { featureLocation } from './featureId.ts';

describe('featureLocation', () => {
  // ids from public maps links, one in each part of the world the curve treats differently
  it.each([
    ['Colosseum', '0x132f61b6532013ad', 41.8902, 12.4922],
    ['Louvre', '0x47e671d877937b0f', 48.8606, 2.3376],
    ['Statue of Liberty', '0x89c25090129c363d', 40.6892, -74.0445],
    ['Senso-ji', '0x60188ec1a4463df1', 35.7148, 139.7967],
    ['Sydney Opera House', '0x6b12ae665e892fdd', -33.8568, 151.2153],
  ])('puts the %s where it is', (_name, id, lat, lng) => {
    const at = featureLocation(id);
    expect(at && haversineMeters(at, { lat, lng })).toBeLessThan(5000);
  });

  it('has no place for an empty or impossible id', () => {
    expect(featureLocation('0x0')).toBeUndefined();
    expect(featureLocation('0xffffffffffffffff')).toBeUndefined();
  });
});
