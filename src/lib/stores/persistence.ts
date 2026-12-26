/**
 * Defensive access to `localStorage`, shared by the persisted stores.
 *
 * The stores follow one rule that makes several tabs safe: every change first re-reads what is
 * stored (if it changed), then applies the change to that latest state, then writes. Nothing here
 * throws.
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type PersistErrorKind = 'quota' | 'unavailable' | 'serialize' | 'newer_version';

export interface PersistError {
  kind: PersistErrorKind;
  /** Safe to show. */
  message: string;
}

const MESSAGES: Record<PersistErrorKind, string> = {
  quota: 'Browser storage is full, so recent changes are not saved on this device.',
  unavailable: 'This browser is not allowing data to be saved, so changes will be lost on reload.',
  serialize: 'Some changes could not be saved on this device.',
  newer_version: 'A newer version of the app saved data here. Reload this tab before editing.',
};

export function persistError(kind: PersistErrorKind): PersistError {
  return { kind, message: MESSAGES[kind] };
}

export function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const items = new Map(Object.entries(initial));
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

/** `localStorage`, or `null` where reading the property itself throws (blocked storage). */
export function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The same for what belongs to one tab and goes with it. */
export function tabStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** `undefined` means the storage could not be read, which is not the same as "nothing stored". */
export function readItem(storage: StorageLike, key: string): string | null | undefined {
  try {
    return storage.getItem(key);
  } catch {
    return undefined;
  }
}

export function writeItem(storage: StorageLike, key: string, value: string): PersistError | null {
  try {
    storage.setItem(key, value);
    return null;
  } catch (error) {
    const name = typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';
    return persistError(/quota/i.test(name) ? 'quota' : 'unavailable');
  }
}

/** Calls `onChange` when another tab writes one of the keys. */
export function watchStorage(keys: readonly string[], onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || keys.includes(event.key)) onChange();
  };
  // A page restored from the back/forward cache has missed the events sent while it was frozen.
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', onChange);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pageshow', onChange);
  };
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
