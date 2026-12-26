import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw/http';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import { resizeElement } from '../../components/ui/testing/environment.ts';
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
  type ConfigVariant,
} from '../../test/msw/server.ts';
import { forgetGoogleAuth } from './googleAuth.ts';
import { GOOGLE_LOAD_TIMEOUT_MS } from './GoogleCanvas.tsx';
import { TripMap } from './index.ts';
import { google, resetGoogle, setGoogleStatus } from './testing/fakeGoogle.tsx';
import { leaflet, theMap, type CameraCall } from './testing/fakeLeaflet.tsx';

vi.mock('react-leaflet', () => import('./testing/fakeLeaflet.tsx'));
vi.mock('@vis.gl/react-google-maps', () => import('./testing/fakeGoogle.tsx'));

const server = setupMswServer();
// Loaded ahead, so that a busy machine does not turn the first download into a timeout.
beforeAll(async () => {
  await import('./LeafletCanvas.tsx');
  await import('./GoogleCanvas.tsx');
}, 30_000);

beforeEach(() => {
  resetDataLayer();
  resetGoogle();
  forgetGoogleAuth();
});
afterEach(() => {
  vi.useRealTimers();
});

const TRIP = 'trip-florence';

function answerConfig(variant: ConfigVariant) {
  server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig(variant))));
}

function open(
  options: { trip?: Itinerary; readOnly?: boolean; config?: ConfigVariant } = {},
): ReturnType<typeof render> {
  answerConfig(options.config ?? 'demo');
  useTripsStore.getState().createTrip(options.trip ?? sampleItinerary());
  useUiStore.getState().resetForTrip(TRIP);
  return render(<TripMap tripId={TRIP} readOnly={options.readOnly ?? false} />, {
    wrapper: createQueryWrapper(),
  });
}

const pin = (name: string | RegExp) => screen.findByRole('button', { name });
const ui = () => useUiStore.getState();
const calls = <K extends CameraCall['kind']>(kind: K) =>
  theMap().calls.filter((call): call is Extract<CameraCall, { kind: K }> => call.kind === kind);
const card = (name: RegExp) => screen.getByRole('group', { name });
const face = (element: HTMLElement) => element.querySelector('.trip-pin-face');

describe('TripMap on OpenStreetMap', () => {
  it('draws the stops and legs, with the tiles and their credit, and fits them', async () => {
    open();
    await pin('Day 1, stop 1: Duomo');
    expect(screen.getAllByTestId('marker').map((m) => m.getAttribute('aria-label'))).toEqual([
      'Day 1, stop 1: Duomo',
      'Day 1, stop 2: Trattoria Mario',
      'Day 1, stop 3: Uffizi',
      'Day 2, stop 1: Boboli Gardens',
      'Day 2, stop 2: Gelateria',
    ]);
    const lines = screen.getAllByTestId('line');
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line.getAttribute('data-dash')).not.toBe('');
    expect(screen.getByText(/straight-line estimates, not routes/)).toBeVisible();
    expect(screen.getByTestId('tiles').getAttribute('data-attribution')).toMatch(
      /^© <a href="https:\/\/www\.openstreetmap\.org\/copyright".*>OpenStreetMap<\/a> contributors$/,
    );
    expect(screen.queryByTestId('google-map')).not.toBeInTheDocument();
    await waitFor(() => expect(calls('fit')).toHaveLength(1));
    // The first view appears without gliding.
    expect(calls('fit')[0]?.animate).toBe(false);
  });

  it('selects a stop from its pin, without moving a map that already shows it', async () => {
    open();
    const user = userEvent.setup();
    await user.click(await pin('Day 1, stop 3: Uffizi'));

    expect(ui().selectedActivityId).toBe('uffizi');
    expect(await pin('Day 1, stop 3: Uffizi')).toHaveAttribute('aria-current', 'true');
    const open_ = card(/Uffizi/);
    expect(open_).toHaveTextContent('Day 1 · Stop 3 · 14:30');
    expect(within(open_).getByRole('link', { name: /Directions/ })).toBeVisible();
    expect(calls('view')).toHaveLength(0);

    await user.click(within(open_).getByRole('button', { name: 'Details' }));
    expect(ui().detailsTarget).toMatchObject({ activityId: 'uffizi', name: 'Uffizi' });
  });

  it('follows the timeline: selecting and "show on map" move the camera', async () => {
    open();
    await pin('Day 1, stop 1: Duomo');

    act(() => ui().select('lunch', { dayNumber: null }));
    expect(card(/Trattoria Mario/)).toBeVisible();
    await waitFor(() => expect(calls('reveal')).toHaveLength(1));

    act(() => ui().focusOnMap('boboli'));
    await waitFor(() => expect(calls('view').at(-1)?.zoom).toBeGreaterThanOrEqual(15));
    // The card does not take focus away from whoever asked.
    expect(document.body).toHaveFocus();
  });

  it('highlights in both directions while pointing', async () => {
    open();
    const duomo = await pin('Day 1, stop 1: Duomo');
    fireEvent.mouseOver(duomo);
    expect(ui().hoveredActivityId).toBe('duomo');
    fireEvent.mouseOut(duomo);
    expect(ui().hoveredActivityId).toBeNull();

    act(() => ui().hover('lunch'));
    const lunch = await pin('Day 1, stop 2: Trattoria Mario');
    expect(face(lunch)).toHaveClass('is-hovered');
    expect(lunch).toHaveTextContent('Trattoria Mario');
  });

  it('works from the keyboard: Enter opens the card, Escape returns to the pin', async () => {
    open();
    const duomo = await pin('Day 1, stop 1: Duomo');
    act(() => duomo.focus());
    expect(ui().hoveredActivityId).toBe('duomo');

    await userEvent.keyboard('{Enter}');
    expect(ui().selectedActivityId).toBe('duomo');
    expect(card(/Duomo/)).toHaveFocus();

    await userEvent.keyboard('{Escape}');
    expect(ui().selectedActivityId).toBeNull();
    expect(screen.queryByRole('group', { name: /Duomo/ })).not.toBeInTheDocument();
    expect(await pin('Day 1, stop 1: Duomo')).toHaveFocus();
  });

  it('does not send the map back to a pin whose card was closed by pointer', async () => {
    open();
    const user = userEvent.setup();
    await user.click(await pin('Day 1, stop 1: Duomo'));
    await user.click(within(card(/Duomo/)).getByRole('button', { name: 'Close' }));
    expect(ui().selectedActivityId).toBeNull();
    expect(await pin('Day 1, stop 1: Duomo')).not.toHaveFocus();
  });

  it('shows the selected day and keeps the others as context', async () => {
    open();
    await pin('Day 1, stop 1: Duomo');
    act(() => ui().selectDay(2));

    await waitFor(() => expect(calls('fit')).toHaveLength(2));
    expect(screen.getAllByRole('button', { name: /^Day \d, stop/ }).map((p) => p.ariaLabel)).toEqual([
      'Day 2, stop 1: Boboli Gardens',
      'Day 2, stop 2: Gelateria',
    ]);
    expect(screen.getAllByTestId('marker')).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Fit day 2' })).toBeVisible();

    // "Show on map" for a stop of the other day brings that day back.
    act(() =>
      useUiStore.setState({
        selectedActivityId: 'uffizi',
        focusRequest: { activityId: 'uffizi', nonce: 99 },
      }),
    );
    await waitFor(() => expect(ui().selectedDayNumber).toBe(1));
  });

  it('leaves the view alone once the traveler has moved it', async () => {
    open();
    await pin('Day 1, stop 1: Duomo');
    await waitFor(() => expect(calls('fit')).toHaveLength(1));
    const host = screen.getByTestId('leaflet-map').parentElement!;
    // The first look measures the box itself: it may have changed shape since the map was made.
    expect(calls('resize')).toHaveLength(1);

    act(() => resizeElement(host, 700, 500));
    expect(calls('resize')).toHaveLength(2);
    expect(calls('fit')).toHaveLength(2);

    // Hidden altogether, it waits.
    act(() => resizeElement(host, 0, 0));
    expect(calls('resize')).toHaveLength(2);

    act(() => theMap().handlers.dragstart?.());
    act(() => resizeElement(host, 600, 500));
    expect(calls('resize')).toHaveLength(3);
    expect(calls('fit')).toHaveLength(2);

    // Asking for the whole trip is a choice too.
    await userEvent.click(screen.getByRole('button', { name: 'Fit trip' }));
    expect(calls('fit')).toHaveLength(3);
  });

  it('closes the card on a click elsewhere on the map', async () => {
    open();
    await userEvent.click(await pin('Day 1, stop 1: Duomo'));
    act(() => theMap().handlers.click?.());
    expect(ui().selectedActivityId).toBeNull();
  });

  it('lists what it shows, for those who cannot use a map', async () => {
    open();
    await pin('Day 1, stop 1: Duomo');
    const toggle = screen.getByRole('button', { name: 'List of places' });
    await userEvent.click(toggle);
    const list = screen.getByRole('region', { name: 'List of places' });
    expect(within(list).getByRole('region', { name: 'Day 1 places' })).toHaveTextContent('Duomo');
    expect(within(list).getByRole('button', { name: 'Close the list' })).toHaveFocus();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'List of places' })).not.toBeInTheDocument();
    await waitFor(() => expect(toggle).toHaveFocus());

    await userEvent.click(toggle);
    const reopened = screen.getByRole('region', { name: 'List of places' });
    await userEvent.click(within(reopened).getByRole('button', { name: /^Boboli Gardens/ }));
    expect(screen.queryByRole('region', { name: 'List of places' })).not.toBeInTheDocument();
    expect(ui().focusRequest?.activityId).toBe('boboli');
  });

  /** "Find this place" for the lunch of day 1, which has no position. */
  const findLunch = async (trip = sampleItinerary()) => {
    delete trip.days[0]!.activities[1]!.coordinates;
    open({ trip });
    await userEvent.click(await screen.findByRole('button', { name: /1 stop not on the map/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Find this place: Trattoria Mario' }));
    return screen.getByRole('dialog', { name: /Trattoria Mario/ });
  };

  it('says which stops are missing and finds them', async () => {
    const dialog = await findLunch();
    // Looked up by its name at once, and only a real place will do.
    expect(within(dialog).getByRole('combobox')).toHaveValue('Trattoria Mario');
    const options = await within(dialog).findAllByRole('option');
    expect(within(dialog).queryByRole('option', { name: /^Use / })).not.toBeInTheDocument();
    await userEvent.click(options[0]!);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const stop = useTripsStore.getState().trips[TRIP]?.days[0]?.activities[1];
    expect(stop?.coordinates).toBeDefined();
    expect(stop?.verification).toBe('verified');
    expect(await pin('Day 1, stop 2: Trattoria Mario')).toBeVisible();
    // the button it was opened with is gone; the keyboard goes on from the stop
    await waitFor(() => expect(card(/Trattoria Mario/)).toHaveFocus());
    expect(useTripsStore.getState().lastUndoLabel(TRIP)).toMatch(/Trattoria Mario/);
  });

  it('looks for a missing stop where its day takes place, not around the middle of the trip', async () => {
    let near: string | null = null;
    server.use(
      http.get(url(API_PATHS.placesAutocomplete), ({ request }) => {
        near = new URL(request.url).searchParams.get('lat');
        return HttpResponse.json({ provider: 'osm', suggestions: [] });
      }),
    );
    const trip = sampleItinerary();
    trip.center = { lat: 41.9, lng: 12.5 };
    await findLunch(trip);
    await waitFor(() => expect(Number(near)).toBeCloseTo(43.77, 1));
  });

  it('looks a position up once, and says so when there is none', async () => {
    let lookups = 0;
    server.use(
      http.get(url(API_PATHS.placesAutocomplete), () =>
        HttpResponse.json({
          provider: 'osm',
          suggestions: [{ provider: 'osm', placeId: 'osm:way/7', primaryText: 'Da Mario' }],
        }),
      ),
      http.get(url(API_PATHS.placesDetails), () => {
        lookups += 1;
        return HttpResponse.json({ error: 'not_found' }, { status: 404 });
      }),
    );
    const dialog = await findLunch();
    await userEvent.click(await within(dialog).findByRole('option', { name: /^Da Mario/ }));
    expect(await within(dialog).findByText(/position could not be found/)).toBeVisible();
    expect(lookups).toBe(1);
    expect(useTripsStore.getState().canUndo(TRIP)).toBe(false);
  });

  it('shows suggestions until their source clears them, and adds one where it fits the day', async () => {
    open();
    await pin('Day 1, stop 1: Duomo');
    const market = placeSummary({ name: 'Mercato Centrale' });
    act(() => ui().setPreviewPlaces({ source: 'search', places: [market] }));
    await userEvent.click(await pin('Search result: Mercato Centrale'));
    expect(ui().previewPlaces?.activeId).toBe(market.id);
    expect(ui().selectedActivityId).toBeNull();

    await userEvent.click(within(card(/Mercato Centrale/)).getByRole('button', { name: /Add to day/ }));
    const dialog = screen.getByRole('dialog', { name: 'Add Mercato Centrale' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add to plan' }));
    const stops = useTripsStore.getState().trips[TRIP]!.days[0]!.activities;
    // Next to the lunch, and not after everything else at the other end of town.
    expect(stops.at(-1)?.id).toBe('uffizi');
    expect(stops.find((a) => a.title === 'Mercato Centrale')).toMatchObject({
      type: 'shopping',
      place: { id: market.id },
    });

    act(() => ui().clearPreviewPlaces('search'));
    expect(screen.queryByRole('button', { name: /^Search result/ })).not.toBeInTheDocument();
  });

  it('offers no changes on a read-only map', async () => {
    const trip = sampleItinerary();
    delete trip.days[0]!.activities[1]!.coordinates;
    open({ trip, readOnly: true });
    await pin('Day 1, stop 1: Duomo');
    act(() => ui().setPreviewPlaces({ source: 'chat', places: [placeSummary()] }));
    await userEvent.click(await pin(/^Suggested in chat/));
    expect(screen.queryByRole('button', { name: /Add to day/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /not on the map/ }));
    expect(screen.queryByRole('button', { name: /Find this place/ })).not.toBeInTheDocument();
  });

  it('shows the traveler only when they ask, with the accuracy around them', async () => {
    const getCurrentPosition = vi.fn((done: PositionCallback) =>
      done({
        coords: { latitude: 43.771, longitude: 11.254, accuracy: 25 },
        timestamp: 0,
      } as GeolocationPosition),
    );
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition, watchPosition: vi.fn(), clearWatch: vi.fn() },
    });
    try {
      open();
      await pin('Day 1, stop 1: Duomo');
      expect(getCurrentPosition).not.toHaveBeenCalled();
      expect(screen.queryByTestId('trip-here-dot')).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Show my location' }));
      expect(screen.getByTestId('trip-here-dot')).toBeInTheDocument();
      expect(screen.getByTestId('trip-here-accuracy')).toHaveAttribute('data-radius', '25');
      await waitFor(() => expect(calls('view').at(-1)?.center.lat).toBeCloseTo(43.771, 2));

      await userEvent.click(screen.getByRole('button', { name: 'Hide my location' }));
      expect(screen.queryByTestId('trip-here-dot')).not.toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(navigator, 'geolocation');
    }
  });

  it('says so when there is nothing to put on the map', async () => {
    open({ trip: sampleItinerary({ days: [] }) });
    expect(await screen.findByTestId('leaflet-map')).toBeInTheDocument();
    expect(screen.getByText('Nothing to show on the map yet')).toBeVisible();
  });

  it('lists the places when the map cannot start, and can try again', async () => {
    leaflet.broken = true;
    const quiet = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')];
    for (const spy of quiet) spy.mockImplementation(() => {});
    try {
      open();
      expect(await screen.findByText('The map could not start')).toBeVisible();
      expect(screen.getByRole('region', { name: 'Day 1 places' })).toHaveTextContent('Uffizi');
      leaflet.broken = false;
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByTestId('leaflet-map')).toBeInTheDocument();
    } finally {
      leaflet.broken = false;
      for (const spy of quiet) spy.mockRestore();
    }
  });

  it('leaves no map behind when it goes away', async () => {
    const view = open();
    await pin('Day 1, stop 1: Duomo');
    expect(leaflet.maps).toHaveLength(1);
    view.unmount();
    expect(leaflet.maps).toHaveLength(0);
  });
});

describe('TripMap on Google Maps', () => {
  const openGoogle = async (options: { trip?: Itinerary } = {}) => {
    open({ ...options, config: 'googleGlobal' });
    await screen.findByTestId('google-map');
  };

  it('uses Google when the deployment has it, with the same pins and legs', async () => {
    await openGoogle();
    expect(google.apiKey).toBe('browser-key');
    expect(screen.getByTestId('google-map')).toHaveAttribute('data-map-id', 'map-id');
    expect(screen.queryByTestId('leaflet-map')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Day 2, stop 2: Gelateria' })).toBeVisible();
    expect(screen.getAllByTestId('line')).toHaveLength(3);
    await waitFor(() => expect(google.calls.some((c) => c.kind === 'fit')).toBe(true));
  });

  it('selects from a pin and says whether the keyboard did it', async () => {
    await openGoogle();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Day 1, stop 3: Uffizi' }));
    expect(ui().selectedActivityId).toBe('uffizi');
    expect(card(/Uffizi/)).not.toHaveFocus();

    await user.click(screen.getByTestId('google-background'));
    expect(ui().selectedActivityId).toBeNull();

    act(() => screen.getByRole('button', { name: 'Day 1, stop 1: Duomo' }).focus());
    await user.keyboard('{Enter}');
    expect(card(/Duomo/)).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Day 1, stop 1: Duomo' })).toHaveFocus();
  });

  it.each([
    ['cannot be reached', 'Google Maps could not be reached', () => setGoogleStatus('FAILED')],
    ['refuses the key', 'Google did not accept', () => window.gm_authFailure?.()],
  ])('falls back to OpenStreetMap when Google %s', async (_name, reason, fail) => {
    await openGoogle();
    act(fail);
    expect(await screen.findByTestId('leaflet-map')).toBeInTheDocument();
    expect(screen.queryByTestId('google-map')).not.toBeInTheDocument();
    expect(screen.getByText(new RegExp(reason))).toHaveTextContent('This is OpenStreetMap instead.');
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(new RegExp(reason))).not.toBeInTheDocument();
  });

  it('can try again after a script that did not arrive', async () => {
    await openGoogle();
    act(() => setGoogleStatus('FAILED'));
    act(() => {
      google.status = 'LOADING';
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Try Google Maps again' }));
    expect(await screen.findByTestId('google-map')).toBeInTheDocument();
    expect(screen.queryByTestId('leaflet-map')).not.toBeInTheDocument();
  });

  it('gives up on a script that never starts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openGoogle();
    await act(() => vi.advanceTimersByTimeAsync(GOOGLE_LOAD_TIMEOUT_MS));
    expect(await screen.findByText(/did not answer in time/)).toBeVisible();
  });

  it('asks for the traveler’s own words before keeping a Google suggestion', async () => {
    await openGoogle();
    const found = placeSummary({ provider: 'google', id: 'ChIJ9', name: 'Trattoria Zà Zà' });
    act(() => ui().setPreviewPlaces({ source: 'search', places: [found] }));
    await userEvent.click(await pin('Search result: Trattoria Zà Zà'));
    await userEvent.click(screen.getByRole('button', { name: /Add to day/ }));
    const dialog = screen.getByRole('dialog', { name: 'Add to your plan' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Name for this stop/ }), 'Dinner');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add to plan' }));

    const added = useTripsStore
      .getState()
      .trips[TRIP]?.days[0]?.activities.find((a) => a.place?.id === 'ChIJ9');
    expect(added).toMatchObject({ title: 'Dinner', place: { provider: 'google', id: 'ChIJ9' } });
    expect(added?.location).not.toBe(found.address);
    expect(JSON.stringify(added)).not.toContain('Zà Zà');
  });

  it('never moves Google places to another map', async () => {
    const trip = sampleItinerary();
    trip.days[0]!.activities[0]!.place = { provider: 'google', id: 'ChIJ1' };
    trip.verifiedAt = new Date().toISOString();
    await openGoogle({ trip });
    act(() => setGoogleStatus('FAILED'));

    expect(await screen.findByText('The Google map could not be loaded')).toBeVisible();
    expect(screen.queryByTestId('leaflet-map')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Day 1 places' })).toHaveTextContent('Duomo');
  });
});
