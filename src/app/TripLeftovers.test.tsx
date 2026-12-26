import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { BRIEF_STORAGE_KEY, resetBriefStore, useBriefStore } from '../features/brief/store.ts';
import { resetTodayStore, TODAY_STORAGE_KEY, useTodayStore } from '../features/today/store.ts';
import { useTripsStore } from '../lib/stores/trips.ts';
import { resetDataLayer, sampleItinerary } from '../test/msw/server.ts';
import { TripLeftovers } from './TripLeftovers.tsx';

beforeEach(() => {
  resetDataLayer();
  resetBriefStore();
  resetTodayStore();
});

const kept = () => [BRIEF_STORAGE_KEY, TODAY_STORAGE_KEY].map((key) => localStorage.getItem(key)).join('');
const leave = () => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));

function twoTrips() {
  const { createTrip } = useTripsStore.getState();
  const gone = createTrip(sampleItinerary());
  const stays = createTrip({ ...sampleItinerary(), id: 'trip-other' });
  for (const id of [gone, stays]) {
    useBriefStore.getState().addItem(id, `Passport for ${id}`);
    useTodayStore.getState().setDone(id, `done in ${id}`, true);
  }
  return { gone, stays };
}

describe('what is kept beside a trip', () => {
  it('goes when the page is left after the trip was deleted', () => {
    render(<TripLeftovers />);
    const { gone, stays } = twoTrips();
    useTripsStore.getState().deleteTrip(gone);
    // the deletion can still be undone
    expect(kept()).toContain(`Passport for ${gone}`);
    leave();
    expect(kept()).not.toContain(`Passport for ${gone}`);
    expect(kept()).not.toContain(`done in ${gone}`);
    expect(kept()).toContain(`Passport for ${stays}`);
    expect(kept()).toContain(`done in ${stays}`);
  });

  it('goes with the page for a trip opened from a link, unless a copy was saved', () => {
    render(<TripLeftovers />);
    const { stays } = twoTrips();
    const shared = useTripsStore
      .getState()
      .openEphemeralTrip({ ...sampleItinerary(), id: 'trip-of-a-friend' });
    useBriefStore.getState().addItem(shared, 'Looked at a friend’s trip');
    const copy = useTripsStore.getState().adoptTrip(shared)!;
    useBriefStore.getState().addItem(copy, 'Passport for the copy');
    leave();
    expect(kept()).not.toContain('Looked at a friend');
    expect(kept()).toContain('Passport for the copy');
    expect(kept()).toContain(`Passport for ${stays}`);
  });

  it('stays when the deletion was taken back', () => {
    render(<TripLeftovers />);
    const { gone } = twoTrips();
    useTripsStore.getState().deleteTrip(gone).restore();
    leave();
    expect(kept()).toContain(`Passport for ${gone}`);
    expect(kept()).toContain(`done in ${gone}`);
  });
});
