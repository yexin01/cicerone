/** Test helpers for the live place and geocoding providers: a recording `fetch` and a context. */
import { vi } from 'vitest';
import { createMemoryCache } from '../../lib/cache.ts';
import { createHttp } from '../../lib/http.ts';
import { createLogger } from '../../lib/logger.ts';
import { TEST_NOW, testEnv } from '../../testing.ts';
import type { Env } from '../../types.ts';
import type { ProviderContext } from '../context.ts';

export interface Sent {
  method: string;
  url: URL;
  /** Lower-cased names. */
  headers: Record<string, string>;
  body: string | undefined;
}

/** A JSON value, a ready `Response`, or `undefined` for a request the test did not expect. */
export type Responder = (request: Sent) => unknown;

/** A service that takes the request and never answers. */
export const never = () => new Promise<never>(() => {});

/** Like a real `fetch`, which rejects with the reason as soon as its signal aborts. */
const orAborted = <T>(work: Promise<T>, signal: AbortSignal | null | undefined) =>
  new Promise<T>((resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
    work.then(resolve, reject);
  });

export function recordingFetch(respond: Responder) {
  const sent: Sent[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request: Sent = {
      method: init?.method ?? 'GET',
      url: new URL(input instanceof Request ? input.url : input),
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: typeof init?.body === 'string' ? init.body : undefined,
    };
    init?.signal?.throwIfAborted();
    sent.push(request);
    const reply = await orAborted(Promise.resolve(respond(request)), init?.signal);
    init?.signal?.throwIfAborted();
    if (reply instanceof Response) return reply;
    if (reply === undefined) return new Response('unexpected request', { status: 501 });
    return Response.json(reply);
  };
  return { fetch, sent };
}

export function testContext(env: Partial<Env>, respond: Responder) {
  const { fetch, sent } = recordingFetch(respond);
  const logger = createLogger({ level: 'silent' });
  const ctx: ProviderContext = {
    env: testEnv({ mock: false, ...env }),
    cache: createMemoryCache(),
    logger,
    http: createHttp({ userAgent: 'Cicerone-test', logger, fetchImpl: fetch, retryBaseMs: 1 }),
    now: () => new Date(TEST_NOW),
  };
  return { ctx, sent };
}

/** Call before the work under test, so that queues and time limits do not really wait. */
export function fakeClock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: new Date(TEST_NOW) });
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms);
    return controller.signal;
  });
}

/** Lets queued requests run by moving the fake clock forward until `work` settles. */
export async function settle<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const tracked = work.finally(() => {
    done = true;
  });
  tracked.catch(() => {});
  while (!done) {
    await new Promise((resolve) => setImmediate(resolve));
    if (!done) await vi.advanceTimersByTimeAsync(100);
  }
  return tracked;
}
