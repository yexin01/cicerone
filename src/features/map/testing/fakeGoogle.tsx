/* eslint-disable react-refresh/only-export-components -- stands in for a library in tests */
/**
 * `@vis.gl/react-google-maps` for tests: the components the canvas uses, as plain elements, and a
 * script whose loading the test decides.
 */

import { useState, useSyncExternalStore, type ReactNode } from 'react';

export const APILoadingStatus = {
  NOT_LOADED: 'NOT_LOADED',
  LOADING: 'LOADING',
  LOADED: 'LOADED',
  FAILED: 'FAILED',
  AUTH_FAILURE: 'AUTH_FAILURE',
} as const;

type Status = (typeof APILoadingStatus)[keyof typeof APILoadingStatus];

const listeners = new Set<() => void>();

export const google: {
  status: Status;
  apiKey: string | null;
  calls: Array<{ kind: 'fit' | 'view' | 'pan' }>;
} = { status: 'LOADING', apiKey: null, calls: [] };

export function setGoogleStatus(status: Status): void {
  google.status = status;
  for (const listener of listeners) listener();
}

export function resetGoogle(): void {
  google.status = 'LOADING';
  google.apiKey = null;
  google.calls = [];
}

export function useApiLoadingStatus(): Status {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => google.status,
  );
}

export function APIProvider({ apiKey, children }: { apiKey: string; children: ReactNode }) {
  google.apiKey = apiKey;
  return children;
}

function FakeGoogleMap({
  children,
  mapId,
  colorScheme,
  onClick,
}: {
  children: ReactNode;
  mapId: string;
  colorScheme: string;
  onClick: () => void;
}) {
  return (
    <div data-testid="google-map" data-map-id={mapId} data-scheme={colorScheme}>
      <button type="button" data-testid="google-background" onClick={onClick} />
      {children}
    </div>
  );
}
export { FakeGoogleMap as Map };

export function useMap() {
  const [map] = useState(() => {
    const div = document.createElement('div');
    return {
      getZoom: () => 14,
      getCenter: () => ({ toJSON: () => ({ lat: 43.77, lng: 11.255 }) }),
      getDiv: () => div,
      fitBounds: () => void google.calls.push({ kind: 'fit' }),
      moveCamera: () => void google.calls.push({ kind: 'view' }),
      panTo: () => void google.calls.push({ kind: 'pan' }),
      setZoom: () => {},
      addListener: () => ({ remove: () => {} }),
    };
  });
  return map;
}

export function AdvancedMarker({
  title,
  onClick,
  onMouseEnter,
  onMouseLeave,
  children,
}: {
  title: string;
  onClick?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={title}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {children}
    </button>
  );
}

export function Polyline({ path, icons }: { path: unknown[]; icons: unknown[] }) {
  return <div data-testid="line" data-points={path.length} data-dashed={icons.length > 0} />;
}

export function Circle() {
  return <div data-testid="accuracy" />;
}
