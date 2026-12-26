import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlternativesRequestSchema, API_PATHS } from '../../../shared/api.ts';
import type { ItineraryOp } from '../../../shared/ops.ts';
import { useProfileStore } from '../../lib/stores/profile.ts';
import { useTripsStore } from '../../lib/stores/trips.ts';
import { useUiStore } from '../../lib/stores/ui.ts';
import {
  createQueryWrapper,
  placeDetails,
  publicConfig,
  resetDataLayer,
  sampleItinerary,
  setupMswServer,
  url,
} from '../../test/msw/server.ts';
import { AlternativesDialog } from './index.ts';

const server = setupMswServer();
beforeEach(() => {
  resetDataLayer();
  useTripsStore.getState().createTrip(sampleItinerary());
});

const titles = () => useTripsStore.getState().trips['trip-florence']!.days[0]!.activities.map((a) => a.title);

/** Two suggestions: one matched to a place, one not. */
const suggestions = {
  alternatives: [
    {
      id: 'alt-1',
      summary: 'Swap Uffizi for Bargello',
      rationale: 'Sculpture, and far shorter queues.',
      ops: [
        {
          op: 'replace_activity',
          activityId: 'uffizi',
          activity: {
            title: 'Bargello',
            type: 'culture',
            durationMinutes: 90,
            estimatedCost: 4,
            coordinates: { lat: 43.7704, lng: 11.2581 },
            place: { provider: 'osm', id: 'osm:way/5', name: 'Bargello' },
          },
        },
      ],
    },
    {
      id: 'alt-2',
      summary: 'Swap Uffizi for a walk',
      ops: [
        {
          op: 'replace_activity',
          activityId: 'uffizi',
          activity: { title: 'Lungarno walk', type: 'leisure', durationMinutes: 60 },
        },
      ],
    },
  ],
};

/** Open 08:00 to 19:00 every day. */
const hours = {
  periods: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
    open: { day, hour: 8, minute: 0 },
    close: { day, hour: 19, minute: 0 },
  })),
};

const hints: Array<string | undefined> = [];
function answering() {
  hints.length = 0;
  server.use(
    http.post(url(API_PATHS.tripsAlternatives), async ({ request }) => {
      hints.push(AlternativesRequestSchema.parse(await request.json()).hint);
      return HttpResponse.json(suggestions);
    }),
    http.get(url(API_PATHS.placesDetails), () =>
      HttpResponse.json({ place: placeDetails({ id: 'osm:way/5', openingHours: hours }) }),
    ),
  );
}

function open(onOpenChange: (open: boolean) => void = () => {}, initialHint?: string) {
  return render(
    <AlternativesDialog
      tripId="trip-florence"
      activityId="uffizi"
      open
      onOpenChange={onOpenChange}
      initialHint={initialHint}
    />,
    { wrapper: createQueryWrapper() },
  );
}
const dialog = () => screen.getByRole('dialog', { name: 'Alternatives for Uffizi' });
const list = () => screen.findByRole('list', { name: 'Suggestions' });

describe('AlternativesDialog', () => {
  it('shows each suggestion with its reason, price, distance and whether it is open', async () => {
    answering();
    open();
    const [first, second] = within(await list()).getAllByRole('listitem');
    expect(first).toHaveTextContent('Bargello');
    expect(first).toHaveTextContent('Sculpture, and far shorter queues.');
    expect(first).toHaveTextContent('About €4, €6 less than now');
    expect(first).toHaveTextContent('distance in a straight line');
    expect(await within(first!).findByText('Open at 14:30')).toBeVisible();
    expect(second).toHaveTextContent('Lungarno walk');
    expect(second).toHaveTextContent('Not verified');
  });

  it('compares prices only where both are known', async () => {
    answering();
    useTripsStore
      .getState()
      .applyOps(
        'trip-florence',
        [{ op: 'update_activity', activityId: 'uffizi', patch: { estimatedCost: 0 } }],
        {
          source: 'user',
        },
      );
    open();
    const [first] = within(await list()).getAllByRole('listitem');
    expect(first).toHaveTextContent('About €4');
    expect(first).not.toHaveTextContent(/than now/);
  });

  it('does not promise real places in the demo', async () => {
    server.use(http.get(url(API_PATHS.config), () => HttpResponse.json(publicConfig('demo'))));
    answering();
    open();
    expect(await screen.findByText(/Sample places from the demo/)).toBeVisible();
    expect(screen.queryByText(/Real places/)).not.toBeInTheDocument();
  });

  it('pins the suggestions on the map while it is open', async () => {
    answering();
    const view = open();
    await list();
    await waitFor(() =>
      expect(useUiStore.getState().previewPlaces).toMatchObject({
        source: 'alternatives',
        places: [{ name: 'Bargello' }],
      }),
    );
    view.unmount();
    expect(useUiStore.getState().previewPlaces).toBeNull();
  });

  it('swaps as one undoable step, records it and closes', async () => {
    const painting: ItineraryOp = {
      op: 'update_activity',
      activityId: 'uffizi',
      patch: { tags: ['painting'] },
    };
    useTripsStore.getState().applyOps('trip-florence', [painting], { source: 'user' });
    answering();
    const closed = vi.fn();
    open(closed);
    await userEvent.click(await screen.findByRole('button', { name: 'Swap in Bargello' }));
    expect(titles()).toEqual(['Duomo', 'Trattoria Mario', 'Bargello']);
    expect(closed).toHaveBeenCalledWith(false);
    expect(useProfileStore.getState().pendingSignals.map((s) => s.kind)).toContain('replaced');
    expect(useTripsStore.getState().undo('trip-florence')).toMatch(/Bargello/);
    expect(titles()).toEqual(['Duomo', 'Trattoria Mario', 'Uffizi']);
    expect(useProfileStore.getState().pendingSignals).toEqual([]);
  });

  it('leaves the rest of the day at its times when the new stop is shorter', async () => {
    server.use(
      http.post(url(API_PATHS.tripsAlternatives), () =>
        HttpResponse.json({
          alternatives: [
            {
              id: 'alt-1',
              summary: 'Swap Duomo for a quick look',
              ops: [
                {
                  op: 'replace_activity',
                  activityId: 'duomo',
                  activity: { title: 'Baptistery', type: 'culture', durationMinutes: 15 },
                },
              ],
            },
          ],
        }),
      ),
    );
    render(<AlternativesDialog tripId="trip-florence" activityId="duomo" open onOpenChange={() => {}} />, {
      wrapper: createQueryWrapper(),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Swap in Baptistery' }));
    const day = useTripsStore.getState().trips['trip-florence']!.days[0]!;
    expect(day.activities.map((a) => [a.title, a.time])).toEqual([
      ['Baptistery', '09:00'],
      ['Trattoria Mario', '12:30'],
      ['Uffizi', '14:30'],
    ]);
  });

  it('sends the steer the traveler picked or typed', async () => {
    answering();
    open(() => {}, 'indoors');
    await list();
    expect(screen.getByRole('button', { name: 'Indoors' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Cheaper' }));
    await waitFor(() => expect(hints.at(-1)).toBe('cheaper'));
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Describe what you want instead' }),
      'somewhere with a view{Enter}',
    );
    await waitFor(() => expect(hints.at(-1)).toBe('somewhere with a view'));
    expect(hints[0]).toBe('indoors');
    // food steers are for meals only
    expect(screen.queryByRole('button', { name: 'Vegetarian' })).not.toBeInTheDocument();
  });

  it('says so when nothing suitable is found', async () => {
    server.use(http.post(url(API_PATHS.tripsAlternatives), () => HttpResponse.json({ alternatives: [] })));
    open();
    expect(await screen.findByRole('heading', { name: 'Nothing suitable nearby' })).toBeVisible();
  });

  it('offers to try again after a failure', async () => {
    server.use(
      http.post(
        url(API_PATHS.tripsAlternatives),
        () =>
          HttpResponse.json(
            { error: { code: 'provider_error', message: 'The model is busy.' } },
            { status: 502 },
          ),
        { once: true },
      ),
    );
    open();
    expect(await screen.findByText('The model is busy.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Swap in Bargello' })).toBeVisible();
  });

  it('explains that suggestions need a language model, without asking', async () => {
    let asked = false;
    server.use(
      http.get(url(API_PATHS.config), () =>
        HttpResponse.json(publicConfig('openData', { features: { ...publicConfig().features, llm: false } })),
      ),
      http.post(url(API_PATHS.tripsAlternatives), () => {
        asked = true;
        return HttpResponse.json({ alternatives: [] });
      }),
    );
    open();
    expect(await screen.findByText('Suggestions are not available')).toBeVisible();
    expect(within(dialog()).queryByRole('group', { name: 'Steer the suggestions' })).not.toBeInTheDocument();
    expect(asked).toBe(false);
  });

  it('stops the request when it is closed', async () => {
    let signal: AbortSignal | undefined;
    server.use(
      http.post(url(API_PATHS.tripsAlternatives), ({ request }) => {
        signal = request.signal;
        return new Promise<never>(() => {});
      }),
    );
    const view = open();
    await waitFor(() => expect(signal).toBeDefined());
    view.unmount();
    await waitFor(() => expect(signal?.aborted).toBe(true));
  });
});
