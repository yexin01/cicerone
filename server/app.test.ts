import { describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { createTestDeps } from './testing.ts';

describe('api app', () => {
  const app = createApp(createTestDeps());

  it('answers the health check', async () => {
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, mode: 'mock', version: '2.0.0' });
  });

  it('answers unknown paths with a JSON 404', async () => {
    const res = await app.request('/api/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'not_found' } });
  });

  it('does not let another website spend through a visitor’s browser', async () => {
    const from = (site: string, path: string) => app.request(path, { headers: { 'sec-fetch-site': site } });
    for (const path of ['/api/places/search?q=rome', '/api/places/photo?ref=x', '/api/routes/legs']) {
      expect((await from('cross-site', path)).status, path).toBe(403);
    }
    for (const site of ['same-origin', 'same-site', 'none']) {
      expect((await from(site, '/api/places/search?q=rome')).status, site).toBe(200);
    }
    expect((await from('cross-site', '/api/health')).status).toBe(200);
  });
});
