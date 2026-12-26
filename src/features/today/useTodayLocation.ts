/**
 * The traveler's position, used on Today only after they ask here, followed while the page is open
 * and forgotten when it closes.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useGeolocation } from '../../lib/hooks/useGeolocation.ts';
import { useDistanceUnits, useUiStore } from '../../lib/stores/ui.ts';
import { formatDistance } from '../../../shared/format.ts';
import type { LatLng } from '../../../shared/schemas.ts';

/** Known no better than this, a position says nothing about what is near or when to set off. */
const ROUGH_METERS = 1000;

export interface TodayLocation {
  /** Set only while the traveler has asked for it on this page. */
  here: LatLng | undefined;
  asking: boolean;
  /** Why it could not be had, or not be used. */
  problem: string | null;
  share: () => void;
  forget: () => void;
}

export function useTodayLocation(): TodayLocation {
  const { request, stop, status, message } = useGeolocation({ watch: true });
  const [sharing, setSharing] = useState(false);
  const asked = useRef(false);
  const units = useDistanceUnits();
  // Only what has come in since the traveler asked here: the map may have left an older one behind.
  const position = useUiStore((s) => (sharing && status === 'granted' ? s.userLocation : null));
  const within = position?.accuracyMeters ?? 0;
  const rough = within > ROUGH_METERS;

  useEffect(
    () => () => {
      if (asked.current) stop();
    },
    [stop],
  );

  const share = useCallback(() => {
    asked.current = true;
    setSharing(true);
    request();
  }, [request]);
  const forget = useCallback(() => {
    asked.current = false;
    setSharing(false);
    stop();
  }, [stop]);

  return {
    here: rough ? undefined : position?.location,
    asking: sharing && status === 'requesting',
    problem: rough
      ? `Your position is only known to within ${formatDistance(within, units)}, too roughly to go by.`
      : message,
    share,
    forget,
  };
}
