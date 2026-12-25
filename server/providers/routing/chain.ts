/** Routing with fallbacks: each call tries the providers in order until one gives a result. */
import type { TransportOption } from '../../../shared/schemas.ts';
import { throwIfAborted } from '../../lib/errors.ts';
import { computeLegChain } from '../../lib/routing.ts';
import type { ChainQuery, LegQuery, MatrixQuery, MatrixResult, RoutingProvider } from '../../types.ts';

const hasRoute = (matrix: MatrixResult) =>
  matrix.durationsMinutes.some((row, i) => row.some((value, j) => i !== j && value !== null));

export function createFallbackRouting(providers: RoutingProvider[]): RoutingProvider {
  const [first] = providers;
  if (!first) throw new Error('createFallbackRouting needs at least one provider');

  async function computeLeg(q: LegQuery): Promise<TransportOption[]> {
    let failure: unknown;
    let answered = false;
    for (const provider of providers) {
      try {
        const options = await provider.computeLeg(q);
        if (options.length > 0) return options;
        answered = true;
      } catch (err) {
        throwIfAborted(q.signal);
        failure = err;
      }
    }
    if (!answered) throw failure;
    return [];
  }

  async function computeMatrix(q: MatrixQuery): Promise<MatrixResult> {
    let failure: unknown;
    let empty: MatrixResult | undefined;
    for (const provider of providers) {
      try {
        const matrix = await provider.computeMatrix(q);
        if (hasRoute(matrix)) return matrix;
        empty = matrix;
      } catch (err) {
        throwIfAborted(q.signal);
        failure = err;
      }
    }
    if (!empty) throw failure;
    return empty;
  }

  // Keeps the batched form of a provider that has one, filling its gaps from the next provider.
  async function computeChain(q: ChainQuery): Promise<TransportOption[][]> {
    const legs: TransportOption[][] = Array.from({ length: Math.max(0, q.points.length - 1) }, () => []);
    for (const provider of providers) {
      const missing = legs.flatMap((leg, i) => (leg.length === 0 ? [i] : []));
      if (missing.length === 0) break;
      // one batched request for the whole day, or only the pairs that are still missing
      const from = missing[0] ?? 0;
      const to = (missing.at(-1) ?? 0) + 1;
      try {
        const found = await computeLegChain(provider, { ...q, points: q.points.slice(from, to + 1) });
        for (const i of missing) legs[i] = found[i - from] ?? [];
      } catch {
        throwIfAborted(q.signal);
      }
    }
    return legs;
  }

  return {
    id: first.id,
    computeLeg,
    computeMatrix,
    ...(providers.some((p) => p.computeChain !== undefined) ? { computeChain } : {}),
    attribution: () => {
      const lines = new Set(providers.map((p) => p.attribution?.()).filter(Boolean));
      return lines.size > 0 ? [...lines].join(' · ') : undefined;
    },
  };
}
