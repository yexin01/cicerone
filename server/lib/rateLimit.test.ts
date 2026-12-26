import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthEnv } from '../types.ts';
import { rateLimit, workLimit } from './rateLimit.ts';

function setup(limit: number, maxKeys?: number, windowMs?: number) {
  let time = 1_000_000;
  const app = new Hono<AuthEnv>()
    .use(async (c, next) => {
      const user = c.req.header('x-test-user');
      if (user) c.set('userId', user);
      await next();
    })
    .use(rateLimit({ limit, windowMs, keyPrefix: 't', now: () => time, maxKeys }))
    .get('/', (c) => c.text('ok'));
  const call = async (headers: Record<string, string> = {}) => (await app.request('/', { headers })).status;
  return { app, call, advance: (ms: number) => void (time += ms) };
}

describe('rateLimit', () => {
  it('allows a burst up to the limit, then answers 429 with Retry-After', async () => {
    const { app, call, advance } = setup(2);
    expect(await call()).toBe(200);
    advance(10_000);
    expect(await call()).toBe(200);
    const res = await app.request('/');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('50');
    expect(await res.json()).toMatchObject({ error: { code: 'rate_limited', retryable: true } });
  });

  it('slides the window', async () => {
    const { call, advance } = setup(2);
    await call();
    advance(30_000);
    await call();
    advance(29_999);
    expect(await call()).toBe(429);
    advance(1);
    expect(await call()).toBe(200);
    expect(await call()).toBe(429);
  });

  it('can look back further than a minute, and says how long to wait in minutes', async () => {
    const { app, call, advance } = setup(2, undefined, 600_000);
    await call();
    advance(120_000);
    await call();
    const res = await app.request('/');
    expect(res.headers.get('retry-after')).toBe('480');
    expect(await res.json()).toMatchObject({
      error: { message: 'Too many requests. Try again in 8 minutes.' },
    });
    advance(480_000);
    expect(await call()).toBe(200);
    expect(await call()).toBe(429);
  });

  it('counts clients separately: user, forwarded address, real address, anonymous', async () => {
    const { call } = setup(1);
    const clients: Record<string, string>[] = [
      {},
      { 'x-real-ip': '10.0.0.1' },
      { 'x-forwarded-for': '10.0.0.2, 172.16.0.1' },
      { 'x-test-user': 'u1', 'x-forwarded-for': '10.0.0.2' },
    ];
    for (const headers of clients) expect(await call(headers)).toBe(200);
    for (const headers of clients) expect(await call(headers)).toBe(429);
    // x-real-ip (set by the server or the platform) wins over the client-writable chain
    expect(await call({ 'x-forwarded-for': '10.0.0.77', 'x-real-ip': '10.0.0.1' })).toBe(429);
    expect(await call({ 'x-forwarded-for': '10.0.0.2', 'x-real-ip': '10.0.0.9' })).toBe(200);
  });

  it('counts the addresses of one IPv6 /64 as one client', async () => {
    const { call } = setup(1);
    expect(await call({ 'x-real-ip': '2001:db8:1:2::1' })).toBe(200);
    expect(await call({ 'x-real-ip': '2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd' })).toBe(429);
    expect(await call({ 'x-real-ip': '2001:db8:1:3::1' })).toBe(200);
    // an IPv4 client of a dual-stack socket is still that one address
    expect(await call({ 'x-real-ip': '::ffff:203.0.113.5' })).toBe(200);
    expect(await call({ 'x-real-ip': '203.0.113.5' })).toBe(429);
    expect(await call({ 'x-real-ip': '::ffff:203.0.113.6' })).toBe(200);
  });

  it('keeps a bounded number of clients', async () => {
    const { call } = setup(1, 2);
    await call({ 'x-real-ip': 'a' });
    await call({ 'x-real-ip': 'b' });
    await call({ 'x-real-ip': 'c' });
    expect(await call({ 'x-real-ip': 'c' })).toBe(429);
    expect(await call({ 'x-real-ip': 'a' })).toBe(200);
  });
});

describe('workLimit', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Asks for this much, so many seconds after the start: when to ask again, or `null` for yes. */
  function visitor(perMinute: number) {
    const clock = vi.spyOn(Date, 'now');
    const work = workLimit(perMinute);
    const app = new Hono<AuthEnv>().get(
      '/:units',
      (c) => work(c, Number(c.req.param('units'))) ?? c.text('ok'),
    );
    return async (units: number, seconds: number) => {
      clock.mockReturnValue(1_000_000 + seconds * 1000);
      const wait = (await app.request(`/${units}`)).headers.get('retry-after');
      return wait === null ? null : Number(wait);
    };
  }

  it('lets one ask for a lot at once, but not minute after minute', async () => {
    const ask = visitor(100);
    expect(await ask(100, 0)).toBeNull();
    expect(await ask(1, 30)).toBe(30);
    expect(await ask(100, 60)).toBeNull();
    expect(await ask(100, 120)).toBeNull();
    // free again when the first hundred are ten minutes old
    expect(await ask(100, 180)).toBe(420);
    expect(await ask(100, 600)).toBeNull();
  });

  it('counts nothing for what it refuses', async () => {
    const ask = visitor(100);
    for (const minute of [0, 1, 2]) expect(await ask(90, minute * 60)).toBeNull();
    expect(await ask(40, 180)).toBe(420);
    // the minute still has room for what the ten minutes allow
    expect(await ask(30, 181)).toBeNull();
    expect(await ask(70, 182)).toBe(418);
  });
});
