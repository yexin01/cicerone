/**
 * The planner draft in localStorage, so that nothing typed is lost to a reload or a detour. While
 * the browser refuses storage it is kept in memory instead.
 */

import { DraftSchema, emptyDraft, type PlannerDraft } from './model.ts';

const KEY = 'cicerone.planner.v1';

let unsaved: PlannerDraft | null = null;

/** Google coordinates expire, so a draft never holds them: the place id finds them again. */
export function storableDraft(draft: PlannerDraft): PlannerDraft {
  const copy = structuredClone(draft);
  if (copy.destination.ref?.provider === 'google') delete copy.destination.location;
  if (copy.stay.place?.provider === 'google') delete copy.stay.coordinates;
  return copy;
}

export function loadDraft(): PlannerDraft {
  if (unsaved) return unsaved;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw !== null) return DraftSchema.parse(JSON.parse(raw));
  } catch {
    // blocked storage, or something that is not a draft
  }
  return emptyDraft();
}

export function saveDraft(draft: PlannerDraft): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(storableDraft(draft)));
    unsaved = null;
  } catch {
    unsaved = draft;
  }
}

export function clearDraft(): void {
  unsaved = null;
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // nothing was stored either
  }
}
