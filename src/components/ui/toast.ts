import { useSyncExternalStore } from 'react';

export type ToastTone = 'success' | 'error' | 'info' | 'loading';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  /** A second line. */
  description?: string;
  /** e.g. `{ label: 'Undo', onClick }`; the toast closes after it runs. */
  action?: ToastAction;
  /** Milliseconds; `Infinity` keeps it until dismissed. */
  duration?: number;
  /** Reuse an id to replace a toast instead of stacking another. */
  id?: string;
}

export interface ToastRecord extends ToastOptions {
  id: string;
  tone: ToastTone;
  title: string;
  duration: number;
  /** Bumped when a toast is replaced, which restarts its timer. */
  version: number;
}

const MAX_VISIBLE = 4;
let records: readonly ToastRecord[] = [];
let nextId = 0;
const listeners = new Set<() => void>();

function update(next: readonly ToastRecord[]): void {
  records = next;
  for (const listener of listeners) listener();
}

function defaultDuration(tone: ToastTone, hasAction: boolean): number {
  if (tone === 'loading') return Infinity;
  if (hasAction) return 10_000; // time to reach Undo
  return tone === 'error' ? 8_000 : 5_000;
}

function show(tone: ToastTone, title: string, options: ToastOptions = {}): string {
  const id = options.id ?? `toast-${++nextId}`;
  const existing = records.find((record) => record.id === id);
  const record: ToastRecord = {
    ...options,
    id,
    tone,
    title,
    duration: options.duration ?? defaultDuration(tone, !!options.action),
    version: (existing?.version ?? 0) + 1,
  };
  update(
    existing
      ? records.map((item) => (item.id === id ? record : item))
      : [...records, record].slice(-MAX_VISIBLE),
  );
  return id;
}

function dismiss(id?: string): void {
  update(id === undefined ? [] : records.filter((record) => record.id !== id));
}

export interface ToastPromiseMessages<T> {
  loading: string;
  success: string | ((value: T) => string);
  error: string | ((error: unknown) => string);
}

/** Toasts for outcomes of actions. Requires `<Toaster />` (part of the app providers). */
export const toast = {
  success: (title: string, options?: ToastOptions) => show('success', title, options),
  error: (title: string, options?: ToastOptions) => show('error', title, options),
  info: (title: string, options?: ToastOptions) => show('info', title, options),
  /** Shows progress, then the outcome, in one toast. Returns the original promise. */
  promise<T>(promise: Promise<T>, messages: ToastPromiseMessages<T>): Promise<T> {
    const id = show('loading', messages.loading);
    const settle = <V>(tone: ToastTone, text: string | ((value: V) => string), value: V) => {
      // dismissed while pending: stay quiet
      if (!records.some((record) => record.id === id)) return;
      show(tone, typeof text === 'function' ? text(value) : text, { id });
    };
    promise.then(
      (value) => settle('success', messages.success, value),
      (error: unknown) => settle('error', messages.error, error),
    );
    return promise;
  },
  dismiss,
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useToasts(): readonly ToastRecord[] {
  return useSyncExternalStore(subscribe, () => records);
}
