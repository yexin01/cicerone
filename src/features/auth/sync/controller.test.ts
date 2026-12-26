/** When syncing happens: debounce, retries, offline, periodic looks, flush and cloud deletion. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Itinerary } from '../../../../shared/schemas.ts';
import { sampleItinerary } from '../../../test/msw/fixtures.ts';
import { createDevice } from '../testing/device.ts';
import type { Device } from '../testing/device.ts';
import { FakeCloud } from '../testing/fakeCloud.ts';
import { TIMING, startSyncController } from './controller.ts';
import type { SyncController } from './controller.ts';
import type { SyncReport } from './engine.ts';
import { RemoteError } from './remote.ts';
import { IDLE_STATUS } from './status.ts';
import type { CloudStatus } from './status.ts';

const TRIP = 'trip-florence';

let cloud: FakeCloud;
let device: Device;
let status: CloudStatus;
let reports: SyncReport[];
let controller: SyncController | undefined;
let online: boolean;

beforeEach(() => {
  vi.useFakeTimers();
  cloud = new FakeCloud();
  // The controller reads the real (here: faked) clock, so the browser's stores must too.
  device = createDevice(
    cloud,
    Object.assign(() => new Date(), { advance: () => undefined }),
  );
  status = IDLE_STATUS;
  reports = [];
  online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
});

afterEach(() => {
  controller?.stop();
  controller = undefined;
  device.stopWatching();
  vi.useRealTimers();
});

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function start(remote = cloud.forUser('user-a'), userId = 'user-a') {
  controller = startSyncController({
    userId,
    trips: device.trips,
    profile: device.profile,
    state: device.state,
    remote: () => remote,
    onStatus: (patch) => (status = { ...status, ...patch }),
    onReport: (report) => reports.push(report),
  });
  await wait(1);
  return controller;
}

const added = () => device.trips.getState().createTrip(sampleItinerary());
const titleInCloud = () => (cloud.live('user-a')[0]!.data as Itinerary).title;
const count = (method: string) => cloud.calls.filter((c) => c === `user-a ${method}`).length;

describe('a profile written while signed in', () => {
  it('is neither shown to nor changed by the next account, also before that one has synced', async () => {
    const memories = () => device.profile.getState().profile.memories.map((m) => m.text);
    const inCloud = (user: string) =>
      (cloud.profiles.get(user)?.data as { memories: { text: string }[] }).memories.map((m) => m.text);
    const change = async (user: string) => {
      controller?.stop();
      device.signIn(user);
      await start(cloud.forUser(user), user);
    };
    await start();
    device.profile.getState().addMemory({ text: 'Of the first', kind: 'like' });
    await controller!.sync();

    online = false;
    await change('user-b');
    expect(memories()).toEqual([]);
    device.profile.getState().addMemory({ text: 'Of the second', kind: 'like' });

    online = true;
    await controller!.sync();
    await change('user-a');
    await controller!.sync();
    expect(memories()).toEqual(['Of the first']);
    expect(inCloud('user-a')).toEqual(['Of the first']);
    expect(inCloud('user-b')).toEqual(['Of the second']);
  });

  it('stays this account’s even if it never gets out, and is not handed to the next one', async () => {
    await start();
    online = false;
    cloud.offline = true;
    device.profile.getState().addMemory({ text: 'Allergic to nuts', kind: 'constraint' });
    controller!.stop();
    device.signOut();
    cloud.offline = false;

    device.signIn('user-b');
    await device.sync();

    expect(cloud.profiles.get('user-b')?.data).toBeUndefined();
    expect(device.profile.getState().profile.memories).toEqual([]);
  });
});

describe('after a change', () => {
  it('sends what is already here at once and says it is saved', async () => {
    added();
    await start();
    expect(cloud.live('user-a')).toHaveLength(1);
    expect(status).toMatchObject({ state: 'synced', pending: 0, error: null });
    expect(status.lastSyncedAt).not.toBeNull();
  });

  it('waits for a quiet moment and then sends once', async () => {
    added();
    await start();
    for (const title of ['F', 'Fl', 'Flo']) {
      device.rename(TRIP, title);
      await wait(TIMING.debounce - 500);
    }
    expect(count('updateTrip')).toBe(0);
    expect(status.pending).toBe(1);
    await wait(500);
    expect(count('updateTrip')).toBe(1);
    expect(titleInCloud()).toBe('Flo');
    expect(status.pending).toBe(0);
  });

  it('does not wait for ever while changes keep coming', async () => {
    added();
    await start();
    for (let i = 0; i < 8; i++) {
      device.rename(TRIP, `Version ${i}`);
      await wait(2000);
    }
    expect(count('updateTrip')).toBeGreaterThanOrEqual(1);
  });

  it('sends a deletion once it can no longer be undone', async () => {
    added();
    await start();
    device.trips.getState().deleteTrip(TRIP);
    await wait(TIMING.debounce);
    expect(cloud.live('user-a')).toHaveLength(1);
    await wait(TIMING.undoWindow);
    expect(cloud.live('user-a')).toHaveLength(0);
  });

  it('sends a deletion made while the clock was months ahead, once it is right again', async () => {
    added();
    await start();
    const now = Date.now();
    vi.setSystemTime(now + 90 * 86_400_000);
    device.trips.getState().deleteTrip(TRIP);
    vi.setSystemTime(now);
    const before = count('listTrips');
    await wait(60_000);
    expect(cloud.live('user-a')).toHaveLength(0);
    expect(count('listTrips') - before).toBeLessThan(5);
  });
});

describe('trouble', () => {
  it('tries again with growing pauses and recovers', async () => {
    added();
    cloud.failures.set('listTrips', new RemoteError('server', 'The server is busy.'));
    await start();
    expect(status).toMatchObject({ state: 'error', error: 'The server is busy.' });
    await wait(TIMING.retryFirst);
    expect(count('listTrips')).toBe(2);
    await wait(TIMING.retryFirst);
    expect(count('listTrips')).toBe(2);
    await wait(TIMING.retryFirst);
    expect(count('listTrips')).toBe(3);

    cloud.failures.clear();
    await wait(TIMING.retryFirst * 4);
    expect(status).toMatchObject({ state: 'synced', error: null });
    expect(cloud.live('user-a')).toHaveLength(1);
  });

  it('backs off instead of spinning when a pass never settles', async () => {
    added();
    // Every write is refused as out of date, however often the row is read again.
    await start({ ...cloud.forUser('user-a'), insertTrip: () => Promise.resolve(null) });
    await wait(60_000);
    // Four passes a run, at 0, 2, 6, 14 and 30 seconds.
    expect(count('listTrips')).toBeLessThanOrEqual(24);
    expect(status.pending).toBe(1);
  });

  it('does not hammer a server that is not set up', async () => {
    cloud.failures.set('listTrips', new RemoteError('setup', 'Cloud storage is not set up.'));
    await start();
    await wait(TIMING.period - 1000);
    expect(count('listTrips')).toBe(1);
    expect(status.state).toBe('error');
  });

  it('says what a table that was never updated means, and does not hammer it either', async () => {
    cloud.outdated = true;
    added();
    await start();
    expect(status).toMatchObject({ state: 'error', pending: 1 });
    expect(status.error).toMatch(/only saved in this browser until this server is updated/);
    await wait(TIMING.period - 1000);
    expect(count('listTrips')).toBe(1);

    cloud.outdated = false;
    await wait(1000);
    expect(status).toMatchObject({ state: 'synced', pending: 0, error: null });
  });

  it('says offline, asks nothing, and catches up when the connection returns', async () => {
    online = false;
    added();
    await start();
    expect(status).toMatchObject({ state: 'offline', pending: 1 });
    expect(cloud.calls).toEqual([]);

    online = true;
    window.dispatchEvent(new Event('online'));
    await wait(1);
    expect(status).toMatchObject({ state: 'synced', pending: 0 });
    expect(cloud.live('user-a')).toHaveLength(1);
  });

  it('calls a dropped connection offline, not an error', async () => {
    cloud.offline = true;
    await start();
    expect(status).toMatchObject({ state: 'offline', error: null });
  });

  it('counts the trips the server does not accept and keeps the rest going', async () => {
    cloud.refused.add(TRIP);
    added();
    device.trips.getState().createTrip(sampleItinerary({ id: 'trip-oslo', title: 'Oslo' }));
    await start();
    expect(status).toMatchObject({ state: 'synced', rejected: 1 });
    expect(cloud.live('user-a')).toHaveLength(1);
  });

  it('sends what was refused again when asked to, also in the middle of a pass, but not by the clock', async () => {
    cloud.refused.add(TRIP);
    added();
    const controller = await start();
    const sent = () => cloud.sent.filter((json) => json.includes(TRIP)).length;
    expect(sent()).toBe(1);
    await wait(2 * TIMING.period);
    expect(sent()).toBe(1);

    cloud.refused.clear();
    const running = controller.sync();
    void controller.sync();
    await running;
    await wait(1);
    expect(status).toMatchObject({ state: 'synced', rejected: 0 });
    expect(cloud.live('user-a')).toHaveLength(1);
  });
});

describe('looking for changes made elsewhere', () => {
  it('looks now and then, and on coming back to the tab', async () => {
    await start();
    expect(count('listTrips')).toBe(1);
    window.dispatchEvent(new Event('focus'));
    await wait(1);
    expect(count('listTrips')).toBe(1);

    await wait(TIMING.stale);
    window.dispatchEvent(new Event('focus'));
    await wait(1);
    expect(count('listTrips')).toBe(2);

    await wait(TIMING.period);
    expect(count('listTrips')).toBeGreaterThanOrEqual(3);
  });

  it('does nothing after being stopped', async () => {
    added();
    const running = await start();
    running.stop();
    const before = cloud.calls.length;
    device.rename(TRIP, 'Later');
    window.dispatchEvent(new Event('online'));
    await wait(TIMING.period * 2);
    expect(cloud.calls).toHaveLength(before);
    await expect(running.sync()).resolves.toBe(false);
  });
});

describe('before signing out', () => {
  it('sends what is waiting without waiting for the debounce or the undo time', async () => {
    added();
    const running = await start();
    device.rename(TRIP, 'Last words');
    const left = running.flush(5000);
    await wait(1);
    await expect(left).resolves.toBe(0);
    expect(titleInCloud()).toBe('Last words');
  });

  it('says how much could not be sent', async () => {
    added();
    const running = await start();
    cloud.offline = true;
    device.rename(TRIP, 'Unsent');
    const left = running.flush(5000);
    await wait(5000);
    await expect(left).resolves.toBe(1);
  });
});

describe('deleting the cloud data', () => {
  it('removes it, keeps the trips here and does not upload them again', async () => {
    added();
    const running = await start();
    await running.deleteCloudData();
    expect(cloud.live('user-a')).toHaveLength(0);
    expect(device.titles()).toEqual(['Two days in Florence']);

    device.rename(TRIP, 'Still mine');
    await wait(TIMING.period * 2);
    expect(cloud.live('user-a')).toHaveLength(0);
    expect(status.localOnly).toBe(1);

    const again = running.addLocalTrips();
    await wait(1);
    await expect(again).resolves.toBe(true);
    expect(titleInCloud()).toBe('Still mine');
  });

  it('does not say it is done when another tab has signed in to another account', async () => {
    added();
    // The server deletes what the account signed in now has there: none of this.
    const running = await start({ ...cloud.forUser('user-a'), purge: () => Promise.resolve() });
    device.state.setActive('user-b');
    await expect(running.deleteCloudData()).rejects.toThrow('another tab');
  });

  it('changes nothing here when the cloud could not be cleared', async () => {
    added();
    const running = await start();
    cloud.failures.set('purge', new RemoteError('server', 'The server is busy.'));
    await expect(running.deleteCloudData()).rejects.toThrow('busy');
    device.rename(TRIP, 'Changed');
    await wait(TIMING.debounce);
    expect(titleInCloud()).toBe('Changed');
  });
});
