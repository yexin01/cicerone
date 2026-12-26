import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_PATHS } from '../../../shared/api.ts';
import {
  controlledStream,
  planStream,
  resetDataLayer,
  sampleItinerary,
  sseResponse,
  url,
  setupMswServer,
} from '../../test/msw/server.ts';
import { useGenerationStore } from './generation.ts';
import type { GenerateInput } from './generation.ts';
import { useProfileStore } from './profile.ts';
import { useTripsStore } from './trips.ts';

const server = setupMswServer();

beforeEach(resetDataLayer);

const runs = () => useGenerationStore.getState();
const trips = () => useTripsStore.getState();

const request: GenerateInput = {
  input: {
    destination: 'Florence',
    startDate: '2026-05-04',
    durationDays: 2,
    travelers: 2,
    interests: ['art'],
    logistics: sampleItinerary().logistics,
  },
};

const drive = (path: string) => {
  const stream = controlledStream();
  server.use(http.post(url(path), () => stream.response()));
  return stream;
};
const requested = (stream: ReturnType<typeof controlledStream>) =>
  vi.waitFor(() => expect(stream.requested()).toBe(true));

describe('startGeneration', () => {
  it('shows the progress of the run and creates the trip', async () => {
    const stream = drive(API_PATHS.tripsGenerate);
    const done = runs().startGeneration(request);
    expect(runs().generation).toMatchObject({ status: 'running', progress: 0, request });
    await requested(stream);

    stream.send({ type: 'stage', stage: 'research', status: 'start', message: 'Researching' });
    await vi.waitFor(() => expect(runs().generation?.stage).toBe('research'));
    const early = runs().generation!.progress;
    stream.send(
      { type: 'stage', stage: 'research', status: 'done' },
      { type: 'stage', stage: 'draft', status: 'start' },
      { type: 'progress', message: 'Half way' },
      { type: 'outline', title: 'Florence', days: [{ dayNumber: 1, date: '2026-05-04' }] },
    );
    await vi.waitFor(() => expect(runs().generation?.outline?.days).toHaveLength(1));
    expect(runs().generation).toMatchObject({ stage: 'draft', messages: ['Researching', 'Half way'] });
    expect(runs().generation!.progress).toBeGreaterThan(early);
    expect(trips().order).toEqual([]);

    stream.send({ type: 'result', itinerary: sampleItinerary(), warnings: [] });
    const id = await done;
    expect(trips().trips[id]?.destination).toBe('Florence');
    expect(trips().meta[id]?.origin).toBe('local');
    expect(runs().generation).toMatchObject({ status: 'succeeded', tripId: id, progress: 1 });
  });

  it('moves on with the work, most of which is writing the days', async () => {
    const stream = drive(API_PATHS.tripsGenerate);
    const finished = runs().startGeneration(request);
    await requested(stream);
    const seen: number[] = [];
    const after = async (event: object) => {
      const { messages } = runs().generation!;
      stream.send({ message: `event ${seen.length}`, ...event });
      await vi.waitFor(() => expect(runs().generation!.messages).not.toBe(messages));
      seen.push(Math.round(runs().generation!.progress * 100));
    };
    const stage = (name: string, status = 'done') => ({ type: 'stage', stage: name, status });
    await after(stage('research'));
    await after(stage('candidates'));
    await after(stage('draft', 'start'));
    await after({ type: 'progress', done: 0.4 });
    // says nothing about how far it is, or nothing that makes sense
    await after({ type: 'progress' });
    await after({ type: 'progress', done: 7 });
    await after({ type: 'progress', done: 0.7 });
    await after({ type: 'progress', done: 0.5 });
    await after(stage('draft'));
    await after(stage('verify', 'start'));
    await after({ type: 'progress', done: 0.5 });
    await after(stage('verify'));
    await after(stage('routes'));
    await after(stage('schedule'));
    await after(stage('finalize'));
    expect(seen).toEqual(seen.toSorted((a, b) => a - b));
    const [, , writing, outlined, silent, nonsense, further] = seen;
    // nothing but the writing itself fills the largest part of the bar
    expect(writing).toBeLessThan(20);
    expect(outlined).toBeGreaterThan(writing! + 10);
    expect([silent, nonsense]).toEqual([outlined, outlined]);
    expect(further).toBeGreaterThan(outlined! + 10);
    expect(seen.at(-1)).toBe(99);
    stream.send({ type: 'result', itinerary: sampleItinerary() });
    await finished;
  });

  it('sends the traveler profile', async () => {
    useProfileStore.getState().updateProfile({ displayName: 'Sam' });
    let body = '';
    server.use(
      http.post(url(API_PATHS.tripsGenerate), async ({ request: sent }) => {
        body = await sent.text();
        return sseResponse(planStream());
      }),
    );
    await runs().startGeneration(request);
    expect(body).toContain('"displayName":"Sam"');
  });

  it('marks trips of a mock server as demo', async () => {
    const itinerary = sampleItinerary({ generatedBy: { mode: 'mock' } });
    server.use(http.post(url(API_PATHS.tripsGenerate), () => sseResponse(planStream(itinerary))));
    const id = await runs().startGeneration(request);
    expect(trips().meta[id]?.origin).toBe('demo');
  });

  it('keeps the request when it fails, so it can be retried', async () => {
    server.use(
      http.post(
        url(API_PATHS.tripsGenerate),
        () => sseResponse([{ type: 'error', code: 'upstream_error', message: 'Busy.', retryable: true }]),
        { once: true },
      ),
    );
    await expect(runs().startGeneration(request)).rejects.toMatchObject({ message: 'Busy.' });
    expect(runs().generation).toMatchObject({ status: 'failed', request });
    expect(runs().generation?.error).toMatchObject({ code: 'upstream_error', retryable: true });
    expect(trips().order).toEqual([]);

    const id = await runs().retry()!;
    expect(trips().order).toEqual([id]);
    expect(runs().generation?.status).toBe('succeeded');
    runs().dismiss();
    expect(runs().generation).toBeNull();
  });

  it('reports an HTTP error', async () => {
    server.use(http.post(url(API_PATHS.tripsGenerate), () => new HttpResponse(null, { status: 401 })));
    await expect(runs().startGeneration(request)).rejects.toMatchObject({ code: 'unauthorized' });
    expect(runs().generation?.status).toBe('failed');
  });

  it('notes when a run ended, however it did', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-01T12:00:00Z'));
    const end = async (at: string, finish: (stream: ReturnType<typeof drive>) => void) => {
      const stream = drive(API_PATHS.tripsGenerate);
      const done = runs()
        .startGeneration(request)
        .catch(() => {});
      expect(runs().generation?.endedAt).toBeNull();
      await requested(stream);
      vi.setSystemTime(new Date(at));
      finish(stream);
      await done;
      return runs().generation!;
    };
    const [one, two, three] = ['12:01', '12:02', '12:03'].map((time) => `2026-05-01T${time}:00.000Z`);
    const failed = await end(one!, (s) => s.send({ type: 'error', code: 'internal', message: 'Oh.' }));
    expect(failed).toMatchObject({ status: 'failed', endedAt: one });
    const cancelled = await end(two!, () => runs().cancel());
    expect(cancelled).toMatchObject({ status: 'cancelled', endedAt: two });
    const succeeded = await end(three!, (s) => s.send({ type: 'result', itinerary: sampleItinerary() }));
    expect(succeeded).toMatchObject({ status: 'succeeded', endedAt: three });
    vi.useRealTimers();
  });

  it('cancels without creating anything', async () => {
    const stream = drive(API_PATHS.tripsGenerate);
    const done = runs()
      .startGeneration(request)
      .catch((cause: unknown) => cause);
    await requested(stream);
    stream.send({ type: 'progress', message: 'working' });
    runs().cancel();
    expect(runs().generation?.status).toBe('cancelled');
    await expect(done).resolves.toMatchObject({ code: 'aborted' });
    expect(runs().generation).toMatchObject({ status: 'cancelled', error: null });
    expect(trips().order).toEqual([]);
  });

  it('runs one at a time: the same request joins, another is refused', async () => {
    const stream = drive(API_PATHS.tripsGenerate);
    const first = runs().startGeneration(request);
    expect(runs().startGeneration(request)).toBe(first);
    const other = { input: { ...request.input, destination: 'Rome' } };
    await expect(runs().startGeneration(other)).rejects.toMatchObject({ code: 'bad_request' });
    runs().dismiss();
    expect(runs().generation?.status).toBe('running');
    await requested(stream);
    stream.send({ type: 'result', itinerary: sampleItinerary() });
    await first;
    expect(trips().order).toHaveLength(1);
  });

  it('does not let a cancelled run write into the next one', async () => {
    const stale = drive(API_PATHS.tripsGenerate);
    runs()
      .startGeneration(request)
      .catch(() => {});
    await requested(stale);
    runs().cancel();
    const fresh = drive(API_PATHS.tripsGenerate);
    const done = runs().startGeneration(request);
    await requested(fresh);
    fresh.send({ type: 'result', itinerary: sampleItinerary() });
    await done;
    expect(runs().generation?.status).toBe('succeeded');
    expect(trips().order).toHaveLength(1);
  });
});

describe('startRefine', () => {
  const create = () => trips().createTrip(sampleItinerary());

  it('replaces the trip as one undoable step', async () => {
    const id = create();
    await runs().startRefine(id, { instruction: 'Make it slower' });
    expect(trips().trips[id]?.summary).toBe('Make it slower');
    expect(trips().lastUndoLabel(id)).toBe('Refine: Make it slower');
    expect(runs().refinements[id]).toMatchObject({
      status: 'succeeded',
      changeSummary: 'Done: Make it slower',
      replacedEdits: false,
    });
    trips().undo(id);
    expect(trips().trips[id]?.summary).toBeUndefined();
  });

  it('flags edits made while it ran, which undo brings back', async () => {
    const id = create();
    const stream = drive(API_PATHS.tripsRefine);
    const done = runs().startRefine(id, { instruction: 'Slower' });
    await requested(stream);
    trips().applyOps(id, [{ op: 'remove_activity', activityId: 'lunch' }], { source: 'user' });
    stream.send({ type: 'result', itinerary: sampleItinerary({ summary: 'refined' }) });
    await done;
    expect(runs().refinements[id]?.replacedEdits).toBe(true);
    trips().undo(id);
    expect(trips().trips[id]?.days[0]?.activities.map((a) => a.id)).toEqual(['duomo', 'uffizi']);
  });

  it('does not bring back a trip deleted meanwhile', async () => {
    const id = create();
    const stream = drive(API_PATHS.tripsRefine);
    const done = runs().startRefine(id, { instruction: 'Slower' });
    await requested(stream);
    trips().deleteTrip(id);
    stream.send({ type: 'result', itinerary: sampleItinerary() });
    await expect(done).rejects.toMatchObject({ code: 'not_found' });
    expect(trips().trips[id]).toBeUndefined();
  });

  it('cancels, leaving the trip alone', async () => {
    const id = create();
    const before = trips().trips[id];
    const stream = drive(API_PATHS.tripsRefine);
    const done = runs().startRefine(id, { instruction: 'Slower' });
    await requested(stream);
    runs().cancel(id);
    await expect(done).rejects.toMatchObject({ code: 'aborted' });
    expect(runs().refinements[id]?.status).toBe('cancelled');
    expect(trips().trips[id]).toBe(before);
    runs().dismiss(id);
    expect(runs().refinements[id]).toBeUndefined();
  });

  it('refuses unknown and read-only trips', async () => {
    await expect(runs().startRefine('nope', { instruction: 'x' })).rejects.toMatchObject({
      code: 'not_found',
    });
    const shared = trips().openEphemeralTrip(sampleItinerary());
    await expect(runs().startRefine(shared, { instruction: 'x' })).rejects.toMatchObject({
      code: 'bad_request',
    });
  });
});
