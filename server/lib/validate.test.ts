import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { jsonBody } from './validate.ts';

const Schema = z.object({ items: z.array(z.string()) });

describe('validation errors', () => {
  it('stay small however much of the request is wrong', async () => {
    const app = new Hono().post('/body', jsonBody(Schema), (c) => c.text('ok'));
    const res = await app.request('/body', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: new Array(50_000).fill(1) }),
    });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain('more)');
    expect(text.length).toBeLessThan(2_000);
  });
});
