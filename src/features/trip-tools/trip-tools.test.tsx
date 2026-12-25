import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
} from '../../test/msw/server.ts';
import { AlternativesDialog, BudgetPanel } from './index.ts';

setupMswServer();
beforeEach(() => {
  resetDataLayer();
  useTripsStore.getState().createTrip(sampleItinerary());
});
const trip = () => useTripsStore.getState().trips['trip-florence'];

describe('BudgetPanel', () => {
  it('saves a new budget as one undo step', async () => {
    render(<BudgetPanel tripId="trip-florence" />);
    const field = screen.getByRole('textbox', { name: 'Trip budget (EUR)' });
    await userEvent.clear(field);
    await userEvent.type(field, '650');
    await userEvent.click(screen.getByRole('button', { name: 'Save budget' }));
    expect(trip()?.totalBudget).toBe(650);
    expect(useTripsStore.getState().lastUndoLabel('trip-florence')).toBe('Change budget');
  });

  it('cannot be changed on a shared trip', () => {
    const id = useTripsStore.getState().openEphemeralTrip(sampleItinerary({ id: 'other' }));
    render(<BudgetPanel tripId={id} />);
    expect(screen.queryByRole('button', { name: 'Save budget' })).not.toBeInTheDocument();
  });
});

describe('AlternativesDialog', () => {
  it('swaps a stop through the store', async () => {
    render(<AlternativesDialog tripId="trip-florence" activityId="uffizi" open onOpenChange={() => {}} />, {
      wrapper: createQueryWrapper(),
    });
    const dialog = screen.getByRole('dialog', { name: 'Alternatives for Uffizi' });
    await userEvent.click(await within(dialog).findByRole('button', { name: /^Use this/ }));
    expect(trip()?.days[0]?.activities.map((a) => a.title)).toContain('Bargello');
    expect(useTripsStore.getState().canUndo('trip-florence')).toBe(true);
  });
});
