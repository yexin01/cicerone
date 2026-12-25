/** Short share links against the real client library and a stand-in for the database. */

import { createClient } from '@supabase/supabase-js';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Itinerary } from '../../../shared/schemas.ts';
import { sampleItinerary, setupMswServer } from '../../test/msw/server.ts';
import { createShareBackend } from './shareBackend.ts';
import { createClock, createDevice } from './testing/device.ts';
import type { Device } from './testing/device.ts';
import { FakeCloud } from './testing/fakeCloud.ts';

const server = setupMswServer();
const TRAVELS = 'https://project.example/rest/v1/travels';
const RPC = 'https://project.example/rest/v1/rpc/get_shared_travel';
const TOKEN = '3f2b6c1a-9d4e-4b7a-8c11-2f5a9e0d7b42';
const TRIP = 'trip-florence';

let cloud: FakeCloud;
let device: Device;
let userId: string | null;
/** The `share_token` and `share_data` columns of the one row. */
let shared: { share_token: string | null; share_data: Itinerary | null };
let patches: { search: URLSearchParams; body: Record<string, unknown> }[];

const client = createClient('https://project.example', 'anon-key', {
  auth: { persistSession: false, autoRefreshToken: false },
  db: { retry: false },
});

const backend = () =>
  createShareBackend({
    client: () => Promise.resolve(client),
    userId: () => userId,
    // Like the controller, which reports a failed pass instead of throwing.
    sync: () => device.sync().catch(() => false),
    trips: device.trips,
    state: device.state,
  });

beforeEach(() => {
  cloud = new FakeCloud();
  device = createDevice(cloud, createClock());
  userId = 'user-a';
  shared = { share_token: null, share_data: null };
  patches = [];
  server.use(
    http.get(TRAVELS, () => HttpResponse.json([{ share_token: shared.share_token }])),
    http.patch(TRAVELS, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      patches.push({ search: new URL(request.url).searchParams, body });
      if ('share_data' in body) shared.share_data = body.share_data as Itinerary | null;
      // As the trigger does: a new token is the database's own.
      if ('share_token' in body) shared.share_token = body.share_token === null ? null : TOKEN;
      return HttpResponse.json([{ share_token: shared.share_token }]);
    }),
    http.post(RPC, async ({ request }) => {
      const { p_token } = (await request.json()) as { p_token: string };
      return HttpResponse.json(p_token === shared.share_token ? shared.share_data : null);
    }),
  );
});

const personal = (): Itinerary => {
  const trip = sampleItinerary();
  const stop = trip.days[0]!.activities[0]!;
  stop.place = { provider: 'google', id: 'ChIJ-google', address: 'Piazza del Duomo' };
  stop.imageUrl = 'https://lh3.googleusercontent.com/photo';
  trip.verifiedAt = new Date().toISOString();
  return trip;
};

describe('making a link', () => {
  it('syncs the trip first, then stores a copy without Google content under a new token', async () => {
    device.trips.getState().createTrip(sampleItinerary());
    const link = await backend().create(TRIP, personal());

    expect(link).toEqual({ token: TOKEN, url: `${window.location.origin}/shared/${TOKEN}` });
    expect(cloud.live('user-a')).toHaveLength(1);
    const copy = patches[0]!.body.share_data as Itinerary;
    const sent = JSON.stringify(copy);
    expect(sent).toContain('ChIJ-google');
    expect(sent).not.toContain('Piazza del Duomo');
    expect(sent).not.toContain('googleusercontent');
    expect(copy.days[0]!.activities[0]!.coordinates).toBeUndefined();
    expect(patches[0]!.search.get('user_id')).toBe('eq.user-a');
    expect(device.trips.getState().meta[TRIP]?.cloud?.shareToken).toBe(TOKEN);
  });

  it('does not make the trip look changed', async () => {
    device.trips.getState().createTrip(sampleItinerary());
    await backend().create(TRIP, sampleItinerary());
    expect(device.pending()).toBe(0);
  });

  it('keeps the token of a link that exists', async () => {
    device.trips.getState().createTrip(sampleItinerary());
    const share = backend();
    await share.create(TRIP, sampleItinerary());
    await share.create(TRIP, sampleItinerary({ title: 'Florence again' }));
    expect(patches[1]!.body).not.toHaveProperty('share_token');
    expect(shared.share_data).toMatchObject({ title: 'Florence again' });
  });

  it('needs an account and a synced trip', async () => {
    userId = null;
    await expect(backend().create(TRIP, sampleItinerary())).rejects.toThrow(/Sign in/);
    userId = 'user-a';
    cloud.offline = true;
    device.trips.getState().createTrip(sampleItinerary());
    await expect(backend().create(TRIP, sampleItinerary())).rejects.toThrow(/not in your account/);
    expect(patches).toEqual([]);
  });
});

describe('opening and removing a link', () => {
  it('returns the shared copy to anyone with the token', async () => {
    device.trips.getState().createTrip(sampleItinerary());
    await backend().create(TRIP, personal());
    userId = null;
    const opened = await backend().get(TOKEN);
    expect(opened?.title).toBe('Two days in Florence');
    await expect(backend().get('9b1d7a52-0c3e-4f8a-b6d4-71e2c5a8f903')).resolves.toBeNull();
  });

  it('asks nothing for something that is not a token', async () => {
    const calls = vi.spyOn(window, 'fetch');
    await expect(backend().get("x' or true --")).resolves.toBeNull();
    expect(calls).not.toHaveBeenCalled();
  });

  it('clears the token and the copy', async () => {
    device.trips.getState().createTrip(sampleItinerary());
    const share = backend();
    await share.create(TRIP, sampleItinerary());
    patches = [];
    await share.revoke(TRIP);

    expect(shared).toEqual({ share_token: null, share_data: null });
    expect(patches.map((p) => p.body)).toEqual([
      { share_token: null, share_data: null },
      { share_token: null, share_data: null },
    ]);
    expect(patches.every((p) => p.search.get('user_id') === 'eq.user-a')).toBe(true);
    expect(device.trips.getState().meta[TRIP]?.cloud?.shareToken).toBeUndefined();
    await expect(share.get(TOKEN)).resolves.toBeNull();
  });

  it('fails loudly when the link could not be removed', async () => {
    server.use(http.patch(TRAVELS, () => HttpResponse.error()));
    await expect(backend().revoke(TRIP)).rejects.toThrow(/reach the server/);
  });
});
