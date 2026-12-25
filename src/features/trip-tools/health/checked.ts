/** What a re-check of this session's places changed. */

import { create } from 'zustand';
import { hydrateTrip, useHydrationStore, type ActivityCheckDetails } from '../../../lib/trip/hydrate.ts';
import { useTripsStore } from '../../../lib/stores/trips.ts';
import type { Activity, Itinerary } from '../../../../shared/schemas.ts';

type Checks = Record<string, ActivityCheckDetails>;

const tripOf = (tripId: string): Itinerary | undefined => useTripsStore.getState().trips[tripId];

// "What changed" belongs to the checks it was worked out from, and goes when they are cleared.
useHydrationStore.subscribe((state, previous) => {
  if (Object.keys(state.byTrip).length === 0 && Object.keys(previous.byTrip).length > 0) {
    useRecheckStore.setState({ byTrip: {} });
  }
});

/* Re-check ------------------------------------------------------------ */

interface StopState {
  title: string;
  dayNumber: number;
  date: string;
  closed: string | undefined;
  hours: string | undefined;
  verification: Activity['verification'];
  weather: boolean;
}

export function stateOf(trip: Itinerary, checks: Checks): Map<string, StopState> {
  return new Map(
    trip.days.flatMap((day) =>
      day.activities.map((a) => [
        a.id,
        {
          title: a.title,
          dayNumber: day.dayNumber,
          date: day.date,
          closed: a.warnings?.find((w) => w.code === 'closed')?.message,
          hours: checks[a.id]?.hoursForDay,
          verification: a.verification,
          weather: a.warnings?.some((w) => w.code === 'weather') ?? false,
        },
      ]),
    ),
  );
}

export interface CheckChange {
  activityId: string;
  dayNumber: number;
  title: string;
  text: string;
  tone: 'bad' | 'good' | 'info';
}

export function changesBetween(
  before: ReadonlyMap<string, StopState>,
  after: ReadonlyMap<string, StopState>,
): CheckChange[] {
  const changes: CheckChange[] = [];
  for (const [activityId, now] of after) {
    const was = before.get(activityId);
    if (!was || was.title !== now.title) continue;
    const add = (text: string, tone: CheckChange['tone']) =>
      changes.push({ activityId, dayNumber: now.dayNumber, title: now.title, text, tone });

    if (now.closed !== was.closed) {
      if (now.closed) add(now.closed, 'bad');
      else add('No longer flagged as closed at its planned time.', 'good');
    }
    if (was.hours && now.hours && was.hours !== now.hours && was.date === now.date) {
      add(`Opening hours changed from ${was.hours} to ${now.hours}.`, 'info');
    }
    if (was.verification === 'verified' && now.verification === 'unverified') {
      add('Can no longer be matched to a real place.', 'bad');
    } else if (was.verification === 'unverified' && now.verification === 'verified') {
      add('Now matched to a real place.', 'good');
    }
    if (now.weather && !was.weather) add('Bad weather is now expected for this outdoor stop.', 'info');
  }
  return changes;
}

export interface RecheckResult {
  changes: CheckChange[];
  at: string;
}

export const useRecheckStore = create<{ byTrip: Record<string, RecheckResult | undefined> }>()(() => ({
  byTrip: {},
}));

const publish = (tripId: string, result: RecheckResult | undefined) =>
  useRecheckStore.setState((s) => ({ byTrip: { ...s.byTrip, [tripId]: result } }));

/** Verifies every place again and reports what is different. Failures show in the hydration state. */
export async function recheckTrip(tripId: string): Promise<void> {
  const trip = tripOf(tripId);
  if (!trip) return;
  const before = stateOf(trip, useHydrationStore.getState().byTrip[tripId]?.checks ?? {});
  publish(tripId, undefined);
  await hydrateTrip(tripId, { force: true });
  const done = useHydrationStore.getState().byTrip[tripId];
  const latest = tripOf(tripId);
  if (done?.status !== 'done' || !done.checkedAt || !latest) return;
  publish(tripId, { changes: changesBetween(before, stateOf(latest, done.checks)), at: done.checkedAt });
}
