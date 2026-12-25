/**
 * Sliding-window rate limit per client.
 *
 * Best-effort: the counters live in the memory of one server instance, so a serverless deployment
 * with several warm instances allows more than `perMinute`. It damps abuse; it is not a quota.
 */
import { isIP } from 'node:net';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AuthEnv } from '../auth.ts';
import { AppError, errorResponse } from './errors.ts';

const WINDOW_MS = 60_000;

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

function clientKey(c: Context<AuthEnv>): string {
  const userId: string | undefined = c.get('userId');
  if (userId) return `user:${userId}`;
  // x-real-ip is written by the standalone server (socket or trusted proxy chain) and by Vercel;
  // the forwarded chain is a fallback for platforms that set nothing else.
  const ip = c.req.header('x-real-ip')?.trim() || c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  return ip ? `ip:${network(ip.slice(0, 64))}` : 'anon';
}

export function rateLimit(opts: {
  perMinute: number;
  keyPrefix: string;
  now?: () => number;
  /** Upper bound on tracked clients. */
  maxKeys?: number;
}) {
  const { perMinute, keyPrefix, now = Date.now, maxKeys = 5000 } = opts;
  const hits = new Map<string, number[]>();
  let nextSweep = 0;

  return createMiddleware<AuthEnv>(async (c, next) => {
    const time = now();
    if (time >= nextSweep) {
      for (const [key, times] of hits) if ((times.at(-1) ?? 0) <= time - WINDOW_MS) hits.delete(key);
      nextSweep = time + WINDOW_MS;
    }

    const key = `${keyPrefix}:${clientKey(c)}`;
    const recent = (hits.get(key) ?? []).filter((t) => t > time - WINDOW_MS);
    const limited = recent.length >= perMinute;
    if (!limited) recent.push(time);
    hits.delete(key); // re-insert: the map's order is the eviction order
    hits.set(key, recent);
    for (const oldest of hits.keys()) {
      if (hits.size <= maxKeys) break;
      hits.delete(oldest);
    }

    if (limited) {
      const retryAfter = Math.max(1, Math.ceil(((recent[0] ?? time) + WINDOW_MS - time) / 1000));
      c.header('Retry-After', String(retryAfter));
      return errorResponse(
        c,
        new AppError('rate_limited', `Too many requests. Try again in ${retryAfter} seconds.`),
      );
    }
    await next();
  });
}
