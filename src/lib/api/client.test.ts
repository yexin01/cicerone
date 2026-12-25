import { http, HttpResponse } from 'msw/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { setupMswServer } from '../../test/msw/server.ts';
import { apiFetch, buildUrl, setAuthTokenProvider } from './client.ts';
import { ApiError, isAbortError, parseRetryAfter, toApiError } from './errors.ts';

const server = setupMswServer();
const Schema = z.object({ ok: z.boolean() });
const PATH = '/api/thing';

const respond = (make: (request: Request) => Response | Promise<Response>) =>
  server.use(http.all(`*${PATH}`, ({ request }) => make(request)));

const failure = async (promise: Promise<unknown>): Promise<ApiError> => {
  const error: unknown = await promise.then(
    () => Promise.reject(new Error('expected a failure')),
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
};

const hang = () => new Promise<Response>(() => {});

beforeEach(() => setAuthTokenProvider(null));

describe('apiFetch', () => {
  it('validates and returns the body', async () => {
    respond(() => HttpResponse.json({ ok: true, extra: 1 }));
    await expect(apiFetch(PATH, { schema: Schema })).resolves.toEqual({ ok: true });
  });

  it('builds the query, leaving empty values out', () => {
    expect(buildUrl('/api/x', { a: 1, b: '', c: undefined, d: null, e: false, f: 'x y' })).toBe(
      '/api/x?a=1&e=false&f=x+y',
    );
    expect(buildUrl('/api/x', {})).toBe('/api/x');
  });

  it('posts a JSON body', async () => {
    let seen: { method: string; type: string | null; body: unknown } | undefined;
    respond(async (request) => {
      seen = {
        method: request.method,
        type: request.headers.get('content-type'),
        body: await request.json(),
      };
      return HttpResponse.json({ ok: true });
    });
    await apiFetch(PATH, { schema: Schema, body: { a: 1 } });
    expect(seen).toEqual({ method: 'POST', type: 'application/json', body: { a: 1 } });
  });

  it('attaches the auth token only when there is one', async () => {
    const seen: Array<string | null> = [];
    respond((request) => {
      seen.push(request.headers.get('authorization'));
      return HttpResponse.json({ ok: true });
    });
    const call = () => apiFetch(PATH, { schema: Schema });
    await call();
    setAuthTokenProvider(() => Promise.resolve('abc'));
    await call();
    setAuthTokenProvider(() => Promise.resolve(null));
    await call();
    setAuthTokenProvider(() => Promise.reject(new Error('session store broke')));
    await call();
    expect(seen).toEqual([null, 'Bearer abc', null, null]);
  });

  it.each(['https://evil.example/x', '//evil.example/x', '/\\evil.example/x', '/\t/evil.example', 'api/x'])(
    'refuses to send anything to %j',
    async (path) => {
      const fetch = vi.spyOn(globalThis, 'fetch');
      setAuthTokenProvider(() => Promise.resolve('secret'));
      await expect(apiFetch(path, { schema: Schema })).rejects.toMatchObject({ code: 'bad_request' });
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});

describe('error mapping', () => {
  it.each([
    [400, 'bad_request', false],
    [401, 'unauthorized', false],
    [403, 'unauthorized', false],
    [404, 'not_found', false],
    [408, 'timeout', true],
    [413, 'too_large', false],
    [418, 'bad_request', false],
    [429, 'rate_limited', true],
    [500, 'internal', true],
    [502, 'upstream_error', true],
    [503, 'provider_unavailable', true],
    [504, 'timeout', true],
    [599, 'upstream_error', true],
  ])('maps a %i without a readable body', async (status, code, retryable) => {
    respond(() => new HttpResponse('<html>Bad gateway</html>', { status }));
    const error = await failure(apiFetch(PATH, { schema: Schema }));
    expect(error).toMatchObject({ code, status, retryable });
    expect(error.message).not.toContain('<html>');
    expect(error.message.length).toBeGreaterThan(0);
  });

  it('takes code, message, retryability and wait time from the error body', async () => {
    respond(() =>
      HttpResponse.json(
        {
          error: {
            code: 'provider_unavailable',
            message: 'Planning is not set up.',
            retryable: false,
            retryAfterSeconds: 7,
            details: { reason: 'no key' },
          },
        },
        { status: 503 },
      ),
    );
    await expect(failure(apiFetch(PATH, { schema: Schema }))).resolves.toMatchObject({
      code: 'provider_unavailable',
      message: 'Planning is not set up.',
      retryable: false,
      retryAfterSeconds: 7,
      details: { reason: 'no key' },
    });
  });

  it('keeps the message of a code it does not know', async () => {
    respond(() => HttpResponse.json({ error: { code: 'new_thing', message: 'Nope.' } }, { status: 429 }));
    await expect(failure(apiFetch(PATH, { schema: Schema }))).resolves.toMatchObject({
      code: 'rate_limited',
      message: 'Nope.',
    });
  });

  it('reads Retry-After in seconds or as a date', async () => {
    respond(() => new HttpResponse(null, { status: 429, headers: { 'retry-after': '30' } }));
    await expect(failure(apiFetch(PATH, { schema: Schema }))).resolves.toMatchObject({
      retryAfterSeconds: 30,
    });
    const now = Date.parse('Mon, 04 May 2026 10:00:00 GMT');
    expect(parseRetryAfter('Mon, 04 May 2026 10:00:45 GMT', now)).toBe(45);
    expect(parseRetryAfter('Mon, 04 May 2026 09:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('soon', now)).toBeUndefined();
    expect(parseRetryAfter(null, now)).toBeUndefined();
  });

  it('reports a network failure as retryable', async () => {
    respond(() => HttpResponse.error());
    await expect(failure(apiFetch(PATH, { schema: Schema }))).resolves.toMatchObject({
      code: 'network',
      status: 0,
      retryable: true,
    });
  });

  it.each([
    ['not JSON', () => new HttpResponse('<html></html>', { status: 200 })],
    ['the wrong shape', () => HttpResponse.json({ ok: 'yes' })],
    ['empty', () => new HttpResponse(null, { status: 200 })],
  ])('reports a body that is %s as invalid', async (_name, make) => {
    respond(make);
    await expect(failure(apiFetch(PATH, { schema: Schema }))).resolves.toMatchObject({
      code: 'invalid_response',
      status: 200,
    });
  });

  it('times out', async () => {
    vi.useFakeTimers();
    respond(hang);
    const result = failure(apiFetch(PATH, { schema: Schema, timeoutMs: 5000 }));
    await vi.advanceTimersByTimeAsync(5000);
    await expect(result).resolves.toMatchObject({ code: 'timeout', retryable: true });
    vi.useRealTimers();
  });

  it('times out while waiting for the token', async () => {
    vi.useFakeTimers();
    setAuthTokenProvider(() => new Promise<string>(() => {}));
    const result = failure(apiFetch(PATH, { schema: Schema, timeoutMs: 1000 }));
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toMatchObject({ code: 'timeout' });
    vi.useRealTimers();
  });

  it('reports the caller’s abort as such, and sends nothing if already aborted', async () => {
    respond(hang);
    const controller = new AbortController();
    const result = failure(apiFetch(PATH, { schema: Schema, signal: controller.signal }));
    controller.abort();
    const error = await result;
    expect(error.code).toBe('aborted');
    expect(isAbortError(error)).toBe(true);
    expect(error.retryable).toBe(false);

    const fetch = vi.spyOn(globalThis, 'fetch');
    await expect(
      failure(apiFetch(PATH, { schema: Schema, signal: controller.signal })),
    ).resolves.toMatchObject({ code: 'aborted' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('wraps anything else that is thrown', () => {
    expect(toApiError(new DOMException('x', 'AbortError')).code).toBe('aborted');
    expect(toApiError(new TypeError('x')).code).toBe('internal');
  });
});
