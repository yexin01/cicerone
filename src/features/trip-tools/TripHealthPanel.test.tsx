import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS, VerifyRequestSchema, type ActivityCheck } from '../../../shared/api.ts';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { tripWarningsOf, useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import { EDIT_CHECK_DEBOUNCE_MS, useTripHydration } from '../../lib/trip/hydrate.ts';
import { revalidate } from '../../lib/trip/itinerary.ts';
import { warningCounts } from '../../lib/trip/labels.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
  verifyResponse,
} from '../../test/msw/server.ts';
import { TripHealthPanel } from './index.ts';

const server = setupMswServer();
beforeEach(() => {
  resetDataLayer();
  // The sample trip is still to come.
  vi.setSystemTime(new Date('2026-05-01T12:00:00Z'));
});
afterEach(() => vi.useRealTimers());

/** With the warnings on each stop that a planned or edited trip carries. */
function createTrip(patches: Record<string, Partial<Activity>> = {}, overrides: Partial<Itinerary> = {}) {
  const base = sampleItinerary(overrides);
  const patched = {
    ...base,
    days: base.days.map((day) => ({
      ...day,
      activities: day.activities.map((a) => ({ ...a, ...patches[a.id] })),
    })),
  };
  return useTripsStore.getState().createTrip(revalidate(patched, {}));
}
const trip = () => useTripsStore.getState().trips['trip-florence']!;
const timeOf = (id: string) =>
  trip()
    .days.flatMap((d) => d.activities)
    .find((a) => a.id === id)?.time;
const panel = (id = 'trip-florence') =>
  render(<TripHealthPanel tripId={id} />, { wrapper: createQueryWrapper() });

/** Verification answers, changed by the test between calls. */
function verifying() {
  let check: (activity: Activity) => Partial<ActivityCheck> = () => ({});
  server.use(
    http.post(url(API_PATHS.tripsVerify), async ({ request }) => {
      const { itinerary } = VerifyRequestSchema.parse(await request.json());
      return HttpResponse.json({ ...verifyResponse(itinerary, check), checkedAt: new Date().toISOString() });
    }),
  );
  return (next: typeof check) => {
    check = next;
  };
}

const closedForGood = (activity: Activity): Partial<ActivityCheck> =>
  activity.id === 'duomo'
    ? { warnings: [{ code: 'closed', severity: 'error', message: 'Duomo is closed permanently.' }] }
    : {};

describe('TripHealthPanel', () => {
  it('does not call a plan fine while checks have not run', () => {
    createTrip();
    panel();
    expect(screen.getByText('0 of 5 stops matched to a real place')).toBeVisible();
    expect(screen.queryByText('Your plan holds up')).not.toBeInTheDocument();
    expect(screen.getByText(/Not fully checked/)).toBeVisible();
    const verification = screen.getByRole('region', { name: 'Verification' });
    expect(within(verification).getByText(/Not checked in this session/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'What was checked' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('does not call the demo’s made-up places real, or the plan checked against them', async () => {
    const answer = verifying();
    answer((activity) => ({
      openAtScheduledTime: true,
      place: { provider: 'mock', id: `mock:${activity.id}`, name: activity.title },
    }));
    createTrip();
    panel();
    await userEvent.click(screen.getByRole('button', { name: 'Re-check now' }));
    expect(await screen.findByText('5 of 5 stops matched to a sample place')).toBeVisible();
    expect(screen.queryByText('Real places')).not.toBeInTheDocument();
    expect(screen.queryByText(/Places, opening hours and travel times check out/)).not.toBeInTheDocument();
    const summary = screen.getByRole('region', { name: 'Summary' });
    expect(summary).not.toHaveTextContent('Real places');
  });

  it('groups problems by day under their stop, and fixes a clash as one undo step', async () => {
    createTrip({ lunch: { time: '09:30' } });
    panel();
    const section = screen.getByRole('region', { name: 'To fix and check' });
    expect(within(section).getByRole('heading', { name: /Day 1/ })).toBeVisible();
    expect(within(section).queryByRole('heading', { name: /Day 2/ })).not.toBeInTheDocument();
    expect(within(section).getByRole('button', { name: /Trattoria Mario.*show in plan/ })).toBeVisible();

    await userEvent.click(
      within(section).getByRole('button', { name: /^Move to 10:\d\d, after Duomo \(Trattoria Mario\)$/ }),
    );
    expect(timeOf('lunch')).toMatch(/^10:/);
    expect(timeOf('uffizi')).toBe('14:30');
    expect(screen.queryByRole('region', { name: 'To fix and check' })).not.toBeInTheDocument();
    // the button that was pressed is gone, so the keyboard lands on the new verdict
    expect(screen.getByRole('region', { name: 'Summary' })).toHaveFocus();

    useTripsStore.getState().undo('trip-florence');
    expect(timeOf('lunch')).toBe('09:30');
    expect(useTripsStore.getState().canUndo('trip-florence')).toBe(false);
  });

  it('does not bring up a day that is over', () => {
    createTrip({ lunch: { time: '09:30' }, gelato: { time: '10:15' } });
    vi.setSystemTime(new Date('2026-05-05T08:00:00Z'));
    panel();
    const section = within(screen.getByRole('region', { name: 'To fix and check' }));
    expect(section.getByRole('heading', { name: /Day 2/ })).toBeVisible();
    expect(section.queryByRole('heading', { name: /Day 1/ })).not.toBeInTheDocument();
  });

  it('lists as many findings as the tab and the header count', () => {
    // A clash with a locked stop is one sentence under two codes.
    const id = createTrip({ duomo: { durationMinutes: 240 }, lunch: { isLocked: true } });
    panel();
    const section = within(screen.getByRole('region', { name: 'To fix and check' }));
    const { attention } = warningCounts(tripWarningsOf(useTripsStore.getState().trips[id]));
    expect(section.getAllByText(/^(Problem|Warning):/)).toHaveLength(attention);
    expect(section.getAllByText(/starts at 12:30 while "Duomo" runs until 13:00/)).toHaveLength(1);
  });

  it('selects and focuses the stop a problem belongs to', async () => {
    createTrip({ lunch: { time: '09:30' } });
    useUiStore.getState().selectDay(2);
    panel();
    await userEvent.click(screen.getByRole('button', { name: /Trattoria Mario.*show in plan/ }));
    expect(useUiStore.getState()).toMatchObject({ selectedDayNumber: 1, selectedActivityId: 'lunch' });
    expect(useUiStore.getState().focusRequest?.activityId).toBe('lunch');
  });

  it('checks the places again and says what is different', async () => {
    const answer = verifying();
    createTrip();
    panel();
    const recheck = () => userEvent.click(screen.getByRole('button', { name: 'Re-check now' }));

    await recheck();
    expect(await screen.findByText('5 of 5 stops matched to a real place')).toBeVisible();
    expect(screen.getByText(/Places last checked today at/)).toBeVisible();

    await recheck();
    expect(await screen.findByText('Nothing changed since the previous check.')).toBeVisible();

    answer((activity) =>
      activity.id === 'boboli'
        ? { warnings: [{ code: 'closed', severity: 'error', message: 'Closed on Tuesdays.' }] }
        : {},
    );
    await recheck();
    const changes = await screen.findByText('1 change since the previous check');
    expect(changes.parentElement).toHaveTextContent('Day 2, Boboli Gardens');
    expect(changes.parentElement).toHaveTextContent('Closed on Tuesdays.');
  });

  it('does not call a stop changed because checking it found its place', async () => {
    const answer = verifying();
    answer((activity) => ({
      openAtScheduledTime: true,
      place: { provider: 'osm', id: `node/${activity.id}`, name: activity.title },
    }));
    createTrip();
    panel();
    await userEvent.click(screen.getByRole('button', { name: 'Re-check now' }));
    expect(await screen.findByText('5 of 5 stops matched to a real place')).toBeVisible();
    const verification = screen.getByRole('region', { name: 'Verification' });
    expect(within(verification).getByText(/your planned time for 5 of 5 stops/)).toBeVisible();
    expect(within(verification).queryByText(/changed since the check/)).not.toBeInTheDocument();
  });

  it('says which stops have changed since the check, until they have been asked about', async () => {
    vi.setSystemTime(new Date('2026-05-01T12:00:00Z'));
    verifying()((activity) => ({ openAtScheduledTime: true, place: activity.place! }));
    const known = (id: string): Partial<Activity> => ({
      place: { provider: 'osm', id: `osm:node/${id}`, name: id },
      verification: 'verified',
    });
    const ids = ['duomo', 'lunch', 'uffizi', 'boboli', 'gelato'];
    const id = createTrip(Object.fromEntries(ids.map((stop) => [stop, known(stop)])), {
      verifiedAt: '2026-04-29T12:00:00Z',
      updatedAt: '2026-04-29T12:00:00Z',
    });
    const OpenTrip = () => {
      useTripHydration(id);
      return <TripHealthPanel tripId={id} />;
    };
    render(<OpenTrip />, { wrapper: createQueryWrapper() });
    const verification = screen.getByRole('region', { name: 'Verification' });
    expect(verification).toHaveTextContent(/Checked on (\d+ Apr|Apr \d+)/);

    const move = [{ op: 'move_activity' as const, activityId: 'uffizi', toDayNumber: 2 }];
    act(() => void useTripsStore.getState().applyOps(id, move, { source: 'user' }));
    expect(verification).toHaveTextContent('1 stop changed since the check.');
    const soon = { timeout: EDIT_CHECK_DEBOUNCE_MS + 2000 };
    await waitFor(() => expect(verification).not.toHaveTextContent(/changed since the check/), soon);
  });

  it('does not call the travel checked while nobody knows where the stops are', async () => {
    const nowhere = Object.fromEntries(
      ['duomo', 'lunch', 'uffizi', 'boboli', 'gelato'].map((id) => [id, { coordinates: undefined }]),
    );
    createTrip(nowhere);
    panel();
    expect(screen.queryByText('There is nothing to travel between.')).not.toBeInTheDocument();
    expect(screen.getAllByText('Your stops have not been located yet.')).not.toHaveLength(0);
  });

  it('says why the places could not be checked', async () => {
    server.use(
      http.post(url(API_PATHS.tripsVerify), () =>
        HttpResponse.json(
          { error: { code: 'provider_error', message: 'Maps is not answering.' } },
          { status: 502 },
        ),
      ),
    );
    createTrip();
    panel();
    await userEvent.click(screen.getByRole('button', { name: 'Re-check now' }));
    expect(await screen.findByText('The places could not be checked')).toBeVisible();
    expect(screen.queryByText('Nothing changed since the previous check.')).not.toBeInTheDocument();
  });

  it('offers another place for one that has closed for good', async () => {
    verifying()(closedForGood);
    createTrip();
    panel();
    await userEvent.click(screen.getByRole('button', { name: 'Re-check now' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Find an alternative (Duomo)' }));
    expect(await screen.findByRole('dialog', { name: 'Alternatives for Duomo' })).toBeVisible();
  });

  it('takes out a place that has closed for good without calling it a dislike', async () => {
    verifying()(closedForGood);
    createTrip({ duomo: { tags: ['church'] } });
    panel();
    await userEvent.click(screen.getByRole('button', { name: 'Re-check now' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Remove from the day (Duomo)' }));
    expect(timeOf('duomo')).toBeUndefined();
    expect(useProfileStore.getState().pendingSignals).toEqual([]);
  });

  it('opens the re-plan dialog with the wording the warning calls for', async () => {
    createTrip({}, { totalBudget: 10 });
    panel();
    await userEvent.click(await screen.findByRole('button', { name: /^Re-plan to spend less/ }));
    const dialog = screen.getByRole('dialog', { name: 'Re-plan the trip' });
    expect(await within(dialog).findByRole('textbox', { name: 'What should change?' })).toHaveValue(
      'Make the plan cheaper so that it fits the budget.',
    );
  });

  it('shows problems on a shared trip without offering to change it', async () => {
    const id = useTripsStore.getState().openEphemeralTrip(sampleItinerary({ id: 'shared', totalBudget: 10 }));
    panel(id);
    expect(screen.getByRole('region', { name: 'To fix and check' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Re-plan|Move|Swap|Find/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Re-check now' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Save a copy of this trip/)).toBeVisible());
  });

  it('has nothing to check in an empty plan', () => {
    const base = sampleItinerary();
    createTrip({}, { days: base.days.map((d) => ({ ...d, activities: [] })) });
    panel();
    expect(screen.getByRole('heading', { name: 'Nothing to check yet' })).toBeVisible();
  });
});
