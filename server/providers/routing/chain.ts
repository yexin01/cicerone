/**
 * Routing with fallbacks. Each travel mode of each leg comes from the first provider that can serve it;
 * what is still missing is asked from the next one. A provider that fails for a mode is left alone for
 * a minute, so a blocked host does not add its timeout to every request. The last provider needs no
 * network and answers at once.
 */
import type { TransportOption, TravelMode } from '../../../shared/schemas.ts';
import { anySignal } from '../../lib/abort.ts';
import { mapLimit } from '../../lib/concurrency.ts';
import { AppError, throwIfAborted } from '../../lib/errors.ts';
import type {
  ChainQuery,
  LegQuery,
  Logger,
  MatrixQuery,
  MatrixResult,
  RoutePoint,
  RoutingProvider,
} from '../../types.ts';
import { isOutage } from '../upstream.ts';
import type { ChainedProvider, LegAnswer } from './common.ts';

const COOL_DOWN_MS = 60_000;
/**
 * What the others may take together, waiting for their turn included. The planner gives up on a day
 * after twelve seconds, and by then it has to be told what was found.
 */
const ROUTERS_MS = 10_000;

const hasRoute = (matrix: MatrixResult) =>
  matrix.durationsMinutes.some((row, i) => row.some((value, j) => i !== j && value !== null));

/** One answer per pair. A provider without a batch form is asked pair by pair. */
async function ask(provider: ChainedProvider, q: ChainQuery): Promise<LegAnswer[]> {
  if (provider.routeLegs) return provider.routeLegs(q);
  const known = (options: TransportOption[]): LegAnswer => ({ options, unreachable: [] });
  if (provider.computeChain) return (await provider.computeChain(q)).map(known);
  const { points, departureTimes, ...rest } = q;
  let answered = false;
  let failure: unknown;
  const legs = await mapLimit(
    points.slice(1),
    3,
    async (destination, i) => {
      try {
        const options = await provider.computeLeg({
          ...rest,
          origin: points[i] as RoutePoint,
          destination,
          departureTime: departureTimes?.[i] ?? rest.departureTime,
        });
        answered = true;
        return known(options);
      } catch (err) {
        throwIfAborted(q.signal);
        failure = err;
        return known([]);
      }
    },
    q.signal,
  );
  if (!answered && failure !== undefined) throw failure as Error;
  return legs;
}

/** The time that the routers have, on top of the caller's own signal. */
function routerTime(signal: AbortSignal | undefined) {
  const limit = AbortSignal.timeout(ROUTERS_MS);
  return { limit, signal: anySignal([signal, limit]) };
}

export function createFallbackRouting(
  providers: ChainedProvider[],
  opts: { logger?: Logger } = {},
): RoutingProvider {
  const [first] = providers;
  if (!first) throw new Error('createFallbackRouting needs at least one provider');
  const downUntil = new Map<string, number>();

  const supports = (provider: ChainedProvider, mode: TravelMode) => provider.modes?.includes(mode) ?? true;
  const key = (index: number, mode: TravelMode) => `${index}:${mode}`;
  // the last provider is always tried: skipping it would leave nobody to answer
  const resting = (index: number, mode: TravelMode) =>
    index < providers.length - 1 && (downUntil.get(key(index, mode)) ?? 0) > Date.now();

  function failed(index: number, modes: TravelMode[], err: unknown, signal: AbortSignal | undefined) {
    throwIfAborted(signal);
    if (!isOutage(err)) return;
    for (const mode of modes) downUntil.set(key(index, mode), Date.now() + COOL_DOWN_MS);
    opts.logger?.warn('routing provider failed', { provider: providers[index]?.id, modes, error: err });
  }

  async function solve(q: ChainQuery) {
    const modes = [...new Set(q.modes)];
    const legs = Array.from(
      { length: Math.max(0, q.points.length - 1) },
      () => new Map<TravelMode, TransportOption[]>(),
    );
    const unreachable = legs.map(() => new Set<TravelMode>());
    let answered = false;
    let failure: unknown;
    const { limit, signal } = routerTime(q.signal);

    for (const [index, provider] of providers.entries()) {
      throwIfAborted(q.signal);
      const isLast = index === providers.length - 1;
      if (limit.aborted && !isLast) continue;
      // the routers read the same map: what one has looked for in vain the next will not find either
      const isOpen = (mode: TravelMode, i: number) =>
        !legs[i]?.has(mode) && (isLast || !unreachable[i]?.has(mode));
      const wanted = modes.filter(
        (mode) => supports(provider, mode) && !resting(index, mode) && legs.some((_, i) => isOpen(mode, i)),
      );
      if (wanted.length === 0) continue;
      const groups = provider.jointModes ? [wanted] : wanted.map((mode) => [mode]);

      await Promise.all(
        groups.map(async (group) => {
          const missing = legs.flatMap((_, i) => (group.some((mode) => isOpen(mode, i)) ? [i] : []));
          // one batched request from the first gap to the last one
          const from = missing[0] ?? 0;
          const to = (missing.at(-1) ?? 0) + 1;
          try {
            const found = await ask(provider, {
              ...q,
              signal: isLast ? q.signal : signal,
              modes: group,
              points: q.points.slice(from, to + 1),
              departureTime: q.departureTimes?.[from] ?? q.departureTime,
              departureTimes: q.departureTimes?.slice(from, to),
            });
            answered = true;
            for (const mode of group) downUntil.delete(key(index, mode));
            for (const i of missing) {
              const leg = legs[i];
              const { options, unreachable: none } = found[i - from] ?? { options: [], unreachable: [] };
              for (const mode of none) unreachable[i]?.add(mode);
              for (const mode of group) {
                const own = options.filter((o) => o.mode === mode);
                if (!leg || leg.has(mode) || own.length === 0) continue;
                // the taxi figure is derived from the drive result, so it stays with it
                leg.set(mode, mode === 'drive' ? [...own, ...options.filter((o) => o.mode === 'taxi')] : own);
              }
            }
          } catch (err) {
            failed(index, group, err, q.signal);
            failure = err;
          }
        }),
      );
    }

    const chosen = legs.map((leg, i) => {
      const all = modes.map((mode) => ({ mode, options: leg.get(mode) ?? [] }));
      // no estimate stands against a router that found no way, unless a pair would be left with nothing
      const possible = all.filter(
        ({ mode, options }) => !unreachable[i]?.has(mode) || options.some((o) => o.source !== 'estimate'),
      );
      return (possible.some(({ options }) => options.length > 0) ? possible : all).flatMap((m) => m.options);
    });
    return { legs: chosen, answered, failure };
  }

  async function computeLeg(q: LegQuery): Promise<TransportOption[]> {
    const { origin, destination, ...rest } = q;
    const { legs, answered, failure } = await solve({ ...rest, points: [origin, destination] });
    if (!answered && failure !== undefined) throw failure as Error;
    return legs[0] ?? [];
  }

  async function computeMatrix(q: MatrixQuery): Promise<MatrixResult> {
    let failure: unknown;
    let empty: MatrixResult | undefined;
    const { limit, signal } = routerTime(q.signal);
    for (const [index, provider] of providers.entries()) {
      const isLast = index === providers.length - 1;
      if (!supports(provider, q.mode) || resting(index, q.mode) || (limit.aborted && !isLast)) continue;
      try {
        const found = await provider.computeMatrix({ ...q, signal: isLast ? q.signal : signal });
        const matrix = { ...found, provider: provider.id };
        downUntil.delete(key(index, q.mode));
        if (hasRoute(matrix)) return matrix;
        empty = matrix;
      } catch (err) {
        failed(index, [q.mode], err, q.signal);
        failure = err;
      }
    }
    if (empty) return empty;
    throw (failure ??
      new AppError('provider_unavailable', 'No route service can answer this right now.')) as Error;
  }

  return {
    id: first.id,
    computeLeg,
    computeMatrix,
    ...(providers.some((p) => p.computeChain !== undefined)
      ? { computeChain: async (q: ChainQuery) => (await solve(q)).legs }
      : {}),
    attribution: () => {
      const parts = new Set(providers.flatMap((p) => p.attribution?.()?.split(' · ') ?? []));
      return parts.size > 0 ? [...parts].join(' · ') : undefined;
    },
  };
}
