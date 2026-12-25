import type { TransportOption } from '../../shared/schemas.ts';
import type { ChainQuery, RoutePoint, RoutingProvider } from '../types.ts';
import { mapLimit } from './concurrency.ts';
import { throwIfAborted } from './errors.ts';

/** Longest run handed to a provider at once (22 legs). Providers split further to their own limits. */
const MAX_CHAIN_POINTS = 23;

/** One run: the batched form when the provider has it, otherwise (or if it fails) pair by pair. */
async function computeRun(routing: RoutingProvider, q: ChainQuery): Promise<TransportOption[][]> {
  const { points, departureTimes, ...rest } = q;
  if (routing.computeChain) {
    try {
      const legs = await routing.computeChain(q);
      if (legs.length === points.length - 1) return legs;
    } catch {
      throwIfAborted(q.signal);
    }
  }
  return mapLimit(
    points.slice(1),
    3,
    async (destination, i) => {
      try {
        return await routing.computeLeg({
          ...rest,
          origin: points[i] as RoutePoint,
          destination,
          departureTime: departureTimes?.[i] ?? rest.departureTime,
        });
      } catch {
        throwIfAborted(q.signal);
        return [];
      }
    },
    q.signal,
  );
}

/**
 * Travel options for every consecutive pair of `q.points`. Always resolves to
 * `points.length - 1` arrays; a pair that cannot be routed yields `[]` instead of failing the day.
 */
export async function computeLegChain(routing: RoutingProvider, q: ChainQuery): Promise<TransportOption[][]> {
  throwIfAborted(q.signal);
  if (q.points.length < 2) return [];
  if (q.points.length <= MAX_CHAIN_POINTS) return computeRun(routing, q);

  const legs: TransportOption[][] = [];
  for (let from = 0; from < q.points.length - 1; from += MAX_CHAIN_POINTS - 1) {
    const to = from + MAX_CHAIN_POINTS - 1;
    legs.push(
      ...(await computeRun(routing, {
        ...q,
        points: q.points.slice(from, to + 1),
        departureTime: q.departureTimes?.[from] ?? q.departureTime,
        departureTimes: q.departureTimes?.slice(from, to),
      })),
    );
  }
  return legs;
}
