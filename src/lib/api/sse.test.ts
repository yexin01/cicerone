import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw/http';
import { StrictMode, useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatStreamEventSchema } from '../../../shared/api.ts';
import { chatStream, controlledStream, sseResponse, setupMswServer } from '../../test/msw/server.ts';
import type { SseOptions } from '../../test/msw/server.ts';
import { streamChat } from './endpoints.ts';
import type { ChatEvent } from './endpoints.ts';
import { isAbortError } from './errors.ts';
import { postSSE } from './sse.ts';

const server = setupMswServer();

const serve = (events: ReadonlyArray<object | string>, options?: SseOptions) =>
  server.use(http.post('*/api/chat', () => sseResponse(events, options)));

const run = (onEvent?: (event: ChatEvent) => void, signal?: AbortSignal) =>
  postSSE(
    '/api/chat',
    {},
    {
      schema: ChatStreamEventSchema,
      ...(onEvent ? { onEvent } : {}),
      ...(signal ? { signal } : {}),
    },
  );

const collect = async () => {
  const events: ChatEvent[] = [];
  const result = await run((e) => events.push(e));
  return { events, ...result };
};

const delta = (text: string) => ({ type: 'text', delta: text });
const done = { type: 'done' };

describe('postSSE', () => {
  it.each([1, 3, 7, 64])('reassembles events and characters split into %i byte chunks', async (chunkSize) => {
    serve([delta('Caffè ☕ e gelato 🍨'), delta('二'), done], { chunkSize, heartbeat: true });
    const { events, skipped, event } = await collect();
    expect(events).toEqual([delta('Caffè ☕ e gelato 🍨'), delta('二'), done]);
    expect(skipped).toBe(0);
    expect(event.type).toBe('done');
  });

  it('delivers every kind of chat event', async () => {
    serve(chatStream(), { chunkSize: 11 });
    const { events } = await collect();
    expect(events.map((e) => e.type)).toEqual(chatStream().map((e) => e.type));
  });

  it('skips and counts what it does not understand, ignoring the SSE event field', async () => {
    serve([
      { type: 'brand_new_thing', value: 1 },
      { type: 'text' },
      'data: not json\n\n',
      `event: something\ndata: ${JSON.stringify(delta('kept'))}\n\n`,
      'retry: 100\n\n',
      done,
    ]);
    const { events, skipped } = await collect();
    expect(events).toEqual([delta('kept'), done]);
    expect(skipped).toBe(3);
  });

  it('stops reading at the terminal event', async () => {
    serve([done, delta('after')], { keepOpen: true });
    const { events } = await collect();
    expect(events).toEqual([done]);
  });

  it('turns an HTTP error before the stream into an ApiError', async () => {
    server.use(
      http.post('*/api/chat', () =>
        HttpResponse.json(
          { error: { code: 'rate_limited', message: 'Slow down.', retryable: true, retryAfterSeconds: 9 } },
          { status: 429 },
        ),
      ),
    );
    await expect(run()).rejects.toMatchObject({
      code: 'rate_limited',
      status: 429,
      message: 'Slow down.',
      retryAfterSeconds: 9,
    });
  });

  it('rejects a success that is not a stream', async () => {
    server.use(http.post('*/api/chat', () => HttpResponse.json({ hello: true })));
    await expect(run()).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it.each([
    [
      { type: 'error', code: 'upstream_error', message: 'Model overloaded.', retryable: true },
      'upstream_error',
    ],
    [{ type: 'error', code: 'from_the_future', message: 'Model overloaded.' }, 'upstream_error'],
  ])('rejects on an in-band error %#', async (event, code) => {
    serve([delta('partial'), event]);
    const events: ChatEvent[] = [];
    await expect(run((e) => events.push(e))).rejects.toMatchObject({
      code,
      message: 'Model overloaded.',
      retryable: true,
    });
    expect(events).toEqual([delta('partial')]);
  });

  it('keeps the wait that an in-band error asks for', async () => {
    serve([{ type: 'error', code: 'rate_limited', message: 'Slow down.', retryAfterSeconds: 12 }]);
    await expect(run()).rejects.toMatchObject({
      code: 'rate_limited',
      retryable: false,
      retryAfterSeconds: 12,
    });
  });

  it('treats an early end as a retryable network failure', async () => {
    serve([delta('half an ans')]);
    await expect(run()).rejects.toMatchObject({ code: 'network', retryable: true });
  });

  it('reports a final event it cannot read as invalid', async () => {
    serve([{ type: 'result', itinerary: null }]);
    await expect(
      postSSE('/api/chat', {}, { schema: ChatStreamEventSchema, terminal: ['result'] }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('reports a connection that breaks mid-stream', async () => {
    server.use(
      http.post('*/api/chat', () => {
        let sent = false;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent) return controller.error(new TypeError('connection reset'));
            sent = true;
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta('a'))}\n\n`));
          },
        });
        return new HttpResponse(body, { headers: { 'content-type': 'text/event-stream' } });
      }),
    );
    await expect(run()).rejects.toMatchObject({ code: 'network', retryable: true });
  });

  it('delivers nothing after an abort, even what was already received', async () => {
    serve([delta('one'), delta('two'), delta('three')], { keepOpen: true });
    const controller = new AbortController();
    const events: ChatEvent[] = [];
    const error: unknown = await run((e) => {
      events.push(e);
      controller.abort();
    }, controller.signal).catch((cause: unknown) => cause);
    expect(isAbortError(error)).toBe(true);
    expect(events).toEqual([delta('one')]);
  });

  it('can be aborted while the server is silent', async () => {
    serve([delta('one')], { keepOpen: true });
    const controller = new AbortController();
    const result = run(() => setTimeout(() => controller.abort(), 0), controller.signal);
    await expect(result).rejects.toMatchObject({ code: 'aborted' });
  });

  it('gives up on a stream that stays silent', async () => {
    vi.useFakeTimers();
    serve([delta('one')], { keepOpen: true });
    const result = run().catch((cause: unknown) => cause);
    await vi.advanceTimersByTimeAsync(90_000);
    await expect(result).resolves.toMatchObject({ code: 'timeout' });
    vi.useRealTimers();
  });

  describe('after the page slept, as it does behind another app', () => {
    /** The clock moves on and nothing runs, then what is overdue does. */
    const sleep = async (ms: number) => {
      vi.setSystemTime(Date.now() + ms);
      await vi.advanceTimersByTimeAsync(90_000);
    };
    /** A stream that has said something. */
    const start = async () => {
      vi.useFakeTimers();
      const stream = controlledStream();
      server.use(http.post('*/api/chat', () => stream.response()));
      const onEvent = vi.fn();
      const result = run(onEvent).catch((cause: unknown) => cause);
      await vi.waitFor(() => expect(stream.requested()).toBe(true));
      stream.send(delta('one'));
      await vi.waitFor(() => expect(onEvent).toHaveBeenCalled());
      return { stream, result };
    };
    afterEach(() => vi.useRealTimers());

    it('reads what arrived meanwhile before it gives up', async () => {
      const { stream, result } = await start();
      await sleep(5 * 60_000);
      stream.send(done);
      await vi.advanceTimersByTimeAsync(100);
      await expect(result).resolves.toMatchObject({ event: done });
    });

    it('still gives up on a stream that has died, and soon', async () => {
      const { result } = await start();
      await sleep(5 * 60_000);
      // late once more, as timers of a tab in the background are
      vi.setSystemTime(Date.now() + 60_000);
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(result).resolves.toMatchObject({ code: 'timeout' });
    });
  });

  it('works when StrictMode mounts the consumer twice', async () => {
    const signals: AbortSignal[] = [];
    const errors: unknown[] = [];
    const { result } = renderHook(
      () => {
        const [text, setText] = useState('');
        useEffect(() => {
          const controller = new AbortController();
          signals.push(controller.signal);
          streamChat(
            { messages: [{ role: 'user', text: 'hi' }] },
            {
              signal: controller.signal,
              onEvent: (e) => {
                if (e.type === 'text') setText((t) => t + e.delta);
              },
            },
          ).catch((cause: unknown) => {
            if (!isAbortError(cause)) errors.push(cause);
          });
          return () => controller.abort();
        }, []);
        return text;
      },
      { wrapper: StrictMode },
    );
    await waitFor(() => expect(result.current).toBe('Here is a gelato stop for the afternoon ☕.'));
    expect(signals.map((s) => s.aborted)).toEqual([true, false]);
    expect(errors).toEqual([]);
  });
});
