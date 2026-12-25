import { describe, expect, it } from 'vitest';
import { estimateLegOptions } from '../../../shared/engine/geo.ts';
import type { LatLng, TransportOption, TravelMode } from '../../../shared/schemas.ts';
import { createEstimateRouting, estimateOptions, haversineMeters } from './estimate.ts';

const home: LatLng = { lat: 41.9, lng: 12.5 };
const north = (km: number): LatLng => ({ lat: 41.9 + km / 111.2, lng: 12.5 });
const ALL: TravelMode[] = ['walk', 'bicycle', 'transit', 'drive'];
const by = (options: TransportOption[], mode: string) => options.find((o) => o.mode === mode);

describe('estimator', () => {
  it('gives the numbers of the shared engine, so server and browser agree', () => {
    const [from, to] = [home, north(5)];
    const server = estimateOptions(from, to, ALL, { travelers: 2, currency: 'EUR' });
    const browser = estimateLegOptions(from, to, { modes: ALL });
    for (const option of browser) {
      const same = by(server, option.mode);
      expect(same).toMatchObject({
        durationMinutes: option.durationMinutes,
        distanceMeters: option.distanceMeters,
        source: 'estimate',
      });
    }
    expect(haversineMeters(home, north(1))).toBeCloseTo(1000, -1);
  });

  it('labels transit as approximate and never guesses a fare', () => {
    const options = estimateOptions(home, north(5), ALL, { travelers: 2, currency: 'EUR' });
    expect(options.map((o) => [o.id, o.label, o.cost])).toEqual([
      ['walk', 'Walk', 0],
      ['bicycle', 'Bicycle', 0],
      ['transit', 'Public transport', undefined],
      ['drive', 'Drive', undefined],
      ['taxi', 'Taxi', undefined],
    ]);
    expect(by(options, 'transit')?.summary).toBe('Approximate, without timetables');
    expect(by(options, 'taxi')?.durationMinutes).toBe(by(options, 'drive')?.durationMinutes);
  });

  it('has one option per requested mode, also for a few hundred metres, and handles zero distance', () => {
    expect(estimateOptions(home, north(0.5), ['walk', 'transit']).map((o) => o.mode)).toEqual([
      'walk',
      'transit',
    ]);
    const nowhere = estimateOptions(home, home, ALL);
    expect(nowhere.map((o) => [o.durationMinutes, o.distanceMeters])).toEqual(nowhere.map(() => [0, 0]));
    expect(by(nowhere, 'taxi')).toBeUndefined();
    expect(estimateOptions(home, north(1), [])).toEqual([]);
  });

  it('never throws, even without coordinates, and fills a matrix', async () => {
    const routing = createEstimateRouting();
    await expect(
      routing.computeLeg({ origin: { address: 'a' }, destination: { location: home }, modes: ALL }),
    ).resolves.toEqual([]);
    const matrix = await routing.computeMatrix({
      points: [{ location: home }, { location: north(0.5) }, {}],
      mode: 'transit',
    });
    expect(matrix.durationsMinutes[0]?.[0]).toBe(0);
    expect(matrix.durationsMinutes[0]?.[1]).toBeGreaterThan(0);
    expect(matrix.durationsMinutes[0]?.[2]).toBeNull();
    expect(matrix.distancesMeters?.[1]?.[0]).toBeGreaterThan(500);
  });
});
