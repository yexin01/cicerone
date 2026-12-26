/** Which warning a stop shows first, and the one way out of it that its card has room for. */

import type {
  Activity,
  ActivityWarning,
  ActivityWarningCode,
  Itinerary,
  OpeningHours,
  TravelPreferences,
} from '../../../../shared/schemas.ts';
import { fixesFor, type Fix } from '../../../lib/trip/fixes.ts';
import { isProtected } from './edits.ts';

const RANK = { info: 0, warn: 1, error: 2 } as const;

/** Said by the verification badge and the booking flag, so not repeated as a notice. */
const SHOWN_ELSEWHERE: ReadonlySet<ActivityWarningCode> = new Set<ActivityWarningCode>([
  'unverified_place',
  'booking_recommended',
]);

/**
 * The warnings of a stop, most serious first. One sentence can arrive under two codes (an overlap
 * with a locked stop is also a conflict with it), and is said once.
 */
export function rankWarnings(warnings: ReadonlyArray<ActivityWarning> | undefined): ActivityWarning[] {
  const said = new Set<string>();
  return (warnings ?? [])
    .filter((w) => !SHOWN_ELSEWHERE.has(w.code))
    .sort((a, b) => RANK[b.severity] - RANK[a.severity])
    .filter((w) => !said.has(w.message) && Boolean(said.add(w.message)));
}

export type CardFix = Extract<Fix, { kind: 'apply' | 'alternatives' }>;

/** The first of what the Health panel offers that is a change or a swap. */
export function cardFix(
  activity: Activity,
  warning: ActivityWarning,
  context: {
    trip: Itinerary;
    preferences: TravelPreferences;
    /** Live opening hours of the stop's place, where known. */
    hours?: OpeningHours | undefined;
    canPlan: boolean;
    today?: string;
  },
): CardFix | undefined {
  const { place } = activity;
  const hours = place && context.hours ? { [place.id]: context.hours } : undefined;
  return fixesFor({ warning, activityId: activity.id }, { ...context, hours, most: 1 }).find(
    (fix): fix is CardFix => fix.kind === 'apply' || (fix.kind === 'alternatives' && !isProtected(activity)),
  );
}
