/** What the health report reads beyond the trip itself. */

import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { getPlaceDetails } from '../../../lib/api/endpoints.ts';
import { queryKeys } from '../../../lib/api/keys.ts';
import { allStops, tripDateRange } from '../../../lib/trip/selectors.ts';
import type { TripWarnings } from '../../../lib/stores/trips.ts';
import type { DestinationBrief, Itinerary, OpeningHours } from '../../../../shared/schemas.ts';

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

/**
 * Opening hours of the stops flagged as closed, so that a fix can be checked against them. Only
 * those are asked for: place details are billed on some providers.
 */
export function useHoursOfClosedStops(
  trip: Itinerary,
  warnings: TripWarnings,
): Record<string, OpeningHours> | undefined {
  const wanted = useMemo(
    () =>
      allStops(trip).filter(
        (s) =>
          s.activity.place &&
          warnings.byActivity[s.activity.id]?.some(
            (w) => w.code === 'closed' && !/closed permanently/i.test(w.message),
          ),
      ),
    [trip, warnings],
  );
  const answers = useQueries({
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
  });
  const found: Record<string, OpeningHours> = {};
  wanted.forEach(({ activity }, i) => {
    const hours = answers[i]?.data?.place.openingHours;
    if (hours && activity.place) found[activity.place.id] = hours;
  });
  return Object.keys(found).length > 0 ? found : undefined;
}
