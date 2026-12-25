import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { fitsShape, jsonBody } from './validate.ts';

const Schema = z.object({ items: z.array(z.string()) });

describe('validation errors', () => {
  it('stay small however much of the request is wrong', async () => {
    const app = new Hono().post('/body', jsonBody(Schema), (c) => c.text('ok'));
    const res = await app.request('/body', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: new Array(4_000).fill(1) }),
    });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain('more)');
    expect(text.length).toBeLessThan(2_000);
  });
});

describe('request shape limits', () => {
  const app = new Hono().post('/body', jsonBody(Schema), (c) => c.text('ok'));
  const send = (body: string) =>
    app.request('/body', { method: 'POST', headers: { 'content-type': 'application/json' }, body });

  it('refuses more data than any trip holds, before validating it', async () => {
    const res = await send(JSON.stringify({ items: new Array(700_000).fill(1) }));
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('too_large');
  });

  it('counts values, array lengths and nesting', () => {
    const limits = { values: 10, arrayLength: 4, depth: 3 };
    expect(fitsShape({ a: [1, 2, 3, 4] }, limits)).toBe(true);
    expect(fitsShape({ a: [1, 2, 3, 4, 5] }, limits)).toBe(false);
    expect(fitsShape({ a: [1, 2, 3], b: [4, 5, 6], c: [7] }, limits)).toBe(false);
    expect(fitsShape({ a: { b: { c: 1 } } }, limits)).toBe(true);
    expect(fitsShape({ a: { b: { c: { d: 1 } } } }, limits)).toBe(false);
    expect(fitsShape(JSON.parse(`${'['.repeat(100_000)}${']'.repeat(100_000)}`))).toBe(false);
    for (const plain of [undefined, null, 'text', 4]) expect(fitsShape(plain)).toBe(true);
  });

  it('still answers 400 to JSON that does not parse', async () => {
    expect((await send('{"items": [')).status).toBe(400);
  });
});
