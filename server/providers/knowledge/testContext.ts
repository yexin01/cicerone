/** Test support for the data providers: a live-mode context whose `fetch` answers from fixtures. */
import { vi } from 'vitest';
import { createMemoryCache } from '../../lib/cache.ts';
import { buildUserAgent, createHttp } from '../../lib/http.ts';
import { testEnv } from '../../testing.ts';
import type { Env, Logger } from '../../types.ts';
import type { ProviderContext } from '../context.ts';

export interface Call {
  url: URL;
  method: string;
  headers: Headers;
  body: unknown;
  signal: AbortSignal | undefined;
}

/** A JSON body with a status, a ready `Response`, or an error to throw. */
export type Reply = Response | Error | object | string | null;

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function testContext(
  reply: (call: Call) => Reply | Promise<Reply>,
  env: Partial<Env> = {},
): {
  ctx: ProviderContext;
  calls: Call[];
  warnings: string[];
  /** Everything that was logged, errors spelled out: for checking that no secret reaches the log. */
  logged: () => string;
  /** Moves the clock used by `ctx.now` and by the cache. */
  advance: (seconds: number) => void;
} {
  const calls: Call[] = [];
  const warnings: string[] = [];
  const entries: unknown[] = [];
  let time = Date.parse('2027-03-01T09:00:00Z');
  const config = testEnv({ mock: false, contact: 'ops@example.com', ...env });
  const logger: Logger = {
    debug: (msg, data) => entries.push([msg, data]),
    info: (msg, data) => entries.push([msg, data]),
    warn: (msg, data) => {
      warnings.push(msg);
      entries.push([msg, data]);
    },
    error: (msg, data) => {
      warnings.push(msg);
      entries.push([msg, data]);
    },
  };
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const call: Call = {
      url: new URL(input instanceof Request ? input.url : input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      signal: init?.signal ?? undefined,
    };
    calls.push(call);
    const answer = await reply(call);
    if (answer instanceof Response) return answer;
    if (answer instanceof Error) throw answer;
    return json(answer);
  });
  return {
    ctx: {
      env: config,
      cache: createMemoryCache({ now: () => time }),
      logger,
      http: createHttp({ userAgent: buildUserAgent(config), logger, fetchImpl, retryBaseMs: 1 }),
      now: () => new Date(time),
    },
    calls,
    warnings,
    logged: () =>
      JSON.stringify(entries, (_, value: unknown) =>
        value instanceof Error ? { ...value, message: value.message, cause: value.cause } : value,
      ),
    advance: (seconds) => {
      time += seconds * 1000;
    },
  };
}

/** A `fetch` that never answers until the request is aborted. */
export const hang = (call: Call) =>
  new Promise<never>((_, reject) => {
    call.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
      once: true,
    });
  });
