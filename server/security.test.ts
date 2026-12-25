import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { securityHeaders } from './security.ts';

interface VercelJson {
  headers: { source: string; headers: { key: string; value: string }[] }[];
}

it('vercel.json sends the same security headers as the Node server', async () => {
  const app = new Hono().use(secureHeaders(securityHeaders)).get('/', (c) => c.text('ok'));
  const res = await app.request('/');
  const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as VercelJson;
  const rule = vercel.headers.find((h) => h.source === '/((?!api/).*)');
  expect(rule?.headers.length).toBeGreaterThan(0);
  for (const { key, value } of rule?.headers ?? []) expect(res.headers.get(key), key).toBe(value);
});
