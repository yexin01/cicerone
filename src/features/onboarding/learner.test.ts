import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LearnResponse } from '../../../shared/api.ts';
import type * as Endpoints from '../../lib/api/endpoints.ts';
import { learnProfile } from '../../lib/api/endpoints.ts';
import { PROFILE_STORAGE_KEY, useProfileStore } from '../../lib/stores/profile.ts';
import { resetDataLayer } from '../../test/msw/state.ts';
import { LEARN_RULES, createLearner, haltLearning, type Learner } from './learner.ts';
import { patchState, readState, reloadOnboardingState } from './state.ts';

vi.mock('../../lib/api/endpoints.ts', async (load) => ({
  ...(await load<typeof Endpoints>()),
  learnProfile: vi.fn(),
}));

const send = vi.mocked(learnProfile);
const NOTHING: LearnResponse = { suggestions: [], contradicted: [] };
const found = (id = 'mem-1'): LearnResponse => ({
  suggestions: [
    {
      id,
      text: `Enjoys ${id} stops`,
      kind: 'like',
      source: 'feedback',
      confidence: 0.7,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  contradicted: [],
});

const act = (count: number) => {
  for (let index = 0; index < count; index += 1) {
    useProfileStore.getState().recordSignal({
      kind: 'like',
      activity: { title: `Stop ${index}`, type: 'food', tags: ['street_food'] },
    });
  }
};
const queued = () => useProfileStore.getState().pendingSignals.length;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Well past every delay and the interval between two requests. */
const AGES = 3 * LEARN_RULES.maxBackoffMs;

let learner: Learner;
let onTripPage = false;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  resetDataLayer();
  reloadOnboardingState();
  send.mockReset().mockResolvedValue(found());
  onTripPage = false;
  learner = createLearner({ onTripPage: () => onTripPage });
  learner.setAvailable(true);
});

afterEach(() => {
  learner.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('when to learn', () => {
  it('sends several new actions once they settle, and only ever suggests', async () => {
    act(LEARN_RULES.batch);
    await wait(LEARN_RULES.settleMs - 1);
    expect(send).not.toHaveBeenCalled();
    await wait(1);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0].signals).toHaveLength(LEARN_RULES.batch);
    const state = useProfileStore.getState();
    expect(state.suggestions.map((s) => s.id)).toEqual(['mem-1']);
    expect(state.profile.memories).toEqual([]);
    expect(queued()).toBe(0);
    expect(readState().noticed).toEqual(['mem-1']);
  });

  it('waits for an idle trip page when there are only a few', async () => {
    act(LEARN_RULES.idleMin);
    await wait(AGES);
    expect(send).not.toHaveBeenCalled();

    onTripPage = true;
    learner.pageChanged();
    await wait(LEARN_RULES.idleMs - 1000);
    // still busy: the wait starts over
    window.dispatchEvent(new Event('keydown'));
    await wait(LEARN_RULES.idleMs - 1000);
    expect(send).not.toHaveBeenCalled();
    await wait(1000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not send a single action', async () => {
    onTripPage = true;
    act(1);
    await wait(AGES);
    expect(send).not.toHaveBeenCalled();
  });

  it('asks at most once per interval, also after a reload', async () => {
    act(LEARN_RULES.batch);
    await wait(LEARN_RULES.settleMs);
    await wait(1000);
    act(LEARN_RULES.batch);
    await wait(LEARN_RULES.intervalMs - 2000);
    expect(send).toHaveBeenCalledTimes(1);

    learner.dispose();
    learner = createLearner({ onTripPage: () => false });
    learner.setAvailable(true);
    await wait(500);
    expect(send).toHaveBeenCalledTimes(1);
    await wait(LEARN_RULES.intervalMs);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('leaves alone what another tab has already taken', async () => {
    act(LEARN_RULES.batch);
    const stored = JSON.parse(localStorage.getItem(PROFILE_STORAGE_KEY) ?? '{}') as { rev: number };
    const taken = { ...stored, rev: stored.rev + 1, pendingSignals: [] };
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(taken));

    await wait(AGES);
    expect(send).not.toHaveBeenCalled();
    expect(readState().learnAttemptAt).toBeUndefined();
  });

  it('keeps what turned up nothing, without sending it again on its own', async () => {
    send.mockResolvedValue(NOTHING);
    onTripPage = true;
    act(LEARN_RULES.batch);
    await wait(LEARN_RULES.settleMs);
    expect(queued()).toBe(LEARN_RULES.batch);
    await wait(AGES);
    expect(send).toHaveBeenCalledTimes(1);

    act(1);
    await wait(AGES);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[0].signals).toHaveLength(LEARN_RULES.batch + 1);
  });
});

describe('when not to learn', () => {
  it('never without a model', async () => {
    learner.setAvailable(false);
    onTripPage = true;
    act(LEARN_RULES.batch);
    await wait(AGES);
    expect(send).not.toHaveBeenCalled();

    learner.setAvailable(true);
    await wait(LEARN_RULES.settleMs);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('never with learning off, and drops a request on its way', async () => {
    let aborted = false;
    send.mockImplementation(
      (_request, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    act(LEARN_RULES.batch);
    await wait(LEARN_RULES.settleMs);
    useProfileStore.getState().setLearningEnabled(false);
    await wait(0);

    expect(aborted).toBe(true);
    expect(queued()).toBe(0);
    act(LEARN_RULES.batch);
    await wait(AGES);
    expect(send).toHaveBeenCalledTimes(1);
    expect(useProfileStore.getState().suggestions).toEqual([]);
  });

  it('waits while offline', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(LEARN_RULES.batch);
    await wait(AGES);
    expect(send).not.toHaveBeenCalled();

    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await wait(LEARN_RULES.settleMs);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('when it fails', () => {
  it('stays quiet, keeps the actions, backs off and gives up until something new happens', async () => {
    send.mockRejectedValue(new Error('down'));
    act(LEARN_RULES.batch);
    await wait(LEARN_RULES.settleMs);
    expect(send).toHaveBeenCalledTimes(1);
    expect(queued()).toBe(LEARN_RULES.batch);

    await wait(LEARN_RULES.intervalMs);
    expect(send).toHaveBeenCalledTimes(2);
    await wait(LEARN_RULES.intervalMs);
    expect(send).toHaveBeenCalledTimes(2); // the second wait is twice as long
    await wait(LEARN_RULES.intervalMs);
    expect(send).toHaveBeenCalledTimes(3);

    await wait(AGES);
    await wait(AGES);
    expect(send).toHaveBeenCalledTimes(LEARN_RULES.maxFailures);
    expect(vi.getTimerCount()).toBe(0);

    send.mockResolvedValue(found());
    act(1);
    await wait(AGES);
    expect(send).toHaveBeenCalledTimes(LEARN_RULES.maxFailures + 1);
    expect(queued()).toBe(0);
  });
});

describe('cleaning up', () => {
  it('leaves no timer or listener behind', async () => {
    act(LEARN_RULES.batch);
    learner.dispose();
    expect(vi.getTimerCount()).toBe(0);
    act(1);
    window.dispatchEvent(new Event('online'));
    await wait(AGES);
    expect(send).not.toHaveBeenCalled();
  });

  it('can be halted, so that nothing comes back after deleting everything', async () => {
    let answer: (value: LearnResponse) => void = () => {};
    send.mockImplementation(
      (_request, options) =>
        new Promise((resolve, reject) => {
          answer = resolve;
          options?.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
        }),
    );
    act(LEARN_RULES.batch);
    await wait(LEARN_RULES.settleMs);

    await haltLearning();
    answer(found());
    useProfileStore.getState().resetProfile();
    await wait(0);
    expect(useProfileStore.getState().suggestions).toEqual([]);
    expect(queued()).toBe(0);
  });

  it('drops a request when another tab deleted everything', async () => {
    let aborted = false;
    send.mockImplementation(
      (_request, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new DOMException('', 'AbortError'));
          });
        }),
    );
    act(LEARN_RULES.batch);
    await wait(LEARN_RULES.settleMs);
    patchState({ wipedAt: Date.now() });
    await wait(0);
    expect(aborted).toBe(true);
  });
});
