import { useSyncExternalStore } from 'react';

/**
 * Open modal dialogs, innermost last. Anything outside a modal dialog is inert, so the toaster
 * moves itself into the top one to keep its Undo buttons usable.
 */
const modals: HTMLElement[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function registerModal(element: HTMLElement): () => void {
  modals.push(element);
  emit();
  return () => {
    const index = modals.indexOf(element);
    if (index !== -1) modals.splice(index, 1);
    emit();
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTopModal(): HTMLElement | null {
  return useSyncExternalStore(
    subscribe,
    () => modals.at(-1) ?? null,
    () => null,
  );
}
