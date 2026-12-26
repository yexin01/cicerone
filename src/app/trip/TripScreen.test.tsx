import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Activity, Itinerary } from '../../../shared/schemas.ts';
import { setViewport } from '../../components/ui/testing/environment.ts';
import { useGenerationStore } from '../../lib/stores/generation.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import {
  createQueryWrapper,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
} from '../../test/msw/server.ts';
import { LAYOUT_STORAGE_KEY } from './layoutPreferences.ts';
import { TripScreen } from './TripScreen.tsx';

// The real map needs a painted page; its behaviour is covered end to end.
const broken = vi.hoisted(() => ({ map: false }));
vi.mock('../../features/map/index.ts', () => ({
  TripMap: () => {
    if (broken.map) throw new Error('map exploded');
    return <p>map</p>;
  },
}));

setupMswServer();
afterEach(() => vi.useRealTimers());
beforeEach(() => {
  resetDataLayer();
  broken.map = false;
  setViewport(1280);
  useTripsStore.getState().createTrip(sampleItinerary());
  useTripsStore
    .getState()
    .createTrip(sampleItinerary({ id: 'trip-rome', title: 'Rome', destination: 'Rome' }));
});

const Wrapper = createQueryWrapper();
const open = (id: string) =>
  render(
    <Wrapper>
      <TripScreen key={id} tripId={id} />
    </Wrapper>,
  );
const views = () => screen.getByRole('navigation', { name: 'Trip views' });
const panelButton = (name: string) => within(views()).getByRole('button', { name: new RegExp(`^${name}`) });

describe('TripScreen', () => {
  it('says so when the trip does not exist', () => {
    open('nope');
    expect(screen.getByRole('heading', { level: 1, name: 'We could not find that trip' })).toBeVisible();
  });

  it('counts the plan that made a trip as seen once the trip is open', async () => {
    const runs = useGenerationStore.getState;
    const { logistics } = sampleItinerary();
    const input = { destination: 'Rome', startDate: '2026-05-04', durationDays: 2, travelers: 2 };
    const id = await runs().startGeneration({ input: { ...input, interests: [], logistics } });
    const other = open('trip-rome');
    expect(runs().generation?.status).toBe('succeeded');
    other.unmount();
    open(id);
    expect(runs().generation).toBeNull();
  });

  it('carries nothing over from another trip', async () => {
    const first = open('trip-florence');
    act(() => {
      useUiStore.getState().select('duomo', { dayNumber: 2 });
      useUiStore.getState().setPreviewPlaces({ source: 'chat', places: [] });
    });
    first.unmount();
    open('trip-rome');
    await waitFor(() => expect(useUiStore.getState().tripId).toBe('trip-rome'));
    expect(useUiStore.getState()).toMatchObject({
      selectedDayNumber: null,
      selectedActivityId: null,
      previewPlaces: null,
      activePanel: null,
    });
  });

  it('keeps the trip usable when one part crashes', () => {
    broken.map = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    open('trip-florence');
    expect(screen.getByRole('alert')).toHaveTextContent('The map could not be shown');
    expect(screen.getByRole('listitem', { name: 'Duomo' })).toBeVisible();
  });

  it('reopens the last panel on a desktop and remembers closing it', async () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ activePanel: 'budget' }));
    open('trip-florence');
    expect(panelButton('Budget')).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(panelButton('Budget'));
    expect(JSON.parse(localStorage.getItem(LAYOUT_STORAGE_KEY) ?? '{}')).toMatchObject({ activePanel: null });
    expect(useUiStore.getState().activePanel).toBeNull();
  });

  it('does not cover a phone with last time’s panel', () => {
    setViewport(390);
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ activePanel: 'budget' }));
    open('trip-florence');
    expect(panelButton('Budget')).toHaveAttribute('aria-pressed', 'false');
  });

  it('opens a panel asked for from inside the plan and takes focus along', async () => {
    open('trip-florence');
    // until drag and drop has arrived (a chunk of its own) the plan takes no input
    await waitFor(() => expect(document.querySelector('[inert][aria-busy="true"]')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'More actions for Duomo' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Ask Cicerone' }));
    const box = await screen.findByRole('textbox', { name: 'Message Cicerone' });
    await waitFor(() => expect(box).toHaveFocus());
    expect(box).toHaveValue('About Duomo: ');
  });

  /** The sample trip with every stop matched to a place. */
  const matched = (overrides: Partial<Itinerary>, changes: Partial<Activity> = {}): Itinerary => {
    const trip = sampleItinerary(overrides);
    const days = trip.days.map((day) => ({
      ...day,
      activities: day.activities.map((a): Activity => ({
        ...a,
        place: { provider: 'osm', id: `osm:node/${a.id}` },
        verification: 'verified',
        ...(a.id === 'duomo' ? changes : {}),
      })),
    }));
    return { ...trip, days };
  };

  it('does not raise an alarm over things that are only worth knowing', () => {
    // Days ahead, or the note would be about something that is over.
    vi.setSystemTime(new Date('2026-05-01T12:00:00Z'));
    const note = {
      code: 'booking_recommended' as const,
      severity: 'info' as const,
      message: 'Booking ahead is recommended.',
    };
    const checked = { id: 'booked', verifiedAt: '2026-05-01T11:59:00Z' };
    useTripsStore.getState().createTrip(matched(checked, { warnings: [note] }));
    open('booked');
    expect(screen.getByRole('button', { name: /^Trip health: ?1 note$/ })).toBeVisible();
    expect(panelButton('Health')).toHaveAccessibleName('Health');
  });

  it('calls a plan free of problems only once somebody has looked', () => {
    const found = (id: string, overrides: Partial<Itinerary>) => {
      useTripsStore.getState().createTrip(matched({ id, ...overrides }));
      return open(id);
    };
    const never = found('never-looked', {});
    expect(screen.getByRole('button', { name: /^Trip health: ?No problems so far$/ })).toBeVisible();
    never.unmount();
    found('looked', { verifiedAt: new Date().toISOString() });
    expect(screen.getByRole('button', { name: /^Trip health: ?No problems found$/ })).toBeVisible();
  });

  it('renames the trip as an undoable edit', async () => {
    open('trip-florence');
    await userEvent.click(screen.getByRole('button', { name: 'Edit title' }));
    const field = screen.getByRole('textbox', { name: 'Trip title' });
    await userEvent.clear(field);
    await userEvent.type(field, 'Spring in Florence{Enter}');
    expect(screen.getByRole('heading', { level: 1, name: 'Spring in Florence' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Edit title' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Two days in Florence' })).toBeVisible();
  });

  it('hides everything that edits on a shared trip', () => {
    const id = useTripsStore.getState().openEphemeralTrip(sampleItinerary({ id: 'from-link' }));
    open(id);
    expect(screen.getByRole('button', { name: 'Save a copy' })).toBeVisible();
    for (const name of ['Edit title', 'Undo', /^Remove /]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(within(views()).queryByRole('button', { name: /^Chat/ })).not.toBeInTheDocument();
  });
});
