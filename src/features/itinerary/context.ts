/**
 * What every part of the timeline needs and what never changes between edits, so that a change to
 * one stop does not re-render the others.
 */

import { createContext, useContext } from 'react';
import type { DistanceUnits } from '../../lib/stores/ui.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import type { ItineraryActions } from './actions.ts';
import type { DragKit } from './dnd/kit.ts';

export type Panel =
  | { kind: 'add'; dayNumber: number; afterId?: string }
  | { kind: 'move'; activityId: string }
  | { kind: 'match'; activityId: string }
  | { kind: 'alternatives'; activityId: string; hint?: string | undefined }
  | { kind: 'refine'; dayNumber?: number };

export type EditField = 'title' | 'time' | 'cost' | 'notes';

export interface TimelineEnv {
  tripId: string;
  editable: boolean;
  units: DistanceUnits;
  actions: ItineraryActions;
  kit: DragKit;
  /** The trip on screen (the suggested one while previewing). Read it, do not subscribe to it. */
  getTrip: () => Itinerary;
  open: (panel: Panel) => void;
  edit: (activityId: string, field: EditField) => void;
  closeEdit: (activityId: string) => void;
  showOnMap: (activityId: string) => void;
}

export const TimelineContext = createContext<TimelineEnv | null>(null);

export function useTimeline(): TimelineEnv {
  const env = useContext(TimelineContext);
  if (!env) throw new Error('Timeline parts must be rendered inside ItineraryWorkspace.');
  return env;
}
