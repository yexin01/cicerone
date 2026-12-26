/**
 * Query and mutation hooks. Errors are always `ApiError`. Everything stays in the in-memory query
 * cache; cache times reflect how quickly each answer goes out of date and what it costs to ask.
 */

import { keepPreviousData, skipToken, useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import type { z } from 'zod';
import type { BriefRequestSchema, BriefResponse, InspireRequestSchema } from '../../../shared/api.ts';
import { newId } from '../../../shared/id.ts';
import type { LatLng, PlaceRef } from '../../../shared/schemas.ts';
import { useDebouncedValue } from '../hooks/useDebouncedValue.ts';
import { getProfileForRequest } from '../stores/profile.ts';
import { useTripsStore } from '../stores/trips.ts';
import { itineraryForRequest } from '../trip/itinerary.ts';
import { learnFromSignals } from '../trip/signals.ts';
import {
  autocompletePlaces,
  getAlternatives,
  getBrief,
  getFx,
  getInspiration,
  getPlaceDetails,
  getWeather,
  importBooking,
  importImage,
  importText,
  importUrl,
  parseTrip,
  searchPlaces,
  verifyTrip,
} from './endpoints.ts';
import type { AutocompleteParams, CallOptions, PlaceSearchParams, WeatherParams } from './endpoints.ts';
import type { ApiError } from './errors.ts';
import { queryKeys } from './keys.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function useWeather(params: WeatherParams | null) {
  return useQuery({
    queryKey: params ? queryKeys.weather(params) : ['weather', null],
    queryFn: params ? ({ signal }) => getWeather(params, { signal }) : skipToken,
    staleTime: 30 * MINUTE,
    gcTime: HOUR,
  });
}

export interface PlaceDetailsOptions {
  /** Planned visit date. */
  forDate?: string;
  /** Our own name for the place; helps match open data. */
  name?: string;
  lang?: string;
  /** Autocomplete session token the place was picked in. */
  session?: string;
}

/** Live details of one place. Kept briefly and never persisted. */
export function usePlaceDetails(
  ref: Pick<PlaceRef, 'provider' | 'id'> | null | undefined,
  options: PlaceDetailsOptions = {},
) {
  return useQuery({
    queryKey: ref ? queryKeys.placeDetails(ref, options) : ['places', 'details', null],
    queryFn: ref
      ? ({ signal }) => getPlaceDetails({ id: ref.id, provider: ref.provider, ...options }, { signal })
      : skipToken,
    select: (data) => data.place,
    staleTime: 10 * MINUTE,
    gcTime: 30 * MINUTE,
  });
}

/** Text search (at least 2 characters) or nearby search (`type` with `lat` and `lng`). */
export function usePlaceSearch(params: PlaceSearchParams | null) {
  const searchable =
    params !== null &&
    ((params.q?.trim().length ?? 0) >= 2 ||
      (Boolean(params.type) && params.lat !== undefined && params.lng !== undefined));
  return useQuery({
    queryKey: params ? queryKeys.placeSearch(params) : ['places', 'search', null],
    queryFn: searchable ? ({ signal }) => searchPlaces(params, { signal }) : skipToken,
    staleTime: 5 * MINUTE,
  });
}

export interface AutocompleteOptions {
  kind?: AutocompleteParams['kind'];
  /** Bias results towards this point. */
  near?: LatLng;
  lang?: string;
  minLength?: number;
  debounceMs?: number;
  enabled?: boolean;
  /** The picked name will be stored, so it must come from a source that allows that. */
  keepName?: boolean;
}

/**
 * Suggestions while typing. One session token covers a typing session (billing): pass
 * `sessionToken` to `usePlaceDetails` for the picked suggestion, then call `endSession`.
 */
export function useAutocomplete(input: string, options: AutocompleteOptions = {}) {
  const { kind, near, lang, minLength = 2, debounceMs = 250, enabled = true, keepName } = options;
  const text = input.trim();
  const debounced = useDebouncedValue(text, debounceMs);

  const [sessionToken, setSessionToken] = useState(() => newId('ac'));
  const [wasEmpty, setWasEmpty] = useState(text === '');
  if (wasEmpty !== (text === '')) {
    // Clearing the field ends the session.
    setWasEmpty(text === '');
    if (text === '') setSessionToken(newId('ac'));
  }
  const endSession = useCallback(() => setSessionToken(newId('ac')), []);

  const active = enabled && text.length >= minLength;
  const ready = active && debounced.length >= minLength;
  const params = {
    q: debounced,
    ...(kind ? { kind } : {}),
    ...(near ? { lat: near.lat, lng: near.lng } : {}),
    ...(lang ? { lang } : {}),
    ...(keepName ? { keepName: 'true' as const } : {}),
  };
  const query = useQuery({
    queryKey: queryKeys.autocomplete(params),
    queryFn: ready
      ? ({ signal }) => autocompletePlaces({ ...params, session: sessionToken }, { signal })
      : skipToken,
    staleTime: 5 * MINUTE,
    placeholderData: keepPreviousData,
  });

  return {
    suggestions: active ? (query.data?.suggestions ?? []) : [],
    provider: active ? query.data?.provider : undefined,
    isFetching: active && (debounced !== text || query.isFetching),
    error: active ? query.error : null,
    sessionToken,
    endSession,
  };
}

/** A brief on screen. `kept` marks the copy from this device, which has no live updates. */
export type BriefAnswer = BriefResponse & { kept?: true };

/**
 * Destination brief. Not refetched when the profile or the trip's stops change, and asked for once a
 * day at most: every answer costs a model call and a web search. `saved` is an answer to the same
 * question that this device has kept, so that a reload or another tab does not pay for it again.
 */
export function useBrief(
  request: z.input<typeof BriefRequestSchema> | null,
  saved?: { response: BriefResponse; at: number },
) {
  return useQuery<BriefAnswer>({
    queryKey: request ? queryKeys.brief(request) : ['brief', null],
    queryFn: request ? ({ signal }) => getBrief(request, { signal }) : skipToken,
    ...(request && saved
      ? { initialData: { ...saved.response, kept: true as const }, initialDataUpdatedAt: saved.at }
      : {}),
    staleTime: DAY,
    gcTime: 2 * HOUR,
    refetchOnReconnect: false,
  });
}

/** Exchange rate: 1 `base` = `rate` `quote`. */
export function useFx(base: string | null | undefined, quote: string | null | undefined) {
  const valid = base?.length === 3 && quote?.length === 3;
  const identity =
    valid && base === quote ? { base, quote, rate: 1, date: '', provider: 'identity' } : undefined;
  return useQuery({
    queryKey: queryKeys.fx(base ?? '', quote ?? ''),
    queryFn: valid && !identity ? ({ signal }) => getFx({ base, quote }, { signal }) : skipToken,
    ...(identity ? { initialData: identity } : {}),
    staleTime: 6 * HOUR,
    gcTime: 12 * HOUR,
  });
}

/** Destination ideas. The same question keeps its answer until the cache drops it. */
export function useInspire(request: z.input<typeof InspireRequestSchema> | null) {
  return useQuery({
    queryKey: request ? queryKeys.inspire(request) : ['inspire', null],
    queryFn: request ? ({ signal }) => getInspiration(request, { signal }) : skipToken,
    staleTime: Infinity,
    gcTime: 30 * MINUTE,
    refetchOnReconnect: false,
  });
}

export interface AlternativesTarget {
  tripId: string;
  activityId: string;
  /** e.g. "cheaper", "indoor". */
  hint?: string;
}

/** Swap suggestions for one stop. Ask once; `refetch` for new ones. */
export function useAlternatives(target: AlternativesTarget | null) {
  const title = useTripsStore((s) => {
    if (!target || !Object.hasOwn(s.trips, target.tripId)) return undefined;
    return s.trips[target.tripId]?.days.flatMap((d) => d.activities).find((a) => a.id === target.activityId)
      ?.title;
  });
  return useQuery({
    queryKey: queryKeys.alternatives(
      target?.tripId ?? '',
      target?.activityId ?? '',
      title ?? '',
      target?.hint,
    ),
    queryFn:
      target && title !== undefined
        ? ({ signal }) => {
            const trip = useTripsStore.getState().trips[target.tripId]!;
            return getAlternatives(
              {
                itinerary: itineraryForRequest(trip),
                activityId: target.activityId,
                profile: getProfileForRequest(),
                ...(target.hint ? { hint: target.hint } : {}),
              },
              { signal },
            );
          }
        : skipToken,
    select: (data) => data.alternatives,
    staleTime: Infinity,
    gcTime: 10 * MINUTE,
    retry: false,
  });
}

/* Mutations ----------------------------------------------------------- */

export interface MutationOptions {
  /**
   * The caller shows this mutation's errors itself, so the app must not also raise a toast for
   * them (see `src/app/queryClient.ts`).
   */
  handlesErrors?: boolean;
}

/** A mutation with `cancel()`, which aborts the request and clears the mutation state. */
function useAbortableMutation<V, D>(
  run: (variables: V, options: CallOptions) => Promise<D>,
  { handlesErrors = false }: MutationOptions = {},
) {
  const controllers = useRef(new Set<AbortController>());
  const mutation = useMutation<D, ApiError, V>({
    meta: { handlesErrors },
    mutationFn: async (variables) => {
      const controller = new AbortController();
      controllers.current.add(controller);
      try {
        return await run(variables, { signal: controller.signal });
      } finally {
        controllers.current.delete(controller);
      }
    },
  });
  const { reset } = mutation;
  const cancel = useCallback(() => {
    // Reset first: the aborted call then has nothing left to report to.
    reset();
    for (const controller of controllers.current) controller.abort();
  }, [reset]);
  return { ...mutation, cancel };
}

export const useImportUrl = (options?: MutationOptions) => useAbortableMutation(importUrl, options);
export const useImportText = (options?: MutationOptions) => useAbortableMutation(importText, options);
export const useImportImage = (options?: MutationOptions) => useAbortableMutation(importImage, options);
export const useImportBooking = (options?: MutationOptions) => useAbortableMutation(importBooking, options);
export const useParseTrip = (options?: MutationOptions) => useAbortableMutation(parseTrip, options);
export const useVerifyTrip = (options?: MutationOptions) => useAbortableMutation(verifyTrip, options);

/**
 * Sends the queued preference signals; suggestions appear in the profile store. Background work:
 * a failure stays quiet and the signals are sent again later.
 */
export const useProfileLearn = () =>
  useAbortableMutation((_: void, options: CallOptions) => learnFromSignals(options), {
    handlesErrors: true,
  });
