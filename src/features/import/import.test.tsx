import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { BookingImportDialog, ImportInbox } from './index.ts';

const server = setupMswServer();
beforeEach(() => {
  resetDataLayer();
  useTripsStore.getState().createTrip(sampleItinerary());
});
const trip = () => useTripsStore.getState().trips['trip-florence'];

describe('ImportInbox', () => {
  it('saves only the chosen places to the trip, as an undoable step', async () => {
    render(<ImportInbox tripId="trip-florence" />, { wrapper: createQueryWrapper() });
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Paste a link or some notes' }),
      'Try the market',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Read it' }));
    expect(await screen.findByRole('checkbox', { name: /Mercato Centrale/ })).toBeChecked();
    expect(trip()?.wishlist).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Save to wishlist' }));
    expect(trip()?.wishlist[0]?.places?.map((p) => p.name)).toEqual(['Mercato Centrale']);
    expect(useTripsStore.getState().canUndo('trip-florence')).toBe(true);
  });

  it('reads shared content once, also under StrictMode', async () => {
    let calls = 0;
    server.use(
      http.post(url(API_PATHS.importText), () => {
        calls += 1;
        return HttpResponse.json({ item: { id: 'w', content: 'x', type: 'text', places: [] }, notices: [] });
      }),
    );
    render(
      <StrictMode>
        <ImportInbox initialText="Dinner near the river" />
      </StrictMode>,
      { wrapper: createQueryWrapper() },
    );
    expect(await screen.findByText('0 places found')).toBeVisible();
    expect(calls).toBe(1);
  });
});

describe('BookingImportDialog', () => {
  it('applies what was found without erasing what the trip already knows', async () => {
    server.use(
      http.post(url(API_PATHS.importBooking), () =>
        HttpResponse.json({
          logistics: { arrival: { type: 'flight', location: '', time: '10:45' } },
          kind: 'flight',
          found: ['Arrival at 10:45'],
        }),
      ),
    );
    render(<BookingImportDialog tripId="trip-florence" open onOpenChange={() => {}} />, {
      wrapper: createQueryWrapper(),
    });
    await userEvent.type(screen.getByRole('textbox', { name: 'Confirmation text' }), 'BA 1 lands 10:45');
    await userEvent.click(screen.getByRole('button', { name: 'Read booking' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Apply to trip' }));
    expect(trip()?.logistics.arrival).toMatchObject({
      type: 'flight',
      time: '10:45',
      location: 'Firenze SMN',
    });
    expect(trip()?.logistics.accommodation.name).toBe('Hotel Arno');
  });
});
