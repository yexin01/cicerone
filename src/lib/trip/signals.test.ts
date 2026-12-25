import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS, LearnRequestSchema } from '../../../shared/api.ts';
import type { Itinerary } from '../../../shared/schemas.ts';
import type * as StorageModule from '../../../shared/storage.ts';
import { resetDataLayer, sampleItinerary, url, setupMswServer } from '../../test/msw/server.ts';
import { PROFILE_STORAGE_KEY, useProfileStore } from '../stores/profile.ts';
import { useTripsStore } from '../stores/trips.ts';
import { acceptProposalWithSignals, editTrip, learnFromSignals, recordWishlistSave } from './signals.ts';

vi.mock('../../../shared/storage.ts', async (importOriginal) => {
  const original = await importOriginal<typeof StorageModule>();
  return {
    ...original,
    /** Stands in for the real rules: a Google place gives away nothing but its id. */
    sanitizeForStorage: (itinerary: Itinerary): Itinerary => ({
      ...itinerary,
      days: itinerary.days.map((d) => ({
        ...d,
        activities: d.activities.map((a) => (a.place?.provider === 'google' ? { ...a, description: '' } : a)),
      })),
    }),
  };
});

const server = setupMswServer();

beforeEach(resetDataLayer);

const create = () => useTripsStore.getState().createTrip(sampleItinerary());
const signals = () => useProfileStore.getState().pendingSignals;
const kinds = () => signals().map((s) => `${s.kind}:${s.activity?.title}`);

describe('editTrip', () => {
  it('records what each kind of edit says about the traveler', () => {
    const id = create();
    editTrip(id, [{ op: 'update_activity', activityId: 'duomo', patch: { feedback: 'like' } }]);
    editTrip(id, [{ op: 'update_activity', activityId: 'lunch', patch: { feedback: 'dislike' } }]);
    editTrip(id, [{ op: 'update_activity', activityId: 'duomo', patch: { isLocked: true } }]);
    editTrip(id, [{ op: 'remove_activity', activityId: 'gelato' }]);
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
        activity: { title: 'Bargello', type: 'culture', durationMinutes: 90 },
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
    expect(useProfileStore.getState().profile.affinities.nightlife).toBeGreaterThan(0);
  });

  it('records nothing for repeats, failures, rearranging or read-only trips', () => {
    const id = create();
    editTrip(id, [{ op: 'update_activity', activityId: 'duomo', patch: { feedback: 'like' } }]);
    editTrip(id, [{ op: 'update_activity', activityId: 'duomo', patch: { feedback: 'like' } }]);
    editTrip(id, [{ op: 'remove_activity', activityId: 'nope' }]);
    editTrip(id, [{ op: 'reorder_day', dayNumber: 1, activityIds: ['lunch', 'duomo', 'uffizi'] }]);
    const shared = useTripsStore.getState().openEphemeralTrip(sampleItinerary());
    editTrip(shared, [{ op: 'remove_activity', activityId: 'duomo' }]);
    expect(kinds()).toEqual(['like:Duomo']);
  });

  it('records from the trip as it may be stored', () => {
    const itinerary = sampleItinerary();
    const first = itinerary.days[0]!.activities[0]!;
    first.place = { provider: 'google', id: 'ChIJ' };
    first.description = 'Review text from the provider';
    const id = useTripsStore.getState().createTrip(itinerary);
    editTrip(id, [{ op: 'remove_activity', activityId: 'duomo' }]);
    expect(localStorage.getItem(PROFILE_STORAGE_KEY)).not.toContain('Review text');
    expect(kinds()).toEqual(['removed:Duomo']);
  });

  it('records accepted proposals', () => {
    const id = create();
    const pid = useTripsStore.getState().addProposal(id, {
      id: 'c',
      summary: 'Add gelato',
      ops: [
        {
          op: 'add_activity',
          dayNumber: 1,
          activity: { title: 'Gelato', type: 'food', durationMinutes: 30 },
        },
      ],
    })!;
    expect(acceptProposalWithSignals(id, pid)?.applied).toBe(1);
    expect(kinds()).toEqual(['added:Gelato']);
    expect(acceptProposalWithSignals(id, pid)).toBeNull();
    expect(signals()).toHaveLength(1);
  });

  it('records wishlist saves', () => {
    recordWishlistSave({ name: 'Mercato', category: 'food', note: 'Great lampredotto' }, 'Florence');
    expect(signals()[0]).toMatchObject({
      kind: 'wishlist',
      activity: { title: 'Mercato', type: 'food', destination: 'Florence' },
    });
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
    recordWishlistSave({ name: 'Mercato' });
    await expect(learnFromSignals()).resolves.toBe(1);
    expect(sent).toBe(1);
    expect(signals()).toEqual([]);
    expect(useProfileStore.getState().suggestions).toHaveLength(1);
  });

  it('keeps the signals when sending fails', async () => {
    server.use(http.post(url(API_PATHS.profileLearn), () => new HttpResponse(null, { status: 500 })));
    recordWishlistSave({ name: 'Mercato' });
    await expect(learnFromSignals()).rejects.toMatchObject({ code: 'internal' });
    expect(signals()).toHaveLength(1);
  });

  it('records and sends nothing while learning is off', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    useProfileStore.getState().setLearningEnabled(false);
    editTrip(create(), [{ op: 'remove_activity', activityId: 'duomo' }]);
    await expect(learnFromSignals()).resolves.toBe(0);
    expect(signals()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
