import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
} from '../../test/msw/server.ts';
import { ItineraryWorkspace } from './index.ts';

setupMswServer();
beforeEach(resetDataLayer);

const ids = (day = 0) =>
  useTripsStore.getState().trips['trip-florence']?.days[day]?.activities.map((a) => a.id);
const stop = (title: string) => screen.getByRole('listitem', { name: title });

function open(props: { readOnly?: boolean } = {}) {
  useTripsStore.getState().createTrip(sampleItinerary());
  useUiStore.getState().resetForTrip('trip-florence');
  return render(<ItineraryWorkspace tripId="trip-florence" {...props} />, { wrapper: createQueryWrapper() });
}

describe('ItineraryWorkspace', () => {
  it('reorders through the store, keeps focus on the moved stop and can undo', async () => {
    open();
    const user = userEvent.setup();

    await user.click(within(stop('Duomo')).getByRole('button', { name: 'Move Duomo down' }));
    expect(ids()).toEqual(['lunch', 'duomo', 'uffizi']);
    expect(within(stop('Duomo')).getByRole('button', { name: 'Move Duomo down' })).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('Moved Duomo to position 2 of 3.');

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(ids()).toEqual(['duomo', 'lunch', 'uffizi']);
  });

  it('removes a stop, offers to undo it and moves focus to the next one', async () => {
    open();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Remove Trattoria Mario' }));
    expect(ids()).toEqual(['duomo', 'uffizi']);
    expect(screen.getByRole('button', { name: /^Uffizi/ })).toHaveFocus();
    expect(useTripsStore.getState().lastUndoLabel('trip-florence')).toBe('Remove Trattoria Mario');
  });

  it('records locks and reactions on the trip', async () => {
    open();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock Duomo' }));
    await user.click(screen.getByRole('button', { name: 'Like Duomo' }));
    const duomo = useTripsStore.getState().trips['trip-florence']?.days[0]?.activities[0];
    expect(duomo).toMatchObject({ isLocked: true, feedback: 'like' });
    expect(screen.getByRole('button', { name: 'Unlock Duomo' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Like Duomo' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows one day at a time when asked', async () => {
    open();
    await userEvent.click(screen.getByRole('button', { name: 'Day 2' }));
    expect(screen.queryByRole('listitem', { name: 'Duomo' })).not.toBeInTheDocument();
    expect(stop('Boboli Gardens')).toBeVisible();
  });

  it.each(['asked to be read-only', 'showing someone else’s shared trip'])(
    'offers no edits when %s',
    (why) => {
      if (why === 'asked to be read-only') open({ readOnly: true });
      else {
        const id = useTripsStore.getState().openEphemeralTrip(sampleItinerary());
        render(<ItineraryWorkspace tripId={id} />, { wrapper: createQueryWrapper() });
      }
      expect(stop('Duomo')).toBeVisible();
      for (const name of [/^Move /, /^Remove /, /^Lock /, /^Like /, /^Optimize /, /^Re-plan/, 'Undo']) {
        expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
      }
    },
  );
});
