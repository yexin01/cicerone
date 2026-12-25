import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http } from 'msw/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import { toast } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  controlledStream,
  createQueryWrapper,
  planStream,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { AlternativesDialog, BudgetPanel, RefineDialog } from './index.ts';

const server = setupMswServer();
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

describe('RefineDialog', () => {
  const run = async () => {
    const stream = controlledStream();
    server.use(http.post(url(API_PATHS.tripsRefine), stream.response));
    const view = render(<RefineDialog tripId="trip-florence" open onOpenChange={() => {}} />, {
      wrapper: createQueryWrapper(),
    });
    await userEvent.type(await screen.findByRole('textbox', { name: 'What should change?' }), 'Slower');
    await userEvent.click(screen.getByRole('button', { name: 'Re-plan' }));
    await waitFor(() => expect(stream.requested()).toBe(true));
    const finish = () => {
      stream.send(...planStream(sampleItinerary({ summary: 'Slower' })));
      stream.end();
    };
    return { view, finish };
  };

  it('reports the result in the dialog, once', async () => {
    const shown = vi.spyOn(toast, 'success').mockReturnValue('id');
    const { finish } = await run();
    finish();
    expect(await screen.findByText('Plan updated')).toBeVisible();
    expect(trip()?.summary).toBe('Slower');
    expect(shown).not.toHaveBeenCalled();
  });

  it('still says it is done after the dialog was closed', async () => {
    const shown = vi.spyOn(toast, 'success').mockReturnValue('id');
    const { view, finish } = await run();
    view.unmount();
    finish();
    await waitFor(() => expect(shown).toHaveBeenCalledWith('Plan updated', expect.anything()));
  });
});
