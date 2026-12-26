/** What the health report reads beyond the trip itself. */

import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { getPlaceDetails } from '../../../lib/api/endpoints.ts';
import { queryKeys } from '../../../lib/api/keys.ts';
import { useDebouncedValue } from '../../../lib/hooks/useDebouncedValue.ts';
import { allStops, tripDateRange, type Stop } from '../../../lib/trip/selectors.ts';
import type { TripWarnings } from '../../../lib/stores/trips.ts';
import type {
  ActivityWarningCode,
  DestinationBrief,
  Itinerary,
  OpeningHours,
} from '../../../../shared/schemas.ts';

/**
 * Public holidays during the trip, if the destination brief has already been read. Looking them up
 * here would mean writing a whole brief, so the panel only reads what is there.
 */
export function useCachedHolidays(trip: Itinerary): DestinationBrief['holidays'] | null {
  const client = useQueryClient();
  const range = tripDateRange(trip);
  const destination = trip.destination.slice(0, 200);
  const start = range?.start ?? null;
  const end = range?.end ?? null;
  const read = useCallback(() => {
    // Keys are ['brief', destination, countryCode, startDate, endDate, ...].
    const match = client
      .getQueryCache()
      .findAll({ queryKey: ['brief', destination] })
      .find((q) => q.queryKey[3] === start && q.queryKey[4] === end && q.state.data !== undefined);
    const data = match?.state.data as { brief?: DestinationBrief } | undefined;
    return data?.brief ? (data.brief.holidays ?? NONE) : null;
  }, [client, destination, start, end]);
  const subscribe = useCallback((changed: () => void) => client.getQueryCache().subscribe(changed), [client]);
  return useSyncExternalStore(subscribe, read);
}

const NONE: NonNullable<DestinationBrief['holidays']> = [];

/** Warnings a fix answers by giving a stop another time. */
const RETIMED: ReadonlySet<ActivityWarningCode> = new Set<ActivityWarningCode>([
  'closed',
  'overlap',
  'tight_connection',
  'locked_conflict',
  'outside_day_window',
]);

/** The flagged stops, and the one before each, which a fix may move instead. */
function stopsToMove(trip: Itinerary, warnings: TripWarnings): Stop[] {
  const stops = allStops(trip);
  const flagged = stops.map(
    (s) =>
      warnings.byActivity[s.activity.id]?.some(
        (w) => RETIMED.has(w.code) && w.severity !== 'info' && !/closed permanently/i.test(w.message),
      ) ?? false,
  );
  return stops.filter(
    (s, i) =>
      s.activity.place &&
      (flagged[i] || (flagged[i + 1] === true && stops[i + 1]?.dayNumber === s.dayNumber)),
  );
}

/** Every way out is proven again when the hours change, so answers that arrive together count once. */
const ANSWERS_SETTLE_MS = 300;

/**
 * Opening hours of the stops a fix might move, so that a fix which would leave one of them at a
 * closed door is never offered. Only those are asked for: place details are billed on some
 * providers.
 */
export function useHoursOfStopsToMove(
  trip: Itinerary,
  warnings: TripWarnings,
): Record<string, OpeningHours> | undefined {
  const wanted = useMemo(() => stopsToMove(trip, warnings), [trip, warnings]);
  const known = useQueries({
    queries: wanted.map(({ activity, date }) => {
      // The same question the stop card asks, so the answer is shared.
      const ref = activity.place!;
      const options = { forDate: date, name: activity.title };
      return {
        queryKey: queryKeys.placeDetails(ref, options),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          getPlaceDetails({ id: ref.id, provider: ref.provider, ...options }, { signal }),
        staleTime: 10 * 60_000,
        gcTime: 30 * 60_000,
      };
    }),
    // Combined here, the same answers stay the same object.
    combine: (answers) => {
      const found: Record<string, OpeningHours> = {};
      wanted.forEach(({ activity }, i) => {
        const hours = answers[i]?.data?.place.openingHours;
        if (hours && activity.place) found[activity.place.id] = hours;
      });
      return Object.keys(found).length > 0 ? found : undefined;
    },
  });
  return useDebouncedValue(known, ANSWERS_SETTLE_MS);
}
