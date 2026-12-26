import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { createAuth } from './auth.ts';
import { testEnv } from './testing.ts';
import type { AuthEnv } from './types.ts';

const b64 = (v: object | ArrayBuffer) =>
  Buffer.from(v instanceof ArrayBuffer ? new Uint8Array(v) : JSON.stringify(v)).toString('base64url');

const inAMinute = () => Math.floor(Date.now() / 1000) + 60;

async function setup(configured = true, project = 'demo') {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1', alg: 'ES256' };
  const sign = async (claims: object) => {
    const body = `${b64({ alg: 'ES256', typ: 'JWT', kid: 'k1' })}.${b64(claims)}`;
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      pair.privateKey,
      Buffer.from(body),
    );
    return `${body}.${b64(signature)}`;
  };
  const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ keys: [jwk] })));
  const env = testEnv(
    configured
      ? { supabaseUrl: `https://${project}.supabase.co`, supabaseAnonKey: 'sb_publishable_test' }
      : {},
  );
  const auth = createAuth(env, { fetchImpl: fetchMock });
  const app = new Hono<AuthEnv>()
    .get('/open', auth.optionalUser, (c) => c.json({ id: c.get('userId') ?? null }))
    .get('/closed', auth.requireUser, (c) => c.json({ id: c.get('userId') ?? null }));
  const call = (path: string, token?: string) =>
    app.request(path, token ? { headers: { Authorization: `Bearer ${token}` } } : {});
  return { sign, call, fetchMock };
}

describe('createAuth', () => {
  it('lets everything through when Supabase is not configured', async () => {
    const { call, fetchMock } = await setup(false);
    for (const path of ['/open', '/closed']) {
      const res = await call(path, 'anything');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ id: null });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts a signed token and fetches the signing keys once', async () => {
    const { sign, call, fetchMock } = await setup();
    const token = await sign({ sub: 'user-1', role: 'authenticated', exp: inAMinute() });
    expect(await (await call('/closed', token)).json()).toEqual({ id: 'user-1' });
    expect(await (await call('/open', token)).json()).toEqual({ id: 'user-1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('answers 401 when a required token is missing, expired, tampered with or anonymous', async () => {
    const { sign, call } = await setup();
    const good = await sign({ sub: 'u', role: 'authenticated', exp: inAMinute() });
    const [header, , signature] = good.split('.');
    const tampered = `${header}.${b64({ sub: 'admin', role: 'authenticated', exp: inAMinute() })}.${signature}`;
    const bad = [
      undefined,
      'junk',
      await sign({ sub: 'u', role: 'authenticated', exp: 1 }),
      tampered,
      await sign({ sub: 'u', role: 'anon', exp: inAMinute() }),
    ];
    for (const token of bad) {
      const res = await call('/closed', token);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: 'unauthorized' } });
    }
  });

  it.each([
    ['cannot be reached', () => Promise.reject(new TypeError('fetch failed'))],
    ['is failing', () => Promise.resolve(Response.json({ msg: 'down' }, { status: 503 }))],
  ])('does not ask a signed-in traveler to sign in again when the auth server %s', async (why, answer) => {
    // a project of its own: the library shares fetched signing keys between clients of one project
    const { sign, call, fetchMock } = await setup(true, why.replaceAll(' ', '-'));
    fetchMock.mockImplementation(answer);
    const token = await sign({ sub: 'user-1', role: 'authenticated', exp: inAMinute() });
    const res = await call('/closed', token);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { code: 'provider_unavailable', retryable: true } });
    expect((await call('/open', token)).status).toBe(200);
    // and one that never answers is not waited for
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('never fails a request where the user is optional', async () => {
    const { call } = await setup();
    const res = await call('/open', 'junk');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: null });
  });

  describe('with legacy tokens, which only the auth server can check', () => {
    const legacy = (claims: object) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}.c2ln`;
    const claims = (sub: string) => ({ sub, role: 'authenticated', exp: inAMinute() });

    function legacySetup() {
      const good = legacy(claims('user-1'));
      const fetchMock = vi.fn<typeof fetch>((_url, init) =>
        Promise.resolve(
          new Headers(init?.headers).get('authorization') === `Bearer ${good}`
            ? Response.json({ id: 'user-1' })
            : Response.json({ msg: 'bad jwt' }, { status: 401 }),
        ),
      );
      let time = Date.now();
      const env = testEnv({
        supabaseUrl: 'https://demo.supabase.co',
        supabaseAnonKey: 'sb_publishable_test',
      });
      const auth = createAuth(env, { fetchImpl: fetchMock, now: () => time });
      const app = new Hono<AuthEnv>().get('/', auth.optionalUser, (c) => c.text(c.get('userId') ?? '-'));
      const call = async (token: string, ip = '203.0.113.9') =>
        (await app.request('/', { headers: { Authorization: `Bearer ${token}`, 'x-real-ip': ip } })).text();
      return { good, call, fetchMock, advance: (ms: number) => void (time += ms) };
    }

    it('stops asking about an address that keeps sending bad ones, for a while', async () => {
      const { good, call, fetchMock, advance } = legacySetup();
      expect(await call(good)).toBe('user-1');
      // all at once: nothing has failed yet when the last one arrives
      await Promise.all(Array.from({ length: 500 }, (_, i) => call(legacy(claims(`forged-${i}`)))));
      expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(61);
      // a token already seen to be good is still honoured, and so are other addresses
      expect(await call(good)).toBe('user-1');
      const before = fetchMock.mock.calls.length;
      await call(legacy(claims('elsewhere')), '203.0.113.10');
      expect(fetchMock.mock.calls.length).toBe(before + 1);
      advance(60_000);
      await call(legacy(claims('later')));
      expect(fetchMock.mock.calls.length).toBe(before + 2);
    });

    it('remembers a good token briefly instead of asking with every request', async () => {
      const { good, call, fetchMock, advance } = legacySetup();
      for (let i = 0; i < 50; i++) expect(await call(good)).toBe('user-1');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      advance(30_000);
      expect(await call(good)).toBe('user-1');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
