/**
 * Runtime configuration from `GET /api/config`, and what it means for the UI. The browser never
 * guesses what the server can do: everything is derived here, in one place.
 */

import { queryOptions, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { PublicConfig } from '../../shared/api.ts';
import type { PlaceProviderId } from '../../shared/schemas.ts';
import { getConfig } from './api/endpoints.ts';
import type { ApiError } from './api/errors.ts';
import { queryKeys } from './api/keys.ts';

export type ConfigStatus = 'loading' | 'ready' | 'offline';
/** `demo` = mock providers; `google` = Google places and map; `open` = open data. */
export type AppMode = 'demo' | 'open' | 'google';

export interface Capabilities {
  status: ConfigStatus;
  mode: AppMode;
  mapKind: 'google' | 'leaflet';
  placeDetailsUi: 'api' | 'google_ui_kit';
  /** A language model is available. Only meaningful when `status` is `ready`. */
  canPlan: boolean;
  /** Supabase is configured: accounts, sync, share links. */
  cloud: boolean;
  webSearch: boolean;
  events: boolean;
  authRequired: boolean;
  autocompleteProvider: PlaceProviderId | null;
  /** Attribution strings to show next to provider data. */
  attributions: string[];
  googleMaps: NonNullable<PublicConfig['googleMaps']> | null;
  supabase: NonNullable<PublicConfig['supabase']> | null;
  /** Raster tiles for the Leaflet map. */
  tiles: NonNullable<PublicConfig['tiles']>;
}

const DEFAULT_TILES = {
  url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution: '© OpenStreetMap contributors',
};

const unknownCapabilities = (status: ConfigStatus): Capabilities => ({
  status,
  mode: 'open',
  mapKind: 'leaflet',
  placeDetailsUi: 'api',
  canPlan: false,
  cloud: false,
  webSearch: false,
  events: false,
  authRequired: false,
  autocompleteProvider: null,
  attributions: [DEFAULT_TILES.attribution],
  googleMaps: null,
  supabase: null,
  tiles: DEFAULT_TILES,
});

export function deriveCapabilities(config: PublicConfig | undefined, status: ConfigStatus): Capabilities {
  if (!config) return unknownCapabilities(status);
  const { features, providers } = config;
  const demo = config.mode === 'mock';
  const browserKey = config.googleMaps?.browserKey;
  const google = !demo && providers?.places === 'google' && features.googleMapsJs && Boolean(browserKey);

  const attributions: string[] = [];
  // Place details drawn by our own cards need Google's name next to them; UI Kit brings its own.
  if (google && config.placeDetailsUi === 'api') attributions.push('Google Maps');
  if (!google || /osrm|valhalla/i.test(providers?.routing ?? ''))
    attributions.push('© OpenStreetMap contributors');
  if (/meteo/i.test(providers?.weather ?? '')) attributions.push('Weather data by Open-Meteo.com');
  // The server knows exactly which providers answer; its list completes what is derived above.
  for (const credit of config.attributions ?? []) {
    if (!attributions.includes(credit)) attributions.push(credit);
  }

  return {
    status: 'ready',
    mode: demo ? 'demo' : google ? 'google' : 'open',
    mapKind: google ? 'google' : 'leaflet',
    placeDetailsUi: browserKey ? config.placeDetailsUi : 'api',
    canPlan: demo || features.llm,
    cloud: features.supabase && config.supabase !== undefined,
    webSearch: features.webSearch,
    events: features.events,
    authRequired: features.authRequired,
    autocompleteProvider: providers?.autocomplete ?? providers?.places ?? null,
    attributions,
    googleMaps: config.googleMaps ?? null,
    supabase: config.supabase ?? null,
    tiles: config.tiles ?? DEFAULT_TILES,
  };
}

let snapshot: PublicConfig | undefined;

/** For code outside React. `undefined` until `useConfig` has loaded the configuration. */
export function getConfigSnapshot(): PublicConfig | undefined {
  return snapshot;
}

export function getCapabilitiesSnapshot(): Capabilities {
  return deriveCapabilities(snapshot, snapshot ? 'ready' : 'loading');
}

/** For tests. */
export function resetConfigSnapshot(): void {
  snapshot = undefined;
}

export const configQueryOptions = queryOptions<PublicConfig, ApiError>({
  queryKey: queryKeys.config(),
  queryFn: async ({ signal }) => {
    const config = await getConfig({ signal });
    snapshot = config;
    return config;
  },
  staleTime: Infinity,
  gcTime: Infinity,
  // An offline browser should report "offline", not wait forever in a paused state.
  networkMode: 'always',
  retry: (failures, error) => failures < 4 && error.retryable,
  retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 15_000),
  // Recover on its own once the server is reachable again.
  refetchInterval: (query) => (!query.state.data && query.state.errorUpdateCount > 0 ? 30_000 : false),
});

export function useConfig() {
  return useQuery(configQueryOptions);
}

export function useCapabilities(): Capabilities {
  const { data, errorUpdateCount, failureCount } = useConfig();
  const status: ConfigStatus = data
    ? 'ready'
    : errorUpdateCount > 0 || failureCount >= 2
      ? 'offline'
      : 'loading';
  return useMemo(() => deriveCapabilities(data, status), [data, status]);
}
