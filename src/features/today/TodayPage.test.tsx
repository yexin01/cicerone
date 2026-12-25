import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { resetDataLayer, sampleItinerary } from '../../test/msw/server.ts';
import { TodayPage } from './index.ts';

beforeEach(() => {
  resetDataLayer();
  useTripsStore.getState().createTrip(sampleItinerary());
});
afterEach(() => vi.useRealTimers());

const at = (instant: string) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(instant));
  render(<TodayPage tripId="trip-florence" />);
};

describe('TodayPage', () => {
  it('shows what is on now and next, by the destination’s clock', () => {
    at('2026-05-04T07:30:00Z'); // 09:30 in Florence
    expect(within(screen.getByRole('region', { name: 'Now' })).getByText('Duomo')).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'Next' })).getByText('Trattoria Mario')).toBeVisible();
  });

  it('counts down before the trip', () => {
    at('2026-05-01T12:00:00Z');
    expect(screen.getByText('Your trip starts in 3 days')).toBeVisible();
  });
});
