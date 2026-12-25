import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import {
  createQueryWrapper,
  placeSummary,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
} from '../../test/msw/server.ts';
import { PlaceAutocomplete, PlaceCard, PlaceDetailsPanel } from './index.ts';

setupMswServer();
beforeEach(resetDataLayer);

describe('PlaceAutocomplete', () => {
  it('reports typed text as it is, and a chosen suggestion with its place', async () => {
    const onSelect = vi.fn();
    function Harness() {
      const [value, setValue] = useState('');
      return (
        <PlaceAutocomplete
          kind="destination"
          label="Destination"
          value={value}
          onSelect={(selection) => {
            setValue(selection.name);
            onSelect(selection);
          }}
        />
      );
    }
    render(<Harness />, { wrapper: createQueryWrapper() });
    await userEvent.type(screen.getByRole('combobox', { name: 'Destination' }), 'Oslo');
    expect(onSelect).toHaveBeenLastCalledWith({ name: 'Oslo' });
    await userEvent.click(await screen.findByRole('option', { name: /Oslo/ }));
    expect(onSelect).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'Oslo', placeId: 'osm:node/1' }),
    );
  });
});

describe('PlaceCard', () => {
  it('shows the credits that must accompany the place', () => {
    render(<PlaceCard place={placeSummary({ attributions: ['Text from Wikipedia'] })} />);
    expect(screen.getByText('Text from Wikipedia')).toBeVisible();
  });
});

describe('PlaceDetailsPanel', () => {
  const show = (tripId: string) => {
    useUiStore.getState().openDetails({ activityId: 'duomo', name: 'Duomo' });
    render(<PlaceDetailsPanel tripId={tripId} />, { wrapper: createQueryWrapper() });
  };

  it('can hand a stop to the assistant on the traveler’s own trip', async () => {
    useTripsStore.getState().createTrip(sampleItinerary());
    window.history.replaceState({}, '', '/trip/trip-florence/today');
    show('trip-florence');
    await userEvent.click(screen.getByRole('button', { name: 'Ask Cicerone' }));
    expect(useUiStore.getState().chatRequest?.activityId).toBe('duomo');
    expect(window.location.pathname).toBe('/trip/trip-florence');
  });

  it('offers no assistant on a shared trip', () => {
    show(useTripsStore.getState().openEphemeralTrip(sampleItinerary()));
    expect(screen.getByRole('dialog', { name: 'Duomo' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Ask Cicerone' })).not.toBeInTheDocument();
  });
});
