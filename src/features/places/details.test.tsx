import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import type { Itinerary, OpeningHours, PlaceDetails } from '../../../shared/schemas.ts';
import { Toaster } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore, type DetailsTarget } from '../../lib/stores/ui.ts';
import {
  createQueryWrapper,
  placeDetails,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { PlaceDetailsPanel } from './index.ts';

const server = setupMswServer(
  // keeps a re-check of the trip, which an edit starts, from changing what is under test
  http.post(url(API_PATHS.tripsVerify), () => new HttpResponse(null, { status: 503 })),
);
beforeEach(() => {
  resetDataLayer();
  vi.useRealTimers();
});

/** Monday 2026-05-04 and Tuesday, the two days of the sample trip. */
const HOURS: OpeningHours = {
  periods: [
    { open: { day: 1, hour: 10, minute: 0 }, close: { day: 1, hour: 18, minute: 0 } },
    { open: { day: 2, hour: 8, minute: 0 }, close: { day: 2, hour: 12, minute: 0 } },
  ],
};

/** The Duomo of the sample trip, tied to a place. */
function trip(change: (itinerary: Itinerary) => void = () => {}): Itinerary {
  const itinerary = sampleItinerary();
  const duomo = itinerary.days[0]!.activities[0]!;
  duomo.place = { provider: 'osm', id: 'osm:way/1' };
  duomo.verification = 'verified';
  change(itinerary);
  return itinerary;
}

function details(overrides: Partial<PlaceDetails> = {}) {
  const asked: URLSearchParams[] = [];
  server.use(
    http.get(url(API_PATHS.placesDetails), ({ request }) => {
      asked.push(new URL(request.url).searchParams);
      return HttpResponse.json({ place: placeDetails({ id: 'osm:way/1', name: 'Duomo', ...overrides }) });
    }),
  );
  return asked;
}

function open(target: DetailsTarget = { activityId: 'duomo' }, itinerary = trip()) {
  useTripsStore.getState().createTrip(itinerary);
  useUiStore.getState().openDetails(target);
  render(
    <>
      <PlaceDetailsPanel tripId={itinerary.id} />
      <Toaster />
    </>,
    { wrapper: createQueryWrapper() },
  );
}

const stop = (id: string) =>
  useTripsStore
    .getState()
    .trips['trip-florence']?.days.flatMap((d) => d.activities)
    .find((a) => a.id === id);

const dialog = () => screen.getByRole('dialog');
const plan = () => screen.getByRole('region', { name: 'In your plan' });

describe('details of a stop', () => {
  it('shows the hours of the planned day and whether the visit fits them', async () => {
    const asked = details({ openingHours: HOURS });
    open();
    expect(await screen.findByText('10:00-18:00')).toBeVisible();
    expect(screen.getByText(/Mon, May 4:/)).toBeVisible();
    expect(within(plan()).getByText('Closed at 09:00, opens 10:00')).toBeVisible();
    expect(plan()).toHaveTextContent('09:00–10:00');
    expect(asked[0]?.get('forDate')).toBe('2026-05-04');
  });

  it('warns when the place closes during the visit', async () => {
    details({ openingHours: HOURS });
    open(
      { activityId: 'boboli' },
      trip((t) => {
        const boboli = t.days[1]!.activities[0]!;
        boboli.place = { provider: 'osm', id: 'osm:way/1' };
        boboli.time = '11:30';
      }),
    );
    expect(await within(dialog()).findByText('Closes 12:00, during your visit')).toBeVisible();
  });

  it('reads a night out past midnight against the evening it belongs to', async () => {
    details({
      openingHours: {
        periods: [{ open: { day: 1, hour: 18, minute: 0 }, close: { day: 2, hour: 2, minute: 0 } }],
      },
    });
    open(
      { activityId: 'late' },
      trip((t) => {
        t.days[0]!.activities.push(
          { ...t.days[0]!.activities[2]!, id: 'dinner', time: '21:00', durationMinutes: 120, type: 'food' },
          {
            ...t.days[0]!.activities[0]!,
            id: 'late',
            title: 'Night bar',
            time: '00:30',
            durationMinutes: 60,
            type: 'nightlife',
          },
        );
      }),
    );
    expect(await within(dialog()).findByText('Open for your visit')).toBeVisible();
    expect(plan()).toHaveTextContent('00:30–01:30 (after midnight)');
  });

  it('shows contact details, access notes, the article and where it all comes from', async () => {
    details({
      address: 'Piazza del Duomo',
      phone: '+39 055 230 2885',
      websiteUri: 'https://duomo.example',
      accessibility: { wheelchairAccessibleEntrance: true, wheelchairAccessibleRestroom: false },
      wikipediaUrl: 'https://en.wikipedia.org/wiki/Florence_Cathedral',
      blurb: 'The cathedral of Florence.',
      attributions: ['Text from Wikipedia, CC BY-SA 4.0'],
      reviewSummary: 'Visitors love the dome.',
      reviewSummaryFlagUri: 'https://example.com/flag',
    });
    open();
    expect(await screen.findByText('Piazza del Duomo')).toBeVisible();
    expect(screen.getByRole('link', { name: /^\+39 055 230 2885/ })).toHaveAttribute(
      'href',
      'tel:+390552302885',
    );
    expect(screen.getByRole('link', { name: /Website/ })).toHaveAttribute('href', 'https://duomo.example/');
    expect(screen.getByText(/Wheelchair accessible entrance/)).toBeVisible();
    expect(screen.getByText('The cathedral of Florence.')).toBeVisible();
    expect(screen.getByRole('link', { name: /Read more on Wikipedia/ })).toHaveAttribute(
      'href',
      'https://en.wikipedia.org/wiki/Florence_Cathedral',
    );
    expect(screen.getByText(/Text from Wikipedia, CC BY-SA 4.0/)).toBeVisible();
    expect(screen.getByText(/Checked just now/)).toBeVisible();
    expect(screen.getByText(/Generated from reviews/)).toBeVisible();
    expect(screen.getByRole('link', { name: /Report/ })).toHaveAttribute('href', 'https://example.com/flag');
  });

  it('shows no rating, price or hours that were not sent', async () => {
    details({ primaryTypeLabel: 'Cathedral' });
    open();
    expect(await screen.findByText('Cathedral')).toBeVisible();
    expect(screen.getByText('Opening hours unknown')).toBeVisible();
    expect(screen.queryByText(/out of 5/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Inexpensive|Moderate|Expensive|Free/)).not.toBeInTheDocument();
  });

  it('links to Google Maps and to directions', async () => {
    details();
    open();
    await screen.findByText(/Checked/);
    expect(screen.getByRole('link', { name: /^Directions/ })).toHaveAttribute(
      'href',
      expect.stringContaining('https://www.google.com/maps/dir/'),
    );
    expect(screen.getByRole('link', { name: /^Open in Google Maps/ })).toHaveAttribute(
      'href',
      // The very spot: a name alone may be found in any city.
      'https://www.google.com/maps/search/?api=1&query=43.7731%2C11.256',
    );
  });

  it('keeps the plan and the actions when the details cannot be loaded, and retries', async () => {
    let fail = true;
    server.use(
      http.get(url(API_PATHS.placesDetails), () =>
        fail
          ? HttpResponse.json({ error: { code: 'upstream_error', message: 'Down.' } }, { status: 502 })
          : HttpResponse.json({ place: placeDetails({ address: 'Back again' }) }),
      ),
    );
    open();
    expect(await screen.findByText('Details unavailable')).toBeVisible();
    expect(plan()).toBeVisible();
    expect(screen.getByRole('link', { name: /^Directions/ })).toBeVisible();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByText('Back again')).toBeVisible();
  });

  it('can be closed with the keyboard', async () => {
    details();
    open();
    await screen.findByText(/Checked/);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(useUiStore.getState().detailsTarget).toBeNull());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('moves the stop to another day, and can undo that', async () => {
    details();
    open();
    await userEvent.click(screen.getByRole('button', { name: 'Move to day 2' }));
    const day2 = () => useTripsStore.getState().trips['trip-florence']?.days[1]?.activities.map((a) => a.id);
    expect(day2()).toContain('duomo');
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(day2()).not.toContain('duomo');
  });
});

describe('a stop that was not matched to a place', () => {
  const unverified = () =>
    trip((t) => {
      const duomo = t.days[0]!.activities[0]!;
      delete duomo.place;
      duomo.verification = 'unverified';
    });

  it('says so, and ties the stop to the place the traveler picks', async () => {
    server.use(
      http.get(url(API_PATHS.placesAutocomplete), () =>
        HttpResponse.json({
          provider: 'osm',
          suggestions: [
            {
              provider: 'osm',
              placeId: 'osm:way/7',
              primaryText: 'Cattedrale di Santa Maria',
              secondaryText: 'Piazza del Duomo, Florence, Italy',
              location: { lat: 43.7732, lng: 11.2561 },
            },
          ],
        }),
      ),
    );
    open({ activityId: 'duomo' }, unverified());
    expect(screen.getByText('We could not match this to a real place')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Find the right place' }));
    const box = screen.getByRole('combobox', { name: 'Search for the place' });
    expect(box).toHaveValue('Duomo');
    expect(box).toHaveFocus();
    await userEvent.click(await screen.findByRole('option', { name: /^Cattedrale/ }));

    expect(stop('duomo')).toMatchObject({
      title: 'Duomo',
      place: { provider: 'osm', id: 'osm:way/7', name: 'Cattedrale di Santa Maria' },
      location: 'Piazza del Duomo, Florence, Italy',
      coordinates: { lat: 43.7732, lng: 11.2561 },
      verification: 'verified',
    });
    expect(screen.queryByText('We could not match this to a real place')).not.toBeInTheDocument();
    await waitFor(() => expect(plan()).toHaveFocus());
  });

  it('never keeps a Google name for the place it picks', async () => {
    server.use(
      http.get(url(API_PATHS.placesAutocomplete), () =>
        HttpResponse.json({
          provider: 'google',
          suggestions: [{ provider: 'google', placeId: 'ChIJx', primaryText: 'Google Given Name' }],
        }),
      ),
      http.get(url(API_PATHS.placesDetails), () =>
        HttpResponse.json({
          place: placeDetails({ provider: 'google', id: 'ChIJx', location: { lat: 43.7, lng: 11.2 } }),
        }),
      ),
    );
    open({ activityId: 'duomo' }, unverified());
    await userEvent.click(screen.getByRole('button', { name: 'Find the right place' }));
    await userEvent.click(await screen.findByRole('option', { name: /^Google Given Name/ }));
    await waitFor(() => expect(stop('duomo')?.place).toEqual({ provider: 'google', id: 'ChIJx' }));
    // no address either, rather than that of whatever the stop was before
    expect(stop('duomo')).toMatchObject({ title: 'Duomo', location: '' });
    expect(JSON.stringify(localStorage)).not.toContain('Google Given Name');
  });

  it('asks for no place where none is expected', () => {
    open(
      { activityId: 'duomo' },
      trip((t) => {
        const duomo = t.days[0]!.activities[0]!;
        delete duomo.place;
        delete duomo.verification;
        duomo.type = 'blocked';
      }),
    );
    expect(screen.queryByText('We could not match this to a real place')).not.toBeInTheDocument();
  });

  it('stops doubting a match once the traveler has picked it, though it was right all along', async () => {
    details();
    const doubtful = trip((t) => {
      t.days[0]!.activities[0]!.verification = 'ambiguous';
    });
    const { place, coordinates, location } = doubtful.days[0]!.activities[0]!;
    server.use(
      http.get(url(API_PATHS.placesAutocomplete), () =>
        HttpResponse.json({
          provider: place!.provider,
          suggestions: [
            {
              provider: place!.provider,
              placeId: place!.id,
              primaryText: place!.name ?? 'Duomo',
              secondaryText: location,
              location: coordinates,
            },
          ],
        }),
      ),
    );
    open({ activityId: 'duomo' }, doubtful);
    expect(screen.getByText('This may not be the right place')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Pick the right place' }));
    await userEvent.click(await screen.findByRole('option'));

    expect(stop('duomo')).toMatchObject({ verification: 'verified', place: { id: place!.id } });
    expect(screen.queryByText('This may not be the right place')).not.toBeInTheDocument();
    expect(screen.queryByText('That change could not be made')).not.toBeInTheDocument();
  });
});

describe('a place that is not in the plan yet', () => {
  it('can be added to a day, where it fits best', async () => {
    details({ name: 'Gelato Lab', primaryTypeLabel: 'Ice cream shop' });
    open({ place: { provider: 'osm', id: 'osm:way/1' }, name: 'Gelato Lab' });
    await screen.findByText('Ice cream shop');
    await userEvent.click(screen.getByRole('button', { name: 'Add to day' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Day 2/ }));
    const added = useTripsStore.getState().trips['trip-florence']?.days[1]?.activities;
    expect(added?.map((a) => a.title)).toContain('Gelato Lab');
    expect(screen.getByText('Added to day 2')).toBeInTheDocument();
  });

  it('is added as the card it was opened from would add it', async () => {
    details({ name: 'Da Enzo', primaryTypeLabel: 'Restaurant' });
    const place = { provider: 'osm', id: 'osm:way/1' } as const;
    const stop = { title: 'Da Enzo', type: 'food', time: '19:30', durationMinutes: 90, place } as const;
    open({ place, name: 'Da Enzo', stop });
    await screen.findByText('Restaurant');
    await userEvent.click(screen.getByRole('button', { name: 'Add to day' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Day 2/ }));
    const added = useTripsStore.getState().trips['trip-florence']?.days[1]?.activities;
    expect(added?.find((a) => a.title === 'Da Enzo')).toMatchObject({ time: '19:30', durationMinutes: 90 });
  });

  it('is added once to the only day of a trip, also with a double click', async () => {
    details({ name: 'Gelato Lab', primaryTypeLabel: 'Ice cream shop' });
    open(
      { place: { provider: 'osm', id: 'osm:way/1' }, name: 'Gelato Lab' },
      trip((t) => {
        t.days.splice(1);
      }),
    );
    await screen.findByText('Ice cream shop');
    await userEvent.dblClick(screen.getByRole('button', { name: 'Add to day 1' }));
    const planned = useTripsStore.getState().trips['trip-florence']?.days[0]?.activities;
    expect(planned?.filter((a) => a.title === 'Gelato Lab')).toHaveLength(1);
  });

  it('gets a plain title of our own when its name is Google’s', async () => {
    details({ provider: 'google', id: 'ChIJx', name: 'Google Given Name', primaryTypeLabel: 'Coffee shop' });
    open({ place: { provider: 'google', id: 'ChIJx' }, name: 'Google Given Name' });
    await screen.findByText('Coffee shop');
    await userEvent.click(screen.getByRole('button', { name: 'Add to day' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Day 2/ }));
    const added = useTripsStore
      .getState()
      .trips['trip-florence']?.days[1]?.activities.find((a) => a.place?.id === 'ChIJx');
    expect(added?.title).toBe('Food stop');
    expect(JSON.stringify(localStorage)).not.toContain('Google Given Name');
  });

  it('says when it is already in the plan', async () => {
    details();
    open({ place: { provider: 'osm', id: 'osm:way/1' }, name: 'Duomo' });
    expect(await screen.findByText('In your plan: day 1')).toBeVisible();
  });
});
