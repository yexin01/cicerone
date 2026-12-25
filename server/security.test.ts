import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { securityHeaders } from './security.ts';

interface VercelJson {
  headers: { source: string; headers: { key: string; value: string }[] }[];
}

const headersOf = (googleMap: boolean) =>
  new Hono()
    .use(secureHeaders(securityHeaders({ googleMap })))
    .get('/', (c) => c.text('ok'))
    .request('/');

it('only a server with a Google map lets scripts evaluate strings', async () => {
  const csp = async (googleMap: boolean) =>
    (await headersOf(googleMap)).headers.get('content-security-policy') ?? '';
  expect(await csp(true)).toContain(" 'unsafe-eval' ");
  expect(await csp(false)).not.toContain(" 'unsafe-eval' ");
});

it('vercel.json sends the same security headers as the Node server', async () => {
  const res = await headersOf(true);
  const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as VercelJson;
  const rule = vercel.headers.find((h) => h.source === '/((?!api/).*)');
  expect(rule?.headers.length).toBeGreaterThan(0);
  for (const { key, value } of rule?.headers ?? []) expect(res.headers.get(key), key).toBe(value);
});
