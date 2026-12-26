/** A provider context for tests: real HTTP client and cache, a fixed clock, and a stubbed `fetch`. */
import { vi } from 'vitest';
import { createMemoryCache } from '../../../lib/cache.ts';
import { createHttp } from '../../../lib/http.ts';
import { createLogger } from '../../../lib/logger.ts';
import { TEST_NOW, testEnv } from '../../../testing.ts';
import type { Env } from '../../../types.ts';
import type { ProviderContext } from '../../context.ts';

export function testContext(env: Partial<Env> = {}, now = TEST_NOW): ProviderContext {
  const logger = createLogger({ level: 'silent' });
  return {
    env: testEnv({
      mock: false,
      googleMapsServerKey: 'server-key',
      googleMapsBrowserKey: 'browser-key',
      ...env,
    }),
    cache: createMemoryCache(),
    logger,
    http: createHttp({ userAgent: 'Cicerone/test', logger, retryBaseMs: 1 }),
    now: () => new Date(now),
  };
}

export interface Call {
  url: URL;
  method: string;
  headers: Headers;
  /** The parsed JSON body of a POST. */
  body: unknown;
}

/** Like a real `fetch`, which rejects with the reason as soon as its signal aborts. */
const aborted = (signal: AbortSignal | null | undefined) =>
  new Promise<never>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
  });

/** Answers every request from `handler` (a JSON value or a `Response`) and records what was sent. */
export function stubFetch(handler: (call: Call, index: number) => unknown): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    const call: Call = {
      url: new URL(input),
      method: init.method ?? 'GET',
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    };
    calls.push(call);
    const answer = await Promise.race([handler(call, calls.length - 1), aborted(init.signal)]);
    return answer instanceof Response
      ? answer
      : new Response(JSON.stringify(answer), { headers: { 'content-type': 'application/json' } });
  });
  return calls;
}

export const status = (code: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } });
