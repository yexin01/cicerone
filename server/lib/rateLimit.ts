/**
 * Sliding-window rate limit per client.
 *
 * Best-effort: the counters live in the memory of one server instance, so a serverless deployment
 * with several warm instances allows more than `perMinute`. It damps abuse; it is not a quota.
 */
import { isIP } from 'node:net';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AuthEnv } from '../types.ts';
import { AppError, errorResponse } from './errors.ts';

const MINUTE_MS = 60_000;
/** Over this long what costs money is counted as well. */
export const COSTLY_WINDOW_MS = 10 * MINUTE_MS;

/** One subscriber or server usually holds a whole IPv6 /64, so its addresses count as one client. */
function network(ip: string): string {
  const [address = ''] = ip.split('%');
  if (isIP(address) !== 6) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return mapped;
  const [head = '', tail] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...new Array<string>(gap).fill('0'), ...right].slice(0, 4);
  return `${groups.map((group) => parseInt(group, 16).toString(16)).join(':')}::/64`;
}

export function clientKey(c: Context<AuthEnv>): string {
  const userId: string | undefined = c.get('userId');
  if (userId) return `user:${userId}`;
  // x-real-ip is written by the standalone server (socket or trusted proxy chain) and by Vercel;
  // the forwarded chain is a fallback for platforms that set nothing else.
  const ip = c.req.header('x-real-ip')?.trim() || c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  return ip ? `ip:${network(ip.slice(0, 64))}` : 'anon';
}

export interface WindowOptions {
  /** Units each key may spend within the window. */
  limit: number;
  /** Default: a minute. */
  windowMs?: number;
  now?: () => number;
  /** Upper bound on tracked keys. */
  maxKeys?: number;
}

export type Spend = { refused: false; refund: () => void } | { refused: true; retryAfter: number };

interface Hit {
  at: number;
  units: number;
}

/** What each key has spent within the window. A refused request spends nothing. */
export function slidingWindow({
  limit,
  windowMs = MINUTE_MS,
  now = Date.now,
  maxKeys = 5000,
}: WindowOptions) {
  const spent = new Map<string, Hit[]>();
  let nextSweep = 0;

  return function spend(key: string, units = 1): Spend {
    const time = now();
    if (time >= nextSweep) {
      for (const [k, hits] of spent) if ((hits.at(-1)?.at ?? 0) <= time - windowMs) spent.delete(k);
      nextSweep = time + windowMs;
    }

    const recent = (spent.get(key) ?? []).filter((hit) => hit.at > time - windowMs);
    let total = recent.reduce((sum, hit) => sum + hit.units, 0);
    const refused = total + units > limit;
    const own = { at: time, units };
    if (!refused) recent.push(own);
    spent.delete(key); // re-insert: the map's order is the eviction order
    spent.set(key, recent);
    for (const oldest of spent.keys()) {
      if (spent.size <= maxKeys) break;
      spent.delete(oldest);
    }
    if (!refused) return { refused, refund: () => void (own.units = 0) };

    // the time at which enough of the old spending has left the window
    let free = time;
    for (const hit of recent) {
      if (total + units <= limit) break;
      total -= hit.units;
      free = hit.at + windowMs;
    }
    return { refused, retryAfter: Math.max(1, Math.ceil((free - time) / 1000)) };
  };
}

function tooMany(c: Context, retryAfter: number): Response {
  c.header('Retry-After', String(retryAfter));
  const wait = retryAfter < 100 ? `${retryAfter} seconds` : `${Math.ceil(retryAfter / 60)} minutes`;
  return errorResponse(c, new AppError('rate_limited', `Too many requests. Try again in ${wait}.`));
}

export function rateLimit({ keyPrefix, ...window }: WindowOptions & { keyPrefix: string }) {
  const spend = slidingWindow(window);

  return createMiddleware<AuthEnv>(async (c, next) => {
    const spent = spend(`${keyPrefix}:${clientKey(c)}`);
    if (spent.refused) return tooMany(c, spent.retryAfter);
    await next();
  });
}

/**
 * A second allowance for requests whose price depends on what they ask for, counted by the handler
 * in the units the provider bills. A large trip may ask for much at once, but not minute after minute:
 * ten minutes allow three times as much as one. Returns the refusal to send, or nothing to go on.
 */
export function workLimit(perMinute: number) {
  const burst = slidingWindow({ limit: perMinute });
  const sustained = slidingWindow({ limit: perMinute * 3, windowMs: COSTLY_WINDOW_MS });
  return (c: Context, units: number): Response | undefined => {
    const key = clientKey(c as Context<AuthEnv>);
    const minute = burst(key, units);
    if (minute.refused) return tooMany(c, minute.retryAfter);
    const total = sustained(key, units);
    if (!total.refused) return undefined;
    minute.refund();
    return tooMany(c, total.retryAfter);
  };
}
