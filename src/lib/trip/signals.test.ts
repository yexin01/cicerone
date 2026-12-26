import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS, LearnRequestSchema } from '../../../shared/api.ts';
import type { ItineraryOp } from '../../../shared/ops.ts';
import { resetDataLayer, sampleItinerary, url, setupMswServer } from '../../test/msw/server.ts';
import { PROFILE_STORAGE_KEY, useProfileStore } from '../stores/profile.ts';
import { useTripsStore } from '../stores/trips.ts';
import { acceptProposalWithSignals, editTrip, learnFromSignals, saveIdea } from './signals.ts';

const server = setupMswServer();

beforeEach(resetDataLayer);

const TAGS: Record<string, string[]> = {
  duomo: ['church', 'indoor'],
  lunch: ['trattoria', 'indoor'],
  uffizi: ['museum', 'indoor'],
  boboli: ['garden', 'outdoor'],
  gelato: ['gelato', 'outdoor'],
};
/** The sample trip, with the kind of tags a planned trip has. */
function tagged(tags = TAGS) {
  const trip = sampleItinerary();
  for (const activity of trip.days.flatMap((d) => d.activities)) activity.tags = tags[activity.id] ?? [];
  return trip;
}
const create = (tags = TAGS) => useTripsStore.getState().createTrip(tagged(tags));
const signals = () => useProfileStore.getState().pendingSignals;
const kinds = () => signals().map((s) => `${s.kind}:${s.activity?.title}`);
const affinities = () => useProfileStore.getState().profile.affinities;
const remove = (activityId: string): ItineraryOp => ({ op: 'remove_activity', activityId });
const saveMarket = (tripId = create()) =>
  saveIdea(
    tripId,
    {
      id: 'idea',
      type: 'text',
      content: 'Mercato, great lampredotto',
      places: [{ name: 'Mercato', category: 'shopping', note: 'Great lampredotto' }],
    },
    'Save 1 place',
  );

describe('editTrip', () => {
  it('records what each kind of edit says about the traveler', () => {
    const id = create();
    editTrip(id, [{ op: 'update_activity', activityId: 'duomo', patch: { feedback: 'like' } }]);
    editTrip(id, [{ op: 'update_activity', activityId: 'lunch', patch: { feedback: 'dislike' } }]);
    editTrip(id, [{ op: 'update_activity', activityId: 'duomo', patch: { isLocked: true } }]);
    editTrip(id, [remove('gelato')]);
    editTrip(id, [
      {
        op: 'add_activity',
        dayNumber: 2,
        activity: { title: 'Jazz bar', type: 'nightlife', durationMinutes: 90, tags: ['live_music'] },
      },
    ]);
    editTrip(id, [
      {
        op: 'replace_activity',
        activityId: 'uffizi',
        activity: { title: 'Bargello', type: 'culture', durationMinutes: 90, tags: ['sculpture'] },
      },
    ]);
    expect(kinds()).toEqual([
      'like:Duomo',
      'dislike:Trattoria Mario',
      'locked:Duomo',
      'removed:Gelateria',
      'added:Jazz bar',
      'replaced:Uffizi',
      'added:Bargello',
    ]);
    expect(signals()[0]?.activity?.destination).toBe('Florence');
    expect(affinities().nightlife).toBeGreaterThan(0);
  });

  it('counts what was taken out only when the plan has none of its kind left', () => {
    const id = create({ ...TAGS, duomo: ['museum', 'indoor'] });
    // Making room: another museum stays, and so does something to eat.
    editTrip(id, [remove('uffizi')]);
    expect(signals()).toEqual([]);
    editTrip(id, [remove('duomo')]);
    expect(signals()).toMatchObject([
      { kind: 'removed', activity: { title: 'Duomo', type: 'culture', tags: ['museum'] } },
    ]);
    expect(affinities()).toEqual({ museum: -0.15 });
  });

  it('learns nothing from a change that is no matter of taste', () => {
    const id = create();
    expect(editTrip(id, [remove('uffizi')], { taste: false })?.applied).toBe(1);
    expect(signals()).toEqual([]);
    expect(affinities()).toEqual({});
  });

  it('takes back what an undone edit said, and learns it again when it is redone', () => {
    const id = create();
    editTrip(id, [{ op: 'update_activity', activityId: 'boboli', patch: { feedback: 'like' } }]);
    const before = affinities();
    editTrip(id, [remove('uffizi')]);
    expect(kinds()).toEqual(['like:Boboli Gardens', 'removed:Uffizi']);

    useTripsStore.getState().undo(id);
    expect(kinds()).toEqual(['like:Boboli Gardens']);
    expect(affinities()).toEqual(before);

    useTripsStore.getState().redo(id);
    expect(kinds()).toEqual(['like:Boboli Gardens', 'removed:Uffizi']);
    expect(affinities().museum).toBe(-0.15);

    useTripsStore.getState().undo(id);
    useTripsStore.getState().undo(id);
    expect(signals()).toEqual([]);
    expect(affinities()).toEqual({});
  });

  it('records nothing for repeats, failures, rearranging or read-only trips', () => {
    const id = create();
    editTrip(id, [{ op: 'update_activity', activityId: 'duomo', patch: { feedback: 'like' } }]);
    editTrip(id, [{ op: 'update_activity', activityId: 'duomo', patch: { feedback: 'like' } }]);
    editTrip(id, [remove('nope')]);
    editTrip(id, [{ op: 'reorder_day', dayNumber: 1, activityIds: ['lunch', 'duomo', 'uffizi'] }]);
    const shared = useTripsStore.getState().openEphemeralTrip(tagged());
    editTrip(shared, [remove('duomo')]);
    expect(kinds()).toEqual(['like:Duomo']);
  });

  it('keeps nothing of a provider place in the stored profile', () => {
    const itinerary = tagged();
    const first = itinerary.days[0]!.activities[0]!;
    first.place = { provider: 'google', id: 'ChIJ', name: 'Provider name', address: 'Provider address' };
    first.coordinates = { lat: 43.7731, lng: 11.256 };
    const id = useTripsStore.getState().createTrip(itinerary);
    editTrip(id, [remove('duomo')]);
    expect(localStorage.getItem(PROFILE_STORAGE_KEY)).not.toMatch(/Provider|43\.77/);
    expect(kinds()).toEqual(['removed:Duomo']);
  });

  it('learns from what an accepted suggestion adds, not from what the assistant took out for it', () => {
    const id = create();
    const pid = useTripsStore.getState().addProposal(id, {
      id: 'c',
      summary: 'It will rain: a market instead of the gardens',
      ops: [
        remove('boboli'),
        {
          op: 'add_activity',
          dayNumber: 2,
          activity: { title: 'Mercato Centrale', type: 'food', durationMinutes: 60, tags: ['market'] },
        },
      ],
    })!;
    expect(acceptProposalWithSignals(id, pid)?.applied).toBe(2);
    expect(kinds()).toEqual(['added:Mercato Centrale']);
    expect(affinities()).toEqual({ market: 0.15 });
    expect(acceptProposalWithSignals(id, pid)).toBeNull();
    expect(signals()).toHaveLength(1);

    useTripsStore.getState().undo(id);
    expect(signals()).toEqual([]);
    expect(affinities()).toEqual({});
  });

  it('records saved ideas until the save is undone', () => {
    const id = create();
    saveMarket(id);
    expect(signals()).toMatchObject([
      { kind: 'wishlist', activity: { title: 'Mercato', type: 'shopping', destination: 'Florence' } },
    ]);
    useTripsStore.getState().undo(id);
    expect(useTripsStore.getState().trips[id]!.wishlist).toEqual([]);
    expect(signals()).toEqual([]);
    expect(affinities()).toEqual({});
  });
});

describe('learnFromSignals', () => {
  it('sends the queue once and keeps the suggestions for approval', async () => {
    let sent = 0;
    server.use(
      http.post(url(API_PATHS.profileLearn), async ({ request }) => {
        sent += LearnRequestSchema.parse(await request.json()).signals.length;
        return HttpResponse.json({
          suggestions: [
            {
              id: 's',
              text: 'Likes markets',
              kind: 'like',
              source: 'feedback',
              createdAt: '2026-05-01T00:00:00Z',
            },
          ],
        });
      }),
    );
    await expect(learnFromSignals()).resolves.toBe(0);
    saveMarket();
    await expect(learnFromSignals()).resolves.toBe(1);
    expect(sent).toBe(1);
    expect(signals()).toEqual([]);
    expect(useProfileStore.getState().suggestions).toHaveLength(1);
  });

  it('keeps the signals when sending fails', async () => {
    server.use(http.post(url(API_PATHS.profileLearn), () => new HttpResponse(null, { status: 500 })));
    saveMarket();
    await expect(learnFromSignals()).rejects.toMatchObject({ code: 'internal' });
    expect(signals()).toHaveLength(1);
  });

  it('records and sends nothing while learning is off', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    useProfileStore.getState().setLearningEnabled(false);
    editTrip(create(), [remove('duomo')]);
    await expect(learnFromSignals()).resolves.toBe(0);
    expect(signals()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
