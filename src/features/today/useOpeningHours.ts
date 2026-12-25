/** Opening hours of the stops being re-timed, looked up live and never kept. */

import { useQueries } from '@tanstack/react-query';
import { useCallback } from 'react';
import { getPlaceDetails } from '../../lib/api/endpoints.ts';
import { queryKeys } from '../../lib/api/keys.ts';
import { useOnlineStatus } from '../../lib/hooks/useOnlineStatus.ts';
import type { OpeningHours } from '../../../shared/schemas.ts';
import type { DayStop } from './dayModel.ts';

export interface HoursLookup {
  /** By activity id, where the hours are known. */
  hours: Record<string, OpeningHours>;
  loading: boolean;
  /** Titles of the places whose hours could not be had. */
  unknown: string[];
}

export function useOpeningHours(stops: readonly DayStop[], date: string): HoursLookup {
  const online = useOnlineStatus();
  const places = stops.flatMap(({ activity, fixed }) =>
    activity.place && !fixed ? [{ activity, place: activity.place }] : [],
  );
  const keys = places.map((p) => `${p.activity.id}\n${p.activity.title}`).join('\n\n');

  return useQueries({
    queries: places.map(({ activity, place }) => {
      const options = { forDate: date, name: activity.title };
      return {
        queryKey: queryKeys.placeDetails(place, options),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          getPlaceDetails({ id: place.id, provider: place.provider, ...options }, { signal }),
        enabled: online,
        staleTime: 10 * 60_000,
        gcTime: 30 * 60_000,
        retry: false,
      };
    }),
    combine: useCallback(
      (results: Array<{ data?: { place: { openingHours?: OpeningHours } }; isFetching: boolean }>) => {
        const lookup: HoursLookup = { hours: {}, loading: false, unknown: [] };
        const listed = keys === '' ? [] : keys.split('\n\n').map((entry) => entry.split('\n'));
        listed.forEach(([id = '', title = ''], i) => {
          const result = results[i];
          const hours = result?.data?.place.openingHours;
          if (hours) lookup.hours[id] = hours;
          else if (result?.isFetching) lookup.loading = true;
          else lookup.unknown.push(title);
        });
        return lookup;
      },
      [keys],
    ),
  });
}
