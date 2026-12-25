/** The same map with the real Leaflet, under StrictMode: what the fakes cannot show. */

import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw/http';
import { StrictMode } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import {
  createQueryWrapper,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { TripMap } from './index.ts';

const server = setupMswServer();
// Loaded ahead, so that a busy machine does not turn the first download into a timeout.
beforeAll(() => import('./LeafletCanvas.tsx'), 30_000);
beforeEach(resetDataLayer);

describe('TripMap with Leaflet', () => {
  it('makes one map, one marker per stop, and takes both away again', async () => {
    const errors = vi.spyOn(console, 'error');
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
    useTripsStore.getState().createTrip(sampleItinerary());
    useUiStore.getState().resetForTrip('trip-florence');
    const Wrapper = createQueryWrapper();
    const view = render(
      <StrictMode>
        <Wrapper>
          <TripMap tripId="trip-florence" />
        </Wrapper>
      </StrictMode>,
    );

    const uffizi = await screen.findByRole('button', { name: 'Day 1, stop 3: Uffizi' });
    expect(view.container.querySelectorAll('.leaflet-container')).toHaveLength(1);
    expect(view.container.querySelectorAll('.trip-pin')).toHaveLength(5);
    expect(view.container.querySelectorAll('.leaflet-control-zoom')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'OpenStreetMap' })).toHaveAttribute(
      'href',
      'https://www.openstreetmap.org/copyright',
    );

    expect(screen.getByRole('group', { name: /^Trip map:/ })).toHaveAttribute('tabindex', '0');

    // Leaflet itself does not turn Enter into a click on a marker.
    act(() => uffizi.focus());
    await userEvent.keyboard('{Enter}');
    expect(useUiStore.getState().selectedActivityId).toBe('uffizi');

    act(() => useUiStore.getState().selectDay(2));
    await waitFor(() => expect(view.container.querySelectorAll('.trip-pin[aria-label]')).toHaveLength(2));
    expect(view.container.querySelectorAll('.trip-pin')).toHaveLength(5);

    view.unmount();
    expect(document.querySelector('.leaflet-container')).toBeNull();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
