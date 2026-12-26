/** Helpers for server tests: demo dependencies with a fixed clock, and SSE and JSON utilities. */
import { createParser } from 'eventsource-parser';
import { buildDeps } from './deps.ts';
import { loadEnv } from './env.ts';
import { createMemoryCache } from './lib/cache.ts';
import { createLogger } from './lib/logger.ts';
import type { AppDeps, Env } from './types.ts';

export const TEST_NOW = '2027-03-01T09:00:00Z';

/** A demo-mode environment that ignores the machine's variables. */
export function testEnv(partial: Partial<Env> = {}): Env {
  return {
    ...loadEnv({ NODE_ENV: 'test', CICERONE_MOCK: '1' }),
    rateLimitPerMinute: 600,
    ...partial,
  };
}

export type TestDepsOverrides = Omit<Partial<AppDeps>, 'env'> & { env?: Partial<Env> };

/** Mock providers, clock fixed at `TEST_NOW`, a fresh cache and no log output. */
export function createTestDeps(overrides: TestDepsOverrides = {}): AppDeps {
  const { env, ...rest } = overrides;
  return buildDeps(testEnv(env), {
    now: () => new Date(TEST_NOW),
    cache: createMemoryCache(),
    logger: createLogger({ level: 'silent' }),
    ...rest,
  });
}

/** The events of a complete server-sent event stream. Heartbeat comments are skipped. */
export function parseSSE<E>(text: string): E[] {
  const events: E[] = [];
  const parser = createParser({ onEvent: (message) => events.push(JSON.parse(message.data) as E) });
  parser.feed(text);
  return events;
}

export async function readSSE<E>(res: Response): Promise<E[]> {
  return parseSSE<E>(await res.text());
}

export function postJson(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  };
}

/**
 * Milliseconds of processor time since it was called. A limit on this holds on a busy machine too,
 * where the clock also counts what other programs do.
 */
export function cpuTimer(): () => number {
  const before = process.cpuUsage();
  return () => {
    const { user, system } = process.cpuUsage(before);
    return (user + system) / 1000;
  };
}
