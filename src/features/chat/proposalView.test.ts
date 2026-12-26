import { describe, expect, it } from 'vitest';
import { applyOps, diffItineraries } from '../../../shared/engine/ops.ts';
import type { ItineraryOp } from '../../../shared/ops.ts';
import { sampleItinerary } from '../../test/msw/fixtures.ts';
import { previewChange } from './proposalView.ts';

function preview(ops: ItineraryOp[]) {
  const trip = sampleItinerary();
  const { itinerary, errors } = applyOps(trip, ops, { respectLocks: true });
  const shown = previewChange(
    trip,
    ops,
    { itinerary, errors, diff: diffItineraries(trip, itinerary) },
    undefined,
  );
  return { trip, shown };
}

describe('a change of length', () => {
  it('lists the stops of a day that would go', () => {
    const { trip, shown } = preview([{ op: 'update_trip', patch: { durationDays: 1 } }]);
    const last = trip.days.at(-1)!;
    expect(trip.days.length).toBe(2);
    expect(shown.days.map((day) => day.dayNumber)).toEqual([2]);
    expect(shown.days[0]!.rows.map((row) => [row.id, row.mark])).toEqual(
      last.activities.map((activity) => [activity.id, 'removed']),
    );
    expect(shown.counts.removed).toBe(last.activities.length);
  });

  it('has no new schedule to show for a day that is still empty', () => {
    const { shown } = preview([{ op: 'update_trip', patch: { durationDays: 3 } }]);
    expect(shown).toMatchObject({ applicable: 1, unchanged: false, days: [] });
  });
});
