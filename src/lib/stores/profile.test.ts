import { beforeEach, describe, expect, it } from 'vitest';
import { createDefaultProfile } from '../../../shared/profile.ts';
import type { MemoryItem, PreferenceSignal } from '../../../shared/profile.ts';
import { createMemoryStorage } from './persistence.ts';
import type { StorageLike } from './persistence.ts';
import { MAX_PENDING_SIGNALS, PROFILE_STORAGE_KEY, createProfileStore } from './profile.ts';

let clock = 0;
const now = () => new Date((clock += 1000));
const open = (storage: StorageLike = createMemoryStorage()) =>
  createProfileStore({ storage, now, listen: false });

const like = {
  kind: 'like' as const,
  activity: { title: 'Night market', type: 'food', tags: ['street-food'] },
};
const suggestion = (id: string, text: string): MemoryItem => ({
  id,
  text,
  kind: 'like',
  source: 'feedback',
  confidence: 0.7,
  createdAt: '2026-05-01T00:00:00.000Z',
});

beforeEach(() => {
  clock = Date.parse('2026-05-01T08:00:00.000Z');
});

describe('profile', () => {
  it('starts from the default and keeps updates across reloads', () => {
    const storage = createMemoryStorage();
    const store = open(storage);
    expect(store.getState().profile).toEqual(createDefaultProfile());
    store.getState().updateProfile({ displayName: 'Sam', preferences: { pace: 'relaxed' } });
    store.getState().updateProfile({ preferences: { dietary: ['vegan'] } });
    store.getState().completeOnboarding();

    const again = open(storage).getState().profile;
    expect(again).toMatchObject({
      displayName: 'Sam',
      onboardingCompleted: true,
      preferences: { pace: 'relaxed', dietary: ['vegan'] },
    });
    expect(again.updatedAt).toBeDefined();
  });

  it('clears a preference given as undefined and refuses an invalid patch', () => {
    const store = open();
    store.getState().updateProfile({ preferences: { pace: 'relaxed' } });
    store.getState().updateProfile({ preferences: { pace: undefined } });
    expect(store.getState().profile.preferences.pace).toBeUndefined();
    expect(store.getState().updateProfile({ units: 'leagues' as never })).toBe(false);
    expect(store.getState().profile.units).toBe('metric');
  });

  it('manages memories without duplicates', () => {
    const store = open();
    const added = store.getState().addMemory({ text: ' Loves rooftop bars ', kind: 'like' })!;
    expect(added).toMatchObject({ text: 'Loves rooftop bars', source: 'manual', confidence: 1 });
    expect(store.getState().addMemory({ text: 'loves rooftop bars!', kind: 'like' })?.id).toBe(added.id);
    expect(store.getState().profile.memories).toHaveLength(1);

    expect(store.getState().updateMemory(added.id, { text: 'Loves wine bars' })).toBe(true);
    expect(store.getState().updateMemory(added.id, { text: '' })).toBe(false);
    expect(store.getState().updateMemory('missing', { text: 'x' })).toBe(false);
    expect(store.getState().profile.memories[0]?.text).toBe('Loves wine bars');

    store.getState().removeMemory(added.id);
    expect(store.getState().profile.memories).toEqual([]);
    // Deleted on purpose: it must not come back as a suggestion.
    store.getState().setSuggestions([suggestion('s1', 'Loves wine bars.')]);
    expect(store.getState().suggestions).toEqual([]);
  });

  it('exports a copy and resets everything but the learning choice', () => {
    const store = open();
    store.getState().addMemory({ text: 'x', kind: 'fact' });
    const exported = store.getState().exportProfile();
    exported.memories.pop();
    expect(store.getState().profile.memories).toHaveLength(1);
    store.getState().setLearningEnabled(false);
    store.getState().resetProfile();
    expect(store.getState().profile.memories).toEqual([]);
    expect(store.getState().learningEnabled).toBe(false);
  });
});

describe('signals', () => {
  it('updates affinities at once and queues the signal', () => {
    const storage = createMemoryStorage();
    const store = open(storage);
    store.getState().recordSignal(like);
    expect(store.getState().profile.affinities['street-food']).toBeGreaterThan(0);
    expect(store.getState().pendingSignals[0]?.at).toBeDefined();
    expect(open(storage).getState().pendingSignals).toHaveLength(1);
  });

  it('can take a signal back, and only that one', () => {
    const store = open();
    store.getState().recordSignal(like);
    const { affinities } = store.getState().profile;
    const slip = store.getState().recordSignal({ ...like, kind: 'removed' });
    store.getState().forgetSignal(slip!);
    expect(store.getState().profile.affinities).toEqual(affinities);
    expect(store.getState().pendingSignals.map((s) => s.kind)).toEqual(['like']);
  });

  it('bounds the queue and can give signals back', () => {
    const store = open();
    for (let i = 0; i < MAX_PENDING_SIGNALS + 20; i += 1) {
      store.getState().recordSignal({ kind: 'like', at: `m${i}` });
    }
    const taken: PreferenceSignal[] = store.getState().takeSignals();
    expect(taken).toHaveLength(MAX_PENDING_SIGNALS);
    expect(taken.at(-1)?.at).toBe(`m${MAX_PENDING_SIGNALS + 19}`);
    expect(store.getState().takeSignals()).toEqual([]);

    store.getState().recordSignal({ kind: 'like', at: 'newer' });
    store.getState().restoreSignals(taken);
    expect(store.getState().pendingSignals).toHaveLength(MAX_PENDING_SIGNALS);
    expect(store.getState().pendingSignals.at(-1)?.at).toBe('newer');
  });

  it('records and keeps nothing while learning is off', () => {
    const store = open();
    store.getState().recordSignal(like);
    store.getState().setSuggestions([suggestion('s1', 'Likes markets')]);
    const affinities = store.getState().profile.affinities;
    store.getState().setLearningEnabled(false);
    expect(store.getState().pendingSignals).toEqual([]);
    expect(store.getState().suggestions).toEqual([]);

    store.getState().recordSignal(like);
    store.getState().restoreSignals([{ kind: 'like', at: 'x' }]);
    store.getState().setSuggestions([suggestion('s2', 'Likes parks')]);
    expect(store.getState().pendingSignals).toEqual([]);
    expect(store.getState().suggestions).toEqual([]);
    expect(store.getState().takeSignals()).toEqual([]);
    expect(store.getState().profile.affinities).toBe(affinities);
  });
});

describe('suggestions', () => {
  it('accepts and rejects, remembering what was rejected', () => {
    const storage = createMemoryStorage();
    const store = open(storage);
    store.getState().setSuggestions([suggestion('s1', 'Likes markets'), suggestion('s2', 'Likes parks')]);
    store.getState().acceptSuggestion('s1');
    store.getState().rejectSuggestion('s2');
    expect(store.getState().profile.memories.map((m) => m.text)).toEqual(['Likes markets']);
    expect(store.getState().suggestions).toEqual([]);

    const again = open(storage);
    again
      .getState()
      .addSuggestions([
        suggestion('s3', 'likes parks'),
        suggestion('s4', 'Likes markets'),
        suggestion('s5', 'Likes jazz'),
      ]);
    expect(again.getState().suggestions.map((s) => s.id)).toEqual(['s5']);
  });

  it('replaces a memory the suggestion is a new version of, and tracks contradictions', () => {
    const store = open();
    const memory = store.getState().addMemory({ text: 'Likes early starts', kind: 'like' })!;
    store.getState().setSuggestions([suggestion(memory.id, 'Likes slow mornings')], [memory.id, 'unknown']);
    expect(store.getState().contradicted).toEqual([memory.id]);
    store.getState().acceptSuggestion(memory.id);
    expect(store.getState().profile.memories).toHaveLength(1);
    expect(store.getState().profile.memories[0]).toMatchObject({
      text: 'Likes slow mornings',
      createdAt: memory.createdAt,
    });
    expect(store.getState().contradicted).toEqual([]);
  });
});

describe('persistence', () => {
  it('migrates a profile that no longer matches the schema', () => {
    const storage = createMemoryStorage({
      [PROFILE_STORAGE_KEY]: JSON.stringify({
        version: 1,
        rev: 1,
        profile: { units: 'furlongs', interests: ['art'], memories: 'nope' },
        pendingSignals: [{ junk: true }],
      }),
    });
    const state = open(storage).getState();
    expect(state.profile.interests).toEqual(['art']);
    expect(state.profile.units).toBe('metric');
    expect(state.pendingSignals).toEqual([]);
  });

  it('backs up unreadable data before replacing it', () => {
    const storage = createMemoryStorage({ [PROFILE_STORAGE_KEY]: '{oops' });
    const store = open(storage);
    store.getState().updateProfile({ displayName: 'Sam' });
    expect(storage.getItem(`${PROFILE_STORAGE_KEY}.corrupt`)).toBe('{oops');
    expect(open(storage).getState().profile.displayName).toBe('Sam');
  });

  it('never overwrites data of a newer version', () => {
    const raw = JSON.stringify({ version: 2, profile: {} });
    const storage = createMemoryStorage({ [PROFILE_STORAGE_KEY]: raw });
    const store = open(storage);
    store.getState().updateProfile({ displayName: 'Sam' });
    expect(store.getState().persistError?.kind).toBe('newer_version');
    expect(storage.getItem(PROFILE_STORAGE_KEY)).toBe(raw);
  });

  it('reports a full storage', () => {
    const storage: StorageLike = {
      getItem: () => null,
      removeItem: () => {},
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    };
    const store = open(storage);
    store.getState().updateProfile({ displayName: 'Sam' });
    expect(store.getState().persistError?.kind).toBe('quota');
    expect(store.getState().profile.displayName).toBe('Sam');
  });

  it('does not undo what another tab saved', () => {
    const storage = createMemoryStorage();
    const a = open(storage);
    const b = open(storage);
    a.getState().updateProfile({ displayName: 'Sam' });
    b.getState().recordSignal(like);
    a.getState().syncFromStorage();
    expect(a.getState().profile.displayName).toBe('Sam');
    expect(a.getState().pendingSignals).toHaveLength(1);
  });
});
