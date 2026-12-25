/** Helpers shared by the engine modules. Not part of the public barrel. */

import type { Activity } from '../schemas.ts';

/** A title safe to quote inside a one-line message. */
export function quoted(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim() || 'Untitled stop';
  return `"${clean.length > 80 ? `${clean.slice(0, 79).replace(/[\uD800-\uDBFF]$/, '')}…` : clean}"`;
}

/** Drops the leg (and its v1 predecessors) of an activity; returns the same object if it had none. */
export function stripLeg(activity: Activity): Activity {
  if (!activity.leg && activity.transportToNext === undefined && activity.selectedTransport === undefined) {
    return activity;
  }
  const next = { ...activity };
  delete next.leg;
  delete next.transportToNext;
  delete next.selectedTransport;
  return next;
}

/** For every activity, the id of the one that follows it on the same day. */
export function nextActivityIds(
  days: ReadonlyArray<ReadonlyArray<Activity>>,
): Map<string, string | undefined> {
  const next = new Map<string, string | undefined>();
  for (const activities of days) {
    activities.forEach((activity, i) => next.set(activity.id, activities[i + 1]?.id));
  }
  return next;
}

/**
 * A leg describes the hop to the following stop, so it is stale as soon as that stop changes, or
 * either end of the hop moved to another place (`relocated`). The last stop never keeps a leg.
 */
export function clearStaleLegs(
  previousNext: ReadonlyMap<string, string | undefined>,
  activities: Activity[],
  relocated: ReadonlySet<string> = new Set(),
): Activity[] {
  return activities.map((activity, i) => {
    const next = activities[i + 1]?.id;
    const stale =
      next === undefined ||
      previousNext.get(activity.id) !== next ||
      relocated.has(activity.id) ||
      relocated.has(next);
    return stale ? stripLeg(activity) : activity;
  });
}
