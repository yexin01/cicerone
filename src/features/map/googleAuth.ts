/**
 * Google reports a rejected key (wrong key, referrer not allowed, billing) only by calling the
 * global `gm_authFailure`, and only once per page load. The library does not listen for it.
 */

type Listener = () => void;

declare global {
  interface Window {
    gm_authFailure?: (() => void) | undefined;
  }
}

let rejected = false;
const listeners = new Set<Listener>();

export function watchGoogleAuth(listener: Listener): () => void {
  window.gm_authFailure = () => {
    rejected = true;
    for (const each of listeners) each();
  };
  listeners.add(listener);
  if (rejected) listener();
  return () => void listeners.delete(listener);
}

/** A rejected key stays rejected until the page is loaded again. */
export const googleKeyRejected = (): boolean => rejected;

/** For tests. */
export function forgetGoogleAuth(): void {
  rejected = false;
  listeners.clear();
}
