import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import { haversineMeters } from '../../../shared/engine/geo.ts';
import { createDefaultProfile } from '../../../shared/profile.ts';
import type { Itinerary, PlaceSummary } from '../../../shared/schemas.ts';
import { Toaster } from '../../components/ui/index.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import {
  createQueryWrapper,
  placeSummary,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { NearbySearchPanel } from './index.ts';
import { anchorsOf, rankNearby } from './nearby.ts';

const server = setupMswServer(
  http.post(url(API_PATHS.tripsVerify), () => new HttpResponse(null, { status: 503 })),
);
beforeEach(resetDataLayer);

/** Searches the panel sent, answered with `places`. */
function searches(places: PlaceSummary[] = [placeSummary()], provider = 'osm') {
  const asked: Record<string, string>[] = [];
  server.use(
    http.get(url(API_PATHS.placesSearch), ({ request }) => {
      asked.push(Object.fromEntries(new URL(request.url).searchParams));
      return HttpResponse.json({ places, provider });
    }),
  );
  return asked;
}

function open(itinerary: Itinerary = sampleItinerary()) {
  useTripsStore.getState().createTrip(itinerary);
  useUiStore.getState().select('duomo', { dayNumber: 1 });
  useUiStore.getState().openPanel('places');
  return render(
    <>
      <NearbySearchPanel tripId={itinerary.id} />
      <Toaster />
    </>,
    { wrapper: createQueryWrapper() },
  );
}

const chip = (name: string) =>
  within(screen.getByRole('group', { name: 'Quick searches' })).getByRole('button', { name });
const results = () => screen.findByRole('list', { name: 'Search results' });
const activities = () =>
  useTripsStore.getState().trips['trip-florence']?.days[0]?.activities.map((a) => a.title);

const [duomo, lunch, uffizi] = sampleItinerary().days[0]!.activities;

describe('nearby search', () => {
  it('asks nothing while the traveler types, and searches around the selected stop on submit', async () => {
    const asked = searches();
    open();
    const box = screen.getByRole('textbox', { name: 'Search nearby' });
    await userEvent.type(box, 'ramen');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(asked).toEqual([]);
    await userEvent.keyboard('{Enter}');
    await results();
    expect(asked).toEqual([
      {
        q: 'ramen',
        lat: String(duomo!.coordinates!.lat),
        lng: String(duomo!.coordinates!.lng),
        radius: '1500',
        limit: '8',
      },
    ]);
    expect(screen.getByRole('status', { name: '' })).toBeInTheDocument();
  });

  it('turns a quick search into a typed one, and can ask for open places only', async () => {
    const asked = searches();
    open();
    await userEvent.click(chip('Coffee'));
    await results();
    expect(asked.at(-1)).toMatchObject({ q: 'coffee', type: 'cafe', radius: '1500' });
    expect(chip('Coffee')).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('switch', { name: 'Open now only' }));
    await waitFor(() => expect(asked.at(-1)).toMatchObject({ openNow: 'true' }));
    expect(asked).toHaveLength(2);
  });

  it('searches between two stops, with a radius that fits the walk', async () => {
    const asked = searches();
    open();
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Search around' }),
      'Between Trattoria Mario and Uffizi',
    );
    await userEvent.click(chip('Lunch'));
    await results();
    const params = asked.at(-1)!;
    expect(Number(params.lat)).toBeCloseTo((lunch!.coordinates!.lat + uffizi!.coordinates!.lat) / 2, 4);
    expect(Number(params.lng)).toBeCloseTo((lunch!.coordinates!.lng + uffizi!.coordinates!.lng) / 2, 4);
    const half = haversineMeters(lunch!.coordinates!, uffizi!.coordinates!) / 2;
    expect(Number(params.radius)).toBeCloseTo(half + 250, -1);
  });

  it('can look further when nothing is found', async () => {
    const asked = searches([]);
    open();
    await userEvent.click(chip('Pharmacy'));
    await userEvent.click(await screen.findByRole('button', { name: 'Search a wider area' }));
    await waitFor(() => expect(asked.at(-1)).toMatchObject({ radius: '4500' }));
  });

  it('says why a search failed and offers to try again', async () => {
    server.use(
      http.get(url(API_PATHS.placesSearch), () =>
        HttpResponse.json({ error: { code: 'rate_limited', message: 'Slow down.' } }, { status: 429 }),
      ),
    );
    open();
    await userEvent.click(chip('Park'));
    expect(await screen.findByText('Slow down.')).toBeVisible();
    expect(screen.getByRole('button', { name: /try again|retry/i })).toBeVisible();
  });

  it('adds a result to the day where it fits, for as long as such a visit takes', async () => {
    const cafe = { name: 'Caffè Gilli', primaryType: 'cafe', primaryTypeLabel: 'Café' };
    searches([placeSummary({ ...cafe, location: { lat: 43.7715, lng: 11.2554 } })]);
    open();
    await userEvent.click(chip('Coffee'));
    await userEvent.dblClick(await screen.findByRole('button', { name: 'Add to day 1: Caffè Gilli' }));
    expect(activities()?.filter((title) => title === 'Caffè Gilli')).toHaveLength(1);
    const added = useTripsStore
      .getState()
      .trips['trip-florence']?.days[0]?.activities.find((a) => a.title === 'Caffè Gilli');
    expect(added).toMatchObject({ durationMinutes: 30, place: { provider: 'osm', id: 'osm:node/1' } });
    expect(screen.getByText('Added to day 1')).toBeInTheDocument();
    expect(screen.getByText('In your plan')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(activities()).not.toContain('Caffè Gilli');
  });

  it.each([
    ['Lunch', '12:30'],
    ['Dinner', '19:30'],
  ])('plans a place found with %s for %s, not for the first gap', async (words, time) => {
    const restaurant = { name: 'Da Enzo', primaryType: 'restaurant', types: ['restaurant'] };
    searches([placeSummary({ ...restaurant, location: { lat: 43.7715, lng: 11.2554 } })]);
    const trip = sampleItinerary();
    trip.days[0]!.activities = trip.days[0]!.activities.filter((a) => a.type !== 'food');
    open(trip);
    await userEvent.click(chip(words));
    await userEvent.click(await screen.findByRole('button', { name: 'Add to day 1: Da Enzo' }));
    const day = useTripsStore.getState().trips['trip-florence']?.days[0]?.activities;
    expect(day?.find((a) => a.title === 'Da Enzo')).toMatchObject({ type: 'food', time });
  });

  it('adds to another day when asked', async () => {
    searches();
    open();
    await userEvent.click(chip('Museum'));
    await results();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Add to' }), '2');
    await userEvent.click(screen.getByRole('button', { name: /^Add to day 2:/ }));
    const day2 = useTripsStore.getState().trips['trip-florence']?.days[1]?.activities;
    expect(day2?.map((a) => a.title)).toContain('Mercato Centrale');
  });

  it('keeps searching the same spot when another day is chosen to add to', async () => {
    const asked = searches();
    open();
    useUiStore.getState().select(null);
    await userEvent.click(chip('Coffee'));
    await results();
    const before = asked.length;
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Add to' }), '2');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked).toHaveLength(before);
    expect(screen.getByRole('button', { name: /^Add to day 2:/ })).toBeVisible();
  });

  it('keeps its results while they are added, though the middle of the day moves', async () => {
    const asked = searches();
    open();
    useUiStore.getState().select(null);
    await userEvent.click(chip('Coffee'));
    const button = await screen.findByRole('button', { name: /^Add to day 1:/ });
    await userEvent.click(button);
    expect(activities()).toContain('Mercato Centrale');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked).toHaveLength(1);
    expect(button).toHaveFocus();

    // The next search starts from where the day is now.
    await userEvent.click(chip('Park'));
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]!.lat).not.toBe(asked[0]!.lat);
  });

  it('stays between two stops after something was added between them', async () => {
    const asked = searches([placeSummary({ primaryType: 'cafe', primaryTypeLabel: 'Café' })]);
    open();
    const around = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Search around' });
    await userEvent.selectOptions(around(), 'Between Trattoria Mario and Uffizi');
    await userEvent.click(chip('Coffee'));
    await userEvent.click(await screen.findByRole('button', { name: /^Add to day 1:/ }));
    expect(activities()?.indexOf('Mercato Centrale')).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked).toHaveLength(1);
    expect(around().selectedOptions[0]).toHaveTextContent('Between Trattoria Mario and Uffizi');
  });

  it('opens the details of a result, which add what its card adds', async () => {
    searches([placeSummary({ name: 'Da Enzo', primaryType: 'restaurant', primaryTypeLabel: 'Restaurant' })]);
    open();
    await userEvent.click(chip('Dinner'));
    await userEvent.click(await screen.findByRole('button', { name: 'Details for Da Enzo' }));
    expect(useUiStore.getState().detailsTarget).toMatchObject({
      place: { provider: 'osm', id: 'osm:node/1' },
      name: 'Da Enzo',
      stop: { title: 'Da Enzo', type: 'food', time: '19:30', durationMinutes: 90 },
    });
  });

  it('pins the results while it is open and takes the pins away after', async () => {
    searches();
    const view = open();
    await userEvent.click(chip('Coffee'));
    await results();
    expect(useUiStore.getState().previewPlaces).toMatchObject({
      source: 'search',
      places: [{ id: 'osm:node/1' }],
    });
    useUiStore.getState().closePanel();
    await waitFor(() => expect(useUiStore.getState().previewPlaces).toBeNull());
    useUiStore.getState().openPanel('places');
    await waitFor(() => expect(useUiStore.getState().previewPlaces).not.toBeNull());
    view.unmount();
    expect(useUiStore.getState().previewPlaces).toBeNull();
  });

  it('leaves pins of others alone', async () => {
    searches();
    const view = open();
    useUiStore.getState().setPreviewPlaces({ source: 'chat', places: [placeSummary()] });
    view.unmount();
    expect(useUiStore.getState().previewPlaces?.source).toBe('chat');
  });

  it('offers nothing to add on a shared trip', async () => {
    searches();
    const id = useTripsStore.getState().openEphemeralTrip(sampleItinerary());
    useUiStore.getState().openPanel('places');
    render(<NearbySearchPanel tripId={id} />, { wrapper: createQueryWrapper() });
    await userEvent.click(chip('Coffee'));
    await results();
    expect(screen.queryByRole('button', { name: /^Add to day/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Details for/ })).toBeVisible();
  });

  it('labels results in our own words when only Google may describe them', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('googleStrict'))));
    searches(
      [placeSummary({ provider: 'google', id: 'ChIJa', name: 'coffee', address: undefined })],
      'google',
    );
    open();
    await userEvent.click(chip('Coffee'));
    await userEvent.click(await screen.findByRole('button', { name: 'Add to day 1: Coffee, result 1' }));
    expect(activities()).toContain('Coffee');
  });

  it('says that there is nothing to search around', () => {
    const bare = sampleItinerary({ center: undefined, logistics: { ...sampleItinerary().logistics } });
    for (const day of bare.days) for (const a of day.activities) delete a.coordinates;
    open(bare);
    expect(screen.getByText('Nothing to search around')).toBeVisible();
  });
});

describe('where to look and in which order', () => {
  it('starts from the selected stop, and offers the gaps of its day', () => {
    const labels = anchorsOf(sampleItinerary(), {
      selectedId: 'lunch',
      dayNumber: 1,
      here: { lat: 43.77, lng: 11.25 },
    }).map((a) => a.label);
    expect(labels).toEqual([
      'Near Trattoria Mario',
      'Around day 1',
      'Between Duomo and Trattoria Mario',
      'Between Trattoria Mario and Uffizi',
      'Center of Florence',
      'Around you',
    ]);
  });

  it('lets the traveler’s taste decide between places about as far', () => {
    const from = { lat: 0, lng: 0 };
    const at = (id: string, meters: number, types: string[]) =>
      placeSummary({ id, types, primaryTypeLabel: undefined, location: { lat: meters / 111_195, lng: 0 } });
    const profile = { ...createDefaultProfile(), interests: ['art' as const] };
    const galleries = [at('far-gallery', 900, ['art_gallery']), at('gallery', 120, ['art_gallery'])];
    const ranked = rankNearby([...galleries, at('shop', 50, ['store'])], from, 'sights', profile);
    expect(ranked.map((r) => [r.place.id, r.suits])).toEqual([
      ['gallery', true],
      ['shop', false],
      ['far-gallery', true],
    ]);
    // Nothing but galleries: to say so of each would tell none apart.
    expect(rankNearby(galleries, from, 'sights', profile).some((r) => r.suits)).toBe(false);
  });
});
