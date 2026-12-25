import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { createAuth, type AuthEnv } from './auth.ts';
import { testEnv } from './testing.ts';

const b64 = (v: object | ArrayBuffer) =>
  Buffer.from(v instanceof ArrayBuffer ? new Uint8Array(v) : JSON.stringify(v)).toString('base64url');

const inAMinute = () => Math.floor(Date.now() / 1000) + 60;

async function setup(configured = true) {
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
    configured ? { supabaseUrl: 'https://demo.supabase.co', supabaseAnonKey: 'sb_publishable_test' } : {},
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

  it('never fails a request where the user is optional', async () => {
    const { call } = await setup();
    const res = await call('/open', 'junk');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: null });
  });
});
