import { act, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  createTestQueryClient,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
} from '../../test/msw/server.ts';
import { PrintPage } from './index.ts';
import { printStarted, requestPrint } from './model/printRequest.ts';
import { googleTrip, PRIVATE, privateTrip } from './testing/trips.ts';

const print = vi.fn();

setupMswServer();
beforeEach(() => {
  resetDataLayer();
  printStarted();
  print.mockReset();
  window.print = print;
});
afterEach(() => vi.useRealTimers());

const create = (trip = sampleItinerary()) => useTripsStore.getState().createTrip(trip);
const show = (id: string, client = createTestQueryClient()) =>
  render(
    <StrictMode>
      <PrintPage tripId={id} />
    </StrictMode>,
    { wrapper: createQueryWrapper(client) },
  );

describe('the printed plan', () => {
  it('sets out each day with times, titles, places and the traveler’s own notes', () => {
    show(create(privateTrip()));
    expect(screen.getByRole('heading', { level: 1, name: 'Two days in Florence' })).toBeInTheDocument();
    const day = within(screen.getByRole('region', { name: 'Day 1' }));
    expect(day.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Duomo',
      'Trattoria Mario',
      'Uffizi',
    ]);
    expect(day.getByText(/^09:00/)).toBeInTheDocument();
    expect(day.getByText('Duomo, Florence')).toBeInTheDocument();
    expect(day.getByText(`Note: ${PRIVATE.note}`)).toBeInTheDocument();
    expect(screen.getByText('Stay').nextSibling).toHaveTextContent(`${PRIVATE.stay} · ${PRIVATE.address}`);
    expect(screen.getByRole('region', { name: 'Day 2' })).toBeInTheDocument();
    const map = day.getAllByRole('link')[0];
    expect(map).toHaveTextContent('google.com/maps/search/?api=1&query=43.7731,11.256');
  });

  it('prints no map data from Google', () => {
    const { container } = show(create(googleTrip()));
    expect(container.innerHTML).not.toContain('43.7731');
    expect(container.innerHTML).not.toContain('Name from Google');
    // The place id is ours to keep, and leads to the right place without coordinates.
    expect(container.innerHTML).toContain('query=Duomo%2C+Florence&amp;query_place_id=ChIJ-duomo');
  });

  it('credits OpenStreetMap when only the stay comes from there', () => {
    const trip = sampleItinerary();
    const stay = { name: 'Hotel Cerretani', address: '', place: { provider: 'osm' as const, id: 'N1' } };
    show(create({ ...trip, logistics: { ...trip.logistics, accommodation: stay } }));
    expect(screen.getByText('Stay').nextSibling).toHaveTextContent('Hotel Cerretani');
    expect(screen.getByText(/© OpenStreetMap contributors/)).toBeInTheDocument();
  });

  it('does not let an unconfirmed place pass for a confirmed one on paper', () => {
    const trip = sampleItinerary();
    const [first, second] = trip.days[0]!.activities;
    first!.verification = 'verified';
    second!.verification = 'unverified';
    show(create(trip));
    const rows = within(screen.getByRole('region', { name: 'Day 1' })).getAllByRole('listitem');
    expect(rows[0]).not.toHaveTextContent('Not verified');
    expect(rows[1]).toHaveTextContent('Not verified');
  });

  it('says on paper when the places are made up', () => {
    show(create(sampleItinerary({ generatedBy: { mode: 'mock' } })));
    expect(screen.getByText(/Made with demo data/)).toBeInTheDocument();
  });

  it('adds the emergency number only when the briefing has already been fetched', () => {
    const id = create();
    const first = show(id);
    expect(screen.queryByText('Emergency number')).not.toBeInTheDocument();
    first.unmount();

    const client = createTestQueryClient();
    client.setQueryData(['brief', 'Florence', 'IT'], {
      brief: { destination: 'Florence', summary: '', emergencyNumber: '112', sources: [] },
    });
    show(id, client);
    expect(screen.getByText('Emergency number').nextSibling).toHaveTextContent('112');
  });

  it('handles a trip with nothing in it', () => {
    const trip = sampleItinerary();
    show(create({ ...trip, days: trip.days.map((d) => ({ ...d, activities: [] })) }));
    expect(screen.getAllByText('Nothing planned yet.')).toHaveLength(2);
    expect(screen.getByText(/no stops yet/)).toBeInTheDocument();
  });

  it('does not call a shared plan the reader’s own', () => {
    show(useTripsStore.getState().openEphemeralTrip(sampleItinerary()));
    expect(screen.getByText(/This prints what the sender shared/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to the plan' })).toBeInTheDocument();
  });

  it('says when there is no such trip', () => {
    show('nope');
    expect(screen.getByRole('heading', { name: 'We could not find that trip' })).toBeInTheDocument();
  });
});

describe('the print dialog', () => {
  const wait = () => act(() => vi.advanceTimersByTimeAsync(1000));

  it('opens once when the traveler came to print', async () => {
    vi.useFakeTimers();
    const id = create();
    requestPrint(id);
    const first = show(id);
    await wait();
    expect(print).toHaveBeenCalledTimes(1);
    first.unmount();
    show(id);
    await wait();
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('stays closed when the page is opened by its address', async () => {
    vi.useFakeTimers();
    show(create());
    await wait();
    expect(print).not.toHaveBeenCalled();
  });
});
