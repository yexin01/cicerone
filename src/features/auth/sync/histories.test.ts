/**
 * Random histories in two browsers of one account, one of them with two tabs: whatever people do, and
 * whatever happens while a request is on its way, everybody ends up with the same trips, nothing that
 * was written is lost, nothing that was deleted comes back and no copy is kept without need.
 */

import { describe, expect, it } from 'vitest';
import { sampleItinerary } from '../../../test/msw/fixtures.ts';
import { createClock, createDevice } from '../testing/device.ts';
import type { Device } from '../testing/device.ts';
import { FakeCloud } from '../testing/fakeCloud.ts';
import { RemoteError } from './remote.ts';

const HISTORIES = 60;
const STEPS = 25;

const plan = sampleItinerary();
/** One stop is enough here, and quick to check. */
const short = {
  ...plan,
  days: plan.days.slice(0, 1).map((d) => ({ ...d, activities: d.activities.slice(0, 1) })),
};

/** The same numbers for the same seed (mulberry32). */
function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Returns what is wrong once everybody is online again and nobody changes anything any more. */
async function problemsAfter(seed: number, answersGetLost: boolean): Promise<string[]> {
  const random = randomFrom(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  const clock = createClock();
  const cloud = new FakeCloud();
  const laptop = createDevice(cloud, clock);
  const devices = [
    laptop,
    createDevice(cloud, clock, { storage: laptop.storage }),
    createDevice(cloud, clock),
  ];

  /** Every edit adds a word, so that a plan tells which edits are in it. */
  let words = 0;
  const wanted = new Set<string>();
  const deleted: Array<{ id: string; seen: string[] }> = [];
  const change = (device: Device) => {
    device.trips.getState().syncFromStorage();
    const store = device.trips.getState();
    const trips = device.saved();
    const word = `word-${++words}`;
    const roll = random();
    if (trips.length === 0 || roll < 0.15) {
      store.createTrip({ ...short, id: `trip-${words}`, interests: [word] });
      wanted.add(word);
      return;
    }
    const { id, trip } = pick(trips);
    const { interests = [] } = trip;
    if (roll < 0.25 && !answersGetLost) {
      store.deleteTrip(id);
      deleted.push({ id, seen: interests });
      for (const seen of interests) wanted.delete(seen);
    } else if (roll < 0.35) {
      store.setTripMeta(id, { archived: random() < 0.5 });
    } else {
      store.replaceTrip(id, { ...trip, interests: [...interests, word] });
      wanted.add(word);
    }
  };

  let busy = true;
  const connect = cloud.forUser.bind(cloud);
  cloud.forUser = (user) => {
    const remote = connect(user);
    const meanwhile =
      <A extends unknown[], T>(request: (...args: A) => Promise<T>) =>
      async (...args: A): Promise<T> => {
        if (busy && random() < 0.2) change(pick(devices));
        const answer = await request(...args);
        if (busy && answersGetLost && random() < 0.1)
          throw new RemoteError('offline', 'The answer was lost.');
        return answer;
      };
    return {
      ...remote,
      listTrips: meanwhile(remote.listTrips),
      getTrips: meanwhile(remote.getTrips),
      insertTrip: meanwhile(remote.insertTrip),
      updateTrip: meanwhile(remote.updateTrip),
      deleteTrip: meanwhile(remote.deleteTrip),
    };
  };

  const needless: string[] = [];
  const sync = async (device: Device) => {
    const report = await device.sync().catch((error: unknown) => {
      expect(error).toBeInstanceOf(RemoteError);
      return null;
    });
    for (const { tripId, copyId } of report?.conflicts ?? []) {
      const [kept, copy] = [device.trip(tripId), device.trip(copyId)].map((trip) => trip?.interests);
      // Both sides must have held something the other had not. (Either may be deleted by now.)
      if (!kept || !copy) continue;
      if (copy.every((word) => kept.includes(word)) || kept.every((word) => copy.includes(word)))
        needless.push(`${copy.join()} kept beside ${kept.join()}`);
    }
  };

  for (let step = 0; step < STEPS; step++) {
    const device = pick(devices);
    if (random() < 0.6) change(device);
    else await sync(device);
  }

  busy = false;
  let writes = -1;
  for (let round = 0; round < 8 && cloud.writes().length !== writes; round++) {
    writes = cloud.writes().length;
    for (const device of devices) await sync(device);
  }

  const view = (device: Device) =>
    device
      .saved()
      .map(({ id, trip, meta }) => JSON.stringify([id, trip.title, trip.interests, meta.archived ?? false]))
      .sort()
      .join('\n');
  const left = laptop.saved().map(({ id, trip }) => ({ id, words: trip.interests ?? [] }));
  const lost = [...wanted].filter((word) => !left.some((trip) => trip.words.includes(word)));
  // Kept because of an edit that whoever deleted it had not seen is right.
  const back = deleted.filter(({ id, seen }) =>
    left.some((trip) => trip.id === id && trip.words.every((word) => seen.includes(word))),
  );
  return [
    ...(cloud.writes().length === writes ? [] : ['never settles']),
    ...(new Set(devices.map(view)).size === 1 ? [] : ['devices differ']),
    ...lost.map((word) => `${word} is lost`),
    ...back.map(({ id }) => `${id} is back`),
    ...needless,
  ].map((problem) => `history ${seed}: ${problem}`);
}

describe('any history', () => {
  it.each([
    ['of edits, deletions and archiving, also in the middle of a sync', false],
    ['in which answers of the server get lost', true],
  ])(
    '%s ends well',
    async (_, answersGetLost) => {
      const problems: string[] = [];
      for (let seed = 1; seed <= HISTORIES; seed++)
        problems.push(...(await problemsAfter(seed, answersGetLost)));
      expect(problems).toEqual([]);
    },
    30_000,
  );
});
