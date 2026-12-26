/**
 * View state shared by the itinerary list, the map, the side panels and the chat of the trip
 * workspace. It describes one trip at a time (`resetForTrip`). Only the distance units and the map
 * visibility are persisted, and the day shown for as long as the tab lives; everything else may hold
 * provider content and stays in memory.
 */

import { create } from 'zustand';
import { z } from 'zod';
import type { NewActivity } from '../../../shared/ops.ts';
import type { ExtractedPlace, LatLng, PlaceRef, PlaceSummary } from '../../../shared/schemas.ts';
import { browserStorage, parseJson, readItem, tabStorage, watchStorage, writeItem } from './persistence.ts';
import { useProfileStore } from './profile.ts';

export const UI_STORAGE_KEY = 'cicerone.ui.v1';

export type DistanceUnits = 'metric' | 'imperial';

export interface FocusRequest {
  /** New for every request, so asking for the same stop again still moves the map. */
  nonce: number;
  activityId: string;
}

/** Temporary pins: chat place cards, search results, alternatives, a hovered wishlist item. */
export interface PreviewPlaces {
  source: 'chat' | 'search' | 'alternatives' | 'wishlist' | 'import';
  places: PlaceSummary[];
  /** What they were searched with. */
  searched?: string;
  /** Places nothing on the map was matched to: pinned where the traveler's own file puts them. */
  unmatched?: ExtractedPlace[];
  activeId?: string;
}

export interface AssistantRequest {
  text?: string;
  activityId?: string;
  dayNumber?: number;
  autoSend?: boolean;
}

export type ChatRequestSeed = AssistantRequest & { nonce: number };

export interface DetailsTarget {
  activityId?: string;
  place?: PlaceRef;
  name?: string;
  forDate?: string;
  /** What the card it was opened from puts into a plan: the details add the same. */
  stop?: NewActivity;
}

export interface UserLocation {
  location: LatLng;
  accuracyMeters?: number;
  at: string;
}

export interface UiState {
  tripId: string | null;
  /** `null` = all days. */
  selectedDayNumber: number | null;
  selectedActivityId: string | null;
  hoveredActivityId: string | null;
  focusRequest: FocusRequest | null;
  previewPlaces: PreviewPlaces | null;
  /** Open side panel of the workspace, e.g. `chat`, `brief`, `health`, `places`. */
  activePanel: string | null;
  chatRequest: ChatRequestSeed | null;
  /** Something handed to the import box (a link pasted into the chat), for the traveler to send. */
  inboxDraft: string | null;
  detailsTarget: DetailsTarget | null;
  /** Set only after the traveler explicitly shared their position. */
  userLocation: UserLocation | null;
  /** `null` = follow the traveler profile. */
  units: DistanceUnits | null;
  mapVisible: boolean;

  /** Clears everything that belongs to another trip. Safe to call repeatedly. */
  resetForTrip: (tripId: string | null) => void;
  selectDay: (dayNumber: number | null) => void;
  select: (activityId: string | null, options?: { dayNumber?: number | null }) => void;
  hover: (activityId: string | null) => void;
  focusOnMap: (activityId: string) => void;
  clearSelection: () => void;
  setPreviewPlaces: (value: PreviewPlaces | null) => void;
  /** With a `source`, only pins from that source are removed. */
  clearPreviewPlaces: (source?: PreviewPlaces['source']) => void;
  openPanel: (id: string) => void;
  closePanel: () => void;
  togglePanel: (id: string) => void;
  askAssistant: (request: AssistantRequest) => void;
  consumeChatRequest: (nonce: number) => void;
  /** Put text into the import box; `null` once the box has taken it. */
  setInboxDraft: (text: string | null) => void;
  openDetails: (target: DetailsTarget) => void;
  closeDetails: () => void;
  setUserLocation: (value: UserLocation) => void;
  clearUserLocation: () => void;
  setUnits: (units: DistanceUnits | null) => void;
  setMapVisible: (visible: boolean) => void;
}

const PersistedSchema = z.object({
  units: z.enum(['metric', 'imperial']).nullable().catch(null),
  mapVisible: z.boolean().catch(true),
});

function readPersisted(): z.infer<typeof PersistedSchema> {
  const storage = browserStorage();
  const raw = storage ? readItem(storage, UI_STORAGE_KEY) : null;
  const parsed = PersistedSchema.safeParse(raw ? parseJson(raw) : {});
  return parsed.success ? parsed.data : { units: null, mapVisible: true };
}

const DAY_KEY = 'cicerone.day.v1';
const ShownDaySchema = z.object({ tripId: z.string(), dayNumber: z.number() });

/** A phone drops a page behind another app and loads it again on the way back. */
function dayShownBefore(tripId: string | null): number | null {
  const storage = tabStorage();
  const raw = storage ? readItem(storage, DAY_KEY) : null;
  const { data } = ShownDaySchema.safeParse(raw ? parseJson(raw) : null);
  return data?.tripId === tripId ? data.dayNumber : null;
}

/** Everything that means nothing on another trip. */
const forNoTrip = () => ({
  selectedDayNumber: null,
  selectedActivityId: null,
  hoveredActivityId: null,
  focusRequest: null,
  previewPlaces: null,
  activePanel: null,
  chatRequest: null,
  inboxDraft: null,
  detailsTarget: null,
});

let nonce = 0;

export const useUiStore = create<UiState>()((set, get) => {
  const persist = () => {
    const storage = browserStorage();
    const { units, mapVisible } = get();
    // A lost view preference is not worth an error message.
    if (storage) writeItem(storage, UI_STORAGE_KEY, JSON.stringify({ units, mapVisible }));
  };

  return {
    tripId: null,
    ...forNoTrip(),
    userLocation: null,
    ...readPersisted(),

    resetForTrip: (tripId) => {
      const { tripId: current, selectedDayNumber } = get();
      if (tripId === current) return;
      // Coming from no trip at all, what was just asked for (e.g. a chat question) is kept.
      if (current === null) set({ tripId, selectedDayNumber: selectedDayNumber ?? dayShownBefore(tripId) });
      else set({ ...forNoTrip(), tripId });
    },
    selectDay: (dayNumber) =>
      set((s) =>
        s.selectedDayNumber === dayNumber
          ? s
          : { selectedDayNumber: dayNumber, selectedActivityId: null, hoveredActivityId: null },
      ),
    select: (activityId, options = {}) =>
      set({
        selectedActivityId: activityId,
        ...(options.dayNumber === undefined ? {} : { selectedDayNumber: options.dayNumber }),
      }),
    hover: (activityId) => set({ hoveredActivityId: activityId }),
    focusOnMap: (activityId) =>
      set({ selectedActivityId: activityId, focusRequest: { nonce: ++nonce, activityId } }),
    clearSelection: () => set({ selectedActivityId: null, hoveredActivityId: null, focusRequest: null }),

    setPreviewPlaces: (value) => set({ previewPlaces: value }),
    clearPreviewPlaces: (source) =>
      set((s) => (source && s.previewPlaces?.source !== source ? s : { previewPlaces: null })),

    openPanel: (id) => set({ activePanel: id }),
    closePanel: () => set({ activePanel: null }),
    togglePanel: (id) => set((s) => ({ activePanel: s.activePanel === id ? null : id })),

    askAssistant: (request) => set({ chatRequest: { ...request, nonce: ++nonce }, activePanel: 'chat' }),
    consumeChatRequest: (seen) => set((s) => (s.chatRequest?.nonce === seen ? { chatRequest: null } : s)),

    setInboxDraft: (inboxDraft) => set({ inboxDraft }),

    openDetails: (target) => set({ detailsTarget: target }),
    closeDetails: () => set({ detailsTarget: null }),

    setUserLocation: (value) => set({ userLocation: value }),
    clearUserLocation: () => set({ userLocation: null }),

    setUnits: (units) => {
      set({ units });
      persist();
    },
    setMapVisible: (mapVisible) => {
      set({ mapVisible });
      persist();
    },
  };
});

watchStorage([UI_STORAGE_KEY], () => useUiStore.setState(readPersisted()));

useUiStore.subscribe(({ tripId, selectedDayNumber: dayNumber }, before) => {
  if (tripId === null || (tripId === before.tripId && dayNumber === before.selectedDayNumber)) return;
  const storage = tabStorage();
  if (storage) writeItem(storage, DAY_KEY, JSON.stringify({ tripId, dayNumber }));
});

/** For tests and sign-out. */
export function resetUiStore(): void {
  useUiStore.setState({ tripId: null, ...forNoTrip(), userLocation: null, ...readPersisted() });
}

export function useDistanceUnits(): DistanceUnits {
  const chosen = useUiStore((s) => s.units);
  const profile = useProfileStore((s) => s.profile.units);
  return chosen ?? profile;
}
