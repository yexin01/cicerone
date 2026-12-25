import { renderHook, waitFor, act } from '@testing-library/react';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryWrapper, publicConfig, resetDataLayer, url, setupMswServer } from '../test/msw/server.ts';
import { API_PATHS } from '../../shared/api.ts';
import { deriveCapabilities, getCapabilitiesSnapshot, getConfigSnapshot, useCapabilities } from './config.ts';

const server = setupMswServer();

beforeEach(resetDataLayer);

describe('deriveCapabilities', () => {
  it('is conservative while the configuration is unknown', () => {
    for (const status of ['loading', 'offline'] as const) {
      expect(deriveCapabilities(undefined, status)).toMatchObject({
        status,
        mode: 'open',
        mapKind: 'leaflet',
        canPlan: false,
        cloud: false,
        webSearch: false,
        events: false,
        authRequired: false,
        googleMaps: null,
        supabase: null,
      });
    }
  });

  it.each([
    [
      'demo',
      {
        mode: 'demo',
        mapKind: 'leaflet',
        canPlan: true,
        cloud: false,
        placeDetailsUi: 'api',
        autocompleteProvider: 'mock',
      },
    ],
    [
      'openData',
      {
        mode: 'open',
        mapKind: 'leaflet',
        canPlan: true,
        autocompleteProvider: 'osm',
        attributions: ['© OpenStreetMap contributors', 'Weather data by Open-Meteo.com'],
      },
    ],
    [
      'googleStrict',
      {
        mode: 'google',
        mapKind: 'google',
        placeDetailsUi: 'google_ui_kit',
        cloud: true,
        webSearch: true,
        events: true,
        attributions: [],
      },
    ],
    [
      'googleGlobal',
      { mode: 'google', mapKind: 'google', placeDetailsUi: 'api', attributions: ['Google Maps'] },
    ],
  ] as const)('reads the %s configuration', (variant, expected) => {
    expect(deriveCapabilities(publicConfig(variant), 'ready')).toMatchObject({
      status: 'ready',
      ...expected,
    });
  });

  it('shows no Google map without a browser key', () => {
    const config = publicConfig('googleStrict');
    delete config.googleMaps;
    expect(deriveCapabilities(config, 'ready')).toMatchObject({
      mapKind: 'leaflet',
      mode: 'open',
      placeDetailsUi: 'api',
    });
  });

  it('adds the credits the server lists, each once', () => {
    const config = publicConfig('openData', {
      attributions: ['© OpenStreetMap contributors', 'Place names from GeoNames (CC BY 4.0) via Open-Meteo'],
    });
    const { attributions } = deriveCapabilities(config, 'ready');
    expect(attributions).toContain('Place names from GeoNames (CC BY 4.0) via Open-Meteo');
    expect(attributions.filter((credit) => credit === '© OpenStreetMap contributors')).toHaveLength(1);
  });

  it('cannot plan without a model outside demo mode', () => {
    const config = publicConfig('openData');
    config.features.llm = false;
    expect(deriveCapabilities(config, 'ready').canPlan).toBe(false);
  });
});

describe('useCapabilities', () => {
  it('loads the configuration once and shares it', async () => {
    const calls = vi.fn();
    server.use(
      http.get(url(API_PATHS.config), () => {
        calls();
        return HttpResponse.json(publicConfig('demo'));
      }),
    );
    expect(getConfigSnapshot()).toBeUndefined();
    const { result } = renderHook(() => [useCapabilities(), useCapabilities()], {
      wrapper: createQueryWrapper(),
    });
    expect(result.current[0]?.status).toBe('loading');
    await waitFor(() => expect(result.current[0]?.status).toBe('ready'));
    expect(result.current[1]?.mode).toBe('demo');
    expect(calls).toHaveBeenCalledTimes(1);
    expect(getConfigSnapshot()?.mode).toBe('mock');
    expect(getCapabilitiesSnapshot().mode).toBe('demo');
  });

  it('says offline when the server cannot be reached, and recovers on its own', async () => {
    vi.useFakeTimers();
    let up = false;
    server.use(
      http.get(url(API_PATHS.config), () =>
        up ? HttpResponse.json(publicConfig('openData')) : HttpResponse.error(),
      ),
    );
    const { result } = renderHook(() => useCapabilities(), { wrapper: createQueryWrapper() });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(result.current).toMatchObject({ status: 'offline', mapKind: 'leaflet', cloud: false });

    up = true;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(result.current.status).toBe('ready');
    vi.useRealTimers();
  });
});
