import { afterEach, describe, expect, it, vi } from 'vitest';
import { testEnv } from '../testing.ts';
import { buildUserAgent, createHttp } from './http.ts';
import { createLogger } from './logger.ts';

afterEach(() => {
  vi.useRealTimers();
});

function setup(...responses: (Response | Error)[]) {
  const lines: string[] = [];
  const fetchImpl = vi.fn<typeof fetch>(() => {
    const next = responses.shift() ?? Response.json({ ok: true });
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  const http = createHttp({
    userAgent: 'Cicerone/test',
    logger: createLogger({ level: 'debug', sink: (line) => lines.push(line) }),
    fetchImpl,
    retryBaseMs: 1,
  });
  return { http, fetchImpl, lines };
}

/** A fetch that only ends when its signal does. */
const hanging: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    const signal = init?.signal;
    signal?.addEventListener('abort', () => reject(signal.reason as Error));
  });

const status = (code: number, headers?: Record<string, string>) =>
  new Response('upstream secret body', { status: code, headers });

describe('createHttp', () => {
  it('builds the URL and sends the User-Agent', async () => {
    const { http, fetchImpl } = setup();
    await expect(
      http.fetchJson('https://api.example/x?a=1', { query: { b: 'two words', c: undefined, d: false } }),
    ).resolves.toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect((url as URL).href).toBe('https://api.example/x?a=1&b=two+words&d=false');
    expect(new Headers(init?.headers).get('user-agent')).toBe('Cicerone/test');
  });

  it('retries a 503 and then succeeds', async () => {
    const { http, fetchImpl } = setup(status(503), status(502));
    await expect(http.fetchJson('https://api.example/x')).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('retries network errors', async () => {
    const { http, fetchImpl } = setup(new TypeError('fetch failed'), new Response('text'));
    await expect(http.fetchText('https://api.example/x')).resolves.toBe('text');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('gives up after the allowed retries', async () => {
    const { http, fetchImpl } = setup(status(503), status(503));
    await expect(http.fetchJson('https://api.example/x', { retries: 1 })).rejects.toMatchObject({
      code: 'upstream_error',
      details: { upstreamStatus: 503 },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not retry a 400 and keeps the upstream body out of the message', async () => {
    const { http, fetchImpl } = setup(status(400));
    const error = await http.fetchJson('https://api.example/x', { label: 'demo' }).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: 'upstream_error',
      retryable: false,
      details: { upstreamStatus: 400, service: 'demo' },
    });
    expect(String(error)).not.toContain('secret body');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('maps 429 to rate_limited', async () => {
    const { http } = setup(status(429));
    await expect(http.fetchRaw('https://api.example/x', { retries: 0 })).rejects.toMatchObject({
      code: 'rate_limited',
      retryable: true,
    });
  });

  it('waits as long as Retry-After asks for', async () => {
    vi.useFakeTimers();
    const { http, fetchImpl } = setup(status(429, { 'retry-after': '2' }));
    const result = http.fetchJson('https://api.example/x');
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual({ ok: true });
  });

  it.each([
    ['seconds', () => '120'],
    ['a date', () => new Date(Date.now() + 120_000).toUTCString()],
  ])('does not ask again when Retry-After (%s) is longer than a request can wait', async (_kind, header) => {
    const { http, fetchImpl } = setup(status(429, { 'retry-after': header() }));
    await expect(http.fetchJson('https://api.example/x')).rejects.toMatchObject({ code: 'rate_limited' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('times out without retrying', async () => {
    const fetchImpl = vi.fn(hanging);
    const http = createHttp({
      userAgent: 'x',
      logger: createLogger({ level: 'silent' }),
      fetchImpl,
    });
    await expect(http.fetchJson('https://api.example/x', { timeoutMs: 10 })).rejects.toMatchObject({
      code: 'timeout',
      status: 504,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('reports a cancelled caller as aborted', async () => {
    const http = createHttp({
      userAgent: 'x',
      logger: createLogger({ level: 'silent' }),
      fetchImpl: hanging,
    });
    const controller = new AbortController();
    const result = http.fetchJson('https://api.example/x', { signal: controller.signal });
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: 'aborted' });
    await expect(
      http.fetchJson('https://api.example/x', { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'aborted' });
  });

  it('returns accepted statuses and manual redirects', async () => {
    const { http } = setup(status(404), status(302, { location: 'https://img.example/a.jpg' }));
    await expect(http.fetchRaw('https://api.example/x', { okStatuses: [404] })).resolves.toMatchObject({
      status: 404,
    });
    await expect(http.fetchRaw('https://api.example/x', { redirect: 'manual' })).resolves.toMatchObject({
      status: 302,
    });
  });

  it('redacts keys, tokens and credentials in every log line', async () => {
    const { http, lines } = setup(
      status(503),
      new TypeError('failed for https://a/?key=SECRET-1'),
      status(403),
    );
    await http
      .fetchJson('https://api.example/x?key=SECRET-1&apikey=SECRET-2&token=SECRET-3&q=rome', {
        headers: { Authorization: 'Bearer SECRET-4', 'X-Goog-Api-Key': 'SECRET-5' },
      })
      .catch(() => {});
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.join('\n')).not.toContain('SECRET');
    expect(lines.join('\n')).toContain('q=rome');
  });

  it('keeps search text and positions out of the warnings that production writes', async () => {
    const { http, lines } = setup(status(503), status(503), status(503));
    await http
      .fetchJson('https://api.example/route/12.49221,41.89021;12.5,41.9?q=12+Via+Roma')
      .catch(() => {});
    const warnings = lines.filter((line) => line.includes('"level":"warn"')).join('\n');
    expect(warnings).toContain('api.example/route/');
    expect(warnings).not.toMatch(/Via|12\.49221|41\.89021/);
  });
});

describe('buildUserAgent', () => {
  it('names the version and a way to reach the operator', () => {
    expect(buildUserAgent(testEnv())).toBe('Cicerone/2.0.0');
    expect(buildUserAgent(testEnv({ siteUrl: 'https://trip.example', contact: 'me@example.com' }))).toBe(
      'Cicerone/2.0.0 (+https://trip.example)',
    );
    expect(buildUserAgent(testEnv({ contact: 'Zoë (ops)\r\n' }))).toBe('Cicerone/2.0.0 (+Zo ops)');
  });
});
