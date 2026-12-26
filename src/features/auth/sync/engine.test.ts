import { beforeEach, describe, expect, it, vi } from 'vitest';
import { v1Trip } from '../../../../shared/__fixtures__/v1-trip.ts';
import { createDefaultProfile } from '../../../../shared/profile.ts';
import type { TravelerProfile } from '../../../../shared/profile.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import { sampleItinerary } from '../../../test/msw/fixtures.ts';
import { createMemoryStorage } from '../../../lib/stores/persistence.ts';
import { PROFILE_STORAGE_KEY } from '../../../lib/stores/profile.ts';
import { createClock, createDevice, createLimitedStorage } from '../testing/device.ts';
import type { Clock, Device } from '../testing/device.ts';
import { FakeCloud } from '../testing/fakeCloud.ts';
import { adoptLocalTrips, detachAll, localOnlyTrips, profileStaysLocal, syncOnce } from './engine.ts';
import { mergeProfiles, profileBase } from './profileMerge.ts';
import { RemoteError } from './remote.ts';
import { SYNC_STORAGE_KEY } from './state.ts';

let cloud: FakeCloud;
let clock: Clock;

beforeEach(() => {
  cloud = new FakeCloud();
  clock = createClock();
});

const florence = (overrides: Partial<Itinerary> = {}) => sampleItinerary(overrides);
const oslo = (overrides: Partial<Itinerary> = {}) =>
  sampleItinerary({ id: 'trip-oslo', destination: 'Oslo', title: 'Oslo', ...overrides });
const rowsOf = (user = 'user-a') => cloud.live(user);
const rowFor = (clientId: string) =>
  [...cloud.rows.values()].find((r) => (r.clientId ?? r.rowId) === clientId)!;
const titleIn = (clientId: string) => (rowFor(clientId).data as Itinerary).title;

/** Two devices signed in to one account, both holding the same synced trip. */
async function twoDevices() {
  const laptop = createDevice(cloud, clock);
  const phone = createDevice(cloud, clock);
  laptop.trips.getState().createTrip(florence());
  await laptop.sync();
  await phone.sync();
  return { laptop, phone, id: 'trip-florence' };
}

describe('first sync', () => {
  it('uploads what is only in this browser', async () => {
    const device = createDevice(cloud, clock);
    device.trips.getState().createTrip(florence());
    const report = await device.sync();
    expect(report.uploaded).toBe(1);
    expect(rowsOf()).toHaveLength(1);
    expect(rowsOf()[0]).toMatchObject({ clientId: 'trip-florence', destination: 'Florence' });
    expect(device.trips.getState().meta['trip-florence']?.cloud?.id).toBe(rowsOf()[0]!.rowId);
  });

  it('brings down what is only in the cloud', async () => {
    const { phone } = await twoDevices();
    expect(phone.titles()).toEqual(['Two days in Florence']);
    expect(phone.trips.getState().meta['trip-florence']?.origin).toBe('cloud');
  });

  it('does nothing further once both sides agree', async () => {
    const { laptop, phone } = await twoDevices();
    const before = cloud.writes().length;
    for (let round = 0; round < 3; round++) {
      const [a, b] = [await laptop.sync(), await phone.sync()];
      expect([a.uploaded, b.uploaded, a.updated, b.updated]).toEqual([0, 0, [], []]);
      expect(a.again || b.again).toBe(false);
    }
    expect(cloud.writes()).toHaveLength(before);
    expect(laptop.pending()).toBe(0);
    expect(phone.pending()).toBe(0);
  });

  it('links identical copies on a second device without duplicating them', async () => {
    const laptop = createDevice(cloud, clock);
    laptop.trips.getState().createTrip(florence());
    await laptop.sync();
    // The same trip reached the phone by a backup file.
    const phone = createDevice(cloud, clock);
    phone.trips.getState().importTrips([laptop.trip('trip-florence')]);
    const writes = cloud.writes().length;
    await phone.sync();
    expect(phone.titles()).toEqual(['Two days in Florence']);
    expect(cloud.writes()).toHaveLength(writes);
  });

  it('keeps both when the copies differ, the newer one under the original id', async () => {
    const laptop = createDevice(cloud, clock);
    const phone = createDevice(cloud, clock);
    phone.trips.getState().createTrip(florence({ title: 'Phone version' }));
    laptop.trips.getState().createTrip(florence({ title: 'Laptop version' })); // later
    await laptop.sync();
    const report = await phone.sync();
    expect(report.conflicts).toEqual([
      expect.objectContaining({ tripId: 'trip-florence', title: 'Phone version (conflicted copy)' }),
    ]);
    expect(phone.trip('trip-florence').title).toBe('Laptop version');
    await laptop.sync();
    expect(laptop.titles().sort()).toEqual(['Laptop version', 'Phone version (conflicted copy)']);
    expect(rowsOf()).toHaveLength(2);
  });
});

describe('rows of the first version of the app', () => {
  it('matches a trip that was also saved locally, without a copy', async () => {
    cloud.legacy('user-a', v1Trip.id, v1Trip);
    const storage = createMemoryStorage({ cicerone_saved_plans: JSON.stringify([v1Trip]) });
    const device = createDevice(cloud, clock, { storage });
    const report = await device.sync();
    expect(report.conflicts).toEqual([]);
    expect(device.saved()).toHaveLength(1);
    expect(rowsOf()).toHaveLength(1);
  });

  it('brings them down, keeping their ids', async () => {
    cloud.legacy('user-a', v1Trip.id, v1Trip);
    const device = createDevice(cloud, clock);
    await device.sync();
    expect(device.saved()).toHaveLength(1);
    expect(device.trip(v1Trip.id)).toMatchObject({ destination: 'Rome', title: 'Roman Holiday' });
    expect(device.trip(v1Trip.id).days[0]?.activities.length).toBeGreaterThan(1);
    // nothing is rewritten just by reading it
    expect(cloud.writes()).toEqual([]);
  });

  it('updates the same row when the trip is edited', async () => {
    cloud.legacy('user-a', v1Trip.id, v1Trip);
    const device = createDevice(cloud, clock);
    await device.sync();
    device.rename(v1Trip.id, 'Rome again');
    await device.sync();
    expect(cloud.rows.size).toBe(1);
    expect(titleIn(v1Trip.id)).toBe('Rome again');
    expect(cloud.rows.get(v1Trip.id)?.schemaVersion).toBe(2);
  });

  it('skips rows it cannot read, says so, and leaves them alone', async () => {
    cloud.legacy('user-a', 'broken', 'not a trip');
    cloud.legacy('user-a', 'empty', {});
    cloud.legacy('user-a', 'future', { ...florence(), destination: 'Mars' });
    cloud.rows.get('future')!.schemaVersion = 3;
    cloud.legacy('user-a', v1Trip.id, v1Trip);
    const device = createDevice(cloud, clock);
    const report = await device.sync();
    expect(report.unreadable).toBe(3);
    expect(device.titles()).toEqual(['Roman Holiday']);
    expect(cloud.writes()).toEqual([]);
    // and does not fetch them again while they are unchanged
    cloud.calls.length = 0;
    expect((await device.sync()).unreadable).toBe(3);
    expect(cloud.calls.filter((c) => c.endsWith('getTrips'))).toEqual([]);
  });

  it('looks at them again after the page was loaded: a newer build may read them', async () => {
    cloud.legacy('user-a', v1Trip.id, v1Trip);
    const device = createDevice(cloud, clock);
    const { version } = cloud.rows.get(v1Trip.id)!;
    // What an earlier build could not read.
    device.state.updateAccount('user-a', (account) => void (account.unreadable[v1Trip.id] = version));
    expect((await device.sync()).unreadable).toBe(1);
    expect((await device.sync({ retryFailed: true })).unreadable).toBe(0);
    expect(device.titles()).toEqual(['Roman Holiday']);
  });

  it('does not overwrite a row from a newer app with the local copy', async () => {
    const { laptop, phone, id } = await twoDevices();
    Object.assign(rowFor(id), { schemaVersion: 3, version: cloud.stamp() });
    phone.rename(id, 'Edited here');
    const writes = cloud.writes().length;
    await phone.sync();
    await laptop.sync();
    expect(cloud.writes()).toHaveLength(writes);
  });
});

describe('a project whose table has not been updated yet', () => {
  const other = { ...v1Trip, id: '1765637000002', destination: 'Paris', title: 'Paris' };
  beforeEach(() => {
    cloud.outdated = true;
    cloud.legacy('user-a', v1Trip.id, v1Trip);
    cloud.legacy('user-a', other.id, other);
  });

  it('shows the trips saved there, writes nothing, and says what is not synced', async () => {
    const device = createDevice(cloud, clock);
    const first = await device.sync();
    expect(device.titles().sort()).toEqual(['Paris', 'Roman Holiday']);
    expect(first.failure).toMatchObject({
      kind: 'setup',
      message: expect.stringContaining('this browser') as unknown,
    });

    device.rename(v1Trip.id, 'Edited');
    device.trips.getState().deleteTrip(other.id);
    device.trips.getState().createTrip(florence());
    device.profile.getState().addMemory({ text: 'Vegetarian', kind: 'constraint' });
    await device.sync();
    expect(device.titles().sort()).toEqual(['Edited', 'Two days in Florence']);
    expect(device.pending()).toBe(4);
    expect(cloud.writes()).toEqual([]);
    // What was read once is not fetched again.
    expect(cloud.calls.filter((c) => c.endsWith('getTrips'))).toHaveLength(1);
  });

  it('catches up once it has been, without a copy of anything', async () => {
    const laptop = createDevice(cloud, clock);
    const phone = createDevice(cloud, clock);
    await laptop.sync();
    await phone.sync();
    laptop.rename(v1Trip.id, 'Edited on the laptop');
    laptop.trips.getState().deleteTrip(other.id);
    phone.trips.getState().setTripMeta(v1Trip.id, { archived: true });
    await laptop.sync();
    await phone.sync();

    // Every row gets a new version.
    cloud.outdated = false;
    for (let i = 0; i < 2; i++) {
      expect((await laptop.sync()).conflicts).toEqual([]);
      expect((await phone.sync()).conflicts).toEqual([]);
    }
    for (const device of [laptop, phone]) {
      expect(device.titles()).toEqual(['Edited on the laptop']);
      expect(device.trips.getState().meta[v1Trip.id]?.archived).toBe(true);
      expect(device.pending()).toBe(0);
    }
    expect(rowsOf()).toHaveLength(1);
  });

  it('keeps a different version saved in this browser beside it, once', async () => {
    const storage = createMemoryStorage({
      cicerone_saved_plans: JSON.stringify([{ ...v1Trip, title: 'Saved here' }]),
    });
    const device = createDevice(cloud, clock, { storage });
    for (let i = 0; i < 3; i++) await device.sync();
    expect(device.titles()).toHaveLength(3);
    cloud.outdated = false;
    await device.sync();
    expect(device.titles()).toHaveLength(3);
    expect(rowsOf()).toHaveLength(3);
    expect(device.pending()).toBe(0);
  });
});

describe('edits', () => {
  it('travel from one device to the other, once', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.rename(id, 'Florence in May');
    await laptop.sync();
    const report = await phone.sync();
    expect(report.updated).toEqual([id]);
    expect(phone.trip(id).title).toBe('Florence in May');
    const writes = cloud.writes().length;
    await phone.sync();
    await laptop.sync();
    expect(cloud.writes()).toHaveLength(writes); // what was pulled is not sent back
  });

  it('on both sides: the newer wins and the other is kept as a copy', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.rename(id, 'Laptop, earlier');
    phone.rename(id, 'Phone, later');
    await laptop.sync();
    const report = await phone.sync();
    expect(report.conflicts).toHaveLength(1);
    expect(phone.trip(id).title).toBe('Phone, later');
    expect(phone.titles()).toContain('Laptop, earlier (conflicted copy)');
    await laptop.sync();
    expect(laptop.trip(id).title).toBe('Phone, later');
    expect(laptop.titles().sort()).toEqual(['Laptop, earlier (conflicted copy)', 'Phone, later']);
    await phone.sync();
    expect(phone.saved()).toHaveLength(2);
    expect(rowsOf()).toHaveLength(2);
  });

  it('on both sides, the cloud newer: this browser takes it and keeps its own as a copy', async () => {
    const { laptop, phone, id } = await twoDevices();
    phone.rename(id, 'Phone, earlier');
    laptop.rename(id, 'Laptop, later');
    await laptop.sync();
    await phone.sync();
    expect(phone.trip(id).title).toBe('Laptop, later');
    expect(phone.titles()).toContain('Phone, earlier (conflicted copy)');
    expect(titleIn(id)).toBe('Laptop, later');
  });

  it('makes only one copy when sending the winner fails', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.rename(id, 'Laptop, earlier');
    phone.rename(id, 'Phone, later');
    await laptop.sync();
    cloud.failures.set('updateTrip', new RemoteError('server', 'Busy.'));
    await phone.sync();
    await phone.sync();
    cloud.failures.clear();
    await phone.sync();
    expect(phone.saved()).toHaveLength(2);
    expect(titleIn(id)).toBe('Phone, later');
  });

  it('that are the same on both sides make no copy', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.rename(id, 'Same words');
    phone.rename(id, 'Same words');
    await laptop.sync();
    const report = await phone.sync();
    expect(report.conflicts).toEqual([]);
    expect(phone.saved()).toHaveLength(1);
  });

  it('are not mistaken for looked-up data', async () => {
    const { laptop, phone, id } = await twoDevices();
    phone.trips.getState().applyBackground(id, (trip) => ({
      ...trip,
      verifiedAt: clock().toISOString(),
    }));
    const writes = cloud.writes().length;
    await phone.sync();
    await laptop.sync();
    expect(cloud.writes()).toHaveLength(writes);
  });

  it('carry the archived flag both ways', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.trips.getState().setTripMeta(id, { archived: true });
    await laptop.sync();
    await phone.sync();
    expect(phone.trips.getState().meta[id]?.archived).toBe(true);
    phone.trips.getState().setTripMeta(id, { archived: false });
    await phone.sync();
    await laptop.sync();
    expect(laptop.trips.getState().meta[id]?.archived).toBeFalsy();
  });

  it('keep the time they were made at on the other device', async () => {
    const { laptop, phone, id } = await twoDevices();
    const editedAt = (device: Device) => [
      device.trips.getState().meta[id]!.updatedAt,
      device.trip(id).updatedAt,
    ];
    expect(editedAt(phone)).toEqual(editedAt(laptop));
    laptop.rename(id, 'Changed on the laptop');
    clock.advance(3_600_000);
    await laptop.sync();
    await phone.sync();
    expect(editedAt(phone)).toEqual(editedAt(laptop));
  });

  it('made while the upload is on its way are sent afterwards', async () => {
    const { laptop, id } = await twoDevices();
    laptop.rename(id, 'First');
    const remote = cloud.forUser('user-a');
    const spy = cloud.forUser.bind(cloud);
    cloud.forUser = (user) => ({
      ...spy(user),
      updateTrip: async (...args) => {
        const version = await remote.updateTrip(...args);
        laptop.rename(id, 'Second');
        cloud.forUser = spy;
        return version;
      },
    });
    await laptop.pass();
    expect(titleIn(id)).toBe('First');
    expect(laptop.pending()).toBe(1);
    await laptop.sync();
    expect(titleIn(id)).toBe('Second');
  });

  it.each(['changed', 'deleted'])(
    'in another tab during a pass survive what was %s elsewhere',
    async (how) => {
      const { laptop, phone, id } = await twoDevices();
      const other = laptop.trips.getState().createTrip(oslo());
      await laptop.sync();
      const tab = createDevice(cloud, clock, { storage: laptop.storage });
      if (how === 'changed') phone.rename(id, 'From the phone');
      else phone.trips.getState().deleteTrip(id);
      await phone.sync();

      laptop.rename(other, 'Oslo by train');
      const original = cloud.forUser.bind(cloud);
      cloud.forUser = (user) => ({
        ...original(user),
        updateTrip: () => {
          // The first tab has not heard of it when it goes on.
          tab.rename(id, 'From the other tab');
          cloud.forUser = original;
          return Promise.reject(new RemoteError('server', 'Busy.'));
        },
      });
      await laptop.sync();
      await laptop.sync();
      await phone.sync();
      const titles = [
        'From the other tab',
        ...(how === 'changed' ? ['From the phone (conflicted copy)'] : []),
        'Oslo by train',
      ];
      expect(laptop.titles().sort()).toEqual(titles);
      expect(phone.titles().sort()).toEqual(titles);
    },
  );

  it('that delete a trip in another tab while it is refused are not undone', async () => {
    const { laptop, phone, id } = await twoDevices();
    const tab = createDevice(cloud, clock, { storage: laptop.storage });
    laptop.rename(id, 'Refused');
    const original = cloud.forUser.bind(cloud);
    cloud.forUser = (user) => ({
      ...original(user),
      updateTrip: () => {
        tab.trips.getState().deleteTrip(id);
        cloud.forUser = original;
        return Promise.reject(new RemoteError('rejected', 'Refused.'));
      },
    });
    await laptop.sync();
    await laptop.sync();
    await phone.sync();
    expect(laptop.titles()).toEqual([]);
    expect(phone.titles()).toEqual([]);
  });

  it('by another device between reading and writing are not lost', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.rename(id, 'Laptop');
    const original = cloud.forUser.bind(cloud);
    cloud.forUser = (user) => ({
      ...original(user),
      updateTrip: async (...args) => {
        cloud.forUser = original;
        phone.rename(id, 'Phone got there first');
        await phone.sync();
        return original(user).updateTrip(...args); // now stale
      },
    });
    await laptop.sync();
    const titles = [...laptop.titles()].sort();
    expect(titles).toHaveLength(2);
    expect(titles.join(' ')).toContain('Laptop');
    expect(titles.join(' ')).toContain('Phone got there first');
  });
});

describe('a write whose answer never came', () => {
  /** The server does the work, the browser does not hear of it, and the traveler goes on. */
  const unanswered = async (
    device: Device,
    method: 'insertTrip' | 'updateTrip' | 'deleteTrip' | 'insertProfile' | 'updateProfile',
  ) => {
    cloud.answersLost.add(method);
    await expect(device.sync()).rejects.toMatchObject({ kind: 'offline' });
    cloud.answersLost.clear();
  };

  it('is this browser’s own work, not a second version of the plan', async () => {
    const device = createDevice(cloud, clock);
    device.trips.getState().createTrip(florence());
    await unanswered(device, 'insertTrip');
    device.rename('trip-florence', 'First edit');
    const inserted = await device.sync();
    expect(titleIn('trip-florence')).toBe('First edit');

    device.rename('trip-florence', 'Second edit');
    await unanswered(device, 'updateTrip');
    device.rename('trip-florence', 'Third edit');
    const updated = await device.sync();
    expect([...inserted.conflicts, ...updated.conflicts]).toEqual([]);
    expect(device.titles()).toEqual(['Third edit']);
    expect(titleIn('trip-florence')).toBe('Third edit');
  });

  it('several times in a row makes no copy either', async () => {
    const { laptop, id } = await twoDevices();
    for (const title of ['One', 'Two', 'Three']) {
      laptop.rename(id, title);
      await unanswered(laptop, 'updateTrip');
    }
    laptop.rename(id, 'Four');
    await laptop.sync();
    expect(laptop.titles()).toEqual(['Four']);
    expect(rowsOf()).toHaveLength(1);
  });

  it('does not bring back a trip deleted right after it', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.rename(id, 'Not that good');
    await unanswered(laptop, 'updateTrip');
    laptop.trips.getState().deleteTrip(id);
    await laptop.sync();
    await phone.sync();
    expect(laptop.saved()).toEqual([]);
    expect(phone.saved()).toEqual([]);
    expect(rowsOf()).toEqual([]);
  });

  it('does not bring back a memory deleted right after it', async () => {
    const laptop = createDevice(cloud, clock);
    const { addMemory, removeMemory } = laptop.profile.getState();
    for (const method of ['insertProfile', 'updateProfile'] as const) {
      const memory = addMemory({ text: `Sent by ${method}`, kind: 'like' })!;
      await unanswered(laptop, method);
      removeMemory(memory.id);
      await laptop.sync();
      expect(laptop.profile.getState().profile.memories).toEqual([]);
      expect(cloud.profiles.get('user-a')?.data).toMatchObject({ memories: [] });
      expect(laptop.pending()).toBe(0);
    }
  });

  it('does not take back what is deleted once another device has gone on from it', async () => {
    for (const everything of [false, true]) {
      cloud = new FakeCloud();
      const laptop = createDevice(cloud, clock);
      const phone = createDevice(cloud, clock);
      const { addMemory, removeMemory, resetProfile } = laptop.profile.getState();
      const memory = addMemory({ text: 'Sent without an answer', kind: 'like' })!;
      await unanswered(laptop, 'insertProfile');
      await phone.sync();
      phone.profile.getState().addMemory({ text: 'From the phone', kind: 'like' });
      await phone.sync();
      if (everything) resetProfile();
      else removeMemory(memory.id);
      for (const device of [laptop, phone]) await device.sync();
      for (const device of [laptop, phone]) {
        const texts = device.profile.getState().profile.memories.map((m) => m.text);
        expect(texts).toEqual(everything ? [] : ['From the phone']);
      }
    }
  });

  it('of the profile is settled later when another account uses the browser meanwhile', async () => {
    const laptop = createDevice(cloud, clock);
    const { addMemory, removeMemory } = laptop.profile.getState();
    addMemory({ text: 'Loves markets', kind: 'like' });
    await laptop.sync();
    const memory = addMemory({ text: 'Said by mistake', kind: 'like' })!;
    await unanswered(laptop, 'updateProfile');
    removeMemory(memory.id);
    for (const user of ['user-b', 'user-a']) {
      laptop.signIn(user);
      await laptop.sync();
    }
    expect(laptop.profile.getState().profile.memories.map((m) => m.text)).toEqual(['Loves markets']);
    expect(cloud.profiles.get('user-a')?.data).toMatchObject({ memories: [{ text: 'Loves markets' }] });
  });

  it('counts as sent when another device deleted the trip meanwhile', async () => {
    const laptop = createDevice(cloud, clock);
    const phone = createDevice(cloud, clock);
    laptop.trips.getState().createTrip(florence());
    await unanswered(laptop, 'insertTrip');
    await phone.sync();
    phone.trips.getState().deleteTrip('trip-florence');
    await phone.sync();
    await laptop.sync();
    expect(laptop.saved()).toEqual([]);
    expect(laptop.pending()).toBe(0);
  });

  it('gives way to what another device made of the new trip since', async () => {
    const laptop = createDevice(cloud, clock);
    const phone = createDevice(cloud, clock);
    laptop.trips.getState().createTrip(florence());
    await unanswered(laptop, 'insertTrip');
    await phone.sync();
    phone.rename('trip-florence', 'Continued on the phone');
    await phone.sync();
    const report = await laptop.sync();
    expect(report.conflicts).toEqual([]);
    expect(laptop.titles()).toEqual(['Continued on the phone']);
  });

  it('a deletion that arrived can still be undone', async () => {
    const { laptop, phone, id } = await twoDevices();
    const { restore } = laptop.trips.getState().deleteTrip(id);
    await unanswered(laptop, 'deleteTrip');
    restore();
    const report = await laptop.sync();
    await phone.sync();
    expect(report.removed).toEqual([]);
    expect(laptop.titles()).toEqual(['Two days in Florence']);
    expect(phone.titles()).toEqual(['Two days in Florence']);
  });

  it('a deletion that was undone keeps both versions if another device filled the row meanwhile', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.rename(id, 'Edited on the laptop');
    await laptop.sync();
    const { restore } = laptop.trips.getState().deleteTrip(id);
    await unanswered(laptop, 'deleteTrip');
    restore();
    // The phone was offline: its version knows nothing of the laptop's edit.
    phone.rename(id, 'Edited on the phone');
    await phone.sync();
    for (const device of [laptop, phone, laptop]) await device.sync();
    for (const device of [laptop, phone]) {
      expect(device.titles()).toHaveLength(2);
      expect(device.titles().join()).toContain('Edited on the laptop');
      expect(device.titles().join()).toContain('Edited on the phone');
    }
  });
});

describe('changes that do not touch each other', () => {
  it('archiving on one device and editing on another are both kept, without a copy', async () => {
    for (const first of ['laptop', 'phone'] as const) {
      cloud = new FakeCloud();
      const { laptop, phone, id } = await twoDevices();
      laptop.trips.getState().setTripMeta(id, { archived: true });
      phone.rename(id, 'Edited on the phone');
      const order = first === 'laptop' ? [laptop, phone] : [phone, laptop];
      for (const device of [...order, ...order, ...order]) await device.sync();
      for (const device of [laptop, phone]) {
        expect(device.titles()).toEqual(['Edited on the phone']);
        expect(device.trips.getState().meta[id]?.archived).toBe(true);
        expect(device.pending()).toBe(0);
      }
      expect(rowsOf()).toHaveLength(1);
      expect(rowsOf()[0]).toMatchObject({ archived: true });
    }
  });
});

describe('deleting', () => {
  it('is not taken back because the trip was only archived elsewhere', async () => {
    const { laptop, phone, id } = await twoDevices();
    phone.trips.getState().setTripMeta(id, { archived: true });
    laptop.trips.getState().deleteTrip(id);
    await phone.sync();
    await laptop.sync();
    await phone.sync();
    expect(laptop.saved()).toEqual([]);
    expect(phone.saved()).toEqual([]);

    const other = await twoDevices();
    other.laptop.trips.getState().deleteTrip(id);
    other.phone.trips.getState().setTripMeta(id, { archived: true });
    await other.laptop.sync();
    expect((await other.phone.sync()).conflicts).toEqual([]);
    expect(other.phone.saved()).toEqual([]);
  });

  it('leaves a marker without content and removes the trip on other devices', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.trips.getState().deleteTrip(id);
    await laptop.sync();
    expect(rowFor(id)).toMatchObject({ data: {}, destination: '' });
    expect(rowFor(id).deletedAt).not.toBeNull();
    const report = await phone.sync();
    expect(report.removed.map((r) => r.title)).toEqual(['Two days in Florence']);
    expect(phone.saved()).toEqual([]);
    // and it stays deleted
    await laptop.sync();
    await phone.sync();
    expect(laptop.saved()).toEqual([]);
    expect(phone.saved()).toEqual([]);
    expect(rowsOf()).toEqual([]);
  });

  it('waits out the undo window before telling the cloud', async () => {
    const { laptop, id } = await twoDevices();
    const { restore } = laptop.trips.getState().deleteTrip(id);
    const report = await laptop.pass(10_000);
    expect(report.wakeInMs).toBeGreaterThan(0);
    expect(rowsOf()).toHaveLength(1);
    restore();
    await laptop.sync();
    expect(laptop.saved()).toHaveLength(1);
    expect(rowsOf()).toHaveLength(1);
  });

  it('can be undone although another device changed the trip in the meantime', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.rename(id, 'Not sent yet');
    const { restore } = laptop.trips.getState().deleteTrip(id);
    phone.rename(id, 'Changed on the phone');
    await phone.sync();
    // The way back is still on the screen: nothing may take its place.
    await laptop.pass(60_000);
    expect(laptop.saved()).toEqual([]);
    restore();
    await laptop.sync();
    expect(laptop.titles().join(' ')).toContain('Not sent yet');
    expect(laptop.titles().join(' ')).toContain('Changed on the phone');
  });

  it('can be undone after it was sent', async () => {
    const { laptop, phone, id } = await twoDevices();
    const { restore } = laptop.trips.getState().deleteTrip(id);
    await laptop.sync();
    await phone.sync();
    restore();
    await laptop.sync();
    expect(rowsOf()).toHaveLength(1);
    await phone.sync();
    expect(phone.titles()).toEqual(['Two days in Florence']);
  });

  it('can be undone after another device went on with the trip, and both versions stay', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.rename(id, 'With the last changes');
    await laptop.sync();
    const { restore } = laptop.trips.getState().deleteTrip(id);
    await laptop.sync();
    // The phone had changes of its own, so the trip lives on there without the laptop's.
    phone.rename(id, 'From the phone');
    await phone.sync();
    expect(titleIn(id)).toBe('From the phone');

    restore();
    await laptop.sync();
    await phone.sync();
    for (const device of [laptop, phone]) {
      expect(
        device
          .titles()
          .map((t) => t.replace(' (conflicted copy)', ''))
          .sort(),
      ).toEqual(['From the phone', 'With the last changes']);
    }
  });

  it('can be undone on the device that only learned of it', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.trips.getState().deleteTrip(id);
    await laptop.sync();
    const report = await phone.sync();
    report.removed[0]!.restore();
    await phone.sync();
    expect(rowsOf()).toHaveLength(1);
    await laptop.sync();
    expect(laptop.saved()).toHaveLength(1);
  });

  it('gives way to a change made elsewhere in the meantime', async () => {
    const { laptop, phone, id } = await twoDevices();
    phone.rename(id, 'Still going');
    await phone.sync();
    laptop.trips.getState().deleteTrip(id);
    await laptop.sync();
    expect(laptop.titles()).toEqual(['Still going']);
    expect(rowsOf()).toHaveLength(1);
  });

  it('keeps a copy of changes that were not sent when the trip was deleted elsewhere', async () => {
    const { laptop, phone, id } = await twoDevices();
    phone.rename(id, 'Changed on the phone');
    laptop.trips.getState().deleteTrip(id);
    await laptop.sync();
    await phone.sync();
    expect(phone.titles()).toEqual(['Changed on the phone (conflicted copy)']);
    await laptop.sync();
    expect(laptop.titles()).toEqual(['Changed on the phone (conflicted copy)']);
    expect(phone.pending()).toBe(0);
  });

  it('while offline is sent on reconnecting', async () => {
    const { laptop, id } = await twoDevices();
    cloud.offline = true;
    laptop.trips.getState().deleteTrip(id);
    await expect(laptop.sync()).rejects.toMatchObject({ kind: 'offline' });
    cloud.offline = false;
    await laptop.sync();
    expect(rowsOf()).toEqual([]);
  });

  it('while signed out only clears this browser: the trip comes back, and that is said', async () => {
    const { laptop, id } = await twoDevices();
    laptop.signOut();
    laptop.trips.getState().deleteTrip(id);
    laptop.signIn();
    expect((await laptop.sync()).returned).toEqual([id]);
    expect(laptop.titles()).toEqual(['Two days in Florence']);
    expect(rowsOf()).toHaveLength(1);
    // Asked once. Deleting it now counts for the account.
    expect((await laptop.sync()).returned).toEqual([]);
    laptop.trips.getState().deleteTrip(id);
    await laptop.sync();
    expect(rowsOf()).toEqual([]);
  });

  it('by another account is not sent either', async () => {
    const { laptop, id } = await twoDevices();
    laptop.signOut();
    laptop.signIn('user-b');
    laptop.trips.getState().deleteTrip(id);
    await laptop.sync();
    expect(rowsOf('user-a')).toHaveLength(1);
    laptop.signOut();
    laptop.signIn('user-a');
    expect((await laptop.sync()).returned).toEqual([id]);
  });

  it('counts from signing in, before the first sync', async () => {
    const { laptop, id } = await twoDevices();
    laptop.signOut();
    laptop.signIn();
    laptop.trips.getState().deleteTrip(id);
    await laptop.sync();
    expect(laptop.saved()).toEqual([]);
    expect(rowsOf()).toEqual([]);
  });

  it('is never put on an account because a sync was still running when it signed out', async () => {
    const { laptop, id } = await twoDevices();
    laptop.signOut();
    await laptop.pass();
    laptop.trips.getState().deleteTrip(id);
    laptop.signIn();
    await laptop.sync();
    expect(rowsOf()).toHaveLength(1);
  });

  it('in a tab that slept while another one signed out and in again deletes nothing', async () => {
    const { laptop, id } = await twoDevices();
    const sleeping = createDevice(cloud, clock, { storage: laptop.storage });
    laptop.signOut();
    laptop.trips.getState().deleteTrip(id);
    laptop.signIn();
    // It wakes up before the trip is back, and only now hears that it is gone.
    sleeping.trips.getState().syncFromStorage();
    expect(sleeping.saved()).toEqual([]);
    await laptop.sync();
    expect(rowsOf()).toHaveLength(1);
    expect(laptop.titles()).toEqual(['Two days in Florence']);
  });

  it('never happens because local data was lost', async () => {
    const { laptop } = await twoDevices();
    laptop.stopWatching();
    laptop.storage.removeItem('cicerone.trips.v2');
    // a fresh page: the store starts empty, sync state remains
    const fresh = createDevice(cloud, clock, { storage: laptop.storage });
    await fresh.sync();
    expect(fresh.titles()).toEqual(['Two days in Florence']);
    expect(rowsOf()).toHaveLength(1);
  });
});

describe('short links', () => {
  it('learns of a link made or switched off on another device', async () => {
    const { laptop, phone, id } = await twoDevices();
    const row = [...cloud.rows.values()][0]!;
    const writes = cloud.writes().length;
    row.shareToken = 'made-on-the-laptop';
    await phone.sync();
    expect(phone.trips.getState().meta[id]?.cloud?.shareToken).toBe('made-on-the-laptop');
    row.shareToken = null;
    await phone.sync();
    await laptop.sync();
    expect(phone.trips.getState().meta[id]?.cloud?.shareToken).toBeUndefined();
    expect(cloud.writes()).toHaveLength(writes);
  });

  it('keeps a link made here while the rows were being read', async () => {
    const { phone, id } = await twoDevices();
    const real = cloud.forUser('user-a');
    vi.spyOn(cloud, 'forUser').mockReturnValue({
      ...real,
      listTrips: async () => {
        const rows = await real.listTrips();
        const meta = phone.trips.getState().meta[id]!.cloud!;
        phone.trips.getState().setTripMeta(id, { cloud: { ...meta, shareToken: 'brand-new' } });
        return rows;
      },
    });
    await phone.sync();
    expect(phone.trips.getState().meta[id]?.cloud?.shareToken).toBe('brand-new');
  });
});

describe('what leaves the browser', () => {
  it('is text the database takes, also where an emoji was cut in half', async () => {
    const half = '🍝'.slice(0, 1);
    const device = createDevice(cloud, clock);
    device.trips.getState().createTrip(florence({ title: `Pasta ${half}`, notes: 'pasted\0text \\ud83d' }));
    device.profile.getState().addMemory({ text: `Loves ${half}pasta`, kind: 'like' });
    const report = await device.sync();
    expect(report).toMatchObject({ rejected: 0, failure: null });
    expect(rowFor('trip-florence').data).toMatchObject({ title: 'Pasta ', notes: 'pastedtext \\ud83d' });
    expect(JSON.stringify(cloud.profiles.get('user-a')?.data)).toContain('Loves pasta');
    // Both sides agree: nothing is sent again, and another device's edit is not taken for a conflict.
    const writes = cloud.writes().length;
    const phone = createDevice(cloud, clock);
    await phone.sync();
    phone.rename('trip-florence', 'Pasta');
    await phone.sync();
    expect((await device.sync()).conflicts).toEqual([]);
    expect(device.titles()).toEqual(['Pasta']);
    expect(cloud.writes()).toHaveLength(writes + 1);
  });

  it('contains nothing from Google Maps', async () => {
    const trip = florence();
    const stop = trip.days[0]!.activities[0]!;
    Object.assign(stop, {
      place: { provider: 'google', id: 'ChIJ-duomo', name: 'GOOGLE-NAME', address: 'GOOGLE-ADDRESS' },
      coordinates: { lat: 43.111111, lng: 11.222222 },
      googleMapsUrl: 'https://maps.google.com/?cid=1',
      imageUrl: 'https://lh3.googleusercontent.com/GOOGLE-PHOTO',
      leg: {
        options: [
          {
            id: 'walk',
            mode: 'walk',
            label: 'GOOGLE-ROUTE',
            durationMinutes: 5,
            polyline: 'GOOGLE-POLYLINE',
            source: 'google',
          },
        ],
        selectedOptionId: 'walk',
        preferredMode: 'walk',
      },
    });
    trip.verifiedAt = clock().toISOString(); // fresh: storage would keep the coordinates
    const device = createDevice(cloud, clock);
    device.trips.getState().createTrip(trip);
    await device.sync();
    expect(cloud.sent).toHaveLength(1);
    const sent = cloud.sent[0]!;
    expect(sent).not.toMatch(/GOOGLE|googleusercontent|maps\.google|43\.111111/);
    expect(sent).toContain('ChIJ-duomo'); // the id may be kept
    expect(sent).toContain('"preferredMode":"walk"'); // the traveler's own choice
    // the browser keeps what it had
    expect(device.trip(trip.id).days[0]?.activities[0]?.coordinates).toBeDefined();
  });
});

describe('failures', () => {
  it('offline: everything waits, then goes', async () => {
    const device = createDevice(cloud, clock);
    cloud.offline = true;
    device.trips.getState().createTrip(florence());
    device.trips.getState().createTrip(oslo());
    await expect(device.sync()).rejects.toMatchObject({ kind: 'offline' });
    expect(device.pending()).toBe(2);
    cloud.offline = false;
    await device.sync();
    expect(rowsOf()).toHaveLength(2);
    expect(device.pending()).toBe(0);
  });

  it('an unexpected error on one trip leaves the others to sync', async () => {
    const device = createDevice(cloud, clock);
    const real = cloud.forUser('user-a');
    const broken = vi.spyOn(cloud, 'forUser').mockReturnValue({
      ...real,
      insertTrip: (rowId, clientId, upload) =>
        clientId === 'trip-florence'
          ? Promise.reject(new TypeError('surprise'))
          : real.insertTrip(rowId, clientId, upload),
    });
    device.trips.getState().createTrip(florence());
    device.trips.getState().createTrip(oslo());
    const report = await device.sync();
    expect(report.failure?.message).toBe('One trip could not be synced.');
    expect(rowsOf().map((r) => r.destination)).toEqual(['Oslo']);
    broken.mockRestore();
    expect((await device.sync()).failure).toBeNull();
    expect(rowsOf()).toHaveLength(2);
  });

  it('one refused trip does not block the others, and is retried after it changes', async () => {
    const device = createDevice(cloud, clock);
    cloud.refused.add('trip-florence');
    device.trips.getState().createTrip(florence());
    device.trips.getState().createTrip(oslo());
    const report = await device.sync();
    expect(report.rejected).toBe(1);
    expect(rowsOf().map((r) => r.destination)).toEqual(['Oslo']);
    const sent = cloud.sent.length;
    await device.sync();
    expect(cloud.sent).toHaveLength(sent); // not hammered
    cloud.refused.clear();
    device.rename('trip-florence', 'Shorter now');
    await device.sync();
    expect(rowsOf()).toHaveLength(2);
  });

  it('sends a refused trip again when asked to: the server may take it now', async () => {
    const { laptop: device, id } = await twoDevices();
    cloud.refused.add(id).add('trip-oslo');
    device.rename(id, 'Refused');
    device.trips.getState().createTrip(oslo());
    expect(await device.sync({ retryFailed: true })).toMatchObject({ rejected: 2, refusal: undefined });
    cloud.refused.clear();
    expect((await device.sync()).rejected).toBe(2);
    expect(await device.sync({ retryFailed: true })).toMatchObject({ rejected: 0, uploaded: 2 });
    expect(rowsOf().map((r) => r.destination)).toEqual(['Florence', 'Oslo']);
    expect(titleIn('trip-florence')).toBe('Refused');
  });

  it('says when an account is full, and fills the room a deletion makes', async () => {
    cloud.room = 1;
    const device = createDevice(cloud, clock);
    const trips = device.trips.getState();
    trips.createTrip(florence());
    await device.sync();
    trips.createTrip(oslo());
    trips.createTrip(oslo({ id: 'trip-oslo-2' }));
    expect(await device.sync()).toMatchObject({ rejected: 2, refusal: 'space', again: false });
    expect(device.pending()).toBe(0);

    trips.deleteTrip('trip-florence');
    expect(await device.sync()).toMatchObject({ uploaded: 1, rejected: 1, refusal: 'space', again: false });
    expect(rowsOf()).toHaveLength(1);
    // Not hammered while nothing changes.
    const sent = cloud.sent.length;
    await device.sync();
    expect(cloud.sent).toHaveLength(sent);
  });

  it('a refused trip is not replaced by what another device changed', async () => {
    const { laptop, phone, id } = await twoDevices();
    cloud.refused.add(id);
    laptop.rename(id, 'Refused');
    expect((await laptop.sync()).rejected).toBe(1);
    cloud.refused.clear();
    phone.rename(id, 'From the phone');
    await phone.sync();
    await laptop.sync();
    expect(laptop.titles().join(' ')).toContain('Refused');
    expect(laptop.titles().join(' ')).toContain('From the phone');
  });

  it('a server error on one trip is reported and the rest still syncs', async () => {
    const { laptop, phone } = await twoDevices();
    laptop.trips.getState().createTrip(oslo());
    laptop.rename('trip-florence', 'Changed');
    cloud.failures.set('updateTrip', new RemoteError('server', 'Busy.'));
    const report = await laptop.sync();
    expect(report.failure).toMatchObject({ kind: 'server' });
    expect(rowsOf()).toHaveLength(2);
    cloud.failures.clear();
    await laptop.sync();
    await phone.sync();
    expect(phone.titles()).toContain('Changed');
  });

  it('a full browser storage, then a reload, does not send the old copy', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.rename(id, 'New from the laptop');
    await laptop.sync();
    const write = phone.storage.setItem.bind(phone.storage);
    phone.storage.setItem = (key, value) => {
      if (key === 'cicerone.trips.v2') throw new DOMException('full', 'QuotaExceededError');
      write(key, value);
    };
    await phone.sync();
    expect(phone.trip(id).title).toBe('New from the laptop');
    phone.storage.setItem = write;
    phone.stopWatching();
    const reloaded = createDevice(cloud, clock, { storage: phone.storage });
    expect(reloaded.trip(id).title).toBe('Two days in Florence');
    await reloaded.sync();
    expect(reloaded.trip(id).title).toBe('New from the laptop');
    expect(titleIn(id)).toBe('New from the laptop');
  });

  it('a full browser storage does not fill the list with copies of a conflict', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.rename(id, 'From the laptop');
    await laptop.sync();
    phone.rename(id, 'From the phone');
    const write = phone.storage.setItem.bind(phone.storage);
    phone.storage.setItem = (key, value) => {
      if (key === 'cicerone.trips.v2') throw new DOMException('full', 'QuotaExceededError');
      write(key, value);
    };
    for (let i = 0; i < 3; i++) {
      expect((await phone.sync()).failure?.message).toMatch(/storage is full/i);
    }
    expect(phone.titles()).toEqual(['From the phone']);
    expect(cloud.live('user-a')).toHaveLength(1);

    phone.storage.setItem = write;
    await phone.sync();
    expect(phone.titles().sort()).toEqual(['From the laptop (conflicted copy)', 'From the phone']);
    expect(cloud.live('user-a')).toHaveLength(2);
  });

  it('a full browser storage overwrites nothing', async () => {
    const { laptop, phone, id } = await twoDevices();
    laptop.rename(id, 'New from the laptop');
    await laptop.sync();
    const write = phone.storage.setItem.bind(phone.storage);
    phone.storage.setItem = (key, value) => {
      if (key === 'cicerone.trips.v2') throw new DOMException('full', 'QuotaExceededError');
      write(key, value);
    };
    await phone.sync();
    phone.storage.setItem = write;
    const writes = cloud.writes().length;
    await phone.sync();
    expect(phone.trip(id).title).toBe('New from the laptop');
    expect(cloud.writes()).toHaveLength(writes);
  });
});

describe('a trip the server refused', () => {
  it('stays when another device changes something else about it', async () => {
    const { laptop, phone, id } = await twoDevices();
    cloud.refused.add(id);
    laptop.rename(id, 'Refused');
    await laptop.sync();
    cloud.refused.clear();
    for (const archived of [true, false]) {
      phone.trips.getState().setTripMeta(id, { archived });
      await phone.sync();
    }
    await laptop.sync();
    expect(laptop.titles()).toEqual(['Refused']);
    await laptop.sync({ retryFailed: true });
    expect(titleIn(id)).toBe('Refused');
  });

  it('is kept as a copy when it was deleted on another device', async () => {
    const { laptop, phone, id } = await twoDevices();
    cloud.refused.add(id);
    laptop.rename(id, 'Refused');
    await laptop.sync();
    phone.trips.getState().deleteTrip(id);
    await phone.sync();
    await laptop.sync();
    await phone.sync();
    expect(laptop.titles()).toEqual(['Refused (conflicted copy)']);
    expect(phone.titles()).toEqual(['Refused (conflicted copy)']);
  });
});

describe('a browser without room', () => {
  /** More than the room that is left; a few words fit. */
  const long = (word: string) => `${word} `.repeat(250);
  const write = (device: Device, id: string, notes: string) =>
    device.trips.getState().replaceTrip(id, { ...device.trip(id), notes });
  const notesIn = (clientId: string) => (rowFor(clientId).data as Itinerary).notes;

  async function twoTrips() {
    const storage = createLimitedStorage();
    const laptop = createDevice(cloud, clock, { storage });
    laptop.trips.getState().createTrip(florence());
    laptop.trips.getState().createTrip(oslo());
    await laptop.sync();
    storage.leave(1000);
    return { laptop, storage };
  }

  it('goes on in memory: every change reaches the account, the only place that keeps it', async () => {
    const { laptop } = await twoTrips();
    write(laptop, 'trip-florence', long('museum'));
    write(laptop, 'trip-oslo', long('fjord'));
    expect(laptop.trips.getState().persistError?.kind).toBe('quota');
    await laptop.sync();
    expect(notesIn('trip-florence')).toBe(long('museum'));
    expect(notesIn('trip-oslo')).toBe(long('fjord'));

    write(laptop, 'trip-oslo', long('ferry'));
    expect(await laptop.sync()).toMatchObject({ uploaded: 1, conflicts: [], failure: null });
    expect(notesIn('trip-oslo')).toBe(long('ferry'));
    expect(rowsOf()).toHaveLength(2);
  });

  it('takes those changes from the account after a reload, instead of sending the older copy', async () => {
    const { laptop, storage } = await twoTrips();
    write(laptop, 'trip-florence', long('museum'));
    await laptop.sync();
    laptop.rename('trip-oslo', 'Oslo by train');
    await laptop.sync();

    laptop.stopWatching();
    const reopened = createDevice(cloud, clock, { storage });
    expect(reopened.trip('trip-florence').notes).not.toBe(long('museum'));
    storage.leave(Infinity);
    await reopened.sync();
    expect(notesIn('trip-florence')).toBe(long('museum'));
    expect(reopened.trip('trip-florence').notes).toBe(long('museum'));
    expect(reopened.trip('trip-oslo').title).toBe('Oslo by train');
    expect(reopened.saved()).toHaveLength(2);
  });

  it('does the same with the profile', async () => {
    const { laptop, storage } = await twoTrips();
    const { updateProfile } = laptop.profile.getState();
    updateProfile({ homeCity: 'Turin' });
    await laptop.sync();
    storage.leave(300);
    updateProfile({ preferences: { notes: long('stairs') } });
    expect(laptop.profile.getState().persistError?.kind).toBe('quota');
    await laptop.sync();
    const inCloud = () => cloud.profiles.get('user-a')?.data as TravelerProfile;
    expect(inCloud().preferences.notes).toBe(long('stairs'));
    const writes = cloud.writes().length;
    await laptop.sync();
    expect(cloud.writes()).toHaveLength(writes);

    const reopened = createDevice(cloud, clock, { storage });
    expect(reopened.profile.getState().profile.preferences.notes).toBeUndefined();
    storage.leave(Infinity);
    await reopened.sync();
    expect(inCloud()).toMatchObject({ homeCity: 'Turin', preferences: { notes: long('stairs') } });
    expect(reopened.profile.getState().profile.preferences.notes).toBe(long('stairs'));
  });

  it('does not bring back a trip that is deleted in another tab to make room', async () => {
    const { laptop, storage } = await twoTrips();
    const tab = createDevice(cloud, clock, { storage });
    write(laptop, 'trip-florence', long('museum'));
    await laptop.sync();
    expect(laptop.trips.getState().persistError?.kind).toBe('quota');

    storage.leave(3000);
    tab.trips.getState().deleteTrip('trip-oslo');
    await laptop.sync();
    await tab.sync();
    expect(laptop.titles()).toEqual(['Two days in Florence']);
    expect(rowFor('trip-oslo').deletedAt).not.toBeNull();
    expect(laptop.pending()).toBe(0);
    expect(notesIn('trip-florence')).toBe(long('museum'));
  });

  it.each([1, 2])('leaves nothing for another tab to undo once it is saved (%i)', async (step) => {
    const { laptop, storage } = await twoTrips();
    const tab = createDevice(cloud, clock, { storage });
    write(laptop, 'trip-florence', long('museum'));
    await laptop.sync();
    // Both make it fit again, without another pass in this tab.
    if (step === 1) write(laptop, 'trip-florence', 'Museums on Monday');
    else laptop.trips.getState().deleteTrip('trip-florence');
    expect(laptop.trips.getState().persistError).toBeNull();

    storage.leave(Infinity);
    await tab.sync();
    const titles = step === 1 ? ['Oslo', 'Two days in Florence'] : ['Oslo'];
    expect(tab.titles().sort()).toEqual(titles);
    if (step === 1) expect(notesIn('trip-florence')).toBe('Museums on Monday');
    else expect(rowFor('trip-florence').deletedAt).not.toBeNull();
  });

  it('notes a deletion that makes the room for its own note', async () => {
    const { laptop, storage } = await twoTrips();
    storage.leave(0);
    laptop.trips.getState().deleteTrip('trip-oslo');
    await Promise.resolve();
    laptop.stopWatching();
    const reopened = createDevice(cloud, clock, { storage });
    await reopened.sync();
    expect(reopened.titles()).toEqual(['Two days in Florence']);
    expect(rowFor('trip-oslo').deletedAt).not.toBeNull();
  });

  it('shows an account it cannot keep, without downloading it with every pass', async () => {
    const { laptop } = await twoTrips();
    const storage = createLimitedStorage();
    const phone = createDevice(cloud, clock, { storage });
    storage.leave(3000);
    await phone.sync();
    expect(phone.titles().sort()).toEqual(laptop.titles().sort());
    expect(phone.trips.getState().persistError?.kind).toBe('quota');
    const downloads = () => cloud.calls.filter((c) => c.endsWith('getTrips')).length;
    const before = downloads();
    for (let i = 0; i < 3; i++) await phone.sync();
    expect(downloads()).toBe(before);

    // Once there is room, everything is saved without another change.
    storage.leave(Infinity);
    await phone.sync();
    const reopened = createDevice(cloud, clock, { storage });
    expect(reopened.titles().sort()).toEqual(laptop.titles().sort());
    await reopened.sync();
    expect(downloads()).toBe(before);
  });
});

describe('several accounts on one browser', () => {
  it('never sends one account’s trips to another', async () => {
    const device = createDevice(cloud, clock);
    device.trips.getState().createTrip(florence());
    await device.sync();
    device.signOut();
    device.signIn('user-b');
    await device.sync();
    expect(rowsOf('user-b')).toEqual([]);
    expect(device.saved()).toHaveLength(1);
    // a trip made now is user b's
    device.trips.getState().createTrip(oslo());
    await device.sync();
    expect(rowsOf('user-b').map((r) => r.destination)).toEqual(['Oslo']);
    expect(rowsOf('user-a')).toHaveLength(1);
  });

  it('adds another account’s trips only when asked', async () => {
    const device = createDevice(cloud, clock);
    device.trips.getState().createTrip(florence());
    await device.sync();
    device.signOut();
    device.signIn('user-b');
    await device.sync();
    const deps = { trips: device.trips, state: device.state, userId: 'user-b' };
    expect(localOnlyTrips(deps)).toEqual(['trip-florence']);
    adoptLocalTrips(deps);
    await device.sync();
    expect(rowsOf('user-b')).toHaveLength(1);
    expect(localOnlyTrips(deps)).toEqual([]);
  });

  it('stops for one account once another tab has signed in to the next', async () => {
    const device = createDevice(cloud, clock);
    device.trips.getState().createTrip(florence());
    await device.sync();
    device.rename('trip-florence', 'Not sent yet');

    const { trips, profile, state } = device;
    // To the next account, the table holds nothing of the first one's.
    const listTrips = () => {
      state.setActive('user-b');
      return Promise.resolve([]);
    };
    const remote = { ...cloud.forUser('user-a'), listTrips };
    const late = syncOnce({ userId: 'user-a', remote, trips, profile, state, now: clock });
    await expect(late).rejects.toThrow('stopped');

    device.signIn('user-a');
    await device.sync();
    expect(device.titles()).toEqual(['Not sent yet']);
    expect(titleIn('trip-florence')).toBe('Not sent yet');
  });

  it('gives a trip its own id when another account’s trip here already has it', async () => {
    const device = createDevice(cloud, clock);
    const id = device.trips.getState().createTrip(florence());
    await device.sync();
    // The second account holds a trip with the same id, as after restoring a backup elsewhere.
    const elsewhere = createDevice(cloud, clock, { userId: 'user-b' });
    elsewhere.trips.getState().createTrip(florence());
    elsewhere.rename(id, 'Florence with friends');
    await elsewhere.sync();

    device.signOut();
    device.signIn('user-b');
    expect((await device.sync()).again).toBe(false);
    expect(device.saved()).toHaveLength(2);
    expect(device.titles()).toContain('Florence with friends');
    expect(device.trip(id).title).not.toBe('Florence with friends');

    const writes = cloud.writes().length;
    await device.sync();
    expect(cloud.writes()).toHaveLength(writes);
    expect(device.saved()).toHaveLength(2);
    expect(rowsOf('user-a')).toHaveLength(1);
    expect(rowsOf('user-b')).toHaveLength(1);
  });
});

describe('after deleting the cloud data', () => {
  it('keeps the trips here and does not upload them again, anywhere', async () => {
    const { laptop, phone, id } = await twoDevices();
    await cloud.forUser('user-a').purge();
    const deps = { trips: laptop.trips, profile: laptop.profile, state: laptop.state, userId: 'user-a' };
    detachAll(deps);
    await laptop.sync();
    laptop.rename(id, 'Edited afterwards');
    await laptop.sync();
    await phone.sync();
    await phone.sync();
    expect(cloud.rows.size).toBe(0);
    expect(laptop.saved()).toHaveLength(1);
    expect(phone.saved()).toHaveLength(1);
    expect(localOnlyTrips(deps)).toEqual([id]);

    adoptLocalTrips(deps);
    await laptop.sync();
    expect(rowsOf()).toHaveLength(1);
  });
});

describe('the traveler profile', () => {
  it('goes up, comes down on another device, and the newer change wins', async () => {
    const laptop = createDevice(cloud, clock);
    laptop.profile.getState().updateProfile({
      homeCity: 'Turin',
      preferences: { pace: 'relaxed' },
    });
    await laptop.sync();
    const phone = createDevice(cloud, clock);
    await phone.sync();
    expect(phone.profile.getState().profile).toMatchObject({
      homeCity: 'Turin',
      preferences: { pace: 'relaxed' },
    });

    laptop.profile.getState().updateProfile({ homeCity: 'Milan' });
    phone.profile.getState().updateProfile({ homeCity: 'Naples', preferences: { pace: undefined } });
    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    expect(laptop.profile.getState().profile.homeCity).toBe('Naples');
    expect(laptop.profile.getState().profile.preferences.pace).toBeUndefined();

    const writes = cloud.writes().length;
    await laptop.sync();
    await phone.sync();
    expect(cloud.writes()).toHaveLength(writes);
  });

  it('keeps what both devices learned when they first meet', async () => {
    const laptop = createDevice(cloud, clock);
    laptop.profile.getState().addMemory({ text: 'Loves markets', kind: 'like' });
    await laptop.sync();
    const phone = createDevice(cloud, clock);
    phone.profile.getState().addMemory({ text: 'Avoids queues', kind: 'dislike' });
    await phone.sync();
    await laptop.sync();
    const texts = laptop.profile.getState().profile.memories.map((m) => m.text);
    expect(texts.sort()).toEqual(['Avoids queues', 'Loves markets']);
  });

  it('that cannot be read is left alone', async () => {
    cloud.profiles.set('user-a', { data: 'nonsense', version: 'v1' });
    const device = createDevice(cloud, clock);
    device.profile.getState().updateProfile({ homeCity: 'Turin' });
    await device.sync();
    expect(cloud.profiles.get('user-a')).toEqual({ data: 'nonsense', version: 'v1' });
  });

  it('of one account is not copied into another', async () => {
    const device = createDevice(cloud, clock);
    device.profile.getState().updateProfile({ homeCity: 'Turin' });
    await device.sync();
    device.signOut();
    device.signIn('user-b');
    await device.sync();
    expect(cloud.profiles.has('user-b')).toBe(false);
  });

  it('is emptied by "delete everything" also on a device that met the account before it had one', async () => {
    const phone = createDevice(cloud, clock);
    await phone.sync();
    const laptop = createDevice(cloud, clock);
    laptop.profile.getState().addMemory({ text: 'Allergic to nuts', kind: 'constraint' });
    await laptop.sync();

    // before the phone has seen any of it
    phone.profile.getState().resetProfile();
    await phone.sync();
    await laptop.sync();

    expect(cloud.profiles.get('user-a')?.data).toMatchObject({ memories: [] });
    expect(phone.profile.getState().profile.memories).toEqual([]);
    expect(laptop.profile.getState().profile.memories).toEqual([]);
  });

  it('keeps out what was removed on a device that had not yet heard of a "delete everything"', () => {
    const at = (day: number) => `2026-03-0${day}T09:00:00.000Z`;
    const memory = { id: 'mem-1', text: 'Likes trains', kind: 'like', source: 'manual' } as const;
    const added = { ...createDefaultProfile(), updatedAt: at(3) };
    added.memories = [{ ...memory, confidence: 1, createdAt: at(3) }];
    // the account was wiped on day 2 and has since taken over what was added on day 3
    const account = { ...added, wipedAt: at(2), updatedAt: at(4) };
    // this device agreed on that addition, then removed it, and hears of the wipe only now
    const here = { ...added, memories: [], updatedAt: at(5) };
    expect(mergeProfiles(profileBase(added, 'v1'), here, account).memories).toEqual([]);
  });

  it('does not get back what another device took out while this one was writing', async () => {
    const { laptop, phone } = await twoDevices();
    const nuts = laptop.profile.getState().addMemory({ text: 'Allergic to nuts', kind: 'constraint' })!;
    await laptop.sync();
    phone.profile.getState().updateProfile({ displayName: 'Sam' });

    // The laptop takes the memory out just after the phone has read the account's profile.
    const forUser = cloud.forUser.bind(cloud);
    let interrupted = false;
    vi.spyOn(cloud, 'forUser').mockImplementation((user) => {
      const remote = forUser(user);
      return {
        ...remote,
        async getProfile() {
          const row = await remote.getProfile();
          if (interrupted) return row;
          interrupted = true;
          laptop.profile.getState().removeMemory(nuts.id);
          await laptop.sync();
          return row;
        },
      };
    });
    await phone.sync();
    await laptop.sync();

    for (const device of [laptop, phone]) {
      expect(device.profile.getState().profile).toMatchObject({ displayName: 'Sam', memories: [] });
    }
    expect(cloud.profiles.get('user-a')?.data).toMatchObject({ displayName: 'Sam', memories: [] });
  });

  it('has nothing waiting while neither side says anything about the traveler', async () => {
    const device = createDevice(cloud, clock);
    await device.sync();
    device.profile.getState().completeOnboarding();
    expect(device.pending()).toBe(0);
    // a "delete everything" is something to send, though
    device.profile.getState().resetProfile();
    expect(device.pending()).toBe(1);
    await device.sync();
    expect(device.pending()).toBe(0);
  });

  it('of one account is not left for the next one on a shared computer', async () => {
    const device = createDevice(cloud, clock);
    device.profile.getState().updateProfile({ homeCity: 'Turin' });
    device.profile.getState().addMemory({ text: 'Allergic to nuts', kind: 'constraint' });
    await device.sync();
    device.signOut();
    device.signIn('user-b');
    await device.sync();
    // Nothing of the first traveler is shown to, or sent with the requests of, the second.
    expect(device.profile.getState().profile.homeCity).toBeUndefined();
    expect(device.profile.getState().profile.memories).toEqual([]);

    // What the second says about themselves reaches their own account.
    device.profile.getState().updateProfile({ homeCity: 'Oslo' });
    expect(device.pending()).toBe(1);
    await device.sync();
    expect(cloud.profiles.get('user-b')?.data).toMatchObject({ homeCity: 'Oslo', memories: [] });
    // Signing in elsewhere with data from before is not treated as "delete everything".
    expect((cloud.profiles.get('user-b')?.data as { wipedAt?: string }).wipedAt).toBeUndefined();
    expect(cloud.profiles.get('user-a')?.data).toMatchObject({ homeCity: 'Turin' });
  });
});

describe('the profile of a shared browser', () => {
  const homeCity = (device: Device) => device.profile.getState().profile.homeCity;
  const homeInCloud = (user: string) =>
    (cloud.profiles.get(user)?.data as { homeCity?: string } | undefined)?.homeCity;
  const change = async (device: Device, user: string) => {
    device.signOut();
    device.signIn(user);
    await device.sync();
  };

  it('keeps what never reached an account until its owner is back', async () => {
    const shared = createDevice(cloud, clock);
    shared.profile.getState().updateProfile({ homeCity: 'Turin' });
    shared.profile.getState().addMemory({ text: 'Loves markets', kind: 'like' });
    await shared.sync();
    // Offline, then somebody else signs in; meanwhile the owner's phone changes something too.
    shared.profile.getState().updateProfile({ homeCity: 'Milan' });
    const phone = createDevice(cloud, clock);
    await phone.sync();
    phone.profile.getState().updateProfile({ displayName: 'Ann' });
    phone.profile.getState().removeMemory(phone.profile.getState().profile.memories[0]!.id);
    await phone.sync();

    await change(shared, 'user-b');
    expect(homeCity(shared)).toBeUndefined();
    shared.profile.getState().updateProfile({ homeCity: 'Oslo' });
    await shared.sync();
    expect(homeInCloud('user-b')).toBe('Oslo');

    await change(shared, 'user-a');
    expect(shared.profile.getState().profile).toMatchObject({ homeCity: 'Milan', displayName: 'Ann' });
    expect(shared.profile.getState().profile.memories).toEqual([]);
    expect(cloud.profiles.get('user-a')?.data).toMatchObject({ homeCity: 'Milan', displayName: 'Ann' });
    expect(homeInCloud('user-b')).toBe('Oslo');

    // Both are up to date now, so each finds what the account says, and nothing old is sent.
    phone.profile.getState().updateProfile({ homeCity: 'Rome' });
    await phone.sync();
    const writes = cloud.writes().length;
    await change(shared, 'user-b');
    expect(homeCity(shared)).toBe('Oslo');
    await change(shared, 'user-a');
    expect(homeCity(shared)).toBe('Rome');
    expect(cloud.writes()).toHaveLength(writes);
    expect(JSON.stringify(shared.state.read())).not.toMatch(/Milan|Oslo|Rome/);
  });

  it('is not shown to the next account while the server cannot store profiles yet', async () => {
    cloud.outdated = true;
    const shared = createDevice(cloud, clock);
    shared.profile.getState().updateProfile({ homeCity: 'Turin' });
    await shared.sync();
    await change(shared, 'user-b');
    expect(homeCity(shared)).toBeUndefined();
    shared.profile.getState().updateProfile({ homeCity: 'Oslo' });
    await change(shared, 'user-a');
    expect(homeCity(shared)).toBe('Turin');
    await change(shared, 'user-b');
    expect(homeCity(shared)).toBe('Oslo');

    cloud.outdated = false;
    await shared.sync();
    await change(shared, 'user-a');
    expect(homeInCloud('user-b')).toBe('Oslo');
    expect(homeInCloud('user-a')).toBe('Turin');
  });

  it('stays out of the account it was deleted from, also after somebody else was here', async () => {
    const shared = createDevice(cloud, clock);
    shared.profile.getState().updateProfile({ homeCity: 'Turin' });
    await shared.sync();
    await cloud.forUser('user-a').purge();
    const deps = { trips: shared.trips, profile: shared.profile, state: shared.state, userId: 'user-a' };
    detachAll(deps);
    await change(shared, 'user-b');
    await change(shared, 'user-a');
    expect(homeCity(shared)).toBe('Turin');
    expect(profileStaysLocal(deps)).toBe(true);
    expect(cloud.profiles.has('user-a')).toBe(false);
  });

  it('stays with its owner when there is no room to set it aside', async () => {
    const storage = createMemoryStorage();
    let full = false;
    const shared = createDevice(cloud, clock, {
      storage: {
        ...storage,
        setItem: (key, value) => {
          if (full && key === SYNC_STORAGE_KEY) throw new DOMException('full', 'QuotaExceededError');
          storage.setItem(key, value);
        },
      },
    });
    shared.profile.getState().updateProfile({ homeCity: 'Turin' });
    await shared.sync();
    shared.profile.getState().updateProfile({ homeCity: 'Milan' });
    full = true;
    shared.signOut();
    shared.signIn('user-b');
    await expect(shared.sync()).rejects.toThrow(/storage is full/i);
    full = false;
    await change(shared, 'user-a');
    expect(homeCity(shared)).toBe('Milan');
    expect(cloud.profiles.has('user-b')).toBe(false);
  });
});

describe('what was deleted from the profile stays deleted', () => {
  const profileOf = (device: Device) => device.profile.getState().profile;
  const texts = (device: Device) =>
    profileOf(device)
      .memories.map((m) => m.text)
      .sort();
  const inCloud = () => JSON.stringify(cloud.profiles.get('user-a')?.data);
  const like = (tag: string) => ({
    kind: 'like' as const,
    activity: { title: tag, type: 'food', tags: [tag] },
  });
  /** What "Delete everything Cicerone knows about me" does to the profile. */
  const deleteEverything = (device: Device) => {
    device.profile.getState().resetProfile();
    device.profile.getState().completeOnboarding();
  };

  /** Two devices that agree on a profile with something of everything in it. */
  async function known() {
    const laptop = createDevice(cloud, clock);
    const phone = createDevice(cloud, clock);
    laptop.profile.getState().updateProfile({ homeCity: 'Turin', preferences: { pace: 'relaxed' } });
    laptop.profile.getState().addMemory({ text: 'Loves markets', kind: 'like' });
    laptop.profile.getState().addMemory({ text: 'Avoids queues', kind: 'dislike' });
    laptop.profile.getState().recordSignal(like('gelato'));
    await laptop.sync();
    await phone.sync();
    return { laptop, phone };
  }

  const expectForgotten = (...devices: Device[]) => {
    for (const device of devices) {
      expect(profileOf(device)).toMatchObject({ memories: [], affinities: {}, preferences: {} });
      expect(profileOf(device).homeCity).toBeUndefined();
    }
    expect(inCloud()).not.toMatch(/Turin|markets|queues|gelato|relaxed/);
  };

  it('empties the account and every other device', async () => {
    const { laptop, phone } = await known();
    phone.profile
      .getState()
      .setSuggestions([
        { id: 's1', text: 'Likes wine', kind: 'like', source: 'chat', confidence: 0.6, createdAt: 'x' },
      ]);
    deleteEverything(laptop);
    await laptop.sync();
    await phone.sync();
    await laptop.sync();
    expectForgotten(laptop, phone);
    expect(phone.profile.getState().suggestions).toEqual([]);
    expect(phone.profile.getState().pendingSignals).toEqual([]);

    const writes = cloud.writes().length;
    await phone.sync();
    await laptop.sync();
    expect(cloud.writes()).toHaveLength(writes);
  });

  it('also against a device that was offline with changes of its own', async () => {
    const { laptop, phone } = await known();
    // The phone is offline: it learns something and is edited, then the laptop deletes everything.
    phone.profile.getState().addMemory({ text: 'Learned on the train', kind: 'fact' });
    phone.profile.getState().updateProfile({ homeCity: 'Genoa' });
    deleteEverything(laptop);
    await laptop.sync();
    // Still unaware, the phone is used again, which makes its profile the newest one.
    phone.profile.getState().addMemory({ text: 'Told afterwards', kind: 'fact' });
    phone.profile.getState().recordSignal(like('ramen'));
    await phone.sync();
    await laptop.sync();

    expect(texts(phone)).toEqual(['Told afterwards']);
    expect(texts(laptop)).toEqual(['Told afterwards']);
    expect(inCloud()).not.toMatch(/Turin|Genoa|markets|queues|gelato|train/);
  });

  it('also when the deleting device was the offline one', async () => {
    const { laptop, phone } = await known();
    deleteEverything(laptop);
    phone.profile.getState().updateProfile({ units: 'imperial' });
    await phone.sync();
    await laptop.sync();
    await phone.sync();
    expectForgotten(laptop, phone);
  });

  it('keeps a removed memory removed, whatever another device changes later', async () => {
    const { laptop, phone } = await known();
    const markets = profileOf(laptop).memories.find((m) => m.text === 'Loves markets')!;
    laptop.profile.getState().removeMemory(markets.id);
    await laptop.sync();
    phone.profile.getState().updateProfile({ homeAirport: 'TRN' });
    phone.profile.getState().addMemory({ text: 'Likes trams', kind: 'like' });
    await phone.sync();
    await laptop.sync();
    for (const device of [laptop, phone]) {
      expect(texts(device)).toEqual(['Avoids queues', 'Likes trams']);
      expect(profileOf(device).homeAirport).toBe('TRN');
    }
    expect(inCloud()).not.toContain('markets');
  });

  it('keeps a cleared field and a reset taste cleared', async () => {
    const { laptop, phone } = await known();
    laptop.profile.getState().updateProfile({ homeCity: undefined, affinities: {} });
    await laptop.sync();
    phone.profile.getState().recordSignal(like('ramen'));
    await phone.sync();
    await laptop.sync();
    for (const device of [laptop, phone]) {
      expect(profileOf(device).homeCity).toBeUndefined();
      expect(Object.keys(profileOf(device).affinities)).toEqual(['ramen']);
    }
  });

  it('can be undone, also after it reached the cloud', async () => {
    const { laptop, phone } = await known();
    const { profile, pendingSignals, rejected } = laptop.profile.getState();
    deleteEverything(laptop);
    await laptop.sync();
    await phone.sync();
    expect(texts(phone)).toEqual([]);

    laptop.profile.setState({ profile, pendingSignals, rejected });
    laptop.profile.getState().updateProfile({});
    await laptop.sync();
    await phone.sync();
    for (const device of [laptop, phone]) {
      expect(texts(device)).toEqual(['Avoids queues', 'Loves markets']);
      expect(profileOf(device).homeCity).toBe('Turin');
    }
  });

  it('drops what a device that never synced had from before, but not what it got since', async () => {
    const tablet = createDevice(cloud, clock);
    tablet.profile.getState().addMemory({ text: 'From long ago', kind: 'fact' });
    const { laptop } = await known();
    deleteEverything(laptop);
    await laptop.sync();
    const replacement = createDevice(cloud, clock);
    replacement.profile.getState().updateProfile({ homeCity: 'Lyon' });

    await tablet.sync();
    expect(texts(tablet)).toEqual([]);
    await replacement.sync();
    expect(profileOf(replacement).homeCity).toBe('Lyon');
    expect(inCloud()).not.toContain('long ago');
  });

  it('does not wipe an account from a browser that was never connected to it', async () => {
    await known();
    const borrowed = createDevice(cloud, clock);
    deleteEverything(borrowed);
    await borrowed.sync();
    expect(profileOf(borrowed).homeCity).toBe('Turin');
    expect(texts(borrowed)).toEqual(['Avoids queues', 'Loves markets']);
  });

  it('after the cloud data was deleted, is not uploaded again by another device', async () => {
    const { laptop, phone } = await known();
    await cloud.forUser('user-a').purge();
    detachAll({ trips: laptop.trips, profile: laptop.profile, state: laptop.state, userId: 'user-a' });
    phone.profile.getState().recordSignal(like('ramen'));
    await phone.sync();
    phone.profile.getState().updateProfile({ homeCity: 'Genoa' });
    await phone.sync();
    await laptop.sync();
    expect(cloud.profiles.has('user-a')).toBe(false);
    expect(phone.pending()).toBe(0);

    const deps = { trips: phone.trips, profile: phone.profile, state: phone.state, userId: 'user-a' };
    expect(profileStaysLocal(deps)).toBe(true);
    adoptLocalTrips(deps);
    await phone.sync();
    expect(inCloud()).toContain('Genoa');
    expect(profileStaysLocal(deps)).toBe(false);
  });

  it('leaves a profile from a newer version of the app alone', async () => {
    const newer = { version: 2, homeCity: 'Turin', somethingNew: true };
    cloud.profiles.set('user-a', { data: newer, version: 'v1' });
    const device = createDevice(cloud, clock);
    device.profile.getState().updateProfile({ homeCity: 'Milan' });
    const report = await device.sync();
    expect(report.unreadable).toBe(1);
    expect(cloud.profiles.get('user-a')?.data).toEqual(newer);
    expect(profileOf(device).homeCity).toBe('Milan');
  });

  it('is not remembered as done when this browser could not save it', async () => {
    const { laptop, phone } = await known();
    const storage = createMemoryStorage();
    let full = false;
    const small = createDevice(cloud, clock, {
      storage: {
        ...storage,
        setItem: (key, value) => {
          if (full && key === PROFILE_STORAGE_KEY) throw new DOMException('full', 'QuotaExceededError');
          storage.setItem(key, value);
        },
      },
    });
    await small.sync();
    deleteEverything(laptop);
    await laptop.sync();
    full = true;
    await small.sync();
    full = false;
    // After a reload the old profile is back from storage; it must still lose.
    const reopened = createDevice(cloud, clock, { storage });
    expect(profileOf(reopened).homeCity).toBe('Turin');
    await reopened.sync();
    await phone.sync();
    expectForgotten(reopened, phone, laptop);
  });
});
