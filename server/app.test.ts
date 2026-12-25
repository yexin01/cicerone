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
});
