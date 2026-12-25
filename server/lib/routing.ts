import type { TransportOption } from '../../shared/schemas.ts';
import type { ChainQuery, RoutePoint, RoutingProvider } from '../types.ts';
import { mapLimit } from './concurrency.ts';
import { throwIfAborted } from './errors.ts';

/**
 * Travel options for every consecutive pair of `q.points`. Always resolves to
 * `points.length - 1` arrays; a pair that cannot be routed yields `[]` instead of failing the day.
 */
export async function computeLegChain(routing: RoutingProvider, q: ChainQuery): Promise<TransportOption[][]> {
  const { points, ...rest } = q;
  const pairs: { origin: RoutePoint; destination: RoutePoint }[] = [];
  for (let i = 1; i < points.length; i++) {
    const origin = points[i - 1];
    const destination = points[i];
    if (origin && destination) pairs.push({ origin, destination });
  }
  if (pairs.length === 0) return [];

  if (routing.computeChain) {
    try {
      const legs = await routing.computeChain(q);
      if (legs.length === pairs.length) return legs;
    } catch {
      throwIfAborted(q.signal);
    }
  }
  return mapLimit(
    pairs,
    3,
    async (pair) => {
      try {
        return await routing.computeLeg({ ...rest, ...pair });
      } catch {
        throwIfAborted(q.signal);
        return [];
      }
    },
    q.signal,
  );
}
