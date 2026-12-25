import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { parseSSE, readSSE } from '../testing.ts';
import { sse, type SseOptions } from './sse.ts';

type Event = { type: string; n?: number; code?: string; message?: string };

const serve = (
  run: (send: (event: Event) => Promise<void>, signal: AbortSignal) => Promise<void>,
  opts?: SseOptions<Event>,
) => new Hono().get('/s', (c) => sse<Event>(c, run, opts));

/** Reads chunks until `until` shows up, then cancels like a client that went away. */
async function readThenCancel(res: Response, until: string): Promise<string> {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let seen = '';
  while (!seen.includes(until)) seen += decoder.decode((await reader.read()).value);
  await reader.cancel();
  return seen;
}

describe('sse', () => {
  it('streams typed events in order with proxy-friendly headers', async () => {
    const app = serve(async (send) => {
      await send({ type: 'tick', n: 1 });
      await send({ type: 'tick', n: 2 });
    });
    const res = await app.request('/s');
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    const text = await res.text();
    expect(text).toContain('event: tick');
    expect(parseSSE<Event>(text).map((e) => e.n)).toEqual([1, 2]);
  });

  it('reports a failure in-band', async () => {
    const app = serve(async (send) => {
      await send({ type: 'tick' });
      throw new Error('internal detail');
    });
    const events = await readSSE<Event>(await app.request('/s'));
    expect(events.map((e) => e.type)).toEqual(['tick', 'error']);
    expect(events[1]).toEqual({
      type: 'error',
      code: 'internal',
      message: 'Something went wrong on our side.',
      retryable: false,
    });
  });

  it('lets the caller shape the error event', async () => {
    const app = serve(() => Promise.reject(new Error('x')), {
      onError: (err) => ({ type: 'failed', code: err.code }),
    });
    expect(await readSSE<Event>(await app.request('/s'))).toEqual([{ type: 'failed', code: 'internal' }]);
  });

  it('sends heartbeats, aborts the producer when the client leaves and stays quiet afterwards', async () => {
    let finished = false;
    const afterAbort = vi.fn();
    const onError = vi.fn(() => ({ type: 'error' }));
    const app = serve(
      async (send, signal) => {
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
        await send({ type: 'late' }); // must neither throw nor hang
        afterAbort();
        finished = true;
        throw new Error('cancelled work');
      },
      { heartbeatMs: 5, onError },
    );
    const seen = await readThenCancel(await app.request('/s'), ': ping');
    expect(seen).toContain(': open');
    await vi.waitFor(() => expect(finished).toBe(true));
    expect(afterAbort).toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('follows the request signal', async () => {
    const controller = new AbortController();
    let started = false;
    let aborted = false;
    const app = serve(
      (_send, signal) =>
        new Promise<void>((resolve) => {
          started = true;
          signal.addEventListener('abort', () => {
            aborted = true;
            resolve();
          });
        }),
    );
    const res = await app.request('/s', { signal: controller.signal });
    const text = res.text().catch(() => '');
    await vi.waitFor(() => expect(started).toBe(true));
    controller.abort();
    await vi.waitFor(() => expect(aborted).toBe(true));
    await text;
  });

  it('does not start work for a client that already left', async () => {
    const run = vi.fn(() => Promise.resolve());
    const res = await serve(run).request('/s', { signal: AbortSignal.abort() });
    await res.text().catch(() => '');
    expect(run).not.toHaveBeenCalled();
  });
});
