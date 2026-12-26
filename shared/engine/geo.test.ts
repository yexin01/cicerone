import { describe, expect, it } from 'vitest';
import { random } from '../__fixtures__/builders.ts';
import {
  boundsOf,
  centroid,
  decodePolyline,
  encodePolyline,
  estimateLegOptions,
  estimateTravel,
  haversineMeters,
  simplifyPath,
} from './geo.ts';

const GOOGLE_EXAMPLE = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
const GOOGLE_POINTS = [
  { lat: 38.5, lng: -120.2 },
  { lat: 40.7, lng: -120.95 },
  { lat: 43.252, lng: -126.453 },
];

describe('distances', () => {
  it('measures a degree of latitude and short city hops', () => {
    expect(haversineMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111_195, -1);
    const colosseum = { lat: 41.8902, lng: 12.4922 };
    const pantheon = { lat: 41.8986, lng: 12.4769 };
    expect(haversineMeters(colosseum, pantheon)).toBeGreaterThan(1500);
    expect(haversineMeters(colosseum, pantheon)).toBeLessThan(1650);
    expect(haversineMeters(colosseum, colosseum)).toBe(0);
  });

  it('computes bounds and centroid', () => {
    const points = [
      { lat: 10, lng: 5 },
      { lat: 20, lng: 5 },
    ];
    expect(boundsOf(points)).toEqual({ south: 10, west: 5, north: 20, east: 5 });
    expect(centroid(points)?.lat).toBeCloseTo(15, 6);
    expect(centroid(points)?.lng).toBeCloseTo(5, 6);
    expect(boundsOf([])).toBeNull();
    expect(centroid([])).toBeNull();
    expect(boundsOf([{ lat: Number.NaN, lng: 0 }])).toBeNull();
  });

  it('averages correctly across the antimeridian', () => {
    const middle = centroid([
      { lat: 0, lng: 179 },
      { lat: 0, lng: -179 },
    ]);
    expect(Math.abs(middle?.lng ?? 0)).toBeCloseTo(180, 6);
  });
});

describe('polylines', () => {
  it('decodes and encodes the documented Google example', () => {
    expect(decodePolyline(GOOGLE_EXAMPLE)).toEqual(GOOGLE_POINTS);
    expect(encodePolyline(GOOGLE_POINTS)).toBe(GOOGLE_EXAMPLE);
  });

  it('round-trips random paths at precision 5 and 6', () => {
    const next = random(7);
    for (const precision of [5, 6]) {
      const points = Array.from({ length: 200 }, () => ({ lat: next() * 180 - 90, lng: next() * 360 - 180 }));
      const decoded = decodePolyline(encodePolyline(points, precision), precision);
      expect(decoded).toHaveLength(points.length);
      decoded.forEach((p, i) => {
        expect(p.lat).toBeCloseTo(points[i]!.lat, precision - 1);
        expect(p.lng).toBeCloseTo(points[i]!.lng, precision - 1);
      });
    }
  });

  it('keeps the readable prefix of corrupt input', () => {
    expect(decodePolyline('')).toEqual([]);
    expect(decodePolyline(GOOGLE_EXAMPLE.slice(0, -2))).toEqual(GOOGLE_POINTS.slice(0, 2));
    expect(decodePolyline(`${GOOGLE_EXAMPLE.slice(0, 10)} junk`)).toEqual(GOOGLE_POINTS.slice(0, 1));
  });
});

describe('simplifyPath', () => {
  /** Meters from a point to the nearest place on a line, by looking at many places on it. */
  const offLine = (p: { lat: number; lng: number }, line: { lat: number; lng: number }[]) =>
    Math.min(
      ...line.slice(1).flatMap((b, i) => {
        const a = line[i]!;
        return Array.from({ length: 121 }, (_, step) =>
          haversineMeters(p, {
            lat: a.lat + ((b.lat - a.lat) * step) / 120,
            lng: a.lng + ((b.lng - a.lng) * step) / 120,
          }),
        );
      }),
    );

  it('keeps both ends and every bend that shows, with a fraction of the points', () => {
    const next = random(3);
    // a road through the hills at 65 degrees north: a bend every few hundred meters, a point every 10
    const road = Array.from({ length: 3000 }, (_, i) => ({
      lat: 65 + i * 0.00004 + Math.sin(i / 25) * 0.0006 + next() * 0.00001,
      lng: 25 + i * 0.00018 + Math.sin(i / 40) * 0.0012,
    }));
    const line = simplifyPath(road, 10);
    expect(line.length).toBeLessThan(road.length / 8);
    expect([line[0], line.at(-1)]).toEqual([road[0], road.at(-1)]);
    for (let i = 0; i < road.length; i += 37) expect(offLine(road[i]!, line)).toBeLessThan(11);
    expect(simplifyPath(line, 10)).toEqual(line);
  });

  it('keeps the far side of a round trip, and leaves short lines alone', () => {
    const there = { lat: 45.01, lng: 9 };
    const home = { lat: 45, lng: 9 };
    const loop = [home, { lat: 45.005, lng: 9.00001 }, there, { lat: 45.005, lng: 8.99999 }, home];
    expect(simplifyPath(loop, 5)).toEqual([home, there, home]);
    expect(simplifyPath([home, there], 5000)).toEqual([home, there]);
    expect(simplifyPath([home], 5)).toEqual([home]);
    expect(simplifyPath([], 5)).toEqual([]);
  });
});

describe('estimates', () => {
  it('walks about 80 m a minute along streets', () => {
    expect(estimateTravel('walk', 1000)).toEqual({ durationMinutes: 16, distanceMeters: 1300 });
  });

  it('adds fixed overheads to vehicles, so walking wins short hops', () => {
    expect(estimateTravel('walk', 200).durationMinutes).toBeLessThan(
      estimateTravel('transit', 200).durationMinutes,
    );
    expect(estimateTravel('walk', 200).durationMinutes).toBeLessThan(
      estimateTravel('drive', 200).durationMinutes,
    );
    expect(estimateTravel('drive', 5000).durationMinutes).toBeLessThan(
      estimateTravel('walk', 5000).durationMinutes,
    );
  });

  it('uses faster speeds beyond the city', () => {
    // 70 km as the crow flies should be a day trip, not an afternoon in traffic.
    expect(estimateTravel('drive', 70_000).durationMinutes).toBeLessThan(150);
    expect(estimateTravel('transit', 70_000).durationMinutes).toBeLessThan(180);
  });

  it('treats nothing as nothing', () => {
    expect(estimateTravel('drive', 0)).toEqual({ durationMinutes: 0, distanceMeters: 0 });
    expect(estimateTravel('walk', -5)).toEqual({ durationMinutes: 0, distanceMeters: 0 });
    expect(estimateTravel('walk', Number.NaN)).toEqual({ durationMinutes: 0, distanceMeters: 0 });
    expect(estimateTravel('walk', 3).durationMinutes).toBe(1);
  });

  it('builds labelled options that only price what is free', () => {
    const options = estimateLegOptions({ lat: 43.7696, lng: 11.2558 }, { lat: 43.7687, lng: 11.2493 });
    expect(options.map((o) => o.id)).toEqual(['walk', 'transit', 'drive']);
    expect(options.every((o) => o.source === 'estimate' && o.label.length > 0)).toBe(true);
    expect(options[0]?.cost).toBe(0);
    expect(options[1]).not.toHaveProperty('cost');
    expect(options[2]).not.toHaveProperty('cost');
    const some = estimateLegOptions(
      { lat: 0, lng: 0 },
      { lat: 0, lng: 0.01 },
      { modes: ['bicycle', 'bicycle'] },
    );
    expect(some.map((o) => o.mode)).toEqual(['bicycle']);
    expect(some[0]?.cost).toBe(0);
  });
});
