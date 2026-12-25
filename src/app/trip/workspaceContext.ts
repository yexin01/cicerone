import { createContext, useContext } from 'react';

export type WorkspaceMode = 'phone' | 'tablet' | 'desktop';

export interface TripWorkspaceApi {
  /** phone < 768 px <= tablet < 1024 px <= desktop. */
  mode: WorkspaceMode;
  /** The open side panel's id, or null. */
  activePanel: string | null;
  /** Opens a panel and moves focus into it. */
  openPanel: (id: string) => void;
  closePanel: () => void;
  /** Brings the map into view: switches to it on phones, un-hides it on larger screens. */
  showMap: () => void;
  /** Brings the itinerary into view. */
  showPlan: () => void;
  /** Whether the traveller can currently see the map. */
  mapVisible: boolean;
}

export const WorkspaceContext = createContext<TripWorkspaceApi | null>(null);

/**
 * Lets itinerary, map and panel content drive the layout ("show on map", "ask about this stop").
 * Returns null outside a workspace, so the same components also work on share and today pages.
 */
export function useTripWorkspace(): TripWorkspaceApi | null {
  return useContext(WorkspaceContext);
}
