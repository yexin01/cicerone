/**
 * The weather of a trip's days. Days spent in the same area share one request, so a city trip asks
 * once however many places show it, and a trip across several towns asks for each of them.
 */

import { useQueries } from '@tanstack/react-query';
import { useMemo } from 'react';
import { getWeather, type WeatherParams } from '../../../lib/api/endpoints.ts';
import { queryKeys } from '../../../lib/api/keys.ts';
import { useWeather } from '../../../lib/api/queries.ts';
import { useTrip } from '../../../lib/stores/trips.ts';
import { haversineMeters } from '../../../../shared/engine/geo.ts';
import { diffDays, isValidDate } from '../../../../shared/engine/time.ts';
import type { DailyWeather, DayPlan, Itinerary, LatLng } from '../../../../shared/schemas.ts';

/** The longest range the server answers. */
const MAX_RANGE_DAYS = 31;
/** Two places this close share their weather. */
const SAME_AREA_METERS = 15_000;
/** About a kilometre: nothing exact leaves the device, and a town in a valley is not taken for the summit. */
const round = (value: number) => Math.round(value * 100) / 100;

export interface WeatherRequest {
  params: WeatherParams;
  dayNumbers: number[];
}

const placeOf = (trip: Itinerary, day: DayPlan) =>
  day.activities.find((a) => a.coordinates)?.coordinates ?? trip.center;

export function weatherRequests(trip: Itinerary): WeatherRequest[] {
  const groups: Array<WeatherRequest & { at: LatLng }> = [];
  const days = trip.days.filter((d) => isValidDate(d.date)).sort((a, b) => a.date.localeCompare(b.date));
  for (const day of days) {
    const at = placeOf(trip, day);
    if (!at) continue;
    const group = groups.findLast((g) => haversineMeters(g.at, at) <= SAME_AREA_METERS);
    if (group && diffDays(group.params.start, day.date) < MAX_RANGE_DAYS) {
      group.params.end = day.date;
      group.dayNumbers.push(day.dayNumber);
      continue;
    }
    const params = { lat: round(at.lat), lng: round(at.lng), start: day.date, end: day.date };
    groups.push({ at, params, dayNumbers: [day.dayNumber] });
  }
  return groups.map(({ params, dayNumbers }) => ({ params, dayNumbers }));
}

export interface DayWeatherState {
  date: string | undefined;
  weather: DailyWeather | undefined;
  attribution: string | undefined;
  /** `none`: the day cannot be located. `offline`: the request waits for a connection. */
  status: 'none' | 'loading' | 'offline' | 'ready' | 'error';
  refetch: () => void;
}

export function useDayWeather(tripId: string, dayNumber: number): DayWeatherState {
  const trip = useTrip(tripId);
  const request = trip && weatherRequests(trip).find((r) => r.dayNumbers.includes(dayNumber));
  const query = useWeather(request?.params ?? null);
  const date = trip?.days.find((d) => d.dayNumber === dayNumber)?.date;
  const weather = query.data?.days.find((d) => d.date === date);
  const status = !request
    ? 'none'
    : query.isError
      ? 'error'
      : query.isPending
        ? query.fetchStatus === 'paused'
          ? 'offline'
          : 'loading'
        : 'ready';
  return {
    date,
    weather,
    attribution: query.data?.attribution,
    status,
    refetch: () => void query.refetch(),
  };
}

export interface TripWeather {
  /** Day number to its weather, for the days that have been answered. */
  days: Map<number, DailyWeather>;
  attributions: string[];
  loading: boolean;
  failed: boolean;
}

export function useTripWeather(tripId: string): TripWeather {
  const trip = useTrip(tripId);
  const requests = useMemo(() => (trip ? weatherRequests(trip) : []), [trip]);
  const answers = useQueries({
    queries: requests.map(({ params }) => ({
      queryKey: queryKeys.weather(params),
      queryFn: ({ signal }: { signal: AbortSignal }) => getWeather(params, { signal }),
      staleTime: 30 * 60_000,
      gcTime: 60 * 60_000,
    })),
  });

  const days = new Map<number, DailyWeather>();
  const attributions = new Set<string>();
  requests.forEach((request, i) => {
    const data = answers[i]?.data;
    if (!data) return;
    if (data.attribution) attributions.add(data.attribution);
    for (const dayNumber of request.dayNumbers) {
      const date = trip?.days.find((d) => d.dayNumber === dayNumber)?.date;
      const weather = data.days.find((d) => d.date === date);
      if (weather) days.set(dayNumber, weather);
    }
  });
  return {
    days,
    attributions: [...attributions],
    loading: answers.some((a) => a.isPending && a.fetchStatus !== 'paused'),
    failed: answers.some((a) => a.isError),
  };
}
