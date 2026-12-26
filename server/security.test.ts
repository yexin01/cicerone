import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createApp } from './app.ts';
import { securityHeaders } from './security.ts';
import { createTestDeps } from './testing.ts';

interface VercelJson {
  rewrites: { source: string; destination: string }[];
  headers: { source: string; headers: { key: string; value: string }[] }[];
}

const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as VercelJson;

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
  // with or without what only a Google map needs: the README says when to take that out
  const servers = [await headersOf(true), await headersOf(false)];
  const rule = vercel.headers.find((h) => h.source === '/((?!api/).*)');
  expect(rule?.headers.length).toBeGreaterThan(0);
  for (const { key, value } of rule?.headers ?? []) {
    expect(
      servers.map((res) => res.headers.get(key)),
      key,
    ).toContain(value);
  }
});

it('nobody remembers for a year that a file of another version was missing', async () => {
  const file = '/assets/TripsPage-Cw29SWqI.js';
  const matching = <T extends { source: string }>(rules: T[]) =>
    rules.filter(({ source }) => new RegExp(`^${source}$`).test(file));
  // Vercel puts its header rules on every answer, a 404 included, unless a function sends that header
  expect(matching(vercel.headers).flatMap((rule) => rule.headers)).toContainEqual({
    key: 'Cache-Control',
    value: 'public, max-age=31536000, immutable',
  });
  // rewrites are for paths without a file: the first one that matches answers
  expect(matching(vercel.rewrites)[0]?.destination).toBe('/api');
  const res = await createApp(createTestDeps()).request(file);
  expect(res.status).toBe(404);
  expect(res.headers.get('cache-control')).toBe('no-store');
});
