/**
 * The traveler profile: what the traveler told us, what was learned from what they do, and the
 * suggestions awaiting their approval. Persisted in this browser only.
 */

import { create } from 'zustand';
import {
  MemoryItemSchema,
  PreferenceSignalSchema,
  TravelerProfileSchema,
  createDefaultProfile,
} from '../../../shared/profile.ts';
import type { MemoryItem, PreferenceSignal, TravelerProfile } from '../../../shared/profile.ts';
import { newId } from '../../../shared/id.ts';
import { migrateProfile } from '../../../shared/migrate.ts';
import { updateAffinities } from '../../../shared/personalization.ts';
import type { TravelPreferences } from '../../../shared/schemas.ts';
import {
  browserStorage,
  createMemoryStorage,
  isRecord,
  parseJson,
  persistError,
  readItem,
  watchStorage,
  writeItem,
} from './persistence.ts';
import type { PersistError, StorageLike } from './persistence.ts';

export const PROFILE_STORAGE_KEY = 'cicerone.profile.v2';
const ENVELOPE_VERSION = 1;

/** The learn endpoint accepts at most this many signals at once. */
export const MAX_PENDING_SIGNALS = 100;
const MAX_MEMORIES = 200;
const MAX_SUGGESTIONS = 20;
const MAX_REJECTED = 200;

export type ProfilePatch = Partial<Omit<TravelerProfile, 'version' | 'preferences'>> & {
  /** Merged field by field into the current preferences; an explicit `undefined` clears a field. */
  preferences?: TravelPreferences;
};
export type NewMemory = Pick<MemoryItem, 'text' | 'kind'> &
  Partial<Pick<MemoryItem, 'source' | 'confidence' | 'evidence'>>;
export type MemoryPatch = Partial<Pick<MemoryItem, 'text' | 'kind' | 'confidence' | 'evidence'>>;
export type NewSignal = Omit<PreferenceSignal, 'at'> & { at?: string };

export interface ProfileData {
  profile: TravelerProfile;
  /** Recorded but not yet sent to the learn endpoint. */
  pendingSignals: PreferenceSignal[];
  /** Learned memories the traveler has not decided on. */
  suggestions: MemoryItem[];
  /** Ids of memories that newer evidence contradicts. */
  contradicted: string[];
  /** Normalised texts that must not be suggested again. */
  rejected: string[];
  /** Off: nothing is recorded and nothing is sent. */
  learningEnabled: boolean;
}

export interface ProfileState extends ProfileData {
  hydrated: boolean;
  persistError: PersistError | null;
  /** `false` when the result would not be a valid profile; nothing is changed then. */
  updateProfile: (patch: ProfilePatch) => boolean;
  addMemory: (memory: NewMemory) => MemoryItem | null;
  updateMemory: (id: string, patch: MemoryPatch) => boolean;
  removeMemory: (id: string) => void;
  /** What was recorded, for `forgetSignal`; `null` when nothing was. */
  recordSignal: (signal: NewSignal) => PreferenceSignal | null;
  /** Takes back what a signal did, because the edit behind it was undone. */
  forgetSignal: (signal: PreferenceSignal) => void;
  takeSignals: () => PreferenceSignal[];
  /** Puts signals back after a failed learn call. */
  restoreSignals: (signals: PreferenceSignal[]) => void;
  setSuggestions: (suggestions: MemoryItem[], contradicted?: string[]) => void;
  addSuggestions: (suggestions: MemoryItem[], contradicted?: string[]) => void;
  acceptSuggestion: (id: string) => void;
  rejectSuggestion: (id: string) => void;
  setLearningEnabled: (enabled: boolean) => void;
  completeOnboarding: () => void;
  resetProfile: () => void;
  exportProfile: () => TravelerProfile;
  syncFromStorage: () => void;
  /** Drops memory-only state and reads storage again. */
  rehydrate: () => void;
}

const emptyData = (): ProfileData => ({
  profile: createDefaultProfile(),
  pendingSignals: [],
  suggestions: [],
  contradicted: [],
  rejected: [],
  learningEnabled: true,
});

const dataOf = (s: ProfileState): ProfileData => ({
  profile: s.profile,
  pendingSignals: s.pendingSignals,
  suggestions: s.suggestions,
  contradicted: s.contradicted,
  rejected: s.rejected,
  learningEnabled: s.learningEnabled,
});

/** Two memories saying the same thing in different punctuation are one. */
const textKey = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const list = <T>(
  value: unknown,
  schema: { safeParse: (v: unknown) => { success: boolean; data?: T } },
): T[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const parsed = schema.safeParse(item);
        return parsed.success ? [parsed.data as T] : [];
      })
    : [];

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

function readData(envelope: Record<string, unknown>): ProfileData {
  const strict = TravelerProfileSchema.safeParse(envelope.profile);
  return {
    profile: strict.success ? strict.data : migrateProfile(envelope.profile),
    pendingSignals: list(envelope.pendingSignals, PreferenceSignalSchema).slice(-MAX_PENDING_SIGNALS),
    suggestions: list(envelope.suggestions, MemoryItemSchema).slice(0, MAX_SUGGESTIONS),
    contradicted: strings(envelope.contradicted),
    rejected: strings(envelope.rejected).slice(-MAX_REJECTED),
    learningEnabled: envelope.learningEnabled !== false,
  };
}

/** New suggestions that are neither known already nor turned down before. */
function acceptable(incoming: MemoryItem[], data: ProfileData): MemoryItem[] {
  const rejected = new Set(data.rejected);
  const known = new Set(data.profile.memories.map((m) => textKey(m.text)));
  const seenIds = new Set<string>();
  return incoming.flatMap((item) => {
    const parsed = MemoryItemSchema.safeParse(item);
    if (!parsed.success) return [];
    const key = textKey(parsed.data.text);
    if (!key || rejected.has(key) || known.has(key) || seenIds.has(parsed.data.id)) return [];
    known.add(key);
    seenIds.add(parsed.data.id);
    return [parsed.data];
  });
}

export interface ProfileStoreDeps {
  storage?: StorageLike | null;
  now?: () => Date;
  /** Follow changes made by other tabs. */
  listen?: boolean;
}

export function createProfileStore(deps: ProfileStoreDeps = {}) {
  const clock = deps.now ?? (() => new Date());
  const available = deps.storage === undefined ? browserStorage() : deps.storage;
  const storage = available ?? createMemoryStorage();
  let rev = 0;
  let lastRaw: string | null = null;
  /** A newer app version wrote what is stored: never overwrite it. */
  let newer = false;
  /** Unreadable stored data without a backup yet: do not overwrite it until there is one. */
  let unsaved: string | null = null;

  const store = create<ProfileState>()((set, get) => {
    const report = (error: PersistError | null) => {
      if (get().persistError?.kind !== error?.kind) set({ persistError: error });
    };
    const unavailable = () => report(available ? null : persistError('unavailable'));

    const backUp = (): PersistError | null => {
      if (unsaved === null) return null;
      const error = writeItem(storage, `${PROFILE_STORAGE_KEY}.corrupt`, unsaved);
      if (!error) unsaved = null;
      return error;
    };

    const syncFromStorage = () => {
      const raw = readItem(storage, PROFILE_STORAGE_KEY);
      if (raw === undefined || raw === lastRaw) return;
      if (raw === null) {
        lastRaw = null;
        return;
      }
      const envelope = parseJson(raw);
      if (!isRecord(envelope)) {
        // Keep a copy before anything overwrites it.
        unsaved = raw;
        backUp();
        lastRaw = raw;
        return;
      }
      lastRaw = raw;
      if (typeof envelope.version === 'number' && envelope.version > ENVELOPE_VERSION) {
        newer = true;
        report(persistError('newer_version'));
        return;
      }
      newer = false;
      const storedRev = typeof envelope.rev === 'number' ? envelope.rev : 0;
      if (storedRev < rev) return;
      rev = storedRev;
      set(readData(envelope));
    };

    const write = () => {
      if (newer) return report(persistError('newer_version'));
      const blocked = backUp();
      if (blocked) return report(blocked);
      let raw: string;
      try {
        raw = JSON.stringify({ version: ENVELOPE_VERSION, rev, ...dataOf(get()) });
      } catch {
        return report(persistError('serialize'));
      }
      const error = raw === lastRaw ? null : writeItem(storage, PROFILE_STORAGE_KEY, raw);
      if (!error) lastRaw = raw;
      report(error ?? (available ? null : persistError('unavailable')));
    };

    /** Applies a change to the latest stored state and saves it. `null` means nothing to change. */
    const commit = (change: (data: ProfileData, now: string) => Partial<ProfileData> | null) => {
      syncFromStorage();
      const next = change(dataOf(get()), clock().toISOString());
      if (!next) return false;
      rev = Math.max(rev + 1, clock().getTime());
      set(next);
      write();
      return true;
    };

    const updateProfile = (patch: ProfilePatch) =>
      commit(({ profile }, now) => {
        const preferences = { ...profile.preferences, ...patch.preferences };
        const parsed = TravelerProfileSchema.safeParse({ ...profile, ...patch, preferences, updatedAt: now });
        return parsed.success ? { profile: parsed.data } : null;
      });

    const mergeSuggestions = (incoming: MemoryItem[], contradicted: string[], keepCurrent: boolean) =>
      void commit((data) => {
        if (!data.learningEnabled) return null;
        const fresh = acceptable(incoming, data);
        const ids = new Set(fresh.map((s) => s.id));
        const kept = keepCurrent ? data.suggestions.filter((s) => !ids.has(s.id)) : [];
        const known = new Set(data.profile.memories.map((m) => m.id));
        return {
          suggestions: [...fresh, ...kept].slice(0, MAX_SUGGESTIONS),
          contradicted: [...new Set([...(keepCurrent ? data.contradicted : []), ...contradicted])].filter(
            (id) => known.has(id),
          ),
        };
      });

    const remember = (rejected: string[], text: string) =>
      [...rejected.filter((t) => t !== textKey(text)), textKey(text)].slice(-MAX_REJECTED);

    return {
      ...emptyData(),
      hydrated: false,
      persistError: null,

      updateProfile,
      completeOnboarding: () => void updateProfile({ onboardingCompleted: true }),

      addMemory: (memory) => {
        let result: MemoryItem | null = null;
        commit(({ profile, rejected }, now) => {
          const text = memory.text.trim().slice(0, 300);
          const existing = profile.memories.find((m) => textKey(m.text) === textKey(text));
          if (existing) {
            result = existing;
            return null;
          }
          const source = memory.source ?? 'manual';
          const parsed = MemoryItemSchema.safeParse({
            ...memory,
            id: newId('mem'),
            text,
            source,
            confidence: memory.confidence ?? (source === 'manual' ? 1 : 0.6),
            createdAt: now,
          });
          if (!parsed.success || profile.memories.length >= MAX_MEMORIES) return null;
          result = parsed.data;
          return {
            profile: { ...profile, memories: [...profile.memories, parsed.data], updatedAt: now },
            rejected: rejected.filter((t) => t !== textKey(text)),
          };
        });
        return result;
      },

      updateMemory: (id, patch) =>
        commit(({ profile }, now) => {
          const current = profile.memories.find((m) => m.id === id);
          if (!current) return null;
          const parsed = MemoryItemSchema.safeParse({
            ...current,
            ...patch,
            text: (patch.text ?? current.text).trim().slice(0, 300),
            updatedAt: now,
          });
          if (!parsed.success) return null;
          const memories = profile.memories.map((m) => (m.id === id ? parsed.data : m));
          return { profile: { ...profile, memories, updatedAt: now } };
        }),

      removeMemory: (id) =>
        void commit(({ profile, rejected, contradicted }, now) => {
          const current = profile.memories.find((m) => m.id === id);
          if (!current) return null;
          const memories = profile.memories.filter((m) => m.id !== id);
          return {
            profile: { ...profile, memories, updatedAt: now },
            // What the traveler deleted should not come back as a suggestion.
            rejected: remember(rejected, current.text),
            contradicted: contradicted.filter((c) => c !== id),
          };
        }),

      recordSignal: (signal) => {
        let recorded: PreferenceSignal | null = null;
        commit(({ profile, pendingSignals, learningEnabled }, now) => {
          if (!learningEnabled) return null;
          const parsed = PreferenceSignalSchema.safeParse({ ...signal, at: signal.at ?? now });
          if (!parsed.success) return null;
          recorded = parsed.data;
          const affinities = updateAffinities(profile.affinities, parsed.data);
          return {
            profile: { ...profile, affinities, updatedAt: now },
            pendingSignals: [...pendingSignals, parsed.data].slice(-MAX_PENDING_SIGNALS),
          };
        });
        return recorded;
      },

      forgetSignal: (signal) =>
        void commit(({ profile, pendingSignals }, now) => {
          const same = (s: PreferenceSignal) =>
            s.at === signal.at && s.kind === signal.kind && s.activity?.title === signal.activity?.title;
          return {
            profile: {
              ...profile,
              affinities: updateAffinities(profile.affinities, signal, true),
              updatedAt: now,
            },
            pendingSignals: pendingSignals.filter((s) => !same(s)),
          };
        }),

      takeSignals: () => {
        let taken: PreferenceSignal[] = [];
        commit(({ pendingSignals, learningEnabled }) => {
          if (!learningEnabled || pendingSignals.length === 0) return null;
          taken = pendingSignals;
          return { pendingSignals: [] };
        });
        return taken;
      },

      restoreSignals: (signals) =>
        void commit(({ pendingSignals, learningEnabled }) => {
          if (!learningEnabled || signals.length === 0) return null;
          return { pendingSignals: [...signals, ...pendingSignals].slice(-MAX_PENDING_SIGNALS) };
        }),

      setSuggestions: (suggestions, contradicted = []) => mergeSuggestions(suggestions, contradicted, false),
      addSuggestions: (suggestions, contradicted = []) => mergeSuggestions(suggestions, contradicted, true),

      acceptSuggestion: (id) =>
        void commit(({ profile, suggestions, rejected, contradicted }, now) => {
          const accepted = suggestions.find((s) => s.id === id);
          if (!accepted) return null;
          const replaces = profile.memories.some((m) => m.id === id);
          if (!replaces && profile.memories.length >= MAX_MEMORIES) return null;
          const memories = replaces
            ? profile.memories.map((m) =>
                m.id === id ? { ...accepted, createdAt: m.createdAt, updatedAt: now } : m,
              )
            : [...profile.memories, accepted];
          return {
            profile: { ...profile, memories, updatedAt: now },
            suggestions: suggestions.filter((s) => s.id !== id),
            rejected: rejected.filter((t) => t !== textKey(accepted.text)),
            contradicted: contradicted.filter((c) => c !== id),
          };
        }),

      rejectSuggestion: (id) =>
        void commit(({ suggestions, rejected }) => {
          const turnedDown = suggestions.find((s) => s.id === id);
          if (!turnedDown) return null;
          return {
            suggestions: suggestions.filter((s) => s.id !== id),
            rejected: remember(rejected, turnedDown.text),
          };
        }),

      setLearningEnabled: (enabled) =>
        void commit(() =>
          enabled
            ? { learningEnabled: true }
            : // Nothing recorded earlier may be sent after the traveler said no.
              { learningEnabled: false, pendingSignals: [], suggestions: [], contradicted: [] },
        ),

      resetProfile: () =>
        void commit(({ learningEnabled }, now) => ({
          ...emptyData(),
          profile: { ...createDefaultProfile(), updatedAt: now, wipedAt: now },
          learningEnabled,
        })),

      exportProfile: () => structuredClone(get().profile),

      syncFromStorage: () => {
        syncFromStorage();
        // What could not be saved before may fit by now.
        if (get().persistError && !newer) write();
      },

      rehydrate: () => {
        rev = 0;
        lastRaw = null;
        newer = false;
        unsaved = null;
        set({ ...emptyData(), persistError: null });
        unavailable();
        syncFromStorage();
        set({ hydrated: true });
      },
    };
  });

  store.getState().rehydrate();
  if (deps.listen ?? true) watchStorage([PROFILE_STORAGE_KEY], () => store.getState().syncFromStorage());
  return store;
}

export const useProfileStore = createProfileStore();

/** The profile to attach to planning, chat, import and brief requests. */
export const getProfileForRequest = (): TravelerProfile => useProfileStore.getState().profile;
