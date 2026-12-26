import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleActivity,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { Toaster } from '../../components/ui/index.ts';
import { API_PATHS } from '../../../shared/api.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import { TodayPage } from './index.ts';
import { resetTodayStore, TODAY_STORAGE_KEY } from './store.ts';

const server = setupMswServer();

beforeEach(() => {
  resetDataLayer();
  resetTodayStore();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const TRIP = 'trip-florence';

function create(itinerary: Itinerary = sampleItinerary()) {
  useTripsStore.getState().createTrip(itinerary);
}

/** Florence is two hours ahead of UTC in May. */
function open(instant: string, tripId = TRIP) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(instant));
  const Wrapper = createQueryWrapper();
  return render(
    <Wrapper>
      <TodayPage tripId={tripId} />
      <Toaster />
    </Wrapper>,
  );
}

const now = () => within(screen.getByRole('region', { name: 'Now' }));
const next = () => within(screen.getByRole('region', { name: 'Next' }));
const plan = () => within(screen.getByRole('region', { name: "Today's plan" }));
const stored = () => useTripsStore.getState().trips[TRIP]!;
const day = (n = 1) => stored().days[n - 1]!.activities.map((a) => `${a.id} ${a.time}`);

const withFirstDay = (change: (list: Activity[]) => Activity[]) => {
  const base = sampleItinerary();
  return {
    ...base,
    days: base.days.map((d) => (d.dayNumber === 1 ? { ...d, activities: change(d.activities) } : d)),
  };
};

describe('during the trip', () => {
  it('shows what is on now and next, by the destination’s clock, whatever the device’s', () => {
    vi.stubEnv('TZ', 'America/New_York');
    create();
    open('2026-05-04T07:30:00Z'); // 09:30 in Florence, 03:30 in New York
    expect(now().getByRole('heading', { name: 'Duomo' })).toBeVisible();
    expect(now().getByText(/09:00–10:00 · 30 min left/)).toBeVisible();
    expect(next().getByRole('heading', { name: 'Trattoria Mario' })).toBeVisible();
    expect(next().getByText(/12:30–13:30 · starts in 3 h/)).toBeVisible();
    expect(screen.getByText(/Times are local to Florence/)).toHaveTextContent('it is 03:30');
  });

  it('says when to leave, and calls an estimate an estimate', () => {
    create();
    open('2026-05-04T07:30:00Z');
    // No route has been looked up yet: a straight-line estimate, rounded down to five minutes.
    expect(next().getByText(/^Leave by about \d\d:\d[05]$/)).toBeVisible();
    expect(next().getByText('Estimate')).toBeVisible();
    expect(next().getByText(/from Duomo/)).toHaveTextContent('straight-line');
  });

  it('gives the exact minute when the route comes from a route planner', () => {
    create(
      withFirstDay((list) =>
        list.map((a) =>
          a.id === 'duomo'
            ? {
                ...a,
                leg: {
                  options: [{ id: 'walk', mode: 'walk', label: 'Walk', durationMinutes: 12, source: 'osrm' }],
                },
              }
            : a,
        ),
      ),
    );
    open('2026-05-04T09:30:00Z'); // 11:30
    expect(next().getByText('Leave by 12:18')).toBeVisible();
    expect(next().getByText('in 48 min')).toBeVisible();
    expect(next().queryByText('Estimate')).not.toBeInTheDocument();
    expect(next().getByRole('link', { name: /^Directions to Trattoria Mario/ })).toHaveAttribute(
      'href',
      expect.stringContaining('travelmode=walking'),
    );
  });

  it('says to leave now and offers to re-time when the start cannot be made', async () => {
    const user = userEvent.setup();
    create();
    open('2026-05-04T10:28:00Z'); // 12:28, lunch at 12:30
    expect(next().getByText('Leave now')).toBeVisible();
    await user.click(next().getByRole('button', { name: 'Re-time the day' }));
    expect(screen.getByRole('dialog', { name: 'Change of plans' })).toBeVisible();
  });

  it('stays on last night’s plan while it runs past midnight, then moves to the new day', async () => {
    const late = withFirstDay((list) => [
      ...list,
      sampleActivity({ id: 'bar', time: '00:30', title: 'Jazz bar', type: 'nightlife' }),
    ]);
    create(late);
    const view = open('2026-05-04T22:40:00Z'); // 00:40 on 5 May
    expect(screen.getByText(/It is past midnight/)).toBeVisible();
    expect(now().getByRole('heading', { name: 'Jazz bar' })).toBeVisible();
    view.unmount();

    open('2026-05-04T23:45:00Z'); // 01:45, the bar has closed
    expect(screen.queryByText(/It is past midnight/)).not.toBeInTheDocument();
    expect(next().getByRole('heading', { name: 'Boboli Gardens' })).toBeVisible();
  });

  it('marks a stop done, keeps it after a reload and can take it back', async () => {
    const user = userEvent.setup();
    create();
    const view = open('2026-05-04T07:30:00Z');
    await user.click(now().getByRole('button', { name: /Mark done/ }));
    expect(now().getByRole('heading', { name: 'Free time' })).toBeVisible();
    expect(now().getByText('Free until 12:30: Trattoria Mario.')).toBeVisible();
    expect(JSON.parse(localStorage.getItem(TODAY_STORAGE_KEY)!)).toMatchObject({
      trips: { [TRIP]: { done: ['duomo'] } },
    });

    view.unmount();
    resetTodayStore();
    open('2026-05-04T07:30:00Z');
    const toggle = plan().getByRole('button', { name: 'Done: Duomo' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);
    expect(now().getByRole('heading', { name: 'Duomo' })).toBeVisible();
  });

  it('skips a stop without moving the others, and puts it back', async () => {
    const user = userEvent.setup();
    create();
    open('2026-05-04T07:30:00Z');
    await user.click(plan().getByRole('button', { name: 'Skip Trattoria Mario' }));
    // The second half of a double click lands on the stop that has taken its place.
    fireEvent.click(plan().getByRole('button', { name: 'Skip Uffizi' }), { detail: 2 });
    expect(day()).toEqual(['duomo 09:00', 'uffizi 14:30']);
    await user.click(screen.getByRole('button', { name: 'Undo change' }));
    expect(day()).toEqual(['duomo 09:00', 'lunch 12:30', 'uffizi 14:30']);
  });

  it('notes what a stop cost, in the traveler’s own number format', async () => {
    const user = userEvent.setup();
    create();
    open('2026-05-04T07:30:00Z');
    await user.click(plan().getByRole('button', { name: 'Cost: add what you spent at Duomo' }));
    const field = screen.getByRole('textbox', { name: 'Spent at Duomo' });
    await user.type(field, 'twelve{Enter}');
    expect(screen.getByText('Enter an amount, such as 12.50.')).toBeVisible();
    await user.clear(field);
    await user.type(field, '12,50{Enter}');
    expect(stored().days[0]!.activities[0]!.actualCost).toBe(12.5);
    expect(plan().getByText('Spent €12.50')).toBeVisible();
  });

  it('re-times the rest of the day when running late, previewing first and undoable', async () => {
    const user = userEvent.setup();
    create();
    open('2026-05-04T10:15:00Z'); // 12:15
    await user.click(screen.getByRole('button', { name: 'Running late or changed plans' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Change of plans' }));
    await user.click(sheet.getByRole('button', { name: '60 min' }));
    const rows = within(sheet.getByRole('list', { name: 'New times' })).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('12:30 becomes 13:30Trattoria Mario');
    expect(rows[1]).toHaveTextContent('14:30 becomes 14:45Uffizi');
    // Nothing has changed until Apply.
    expect(day()).toEqual(['duomo 09:00', 'lunch 12:30', 'uffizi 14:30']);

    await user.click(sheet.getByRole('button', { name: 'Apply new times' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(day()).toEqual(['duomo 09:00', 'lunch 13:30', 'uffizi 14:45']);
    await user.click(screen.getByRole('button', { name: 'Undo change' }));
    expect(day()).toEqual(['duomo 09:00', 'lunch 12:30', 'uffizi 14:30']);
  });

  it('calls nothing booked that the traveler still has to book', async () => {
    const user = userEvent.setup();
    create(
      withFirstDay((list) => list.map((a) => (a.id === 'uffizi' ? { ...a, bookingRequired: true } : a))),
    );
    open('2026-05-04T11:00:00Z'); // 13:00, Uffizi is next
    const uffizi = within(plan().getByText('Uffizi').closest('li')!);
    expect(uffizi.getByText('Booking needed')).toBeVisible();
    expect(uffizi.queryByText('Booked')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Running late or changed plans' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Change of plans' }));
    expect(sheet.getByText('Booking needed · stays')).toBeVisible();
    await user.click(sheet.getByRole('button', { name: 'Cancel' }));

    await user.click(next().getByRole('checkbox', { name: 'I have booked it' }));
    expect(uffizi.getByText('Booked')).toBeVisible();
    // Once it is over there is nothing left to book.
    await user.click(next().getByRole('checkbox', { name: 'I have booked it' }));
    await user.click(uffizi.getByRole('button', { name: 'Done: Uffizi' }));
    expect(uffizi.queryByText('Booking needed')).not.toBeInTheDocument();
  });

  it('shows what no longer fits and keeps a booking in place', async () => {
    const user = userEvent.setup();
    create(
      withFirstDay((list) => list.map((a) => (a.id === 'uffizi' ? { ...a, bookingRequired: true } : a))),
    );
    open('2026-05-04T10:15:00Z');
    await user.click(screen.getByRole('button', { name: 'Running late or changed plans' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Change of plans' }));
    await user.click(sheet.getByRole('button', { name: '60 min' }));
    expect(sheet.getByText(/would run into “Uffizi” at 14:30, which stays put/)).toBeVisible();
    expect(sheet.getByRole('radio', { name: 'Do it afterwards' })).toBeChecked();
    await user.click(sheet.getByRole('radio', { name: 'Take it off the plan' }));
    await user.click(sheet.getByRole('button', { name: 'Apply new times' }));
    expect(day()).toEqual(['duomo 09:00', 'uffizi 14:30']);
  });

  it('re-times around two bookings that are already tight, and moves neither', async () => {
    const user = userEvent.setup();
    const leg = (minutes: number) => ({
      options: [
        {
          id: 'walk',
          mode: 'walk' as const,
          label: 'Walk',
          durationMinutes: minutes,
          source: 'osrm' as const,
        },
      ],
      selectedOptionId: 'walk',
    });
    create(
      withFirstDay(([duomo, lunch, uffizi]) => [
        { ...duomo!, leg: leg(5) },
        { ...sampleActivity({ id: 'badia', time: '11:00', title: 'Badia', type: 'culture' }), leg: leg(10) },
        { ...lunch!, bookingRequired: true, leg: leg(20) },
        // Ten minutes less than the walk from lunch takes.
        { ...uffizi!, time: '13:40', bookingRequired: true },
      ]),
    );
    open('2026-05-04T08:30:00Z'); // 10:30
    await user.click(screen.getByRole('button', { name: 'Running late or changed plans' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Change of plans' }));
    await user.click(sheet.getByRole('button', { name: '15 min' }));
    await user.click(sheet.getByRole('button', { name: 'Apply new times' }));
    expect(day()).toEqual(['duomo 09:00', 'badia 11:15', 'lunch 12:30', 'uffizi 13:40']);
  });

  it('moves nothing when a journey turns out longer: it says when to leave', async () => {
    server.use(
      http.post(url(API_PATHS.routesLegs), async ({ request }) => {
        const { legs } = (await request.json()) as { legs: Array<{ id: string }> };
        const option = { id: 'walk', mode: 'walk', label: 'Walk', durationMinutes: 75, source: 'osrm' };
        return HttpResponse.json({
          legs: legs.map(({ id }) => ({ id, options: [option] })),
          provider: 'osrm',
        });
      }),
    );
    create(
      withFirstDay((list) => list.map((a) => (a.id === 'uffizi' ? { ...a, bookingRequired: true } : a))),
    );
    open('2026-05-04T11:00:00Z'); // 13:00, lunch until 13:30
    expect(await next().findByText('Leave by 13:15', {}, { timeout: 5000 })).toBeVisible();
    expect(day()).toEqual(['duomo 09:00', 'lunch 12:30', 'uffizi 14:30']);
  });

  it('carries the rest of the day over when the traveler is done', async () => {
    const user = userEvent.setup();
    create();
    open('2026-05-04T08:30:00Z'); // 10:30
    await user.click(screen.getByRole('button', { name: "I'm done for today" }));
    const dialog = within(screen.getByRole('dialog', { name: 'Done for today?' }));
    await user.click(dialog.getByRole('button', { name: 'Move 2 stops to the next day' }));
    expect(day()).toEqual(['duomo 09:00']);
    expect(day(2)).toHaveLength(4);
    await user.click(screen.getByRole('button', { name: 'Undo change' }));
    expect(day()).toHaveLength(3);
    expect(day(2)).toHaveLength(2);
  });

  it('carries over a stop nobody has booked yet, if the traveler asks for it', async () => {
    const user = userEvent.setup();
    create(
      withFirstDay((list) => list.map((a) => (a.id === 'uffizi' ? { ...a, bookingRequired: true } : a))),
    );
    open('2026-05-04T08:30:00Z'); // 10:30
    await user.click(screen.getByRole('button', { name: "I'm done for today" }));
    const dialog = within(screen.getByRole('dialog', { name: 'Done for today?' }));
    const uffizi = dialog.getByRole('checkbox', { name: '14:30 Uffizi' });
    expect(uffizi).not.toBeChecked();
    await user.click(uffizi);
    await user.click(dialog.getByRole('button', { name: 'Move 2 stops to the next day' }));
    expect(day()).toEqual(['duomo 09:00']);
    expect(day(2)).toHaveLength(4);
  });

  it('has nothing to re-time or carry over once every stop is skipped', async () => {
    const user = userEvent.setup();
    create(withFirstDay((list) => list.slice(0, 1)));
    open('2026-05-04T07:30:00Z');
    await user.click(plan().getByRole('button', { name: 'Skip Duomo' }));
    for (const name of ['Running late or changed plans', "I'm done for today"]) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true');
      await user.click(screen.getByRole('button', { name }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    }
  });

  it('says which stops the next day has no room for, and leaves them', async () => {
    const user = userEvent.setup();
    const base = sampleItinerary();
    const full = sampleActivity({
      id: 'hike',
      time: '09:00',
      title: 'Hike',
      type: 'nature',
      durationMinutes: 700,
    });
    create({ ...base, days: [base.days[0]!, { ...base.days[1]!, activities: [full] }] });
    open('2026-05-04T08:30:00Z'); // 10:30
    await user.click(screen.getByRole('button', { name: "I'm done for today" }));
    const dialog = within(screen.getByRole('dialog', { name: 'Done for today?' }));
    expect(dialog.getAllByText(/^No room on .*, so it stays on today's plan\.$/)).toHaveLength(1);
    await user.click(dialog.getByRole('button', { name: 'Move 1 stop to the next day' }));
    expect(day()).toEqual(['duomo 09:00', 'lunch 12:30']);
    expect(day(2)).toHaveLength(2);
  });

  it('hands the rest of the day to the chat without sending anything', async () => {
    const user = userEvent.setup();
    create();
    open('2026-05-04T10:15:00Z');
    await user.click(screen.getByRole('button', { name: 'Ask Cicerone to rework the rest of today' }));
    const request = useUiStore.getState().chatRequest;
    expect(request).toMatchObject({ autoSend: false, dayNumber: 1 });
    expect(request?.text).toContain('12:30 Trattoria Mario; 14:30 Uffizi');
  });

  it('works from the stored trip without a connection', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const asked: string[] = [];
    server.events.on('request:start', ({ request }) => asked.push(new URL(request.url).pathname));
    create();
    open('2026-05-04T07:30:00Z');
    expect(screen.getByText(/^Offline: your plan/)).toBeVisible();
    expect(now().getByRole('heading', { name: 'Duomo' })).toBeVisible();
    expect(now().getByText('Duomo, Florence')).toBeVisible();
    expect(screen.getByText('The forecast needs a connection.')).toBeVisible();
    expect(screen.getByText('Looking for places needs a connection.')).toBeVisible();
    expect(asked).not.toContain(API_PATHS.weather);
    expect(asked).not.toContain(API_PATHS.placesSearch);
    server.events.removeAllListeners();
  });

  it('offers to load the weather again when it did not come', async () => {
    const user = userEvent.setup();
    let working = false;
    server.use(
      http.get(url(API_PATHS.weather), () =>
        working
          ? HttpResponse.json({
              provider: 'test',
              days: [
                {
                  date: '2026-05-04',
                  condition: 'snow',
                  tempMaxC: 1,
                  tempMinC: -4,
                  kind: 'forecast',
                  hourly: [
                    { time: '09:00', condition: 'cloudy', tempC: 0, precipProbability: 10 },
                    { time: '11:00', condition: 'snow', tempC: -1, precipProbability: 80 },
                  ],
                },
              ],
            })
          : HttpResponse.json({ error: 'upstream' }, { status: 400 }),
      ),
    );
    create();
    open('2026-05-04T07:30:00Z');
    const weather = within(screen.getByRole('region', { name: 'Weather' }));
    expect(await weather.findByText('The forecast could not be loaded.')).toBeVisible();
    working = true;
    await user.click(weather.getByRole('button', { name: 'Try again' }));
    expect(await weather.findByText('Snow likely from 11:00: dress warmly.')).toBeVisible();
    expect(weather.queryByText(/umbrella/)).not.toBeInTheDocument();
  });

  it('gives no hour by hour from what is merely usual for the date', async () => {
    server.use(
      http.get(url(API_PATHS.weather), () =>
        HttpResponse.json({
          provider: 'test',
          days: [
            {
              date: '2026-05-04',
              condition: 'clear',
              tempMaxC: 22,
              tempMinC: 11,
              kind: 'climate',
              hourly: [{ time: '09:00', condition: 'rain', tempC: 14, precipProbability: 90 }],
            },
          ],
        }),
      ),
    );
    create();
    open('2026-05-04T07:30:00Z');
    const weather = within(screen.getByRole('region', { name: 'Weather' }));
    expect(await weather.findByText(/Typical for the date, not a forecast/)).toBeVisible();
    expect(weather.getByText('22° / 11°')).toBeVisible();
    expect(weather.queryByRole('list', { name: 'Next hours' })).not.toBeInTheDocument();
    expect(weather.queryByText(/umbrella/)).not.toBeInTheDocument();
  });

  it('offers nothing that changes a shared, read-only trip', () => {
    const id = useTripsStore.getState().openEphemeralTrip(sampleItinerary());
    open('2026-05-04T07:30:00Z', id);
    expect(now().getByRole('heading', { name: 'Duomo' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Skip/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: "I'm done for today" })).not.toBeInTheDocument();
  });
});

describe('near me', () => {
  /** The first position comes at once, unless there is none; `moveTo` brings the next ones. */
  const watch = (first: { lat: number; accuracy?: number } | null = { lat: 43.77 }) => {
    const clearWatch = vi.fn();
    let report: PositionCallback = () => undefined;
    const moveTo = ({ lat, accuracy = 10 }: { lat: number; accuracy?: number }) =>
      report({
        coords: { latitude: lat, longitude: 11.25, accuracy },
        timestamp: Date.parse('2026-05-04T07:30:00Z'),
      } as GeolocationPosition);
    const watchPosition = vi.fn((found: PositionCallback, failed: PositionErrorCallback) => {
      report = found;
      if (first) moveTo(first);
      else failed({ code: 3, PERMISSION_DENIED: 1 } as GeolocationPositionError);
      return 1;
    });
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { watchPosition, clearWatch, getCurrentPosition: vi.fn() },
    });
    return { watchPosition, clearWatch, moveTo };
  };

  const searches: URL[] = [];
  beforeEach(() => {
    searches.length = 0;
    server.use(
      http.get(url(API_PATHS.placesSearch), ({ request }) => {
        searches.push(new URL(request.url));
        return HttpResponse.json({
          places: [
            {
              provider: 'osm',
              id: 'osm:node/7',
              name: 'Caffè Gilli',
              location: { lat: 43.7719, lng: 11.2542 },
              openNow: true,
            },
          ],
          provider: 'osm',
        });
      }),
    );
  });

  it('searches around the current stop without a location and adds a find to today', async () => {
    const user = userEvent.setup();
    const { watchPosition } = watch();
    create();
    open('2026-05-04T07:30:00Z');
    expect(searches).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Coffee' }));
    const card = await screen.findByRole('article', { name: 'Caffè Gilli' });
    expect(searches[0]!.searchParams.get('lat')).toBe('43.7731');
    expect(searches[0]!.searchParams.get('openNow')).toBe('true');
    expect(watchPosition).not.toHaveBeenCalled();

    await user.dblClick(within(card).getByRole('button', { name: 'Add Caffè Gilli to today' }));
    await waitFor(() => expect(plan().getByText('Caffè Gilli')).toBeVisible());
    const [added, ...again] = stored().days[0]!.activities.filter((a) => a.title === 'Caffè Gilli');
    expect(again).toEqual([]);
    expect(added).toMatchObject({ type: 'food', place: { provider: 'osm', id: 'osm:node/7' } });
    // After the visit that is under way, and the walk there.
    expect(added!.time > '10:00' && added!.time < '12:30').toBe(true);
  });

  it('asks for the location only on request and forgets it on leaving', async () => {
    const user = userEvent.setup();
    const { watchPosition, clearWatch } = watch();
    create();
    const view = open('2026-05-04T07:30:00Z');
    await user.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(watchPosition).toHaveBeenCalledOnce();
    expect(screen.getByText('Using your location')).toBeVisible();
    expect(next().getByText(/from where you are/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Coffee' }));
    await waitFor(() => expect(searches[0]?.searchParams.get('lat')).toBe('43.77'));

    view.unmount();
    expect(clearWatch).toHaveBeenCalled();
    expect(useUiStore.getState().userLocation).toBeNull();
  });

  it('does not use a position shared elsewhere, before or after being asked for one here', async () => {
    const user = userEvent.setup();
    watch(null);
    useUiStore.getState().setUserLocation({
      location: { lat: 43.8, lng: 11.2 },
      at: '2026-05-04T07:00:00Z',
    });
    create();
    open('2026-05-04T07:30:00Z');
    expect(next().queryByText(/from where you are/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(screen.getByText('Your location could not be determined. Please try again.')).toBeVisible();
    expect(next().queryByText(/from where you are/)).not.toBeInTheDocument();
  });

  it('searches again once the traveler has moved on, not with every position', async () => {
    const user = userEvent.setup();
    const { moveTo } = watch();
    create();
    open('2026-05-04T07:30:00Z');
    await user.click(screen.getByRole('button', { name: 'Use my location' }));
    await user.click(screen.getByRole('button', { name: 'Coffee' }));
    await waitFor(() => expect(searches).toHaveLength(1));
    for (const lat of [43.7702, 43.7698, 43.7701]) act(() => moveTo({ lat }));
    await screen.findByRole('article', { name: 'Caffè Gilli' });
    expect(searches).toHaveLength(1);
    act(() => moveTo({ lat: 43.774 }));
    await waitFor(() => expect(searches).toHaveLength(2));
    expect(searches[1]!.searchParams.get('lat')).toBe('43.774');
  });

  it('says when the position is too rough to be of use, and takes a better one', async () => {
    const user = userEvent.setup();
    const { moveTo } = watch({ lat: 43.77, accuracy: 5200 });
    create();
    open('2026-05-04T07:30:00Z');
    await user.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(screen.getByText(/only known to within 5\.2 km/)).toBeVisible();
    expect(next().queryByText(/from where you are/)).not.toBeInTheDocument();
    act(() => moveTo({ lat: 43.77, accuracy: 15 }));
    expect(next().getByText(/from where you are/)).toBeVisible();
  });
});

describe('travel and stay', () => {
  it('looks for a stay known only by name in the city of the trip', () => {
    const base = sampleItinerary();
    create({
      ...base,
      logistics: { ...base.logistics, accommodation: { name: 'Hotel Roma', address: '' } },
    });
    open('2026-05-04T07:30:00Z');
    const link = screen.getByRole('link', { name: /Directions back to your stay/ });
    expect(new URL(link.getAttribute('href')!).searchParams.get('destination')).toBe('Hotel Roma, Florence');
  });

  it('shows nothing when the trip says neither where one stays nor how one arrives', () => {
    const base = sampleItinerary();
    create({
      ...base,
      logistics: {
        arrival: { type: 'flight', location: '', time: '' },
        departure: { type: 'flight', location: '', time: '' },
        accommodation: { name: '', address: '' },
      },
    });
    open('2026-05-04T07:30:00Z');
    expect(screen.queryByRole('heading', { name: /stay/i })).not.toBeInTheDocument();
  });
});

describe('before and after the trip', () => {
  it('counts down and lists what still needs doing', async () => {
    const user = userEvent.setup();
    create(
      withFirstDay((list) => list.map((a) => (a.id === 'uffizi' ? { ...a, bookingRequired: true } : a))),
    );
    open('2026-05-01T12:00:00Z');
    expect(screen.getByRole('heading', { level: 1, name: 'Getting ready' })).toBeVisible();
    expect(document.title).toMatch(/^Getting ready · .+ \| Cicerone$/);
    expect(screen.getByRole('heading', { name: 'Your trip starts in 3 days' })).toBeVisible();
    const list = within(screen.getByRole('region', { name: 'Before you go' }));
    expect(list.getByText('Bookings (0 of 1 made)')).toBeVisible();
    await user.click(list.getByRole('checkbox', { name: 'Uffizi' }));
    expect(list.getByText('Bookings (1 of 1 made)')).toBeVisible();
    expect(list.getByRole('link', { name: 'Open the briefing' })).toHaveAttribute('href', `/trip/${TRIP}`);
  });

  it('leaves what is booked at its time when the plan changes', async () => {
    const user = userEvent.setup();
    create(
      withFirstDay((list) => list.map((a) => (a.id === 'uffizi' ? { ...a, bookingRequired: true } : a))),
    );
    open('2026-04-20T10:00:00Z');
    const booked = screen.getByRole('checkbox', { name: /^Uffizi/ });
    // In the plan, lunch takes two and a half hours longer.
    const longerLunch = () => {
      const patch = { durationMinutes: 210 };
      act(() => {
        useTripsStore
          .getState()
          .applyOps(TRIP, [{ op: 'update_activity', activityId: 'lunch', patch }], { source: 'user' });
      });
    };
    await user.click(booked);
    longerLunch();
    expect(day()).toContain('uffizi 14:30');

    act(() => void useTripsStore.getState().undo(TRIP));
    await user.click(booked);
    longerLunch();
    expect(day()).not.toContain('uffizi 14:30');
  });

  it('leaves a lock that was there before the tick when the tick is taken back', async () => {
    const user = userEvent.setup();
    const ticket = { bookingRequired: true, isLocked: true };
    create(withFirstDay((list) => list.map((a) => (a.id === 'uffizi' ? { ...a, ...ticket } : a))));
    open('2026-04-20T10:00:00Z');
    const booked = screen.getByRole('checkbox', { name: /^Uffizi/ });
    await user.click(booked);
    await user.click(booked);
    expect(booked).not.toBeChecked();
    expect(stored().days[0]!.activities.find((a) => a.id === 'uffizi')?.isLocked).toBe(true);
  });

  it('sums the trip up afterwards', () => {
    create(withFirstDay((list) => list.map((a) => (a.id === 'duomo' ? { ...a, actualCost: 18 } : a))));
    localStorage.setItem(TODAY_STORAGE_KEY, JSON.stringify({ trips: { [TRIP]: { done: ['duomo'] } } }));
    resetTodayStore();
    open('2026-05-09T12:00:00Z');
    expect(screen.getByRole('heading', { level: 1, name: 'Trip recap' })).toBeVisible();
    expect(document.title).toMatch(/^Trip recap · .+ \| Cicerone$/);
    expect(screen.getByRole('heading', { name: 'Welcome back from Florence' })).toBeVisible();
    expect(screen.getByText('1 of 5')).toBeVisible();
    expect(screen.getByText('€18')).toBeVisible();
    expect(screen.getByText(/under budget/)).toBeVisible();
  });
});
