import { z } from 'zod';

/** The traveller's arrangement of the trip workspace, kept on this device. */
export const LAYOUT_STORAGE_KEY = 'cicerone.layout.v1';
export const DEFAULT_ITINERARY_WIDTH = 440;
export const MIN_ITINERARY_WIDTH = 320;
export const MAX_ITINERARY_WIDTH = 760;

const LayoutSchema = z.object({
  itineraryWidth: z.number().min(MIN_ITINERARY_WIDTH).max(MAX_ITINERARY_WIDTH).catch(DEFAULT_ITINERARY_WIDTH),
  mapHidden: z.boolean().catch(false),
  activePanel: z.string().max(64).nullable().catch(null),
});

export type LayoutPreferences = z.infer<typeof LayoutSchema>;

const defaults: LayoutPreferences = {
  itineraryWidth: DEFAULT_ITINERARY_WIDTH,
  mapHidden: false,
  activePanel: null,
};

export function readLayout(): LayoutPreferences {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(LAYOUT_STORAGE_KEY) ?? '{}');
    const parsed = LayoutSchema.safeParse(stored);
    return parsed.success ? parsed.data : defaults;
  } catch {
    return defaults;
  }
}

export function writeLayout(patch: Partial<LayoutPreferences>): void {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ ...readLayout(), ...patch }));
  } catch {
    // storage full or blocked: the layout just is not remembered
  }
}
