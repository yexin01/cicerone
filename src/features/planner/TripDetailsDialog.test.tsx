import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmHost, Toaster } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
} from '../../test/msw/server.ts';
import { TripDetailsDialog } from './TripDetailsDialog.tsx';

setupMswServer();
const Wrapper = createQueryWrapper();
const trip = () => useTripsStore.getState().trips['trip-florence']!;

function open() {
  const onClose = vi.fn();
  render(
    <Wrapper>
      <TripDetailsDialog tripId="trip-florence" onClose={onClose} />
      <ConfirmHost />
      <Toaster />
    </Wrapper>,
  );
  const dialog = within(screen.getByRole('dialog', { name: 'Trip details' }));
  return { user: userEvent.setup(), dialog, onClose };
}

beforeEach(() => {
  resetDataLayer();
  useTripsStore.getState().createTrip(sampleItinerary());
});

describe('TripDetailsDialog', () => {
  it('makes the trip shorter after saying what goes, and brings it back', async () => {
    const { user, dialog, onClose } = open();
    await user.click(dialog.getByRole('button', { name: 'Decrease days' }));
    expect(dialog.getByText('Day 2 will be removed with 2 stops.')).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Save details' }));
    expect(onClose).toHaveBeenCalled();
    expect(trip().days).toHaveLength(1);
    expect(trip().durationDays).toBe(1);

    expect(screen.getByText('Trip details saved')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(trip().days[1]!.activities.map((a) => a.id)).toEqual(['boboli', 'gelato']);
  });

  it('saves travel times and the stay in one step', async () => {
    const { user, dialog } = open();
    const time = dialog.getByLabelText(/^Arrival time/);
    await user.clear(time);
    await user.type(time, '11:45');
    const hotel = dialog.getByRole('combobox', { name: 'Hotel or place you are staying' });
    await user.clear(hotel);
    await user.type(hotel, 'Casa di Anna');
    await user.click(dialog.getByRole('button', { name: 'Save details' }));
    expect(trip().logistics).toMatchObject({
      arrival: { type: 'train', location: 'Firenze SMN', time: '11:45' },
      departure: { time: '18:00' },
      accommodation: { name: 'Casa di Anna', address: 'Lungarno 1' },
    });
    // the first morning is before that train now
    const duomo = trip().days[0]!.activities.find((a) => a.id === 'duomo');
    expect(duomo?.warnings?.map((w) => w.message).join()).toMatch(/you arrive by train at 11:45/);
    expect(useTripsStore.getState().history['trip-florence']?.past).toHaveLength(1);
  });

  it.each([
    ['drops a position that was found by the address, with the address', undefined],
    ['keeps the position of a chosen place', { provider: 'osm' as const, id: 'osm:node/7', name: 'Anna' }],
  ])('%s', async (_name, place) => {
    const coordinates = { lat: 43.7687, lng: 11.2531 };
    const accommodation = { name: 'Anna', address: 'Lungarno 1', coordinates, ...(place ? { place } : {}) };
    const { logistics } = trip();
    resetDataLayer();
    useTripsStore.getState().createTrip(sampleItinerary({ logistics: { ...logistics, accommodation } }));

    const { user, dialog } = open();
    await user.type(dialog.getByRole('textbox', { name: /Address/ }), '2');
    await user.click(dialog.getByRole('button', { name: 'Save details' }));
    expect(trip().logistics.accommodation).toEqual({
      name: 'Anna',
      address: 'Lungarno 12',
      ...(place ? { place, coordinates } : {}),
    });
  });

  it('does not save without a first day', async () => {
    const { user, dialog, onClose } = open();
    await user.clear(dialog.getByLabelText('Start date'));
    await user.click(dialog.getByRole('button', { name: 'Save details' }));
    expect(dialog.getByLabelText('Start date')).toHaveAccessibleDescription(/Pick the first day/);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('asks before it drops what was typed, and only then', async () => {
    const { user, dialog, onClose } = open();
    await user.click(dialog.getByRole('button', { name: 'Increase travelers' }));
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    const question = await screen.findByRole('dialog', { name: 'Leave without saving?' });
    await user.click(within(question).getByRole('button', { name: 'Keep editing' }));
    expect(onClose).not.toHaveBeenCalled();

    await user.click(dialog.getByRole('button', { name: 'Decrease travelers' }));
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(trip().travelers).toBe(2);
  });
});
