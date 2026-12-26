import { describe, expect, it } from 'vitest';
import { decodePolyline } from '../../../shared/engine/geo.ts';
import { TransportOptionSchema } from '../../../shared/schemas.ts';
import type { ChainQuery, RoutePoint } from '../../types.ts';
import { status, stubFetch, testContext } from './__fixtures__/context.ts';
import matrixFixture from './__fixtures__/valhalla-matrix.json' with { type: 'json' };
import routeFixture from './__fixtures__/valhalla-route.json' with { type: 'json' };
import { createValhallaRouting } from './valhalla.ts';

const A = { lat: 41.89021, lng: 12.49223 };
const B = { lat: 41.89502, lng: 12.48228 };
const C = { lat: 41.89862, lng: 12.47685 };
const points: RoutePoint[] = [A, B, C].map((location) => ({ location }));
const query: ChainQuery = { points, modes: ['walk'] };
const lonLat = ({ lat, lng }: { lat: number; lng: number }) => ({ lat, lon: lng });

describe('Valhalla', () => {
  it('routes a whole day in one request and re-encodes the shapes with precision 5', async () => {
    const calls = stubFetch(() => routeFixture);
    const legs = await createValhallaRouting(testContext()).computeChain?.(query);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.href).toBe('https://valhalla1.openstreetmap.de/route');
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.headers.get('x-client-id')).toBe('cicerone');
    expect(calls[0]?.headers.get('content-type')).toBe('application/json');
    expect(calls[0]?.body).toEqual({
      locations: [A, B, C].map((p) => ({ ...lonLat(p), type: 'break' })),
      costing: 'pedestrian',
      units: 'kilometers',
      directions_type: 'none',
    });
    expect(legs?.[0]?.[0]).toMatchObject({
      id: 'walk',
      label: 'Walk',
      durationMinutes: 17,
      distanceMeters: 1210,
      cost: 0,
      source: 'valhalla',
    });
    expect(legs?.[1]?.[0]?.distanceMeters).toBe(641);
    expect(decodePolyline(legs?.[0]?.[0]?.polyline ?? '')).toEqual([A, { lat: 41.8925, lng: 12.4885 }, B]);
    for (const option of legs?.flat() ?? []) TransportOptionSchema.parse(option);
  });

  it.each([
    ['walk', 'pedestrian'],
    ['bicycle', 'bicycle'],
    ['drive', 'auto'],
  ] as const)('uses the %s costing', async (mode, costing) => {
    const calls = stubFetch(() => routeFixture);
    await createValhallaRouting(testContext({ valhallaUrl: 'http://valhalla.internal/' })).computeChain?.({
      points,
      modes: [mode],
    });
    expect(calls[0]?.url.href).toBe('http://valhalla.internal/route');
    expect(calls[0]?.body).toMatchObject({ costing });
  });

  it('treats a 400 with an error code as "no route"', async () => {
    stubFetch(() => status(400, { error_code: 442, error: 'No path could be found for input' }));
    await expect(createValhallaRouting(testContext()).computeChain?.(query)).resolves.toEqual([[], []]);
  });

  it('does not take a request it cannot read for "no route"', async () => {
    const calls = stubFetch(() => status(400, { error_code: 150, error: 'Exceeded max locations' }));
    const routing = createValhallaRouting(testContext({ valhallaUrl: 'http://valhalla.internal' }));
    await expect(routing.computeChain?.(query)).rejects.toMatchObject({ details: { upstreamStatus: 400 } });
    // neither split nor remembered
    await expect(routing.computeChain?.(query)).rejects.toMatchObject({ details: { upstreamStatus: 400 } });
    expect(calls).toHaveLength(2);
  });

  it('leaves out a drive between places that no road leads to', async () => {
    // both ends of the shape are where the road is, and the places are 700 m from it
    const away = ({ lat, lng }: { lat: number; lng: number }) => ({ location: { lat: lat + 0.0063, lng } });
    stubFetch(() => routeFixture);
    const routing = createValhallaRouting(testContext());
    const legs = await routing.routeLegs?.({ points: [away(A), away(B), away(C)], modes: ['drive'] });
    expect(legs).toEqual([
      { options: [], unreachable: ['drive'] },
      { options: [], unreachable: ['drive'] },
    ]);
  });

  it('fails on a server error', async () => {
    stubFetch(() => status(502));
    await expect(createValhallaRouting(testContext()).computeChain?.(query)).rejects.toMatchObject({
      details: { upstreamStatus: 502 },
    });
  });

  it('asks for a compact matrix and reads kilometres as metres', async () => {
    const calls = stubFetch(() => matrixFixture);
    const matrix = await createValhallaRouting(testContext()).computeMatrix({ points, mode: 'bicycle' });
    expect(calls[0]?.url.href).toBe('https://valhalla1.openstreetmap.de/sources_to_targets');
    expect(calls[0]?.body).toEqual({
      sources: [A, B, C].map(lonLat),
      targets: [A, B, C].map(lonLat),
      costing: 'bicycle',
      units: 'kilometers',
      verbose: false,
    });
    expect(matrix.durationsMinutes).toEqual([
      [0, 4, null],
      [4, 0, 5],
      [null, 4, 0],
    ]);
    expect(matrix.distancesMeters?.[0]).toEqual([0, 1887, null]);
  });

  it('also reads the verbose matrix form', async () => {
    const cell = (time: number | null, distance: number | null) => ({ time, distance });
    stubFetch(() => ({
      sources_to_targets: [
        [cell(0, 0), cell(120, 0.15)],
        [cell(null, null), cell(0, 0)],
      ],
    }));
    const matrix = await createValhallaRouting(testContext()).computeMatrix({
      points: points.slice(0, 2),
      mode: 'walk',
    });
    expect(matrix).toEqual({
      durationsMinutes: [
        [0, 2],
        [null, 0],
      ],
      distancesMeters: [
        [0, 150],
        [null, 0],
      ],
    });
  });

  it('is credited together with OpenStreetMap', () => {
    expect(createValhallaRouting(testContext()).attribution?.()).toBe(
      '© OpenStreetMap contributors · Routing by Valhalla',
    );
  });
});
