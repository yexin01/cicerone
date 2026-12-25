import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { decodeSharePayload } from '../../../shared/share.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
} from '../../test/msw/server.ts';
import { calendarFile, fileName, shareLink, tripFile } from './files.ts';
import { SharedTripPage } from './index.ts';

setupMswServer();
beforeEach(() => {
  resetDataLayer();
  window.history.replaceState({}, '', '/');
});

const googleTrip = () => {
  const trip = sampleItinerary();
  const first = trip.days[0]?.activities[0];
  if (first) first.place = { provider: 'google', id: 'ChIJ1', name: 'Name from Google' };
  return trip;
};
const decode = (link: string | null) => decodeSharePayload(link?.split('#')[1] ?? '');

describe('what leaves the app', () => {
  it('keeps where the party stays out of a link unless asked', () => {
    const hidden = decode(shareLink(sampleItinerary(), {}, 'https://app.example'));
    expect(hidden?.days).toHaveLength(2);
    expect(JSON.stringify(hidden)).not.toContain('Hotel Arno');
    const shown = decode(shareLink(sampleItinerary(), { includeLogistics: true }, 'https://app.example'));
    expect(shown?.logistics.accommodation.name).toBe('Hotel Arno');
  });

  it('never carries Google content in a calendar or a link', () => {
    const trip = googleTrip();
    expect(calendarFile(trip)).toContain('SUMMARY:Duomo');
    expect(calendarFile(trip)).not.toContain('Name from Google');
    expect(calendarFile(trip)).not.toContain('43.7731');
    expect(JSON.stringify(decode(shareLink(trip, {}, 'https://app.example')))).not.toContain('43.7731');
    expect(tripFile(trip)).not.toContain('Name from Google');
  });

  it('names files after the trip', () => {
    expect(fileName(sampleItinerary({ title: 'Été à Zürich: 3 days!' }), 'ics')).toBe(
      'ete-a-zurich-3-days.ics',
    );
    expect(fileName(sampleItinerary({ title: '東京' }), 'json')).toBe('東京.json');
  });
});

describe('SharedTripPage', () => {
  const openLink = () => {
    const link = shareLink(sampleItinerary(), {}, window.location.origin) ?? '';
    window.history.replaceState({}, '', link.slice(window.location.origin.length));
    return render(<SharedTripPage />, { wrapper: createQueryWrapper() });
  };

  it('shows the trip read-only and saves a copy only when asked', async () => {
    openLink();
    expect(await screen.findByRole('heading', { level: 1, name: 'Two days in Florence' })).toBeVisible();
    expect(screen.getByRole('listitem', { name: 'Duomo' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument();
    expect(useTripsStore.getState().order).toEqual([]);
    expect(JSON.stringify(localStorage)).not.toContain('Duomo');

    await userEvent.click(screen.getByRole('button', { name: 'Save a copy to my trips' }));
    const [saved] = useTripsStore.getState().order;
    expect(saved).toBeDefined();
    expect(window.location.pathname).toBe(`/trip/${saved}`);
  });

  it('says so when the link is broken', async () => {
    window.history.replaceState({}, '', '/s#1.not-a-trip');
    render(<SharedTripPage />, { wrapper: createQueryWrapper() });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'This link does not open a trip' }),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /Save a copy/ })).not.toBeInTheDocument();
  });
});
