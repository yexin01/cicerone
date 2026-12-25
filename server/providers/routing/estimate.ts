/**
 * Keyless travel estimator, the last resort of every routing chain, so it never throws. The maths is the
 * shared engine's, so that the server and the browser give the same numbers.
 */
import { estimateLegOptions, estimateTravel, haversineMeters } from '../../../shared/engine/geo.ts';
import type { LatLng, TransportOption, TravelMode } from '../../../shared/schemas.ts';
import type { LegQuery, MatrixQuery, RoutingProvider } from '../../types.ts';
import type { ProviderContext } from '../context.ts';
import { MODE_LABELS } from './common.ts';

export { haversineMeters };

export function estimateOptions(
  origin: LatLng,
  destination: LatLng,
  modes: readonly TravelMode[],
  opts: { travelers?: number; currency?: string } = {},
): TransportOption[] {
  // the engine reads an empty list as "the usual modes"
  if (modes.length === 0) return [];
  return estimateLegOptions(origin, destination, { ...opts, modes: [...modes] }).flatMap((option) => {
    if (option.mode === 'transit') return { ...option, summary: 'Approximate, without timetables' };
    if (option.mode !== 'drive') return option;
    const drive = { ...option, label: MODE_LABELS.drive };
    // a taxi takes about as long as driving; its fare is not something we can estimate
    return drive.distanceMeters
      ? [drive, { ...drive, id: 'taxi', mode: 'taxi' as const, label: 'Taxi' }]
      : drive;
  });
}

export function createEstimateRouting(_ctx?: ProviderContext): RoutingProvider {
  return {
    id: 'estimate',
    computeLeg(q: LegQuery) {
      const from = q.origin.location;
      const to = q.destination.location;
      return Promise.resolve(from && to ? estimateOptions(from, to, q.modes, q) : []);
    },
    computeMatrix(q: MatrixQuery) {
      const cells = q.points.map((a, i) =>
        q.points.map((b, j) => {
          if (i === j) return { durationMinutes: 0, distanceMeters: 0 };
          if (!a.location || !b.location) return null;
          return estimateTravel(q.mode, haversineMeters(a.location, b.location));
        }),
      );
      return Promise.resolve({
        durationsMinutes: cells.map((row) => row.map((cell) => cell?.durationMinutes ?? null)),
        distancesMeters: cells.map((row) => row.map((cell) => cell?.distanceMeters ?? null)),
      });
    },
  };
}
