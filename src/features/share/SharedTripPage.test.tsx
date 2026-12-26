import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import { encodeSharePayload, MAX_SHARE_PAYLOAD_LENGTH } from '../../../shared/share.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import {
  createQueryWrapper,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { SharedTripPage } from './index.ts';
import { registerShareBackend, type ShareBackend } from './shareBackend.ts';

// The map is its own feature, with its own tests; jsdom cannot draw it.
vi.mock('../map/index.ts', () => ({ TripMap: () => <p>Map</p> }));

const server = setupMswServer();
let unregister = () => {};

beforeEach(() => {
  resetDataLayer();
  window.history.replaceState({}, '', '/');
});
afterEach(() => {
  unregister();
  unregister = () => {};
});

const show = (element = <SharedTripPage />) => render(element, { wrapper: createQueryWrapper() });
const openLink = (payload = encodeSharePayload(sampleItinerary())) => {
  window.history.replaceState({}, '', `/s#${payload}`);
  return show();
};
const tripTitle = () => screen.findByRole('heading', { level: 1, name: 'Two days in Florence' });
const refused = () => screen.findByRole('heading', { level: 1, name: 'This link does not open a trip' });
const stored = () => JSON.stringify({ ...localStorage });
const trips = () => Object.values(useTripsStore.getState().trips);

describe('a trip inside the link', () => {
  it('is shown read-only, and kept nowhere', async () => {
    openLink();
    expect(await tripTitle()).toBeInTheDocument();
    expect(await screen.findByRole('list', { name: 'Day 1 stops' })).toHaveTextContent('Duomo');
    expect(screen.getByText('View only')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^(Edit|Remove|Lock|Drag|Move|Add) / }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(stored()).not.toContain('Duomo');
    const id = trips()[0]?.id ?? '';
    expect(useTripsStore.getState().meta[id]?.ephemeral).toBe(true);
  });

  it('tells the reader what the sender chose to include', async () => {
    const trip = sampleItinerary();
    const stop = trip.days[0]?.activities[0];
    if (stop) stop.userNotes = 'Bring a scarf';
    openLink(encodeSharePayload({ ...trip, totalBudget: 0 }));
    expect(await screen.findByText('The sender included booking details and notes.')).toBeInTheDocument();
  });

  it('saves a copy without touching a trip of the same id', async () => {
    const mine = sampleItinerary({ title: 'My own Florence' });
    const id = useTripsStore.getState().createTrip(mine);
    const user = userEvent.setup();
    openLink(encodeSharePayload({ ...sampleItinerary(), id }));
    await tripTitle();
    expect(useTripsStore.getState().trips[id]?.title).toBe('My own Florence');

    await user.click(screen.getByRole('button', { name: 'Save a copy to my trips' }));
    expect(window.location.pathname).toMatch(/^\/trip\/.+/);
    const copy = window.location.pathname.split('/')[2] ?? '';
    expect(copy).not.toBe(id);
    expect(useTripsStore.getState().trips[copy]?.title).toBe('Two days in Florence');
    expect(useTripsStore.getState().trips[id]?.title).toBe('My own Florence');
    await waitFor(() => expect(stored()).toContain(copy));
    expect(screen.getByRole('link', { name: 'Open your copy' })).toHaveAttribute('href', `/trip/${copy}`);
  });

  it('follows another link pasted into the same tab, but not a jump within the page', async () => {
    openLink();
    await tripTitle();
    act(() => {
      window.location.hash = 'main';
    });
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Two days in Florence');
    act(() => {
      window.location.hash = encodeSharePayload(sampleItinerary({ id: 'other', title: 'Another one' }));
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Another one' })).toBeInTheDocument();
  });

  it.each([
    ['cut short', () => encodeSharePayload(sampleItinerary()).slice(0, 60), 'incomplete or damaged'],
    ['tampered with', () => `c1.${encodeSharePayload(sampleItinerary()).slice(30)}`, 'incomplete or damaged'],
    ['too large', () => `c1.${'a'.repeat(MAX_SHARE_PAYLOAD_LENGTH)}`, 'too large to open'],
  ])('refuses a link that is %s, and opens nothing', async (_, make, why) => {
    openLink(make());
    expect(await refused()).toBeInTheDocument();
    expect(screen.getByText(new RegExp(why))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Plan a trip of your own' })).toHaveAttribute('href', '/plan');
    expect(trips()).toHaveLength(0);
  });
});

describe('a trip behind a short link', () => {
  const backend = (get: ShareBackend['get']) => {
    unregister = registerShareBackend({
      get,
      create: async () => ({ token: '', url: '' }),
      revoke: async () => {},
    });
  };
  beforeEach(() => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('googleGlobal'))));
  });

  it('is looked up, checked and shown', async () => {
    const get = vi.fn<ShareBackend['get']>(async () => sampleItinerary());
    backend(get);
    show(<SharedTripPage token="tok-1" />);
    expect(await tripTitle()).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('tok-1');
    expect(screen.getByText(/until the sender turns it off/)).toBeInTheDocument();
  });

  it('waits for the accounts feature to be ready', async () => {
    show(<SharedTripPage token="tok-1" />);
    expect(screen.getByText('Opening the shared trip')).toBeInTheDocument();
    await act(() => new Promise((done) => setTimeout(done, 20)));
    act(() => backend(async () => sampleItinerary()));
    expect(await tripTitle()).toBeInTheDocument();
  });

  it('says when it was switched off', async () => {
    backend(async () => null);
    show(<SharedTripPage token="tok-1" />);
    expect(await refused()).toBeInTheDocument();
    expect(screen.getByText(/switched off, or never existed/)).toBeInTheDocument();
  });

  it('does not trust what the server stored', async () => {
    backend(async () => ({ days: 'no' }) as never);
    show(<SharedTripPage token="tok-1" />);
    expect(await refused()).toBeInTheDocument();
    expect(trips()).toHaveLength(0);
  });

  it('can be asked again after the server could not be reached', async () => {
    const get = vi.fn<ShareBackend['get']>().mockRejectedValueOnce(new Error('offline'));
    get.mockResolvedValue(sampleItinerary());
    backend(get);
    const user = userEvent.setup();
    show(<SharedTripPage token="tok-1" />);
    await user.click(await screen.findByRole('button', { name: /try again/i }));
    expect(await tripTitle()).toBeInTheDocument();
  });

  it('explains itself where there are no accounts at all', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
    show(<SharedTripPage token="tok-1" />);
    expect(await screen.findByText('Short links cannot be opened here')).toBeInTheDocument();
  });
});
