/**
 * The traveler's position, used on Today only after they ask here, followed while the page is open
 * and forgotten when it closes.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useGeolocation } from '../../lib/hooks/useGeolocation.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import type { LatLng } from '../../../shared/schemas.ts';

export interface TodayLocation {
  /** Set only while the traveler has asked for it on this page. */
  here: LatLng | undefined;
  asking: boolean;
  /** Why it could not be had. */
  problem: string | null;
  share: () => void;
  forget: () => void;
}

export function useTodayLocation(): TodayLocation {
  const { request, stop, status, message } = useGeolocation({ watch: true });
  const [sharing, setSharing] = useState(false);
  const asked = useRef(false);
  const position = useUiStore((s) => s.userLocation?.location);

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
    here: sharing && status !== 'denied' ? position : undefined,
    asking: sharing && status === 'requesting',
    problem: message,
    share,
    forget,
  };
}
