/** Plumbing shared by the JSON client and the stream client. */

import { ApiError, abortedError, networkError, timeoutError } from './errors.ts';

export type AuthTokenProvider = () => Promise<string | null | undefined>;

let tokenProvider: AuthTokenProvider | null = null;

/** Lets the auth feature attach `Authorization: Bearer ...` to every API call. `null` removes it. */
export function setAuthTokenProvider(provider: AuthTokenProvider | null): void {
  tokenProvider = provider;
}

let unauthorizedListener: ((path: string) => void) | null = null;

/** Lets the auth feature offer sign-in when the server refuses a request with 401. `null` removes it. */
export function setUnauthorizedListener(listener: ((path: string) => void) | null): void {
  unauthorizedListener = listener;
}

export function reportUnauthorized(path: string): void {
  unauthorizedListener?.(path);
}

/**
 * Only paths on this origin are allowed, so the auth token can never be sent elsewhere. The URL
 * parser is asked, because it also normalises `//host`, `/\host` and stray tabs or newlines.
 */
export function assertSameOrigin(path: string): void {
  const base = 'http://same-origin.invalid';
  if (!path.startsWith('/') || new URL(path, base).origin !== base) {
    throw new ApiError('bad_request', 'Only same-origin API paths are allowed.');
  }
}

export interface Deadline {
  /** Aborts when the caller cancels or the time is up. */
  signal: AbortSignal;
  timedOut: () => boolean;
  /** (Re)starts the countdown; 0 stops it. */
  restart: (timeoutMs: number) => void;
  dispose: () => void;
}

/** A timer this far behind was held up by a page that slept, not by a busy moment. */
const OVERSLEPT_MS = 2_000;
/** For reading what arrived in the meantime. */
const WAKING_MS = 10_000;

/** One signal for "the caller cancelled" and "it took too long". */
export function createDeadline(outer: AbortSignal | undefined, timeoutMs: number): Deadline {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const cancel = () => controller.abort();
  if (outer?.aborted) controller.abort();
  else outer?.addEventListener('abort', cancel, { once: true });

  const restart = (ms: number, waking = false) => {
    clearTimeout(timer);
    if (ms <= 0 || controller.signal.aborted) return;
    const due = Date.now() + ms;
    timer = setTimeout(() => {
      // A phone stops the page behind another app. When it wakes, this comes before the answer that
      // has arrived since: give that a moment, once.
      if (!waking && Date.now() - due > OVERSLEPT_MS) {
        restart(WAKING_MS, true);
        return;
      }
      expired = true;
      controller.abort();
    }, ms);
  };
  restart(timeoutMs);

  return {
    signal: controller.signal,
    timedOut: () => expired,
    restart: (ms) => restart(ms),
    dispose: () => {
      clearTimeout(timer);
      outer?.removeEventListener('abort', cancel);
    },
  };
}

/** Why a request on this deadline failed. */
export function failureOf(deadline: Deadline, cause: unknown): ApiError {
  if (deadline.timedOut()) return timeoutError();
  if (deadline.signal.aborted) return abortedError();
  return networkError(cause);
}

/** Rejects as soon as the signal aborts, even if the promise never settles. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortedError());
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** Headers for a request. A token that cannot be read is treated as "not signed in". */
export async function buildHeaders(
  accept: string,
  hasBody: boolean,
  signal: AbortSignal,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { Accept: accept };
  if (hasBody) headers['Content-Type'] = 'application/json';
  if (!tokenProvider) return headers;
  try {
    const token = await abortable(tokenProvider(), signal);
    if (token) headers.Authorization = `Bearer ${token}`;
  } catch {
    // The server answers 401 where a token is required, which the UI already handles.
  }
  return headers;
}
