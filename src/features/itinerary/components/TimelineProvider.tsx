import { useMemo, type ReactNode } from 'react';
import { TimelineContext, type TimelineEnv } from '../context.ts';

/** Hands down the timeline's surroundings, changing identity only when one of them does. */
export function TimelineProvider({ env, children }: { env: TimelineEnv; children: ReactNode }) {
  const { tripId, editable, units, actions, kit, getTrip, open, edit, closeEdit, showOnMap } = env;
  const value = useMemo(
    () => ({ tripId, editable, units, actions, kit, getTrip, open, edit, closeEdit, showOnMap }),
    [tripId, editable, units, actions, kit, getTrip, open, edit, closeEdit, showOnMap],
  );
  return <TimelineContext value={value}>{children}</TimelineContext>;
}
