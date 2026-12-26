/** Where the billing terms require it, Google's details are drawn by Google's component alone. */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import type { PlaceSummary } from '../../../shared/schemas.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore, type DetailsTarget } from '../../lib/stores/ui.ts';
import { stopFromPlace } from '../../lib/trip/stopFromPlace.ts';
import {
  createQueryWrapper,
  placeDetails,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
  type ConfigVariant,
} from '../../test/msw/server.ts';
import { PlaceCard, PlaceDetailsPanel } from './index.ts';

const google = vi.hoisted(() => ({ keys: [] as string[], status: 'LOADED' }));

vi.mock('@vis.gl/react-google-maps', () => ({
  APIProvider: ({ apiKey, children }: { apiKey: string; children: ReactNode }) => {
    google.keys.push(apiKey);
    return children;
  },
  useMapsLibrary: () => ({}),
  useApiLoadingStatus: () => google.status,
}));

const server = setupMswServer(
  http.post(url(API_PATHS.tripsVerify), () => new HttpResponse(null, { status: 503 })),
);

const detailsAsked: string[] = [];

beforeEach(() => {
  resetDataLayer();
  google.keys.length = 0;
  google.status = 'LOADED';
  detailsAsked.length = 0;
});

/** Things only Google's component may show. */
const THEIRS = {
  name: 'GOOGLE NAME',
  address: 'GOOGLE ADDRESS 1',
  primaryTypeLabel: 'GOOGLE TYPE',
  rating: 4.9,
  userRatingCount: 987,
  priceLevel: 3,
  openNow: true,
  blurb: 'GOOGLE BLURB',
  photo: { url: '/api/places/photo?ref=theirs', attributions: [{ name: 'GOOGLE AUTHOR' }] },
} satisfies Partial<PlaceSummary>;

const theirPlace: PlaceSummary = {
  ...THEIRS,
  provider: 'google',
  id: 'ChIJtheirs',
  name: 'Coffee, result 1',
};

function configure(variant: ConfigVariant) {
  server.use(
    http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig(variant))),
    http.get(url(API_PATHS.placesDetails), ({ request }) => {
      detailsAsked.push(request.url);
      return HttpResponse.json({
        place: placeDetails({ ...THEIRS, provider: 'google', id: 'ChIJstop' }),
      });
    }),
  );
}

function openPanel(target: DetailsTarget) {
  const itinerary = sampleItinerary();
  itinerary.days[0]!.activities[0]!.place = { provider: 'google', id: 'ChIJstop' };
  useTripsStore.getState().createTrip(itinerary);
  useUiStore.getState().openDetails(target);
  render(<PlaceDetailsPanel tripId={itinerary.id} />, { wrapper: createQueryWrapper() });
}

const element = (tag = 'gmp-place-details') => document.querySelector(tag);
const appears = async (tag?: string) => {
  await waitFor(() => expect(element(tag)).not.toBeNull());
  return element(tag) as HTMLElement;
};

/** Nothing of Google's in our own markup. */
function expectNothingOfTheirs() {
  const ours = document.body.innerHTML;
  for (const theirs of ['GOOGLE NAME', 'GOOGLE ADDRESS', 'GOOGLE TYPE', 'GOOGLE BLURB', 'GOOGLE AUTHOR']) {
    expect(ours).not.toContain(theirs);
  }
  expect(ours).not.toMatch(/Rated 4\.9|987|ref=theirs|Open now|Expensive/);
}

describe('strict billing terms', () => {
  beforeEach(() => configure('googleStrict'));

  it('hands the place id and browser key to Google’s component, and fetches no details itself', async () => {
    openPanel({ activityId: 'duomo' });
    const details = await appears();
    expect(google.keys).toContain('browser-key');
    expect(details.querySelector('gmp-place-details-place-request')).toHaveAttribute('place', 'ChIJstop');
    expect(details.querySelector('gmp-place-all-content')).not.toBeNull();
    expect(detailsAsked).toEqual([]);
    // our own trip context stays around it
    expect(screen.getByRole('region', { name: 'In your plan' })).toHaveTextContent('09:00–10:00');
    expect(screen.getByRole('link', { name: /^Directions/ })).toHaveAttribute(
      'href',
      expect.stringContaining('destination_place_id=ChIJstop'),
    );
    expectNothingOfTheirs();
  });

  it('waits for the component, then lets it take over', async () => {
    openPanel({ activityId: 'duomo' });
    const details = await appears();
    expect(screen.getByText('Loading details from Google')).toBeInTheDocument();
    act(() => void details.dispatchEvent(new Event('gmp-load')));
    expect(screen.queryByText('Loading details from Google')).not.toBeInTheDocument();
  });

  it('offers Google Maps when the component reports an error', async () => {
    openPanel({ activityId: 'duomo' });
    const details = await appears();
    act(() => void details.dispatchEvent(new Event('gmp-error')));
    expect(screen.getByText("Google's place details did not load")).toBeVisible();
    expect(screen.getByRole('link', { name: /See this place on Google Maps/ })).toHaveAttribute(
      'href',
      expect.stringContaining('query_place_id=ChIJstop'),
    );
  });

  it('offers Google Maps when Google refuses the key', async () => {
    google.status = 'AUTH_FAILURE';
    openPanel({ activityId: 'duomo' });
    expect(await screen.findByRole('link', { name: /See this place on Google Maps/ })).toBeVisible();
  });

  it('gives up waiting after a while', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openPanel({ activityId: 'duomo' });
    await appears();
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(screen.getByRole('link', { name: /See this place on Google Maps/ })).toBeVisible();
    vi.useRealTimers();
  });

  it('shows only our label on a card, whatever else came with the place', async () => {
    const { rerender } = render(<PlaceCard place={theirPlace} compact />, { wrapper: createQueryWrapper() });
    // already before the server has said which terms apply
    expectNothingOfTheirs();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getByRole('article', { name: 'Coffee, result 1' })).toHaveTextContent(
      /^Coffee, result 1Google Maps$/,
    );
    expect(element('gmp-place-details-compact')).toBeNull();
    expectNothingOfTheirs();

    rerender(<PlaceCard place={theirPlace} compact googleDetails />);
    const details = await appears('gmp-place-details-compact');
    expect(details.querySelector('gmp-place-details-place-request')).toHaveAttribute('place', 'ChIJtheirs');
    expectNothingOfTheirs();
  });

  it('adds a place to the plan under our own words only', async () => {
    const place = { provider: 'google', id: 'ChIJnew' } as const;
    const stop = stopFromPlace({ ...place, name: 'coffee' }, { searched: 'coffee' });
    openPanel({ place, name: 'Coffee, result 1', stop });
    await appears();
    await userEvent.click(screen.getByRole('button', { name: 'Add to day' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Day 2/ }));
    const added = useTripsStore
      .getState()
      .trips['trip-florence']?.days[1]?.activities.find((a) => a.place?.id === 'ChIJnew');
    expect(added?.title).toBe('Coffee');
    expect(added?.location).toBe('');
    expect(detailsAsked).toEqual([]);
  });
});

describe('global billing terms', () => {
  it('draws our own card from the API, naming Google', async () => {
    configure('googleGlobal');
    openPanel({ activityId: 'duomo' });
    expect(await screen.findByText('GOOGLE ADDRESS 1')).toBeVisible();
    expect(screen.getByText(/Google Maps · Checked/)).toBeVisible();
    expect(element()).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  });
});
