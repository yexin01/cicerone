import { useCallback, useEffect, useRef, useState } from 'react';
import { useUiStore } from '../stores/ui.ts';

export type GeolocationStatus = 'idle' | 'requesting' | 'granted' | 'denied' | 'unavailable' | 'error';

export interface Geolocation {
  status: GeolocationStatus;
  /** Plain-language reason for `denied`, `unavailable` and `error`. */
  message: string | null;
  /** Asks the browser for the position. Call from a click: this is the traveler's opt-in. */
  request: () => void;
  /** Stops following and forgets the position. */
  stop: () => void;
}

const MESSAGES = {
  denied: 'Location access is turned off for this site.',
  unavailable: 'This browser cannot tell where you are.',
  error: 'Your location could not be determined. Please try again.',
} as const;

/**
 * The position itself is in the ui store (`userLocation`), in memory only. With `watch`, it is
 * followed until the component goes away.
 */
export function useGeolocation(options: { watch?: boolean; highAccuracy?: boolean } = {}): Geolocation {
  const { watch = false, highAccuracy = false } = options;
  const [status, setStatus] = useState<GeolocationStatus>('idle');
  const watchId = useRef<number | null>(null);
  /** Changes whenever earlier callbacks must be ignored. */
  const generation = useRef(0);

  const release = useCallback(() => {
    generation.current += 1;
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
    watchId.current = null;
  }, []);

  useEffect(() => release, [release]);

  const request = useCallback(() => {
    release();
    if (!('geolocation' in navigator)) {
      setStatus('unavailable');
      return;
    }
    const mine = generation.current;
    const found = (position: GeolocationPosition) => {
      if (mine !== generation.current) return;
      useUiStore.getState().setUserLocation({
        location: { lat: position.coords.latitude, lng: position.coords.longitude },
        accuracyMeters: position.coords.accuracy,
        at: new Date(position.timestamp).toISOString(),
      });
      setStatus('granted');
    };
    const failed = (error: GeolocationPositionError) => {
      if (mine !== generation.current) return;
      const denied = error.code === error.PERMISSION_DENIED;
      if (denied) useUiStore.getState().clearUserLocation();
      setStatus(denied ? 'denied' : 'error');
    };
    const settings = { enableHighAccuracy: highAccuracy, timeout: 20_000, maximumAge: 60_000 };
    setStatus('requesting');
    if (watch) watchId.current = navigator.geolocation.watchPosition(found, failed, settings);
    else navigator.geolocation.getCurrentPosition(found, failed, settings);
  }, [watch, highAccuracy, release]);

  const stop = useCallback(() => {
    release();
    useUiStore.getState().clearUserLocation();
    setStatus('idle');
  }, [release]);

  const message = status === 'denied' || status === 'unavailable' || status === 'error';
  return { status, message: message ? MESSAGES[status] : null, request, stop };
}
