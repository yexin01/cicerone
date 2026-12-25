import { useSyncExternalStore, type ReactNode } from 'react';

export interface ConfirmOptions {
  title: ReactNode;
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface ConfirmRequest extends ConfirmOptions {
  id: number;
  resolve: (confirmed: boolean) => void;
}

let queue: readonly ConfirmRequest[] = [];
let nextId = 0;
let hosts = 0;
const listeners = new Set<() => void>();

function update(next: readonly ConfirmRequest[]): void {
  queue = next;
  for (const listener of listeners) listener();
}

/**
 * Asks the traveller to confirm; resolves `true` or `false`. Needs `<ConfirmHost />` (part of the
 * app providers).
 */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  if (hosts === 0) return Promise.reject(new Error('confirm() needs <ConfirmHost /> to be mounted'));
  return new Promise((resolve) => {
    update([...queue, { ...options, id: ++nextId, resolve }]);
  });
}

export function settleConfirm(id: number, confirmed: boolean): void {
  const request = queue.find((item) => item.id === id);
  if (!request) return;
  update(queue.filter((item) => item !== request));
  request.resolve(confirmed);
}

export function registerConfirmHost(): () => void {
  hosts += 1;
  return () => {
    hosts -= 1;
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useConfirmRequest(): ConfirmRequest | undefined {
  return useSyncExternalStore(subscribe, () => queue[0]);
}

/** Answers every pending question with "no" (for tests). */
export function resetConfirm(): void {
  for (const request of queue) request.resolve(false);
  update([]);
}
